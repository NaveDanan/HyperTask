"""Mark written Hebrew text right-to-left with Hebrew proofing, the way Word and PowerPoint do.

Word proofs a run with its complex-script language (w:lang/@w:bidi) only when the run is
right-to-left (w:rtl) or complex script (w:cs); otherwise Hebrew letters are proofed with the
Latin language (w:lang/@w:val), for example en-US. A right-to-left run also takes its bold,
italic and size from bCs, iCs and szCs. So Hebrew written into an English run gets its own
run with w:rtl, w:lang val/bidi he-IL and matching complex-script formatting, Latin written
over Hebrew is proofed with a Latin language again, and a mostly Hebrew paragraph becomes
right-to-left (w:bidi). A line that mixes the two ("Dear <Hebrew name>,") changes direction only
when its text really changed language (see _paragraph_direction). Word reads jc left/right as
start/end in a right-to-left paragraph,
so alignment and indents mirror without being rewritten.

PowerPoint proofs a run with a:rPr/@lang and lays a paragraph out right-to-left with
a:pPr/@rtl. Its alignment is physical, so a paragraph changing direction mirrors its left or
right alignment (inherited from the slide layout or master when not set on the paragraph).

A paragraph in a Word frame (framePr) keeps its direction, because the frame's position
follows it; its runs are still marked.

Only runs whose text changed are touched. Unchanged Latin text keeps its run and properties;
spaces, digits and punctuation join the neighbouring text they belong to.
"""

from __future__ import annotations

import re
import unicodedata
from bisect import bisect_left
from dataclasses import dataclass
from html import unescape
from itertools import accumulate, pairwise
from xml.sax.saxutils import escape
from zipfile import ZipFile

from lxml import etree

HEBREW_LANGUAGE = "he-IL"
LATIN_LANGUAGE = "en-US"

_W = {
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "http://purl.oclc.org/ooxml/wordprocessingml/main",
}
_A = {
    "http://schemas.openxmlformats.org/drawingml/2006/main",
    "http://purl.oclc.org/ooxml/drawingml/main",
}
_W_MAIN = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
# CT_RPr and CT_PPr child order: Word ignores or rejects properties out of sequence.
_RPR_ORDER = {
    name: index
    for index, name in enumerate(
        "rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint "
        "noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u "
        "effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath".split()
    )
}
_PPR_ORDER = {
    name: index
    for index, name in enumerate(
        "pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr "
        "suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct "
        "topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind "
        "contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment "
        "textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange".split()
    )
}
_CONTROL = re.compile(r"\x00(?:br|tab)\x00")
_FONT_ATTRIBUTES = ("hAnsi", "hAnsiTheme", "cs", "cstheme")


def hyper_is_hebrew(char: str) -> bool:
    code = ord(char[0])
    return 0x0590 <= code <= 0x05FF or 0xFB1D <= code <= 0xFB4F


def _is_latin(char: str) -> bool:
    return len(char) == 1 and not hyper_is_hebrew(char) and unicodedata.bidirectional(char) == "L"


def _hebrew_language(value: str | None) -> bool:
    return bool(value) and value.lower().split("-")[0] in ("he", "iw")


def _units(text: str, marks: list[bool]) -> list[tuple[str, bool]]:
    """Characters with their written flag; a break token is one unit."""
    units: list[tuple[str, bool]] = []
    position = 0
    for match in _CONTROL.finditer(text):
        units.extend(
            zip(text[position : match.start()], marks[position : match.start()], strict=True)
        )
        units.append((match[0], marks[match.start()]))
        position = match.end()
    units.extend(zip(text[position:], marks[position:], strict=True))
    return units


def _direction(char: str) -> str | None:
    if len(char) != 1:
        return None
    if hyper_is_hebrew(char) or unicodedata.bidirectional(char) in ("R", "AL"):
        return "r"
    return "l" if unicodedata.bidirectional(char) == "L" else None


_OPENING = {"(": ")", "[": "]", "{": "}", "<": ">"}
_SIGNS = "+-\u2212"
_SIGNED_NUMBER = re.compile(r"[+\-\u2212]\d[\d.,:/\-]*%?|\d[\d.,:/\-]*[%\u066a\u2030]")


def _numbers(units: list[list], start: int, end: int) -> None:
    """A signed number (+972-3-555-1234, -5) is one left-to-right unit: in a right-to-left run
    Word moves its sign to the other end. Other digits, with a percent sign, become "D" and join
    the letters before them, as when typed: Word keeps 12.5% in order in a right-to-left run.
    A hyphen after a letter or digit, even in the run before (Word types "ב-15%" as "ב" and
    "-15%", and a range "10-15%" may split the same way), is not a sign."""
    i = start
    while i < end:
        char = units[i][0]
        digit = len(char) == 1 and unicodedata.bidirectional(char) in ("EN", "AN")
        previous = units[i - 1][0] if i > 0 else ""
        signed = (
            char in _SIGNS
            and i + 1 < end
            and len(units[i + 1][0]) == 1
            and units[i + 1][0].isdigit()
            and not (_direction(previous) or previous.isdigit())
        )
        if not (digit or signed):
            i += 1
            continue
        k = i + 1
        while k < end and (
            (len(units[k][0]) == 1 and unicodedata.bidirectional(units[k][0]) in ("EN", "AN"))
            or (
                units[k][0] in ".,:/-"
                and k + 1 < end
                and len(units[k + 1][0]) == 1
                and units[k + 1][0].isdigit()
            )
        ):
            k += 1
        if k < end and units[k][0] in "%\u066a\u2030":
            k += 1
        if signed:
            # Untouched, it keeps its run (and so its direction) but still splits the text.
            value = "lat" if any(unit[5] for unit in units[i:k]) else "keep"
            for unit in units[i:k]:
                unit[1], unit[2] = value, "l"
        else:
            for unit in units[i:k]:
                unit[1] = "D"
        i = k


def hyper_resolve_classes(
    nodes: list[tuple[str, list[bool], bool]], rtl: bool
) -> list[list[tuple[str, str]]]:
    """Give each character of a paragraph a run class: "he", "lat" or "keep".

    `nodes` lists the paragraph's texts in order as (text, written marks, editable). A Hebrew or
    Latin word with written letters is "he" or "lat"; other letters, and every character of a
    text that is not editable, are "keep". Digits join the letters before them, as when typed;
    signed numbers stay left to right. Brackets pair up, and spaces and punctuation
    between text of one direction join it; between directions, and at the paragraph edges, they
    follow the paragraph direction (`rtl`), as the Unicode bidirectional algorithm resolves
    them. Returns (class, text) segments per node.
    """
    # [char, class|None|"D", direction|None, node index, fixed, written]
    units: list[list] = []
    for index, (text, marks, editable) in enumerate(nodes):
        node_units = _units(text, marks)
        if not editable:
            directions = [_direction(char) for char, _ in node_units]
            own = next((d for d in directions if d), None)
            units.extend(
                [char, "keep", d or own, index, True, False]
                for (char, _), d in zip(node_units, directions, strict=True)
            )
            continue
        start = len(units)
        for char, written in node_units:
            direction = _direction(char)
            value = (
                "he"
                if hyper_is_hebrew(char)
                else ("lat" if direction == "l" else ("keep" if direction else None))
            )
            units.append([char, value, direction, index, False, written])
        # A word is "he" or "lat" only when one of its letters was written; untouched words keep
        # their runs, and a word never straddles runs.
        position = start
        while position < len(units):
            value = units[position][1]
            if value not in ("he", "lat"):
                position += 1
                continue
            end = position
            while end < len(units) and units[end][1] == value:
                end += 1
            if not any(units[i][5] for i in range(position, end)):
                for i in range(position, end):
                    units[i][1] = "keep"
            position = end
        _numbers(units, start, len(units))
    edge = "r" if rtl else "l"
    count = len(units)
    i = 0
    while i < count:
        if units[i][1] != "D":
            i += 1
            continue
        end = i
        while end < count and units[end][1] == "D":
            end += 1
        before = next(
            (units[k] for k in range(i - 1, -1, -1) if units[k][1] not in (None, "D")), None
        )
        after = next((units[k] for k in range(end, count) if units[k][1] not in (None, "D")), None)
        source = before or after
        for k in range(i, end):
            units[k][1], units[k][2] = (source[1], source[2]) if source else (None, None)
        i = end
    # Bracket pairs take one direction (rule N0): the paragraph's when it occurs inside, else
    # the other one when the text inside and before the pair both have it.
    stack: list[int] = []
    for i, unit in enumerate(units):
        if unit[1] is not None:
            continue
        if unit[0] in _OPENING:
            stack.append(i)
        elif stack and _OPENING[units[stack[-1]][0]] == unit[0]:
            opening = stack.pop()
            inside = {u[2] for u in units[opening + 1 : i] if u[2]}
            if not inside:
                continue
            if edge in inside:
                direction = edge
            else:
                before = next((u[2] for u in reversed(units[:opening]) if u[2]), edge)
                direction = before if before in inside else edge
            for k in (opening, i):
                units[k][1], units[k][2] = ("he" if direction == "r" else "lat"), direction
    i = 0
    while i < count:
        if units[i][1] is not None:
            i += 1
            continue
        end = i
        while end < count and units[end][1] is None:
            end += 1
        before = units[i - 1] if i > 0 else None
        after = units[end] if end < count else None
        before_direction = before[2] if before else edge
        after_direction = after[2] if after else edge
        if before is None and after is None:
            value, direction = "keep", None
        elif before_direction == after_direction:
            value, direction = (before or after)[1], before_direction
        elif before is not None and before_direction == edge:
            value, direction = before[1], edge
        elif after is not None and after_direction == edge:
            value, direction = after[1], edge
        else:
            value, direction = ("he" if rtl else "lat"), edge
        for k in range(i, end):
            units[k][1], units[k][2] = value, direction
        i = end
    segments: list[list[tuple[str, str]]] = [[] for _ in nodes]
    for char, value, _, index, *_ in units:
        node = segments[index]
        if node and node[-1][0] == value:
            node[-1] = (value, node[-1][1] + char)
        else:
            node.append((value, char))
    return segments


def _letters(text: str) -> tuple[int, int, int]:
    """Hebrew letters, all right-to-left letters (Hebrew, Arabic...), and Latin letters."""
    letters = [char for char in text if unicodedata.category(char).startswith("L")]
    hebrew = sum(1 for char in letters if hyper_is_hebrew(char))
    right_to_left = sum(1 for char in letters if _direction(char) == "r")
    return hebrew, right_to_left, sum(1 for char in letters if _is_latin(char))


def hyper_text_letters(texts) -> tuple[int, int]:
    """Right-to-left and Latin letters in `texts`."""
    right_to_left = latin = 0
    for text in texts:
        _, rtl, lat = _letters(_CONTROL.sub(" ", text))
        right_to_left += rtl
        latin += lat
    return right_to_left, latin


def _part_letters(changed: dict) -> tuple[int, int]:
    """Right-to-left and Latin letters of all run text in the part of the changed nodes, with
    the changed text in place of the old."""
    root = next(iter(changed.values()))[0]
    while root.parent is not None:
        root = root.parent
    return hyper_text_letters(
        changed[id(node)][1] if id(node) in changed else node.text
        for node in _descendants(root)
        if _local(node, _W | _A) == "t"
        and node.parent is not None
        and _local(node.parent, _W | _A) == "r"
    )


def _kept_word_letters(texts) -> int:
    """Letters of the whole words that an edit left as they were (a letter the edit happened to
    keep inside a replaced word does not count)."""
    kept = count = 0
    unchanged = True
    for text, marks, _ in [*texts, (" ", [False], True)]:
        for unit, mark in _units(text, marks):
            if _direction(unit) and unicodedata.category(unit).startswith("L"):
                count += 1
                unchanged = unchanged and not mark
            elif unit.isspace() or not unicodedata.category(unit[:1] or " ").startswith("M"):
                kept += count if unchanged else 0
                count, unchanged = 0, True
    return kept


def _first_direction(text: str) -> str | None:
    """The direction ("r" or "l") of the first character that has one."""
    return next((d for d in map(_direction, text) if d), None)


# ----------------------------------------------------------------------------------------------
# Word style resolution: run properties, run style, paragraph style (and bases), document defaults.


def _on(node) -> bool:
    value = node.get(f"{{{_W_MAIN}}}val")
    return value not in ("0", "false", "off")


def _props_from(element) -> dict:
    props: dict = {}
    if element is None:
        return props
    for child in element:
        if not isinstance(child.tag, str) or not child.tag.startswith(f"{{{_W_MAIN}}}"):
            continue
        name = child.tag.split("}", 1)[1]
        if name in ("b", "bCs", "i", "iCs", "rtl", "cs", "bidi", "noProof"):
            props[name] = _on(child)
        elif name in ("sz", "szCs"):
            value = child.get(f"{{{_W_MAIN}}}val")
            if value and value.isdigit():
                props[name] = int(value)
        elif name == "lang":
            for attr in ("val", "bidi"):
                value = child.get(f"{{{_W_MAIN}}}{attr}")
                if value:
                    props["lang." + attr] = value
        elif name in ("rStyle", "pStyle"):
            props[name] = child.get(f"{{{_W_MAIN}}}val")
        elif name == "framePr":
            props[name] = True
        elif name == "rFonts":
            for attr in _FONT_ATTRIBUTES:
                value = child.get(f"{{{_W_MAIN}}}{attr}")
                if value:
                    props["font." + attr] = value
    return props


class HyperWordStyles:
    """Effective direction, language and complex-script formatting from styles.xml."""

    def __init__(self, styles_xml: bytes | None):
        self.styles: dict[str, tuple[dict, dict, str | None]] = {}
        self.run_default: dict = {}
        self.paragraph_default: dict = {}
        self.default_paragraph_style: str | None = None
        if not styles_xml:
            return
        try:
            root = etree.fromstring(
                styles_xml, parser=etree.XMLParser(resolve_entities=False, no_network=True)
            )
        except etree.XMLSyntaxError:
            return
        w = f"{{{_W_MAIN}}}"
        self.run_default = _props_from(root.find(f"{w}docDefaults/{w}rPrDefault/{w}rPr"))
        self.paragraph_default = _props_from(root.find(f"{w}docDefaults/{w}pPrDefault/{w}pPr"))
        for style in root.findall(f"{w}style"):
            style_id = style.get(f"{w}styleId")
            if not style_id:
                continue
            based = style.find(f"{w}basedOn")
            self.styles[style_id] = (
                _props_from(style.find(f"{w}rPr")),
                _props_from(style.find(f"{w}pPr")),
                None if based is None else based.get(f"{w}val"),
            )
            if style.get(f"{w}type") == "paragraph" and style.get(f"{w}default") in ("1", "true"):
                self.default_paragraph_style = style_id

    @classmethod
    def from_package(cls, archive: ZipFile) -> HyperWordStyles:
        name = "word/styles.xml"
        return cls(archive.read(name) if name in archive.namelist() else None)

    def _chain(self, style_id: str | None, index: int) -> list[dict]:
        layers, seen = [], set()
        while style_id and style_id in self.styles and style_id not in seen:
            seen.add(style_id)
            layers.append(self.styles[style_id][index])
            style_id = self.styles[style_id][2]
        return layers

    def run_layers(self, run_style: str | None, paragraph_style: str | None) -> list[dict]:
        return (
            self._chain(run_style, 0)
            + self._chain(paragraph_style or self.default_paragraph_style, 0)
            + [self.run_default]
        )

    def paragraph_layers(self, paragraph_style: str | None) -> list[dict]:
        return self._chain(paragraph_style or self.default_paragraph_style, 1) + [
            self.paragraph_default
        ]


def _first(layers: list[dict], name: str, default=None):
    return next((layer[name] for layer in layers if name in layer), default)


# ----------------------------------------------------------------------------------------------
# Byte-level XML editing on the expat element tree from hyper_office.


@dataclass
class _Child:
    name: str  # local name in the run/paragraph property namespace, "" for others
    data: bytes


def _local(node, namespaces) -> str:
    ns, _, name = node.tag.rpartition("}")
    return name if ns in namespaces else ""


def _prefix(data: bytes, node) -> bytes:
    name = re.match(rb"<([^\s/>]+)", data[node.start : node.open_end])[1]
    return name.rsplit(b":", 1)[0] + b":" if b":" in name else b""


def _set_attr(tag: bytes, name: bytes, value: bytes | None) -> bytes:
    """Set or remove one attribute in a start tag, leaving every other byte in place."""
    pattern = re.compile(rb"\s" + re.escape(name) + rb"\s*=\s*(\"[^\"]*\"|'[^']*')")
    match = pattern.search(tag)
    if value is None:
        return tag if not match else tag[: match.start()] + tag[match.end() :]
    attr = b" " + name + b'="' + value + b'"'
    if match:
        return tag[: match.start()] + attr + tag[match.end() :]
    end = len(tag) - (2 if tag.endswith(b"/>") else 1)
    while end > 0 and tag[end - 1 : end].isspace():
        end -= 1
    return tag[:end] + attr + tag[end:]


def _get_attr(tag: bytes, name: bytes) -> str | None:
    match = re.search(rb"\s" + re.escape(name) + rb"\s*=\s*(\"([^\"]*)\"|'([^']*)')", tag)
    if not match:
        return None
    return (match[2] if match[2] is not None else match[3]).decode("utf-8", "replace")


class _Properties:
    """An ordered w:rPr or w:pPr child list, edited by local name."""

    def __init__(self, data: bytes, node, prefix: bytes, order: dict[str, int], tag: bytes):
        self.prefix = prefix
        self.order = order
        self.tag = tag
        self.open = None
        self.children: list[_Child] = []
        if node is not None:
            raw = data[node.start : node.open_end]
            self.open = None if raw.rstrip().endswith(b"/>") else raw
            self.children = [
                _Child(_local(child, _W), data[child.start : child.close_end])
                for child in node.children
            ]
        self.original = self.render()

    def get(self, name: str) -> _Child | None:
        return next((child for child in self.children if child.name == name), None)

    def put(self, name: str, element: bytes | None) -> None:
        existing = self.get(name)
        if existing is not None:
            if element is None:
                self.children.remove(existing)
            else:
                existing.data = element
            return
        if element is None:
            return
        rank = self.order[name]
        index = next(
            (
                i
                for i, child in enumerate(self.children)
                if self.order.get(child.name, len(self.order)) > rank
            ),
            len(self.children),
        )
        self.children.insert(index, _Child(name, element))

    def element(self, name: str, on: bool | None = True, value: str | None = None) -> bytes:
        tag = b"<" + self.prefix + name.encode()
        if value is not None:
            tag += b" " + self.prefix + b'val="' + value.encode() + b'"'
        elif on is False:
            tag += b" " + self.prefix + b'val="0"'
        return tag + b"/>"

    def render(self) -> bytes:
        if not self.children:
            return b""
        opening = self.open or b"<" + self.prefix + self.tag + b">"
        name = re.match(rb"<([^\s/>]+)", opening)[1]
        return opening + b"".join(child.data for child in self.children) + b"</" + name + b">"


def _direct(props: _Properties) -> dict:
    """Parse the direct properties the resolver needs from a _Properties list."""
    result: dict = {}
    p = props.prefix
    for child in props.children:
        if child.name in ("b", "bCs", "i", "iCs", "rtl", "cs", "bidi", "noProof"):
            value = _get_attr(child.data, p + b"val")
            result[child.name] = value not in ("0", "false", "off")
        elif child.name in ("sz", "szCs"):
            value = _get_attr(child.data, p + b"val")
            if value and value.isdigit():
                result[child.name] = int(value)
        elif child.name == "lang":
            for attr in ("val", "bidi"):
                value = _get_attr(child.data, p + attr.encode())
                if value:
                    result["lang." + attr] = value
        elif child.name in ("rStyle", "pStyle"):
            result[child.name] = _get_attr(child.data, p + b"val")
        elif child.name == "rFonts":
            for attr in _FONT_ATTRIBUTES:
                value = _get_attr(child.data, p + attr.encode())
                if value:
                    result["font." + attr] = unescape(value)
    return result


def _language_tag(props: _Properties) -> bytes:
    """The run's w:lang as an empty element (it has no content), or a new one."""
    language = props.get("lang")
    if language is None:
        return b"<" + props.prefix + b"lang/>"
    opening = language.data[: language.data.index(b">") + 1]
    return opening if opening.endswith(b"/>") else opening[:-1].rstrip() + b"/>"


def _word_run_properties(
    props: _Properties,
    layers: list[dict],
    target: str,
    proof: bool = True,
    beside: tuple | None = None,
    no_letters: bool = False,
) -> None:
    """Edit a Word run's direct properties so Word displays and proofs it as `target`.
    Hebrew, and Latin when `proof` (its paragraph has Hebrew) or written over Hebrew, is proofed
    even where a template placeholder turned proofing off. `beside`: see _carry_font.
    `no_letters`: the text is digits and signs only (a phone number), which keep their font."""
    full = [_direct(props)] + layers
    complex_script = _first(full, "rtl", False) or _first(full, "cs", False)
    p = props.prefix
    over_hebrew = complex_script or _hebrew_language(_first(full, "lang.val"))
    if (target == "he" or proof or over_hebrew) and _first(full, "noProof", False):
        props.put("noProof", None)
        if _first(layers, "noProof", False):
            props.put("noProof", props.element("noProof", False))
    if target == "he":
        if not complex_script:
            # Right-to-left text takes bCs/iCs/szCs: carry the visible formatting across.
            _carry(props, full, (("b", "bCs"), ("i", "iCs"), ("sz", "szCs")))
            _carry_font(props, full, beside)
        if not _first(full, "rtl", False):
            props.put("rtl", props.element("rtl"))
        if (
            _first(full, "lang.val") != HEBREW_LANGUAGE
            or _first(full, "lang.bidi") != HEBREW_LANGUAGE
        ):
            tag = _language_tag(props)
            for attr in (b"val", b"bidi"):
                tag = _set_attr(tag, p + attr, HEBREW_LANGUAGE.encode())
            props.put("lang", tag)
        return
    # Latin text: left to right, proofed with a Latin language, in the formatting it showed.
    if complex_script:
        _carry(props, full, (("bCs", "b"), ("iCs", "i"), ("szCs", "sz")))
        if no_letters:
            _carry_font_to_latin(props, full)
        for name in ("rtl", "cs"):
            props.put(name, None)
            if _first(layers, name, False):
                props.put(name, props.element(name, False))
    if props.get("lang") is not None and _hebrew_language(_direct(props).get("lang.val")):
        tag = _set_attr(_language_tag(props), p + b"val", None)
        props.put("lang", None if re.fullmatch(rb"<[^\s/>]+\s*/>", tag) else tag)
    if _hebrew_language(_first([_direct(props)] + layers, "lang.val")):
        props.put("lang", _set_attr(_language_tag(props), p + b"val", LATIN_LANGUAGE.encode()))


def _carry(props: _Properties, full: list[dict], pairs) -> None:
    """Show each source property's value through its target: set where it differs, or where the
    source was set directly (so the run keeps its own formatting, not an inherited match)."""
    direct = _direct(props)
    for source, target in pairs:
        size = source.startswith("sz")
        shown = _first(full, source, 20 if size else False)
        if source in direct or _first(full, target, 20 if size else False) != shown:
            props.put(
                target,
                props.element(target, value=str(shown)) if size else props.element(target, shown),
            )


def _font(layers: list[dict], slot: str) -> tuple[str, str] | None:
    """The font a run uses for one rFonts slot (hAnsi or cs) as ("theme", name) or ("name",
    name). A theme font wins over a named one on the same level; a lower level wins over both."""
    theme = "cstheme" if slot == "cs" else slot + "Theme"
    for layer in layers:
        if "font." + theme in layer:
            return "theme", layer["font." + theme]
        if "font." + slot in layer:
            return "name", layer["font." + slot]
    return None


def _carry_font(props: _Properties, full: list[dict], beside: tuple | None = None) -> None:
    """Hebrew in a left-to-right run shows in the run's hAnsi font; once right-to-left, Word uses
    the complex-script font, which many Latin designs leave to a theme slot that is empty or
    Times New Roman. Point the complex-script font at the font the text showed.

    Text joined to a right-to-left word or number (the "XX" of "20XX") takes that one's
    complex-script font instead, held in `beside`, so the whole shows in one font."""
    shown = beside[0] if beside else _font(full, "hAnsi")
    if (shown is None and not beside) or _font(full, "cs") == shown:
        return
    existing = props.get("rFonts")
    if existing is None:
        if shown is None:
            return
        tag = b"<" + props.prefix + b"rFonts/>"
    else:
        tag = existing.data[: existing.data.index(b">") + 1]
        tag = tag if tag.endswith(b"/>") else tag[:-1].rstrip() + b"/>"
    if shown is None:  # The joined text names no complex-script font, so neither does this.
        tag = _set_attr(_set_attr(tag, props.prefix + b"cs", None), props.prefix + b"cstheme", None)
    else:
        kind, name = shown
        value = escape(name, {'"': "&quot;"}).encode("utf-8")
        if kind == "theme":
            tag = _set_attr(tag, props.prefix + b"cstheme", value)
        else:
            tag = _set_attr(
                _set_attr(tag, props.prefix + b"cstheme", None), props.prefix + b"cs", value
            )
    props.put("rFonts", tag)


def _carry_font_to_latin(props: _Properties, full: list[dict]) -> None:
    """Right-to-left text shows in the complex-script font; once left to right (a signed number
    such as +972-3-555-1234), Word uses the ascii and hAnsi fonts. Point those at the font the
    text showed, so the number keeps it."""
    shown = _font(full, "cs")
    if shown is None or (_font(full, "ascii") == shown and _font(full, "hAnsi") == shown):
        return
    existing = props.get("rFonts")
    if existing is None:
        tag = b"<" + props.prefix + b"rFonts/>"
    else:
        tag = existing.data[: existing.data.index(b">") + 1]
        tag = tag if tag.endswith(b"/>") else tag[:-1].rstrip() + b"/>"
    kind, name = shown
    value = escape(name, {'"': "&quot;"}).encode("utf-8")
    for slot in (b"ascii", b"hAnsi"):
        theme = props.prefix + slot + b"Theme"
        if kind == "theme":
            tag = _set_attr(tag, theme, value)
        else:
            tag = _set_attr(_set_attr(tag, theme, None), props.prefix + slot, value)
    props.put("rFonts", tag)


def _in_word(line: str, at: int, other: int) -> bool:
    """Whether line[at] is part of one word or number with its neighbour line[other]."""
    char = line[at]
    if unicodedata.category(char)[0] in "LMN":
        return True
    if char in ".,:/-":  # Only inside a number.
        return 0 < at < len(line) - 1 and line[at - 1].isdigit() and line[at + 1].isdigit()
    return char in "%$\u20ac\u20aa" and line[other].isdigit()


def _joined_fonts(data, paragraph, nodes, texts, prefix, styles) -> dict[int, list]:
    """The complex-script fonts borrowed by text that makes one word or number with text that
    already showed right to left (the "XX" of "20XX"): by position in `nodes`, (start, end,
    font) ranges of that text's new characters."""
    ns = paragraph.tag.rsplit("}", 1)[0]
    separators = {
        ns + "}" + name
        for name in "br cr tab ptab drawing pict object sym footnoteReference endnoteReference".split()
    }
    breaks = sorted(
        node.start
        for node in _descendants(paragraph)
        if node.tag in separators and node.parent is not None and node.parent.tag == ns + "}r"
    )
    # A break inside new text becomes as many spaces, so that offsets stay the same.
    written = [_CONTROL.sub(lambda match: " " * len(match[0]), text) for text, _, _ in texts]
    paragraph_props = _child(paragraph, "pPr", _W)
    paragraph_style = _direct(
        _Properties(data, paragraph_props, prefix, _PPR_ORDER, b"pPr")
    ).get("pStyle")
    donors = {}
    for position, node in enumerate(nodes):
        if not any(_direction(char) == "r" or char.isdigit() for char in node.text):
            continue
        props = _Properties(data, _child(node.parent, "rPr", _W), prefix, _RPR_ORDER, b"rPr")
        direct = _direct(props)
        full = [direct] + styles.run_layers(direct.get("rStyle"), paragraph_style)
        if _first(full, "rtl", False) or _first(full, "cs", False):
            donors[position] = _font(full, "cs")
    if not donors:
        return {}
    line = "".join(written)
    owner = [position for position, text in enumerate(written) for _ in text]
    offsets = list(accumulate((len(text) for text in written), initial=0))

    def same_word(at: int) -> bool:
        """Whether line[at - 1] and line[at] belong to one word or number."""
        if not (_in_word(line, at - 1, at) and _in_word(line, at, at - 1)):
            return False
        left, right = owner[at - 1], owner[at]
        return left == right or bisect_left(breaks, nodes[left].start) == bisect_left(
            breaks, nodes[right].start
        )

    fonts: dict[int, list] = {}
    start = 0
    for end in range(1, len(line) + 1):
        if end < len(line) and same_word(end):
            continue
        members = dict.fromkeys(owner[start:end])
        font = next((donors[position] for position in members if position in donors), None)
        if any(position in donors for position in members):
            for position in members:
                if position in donors:  # The text before comes first.
                    font = donors[position]
                    continue
                low = max(start, offsets[position]) - offsets[position]
                high = min(end, offsets[position + 1]) - offsets[position]
                fonts.setdefault(position, []).append((low, high, font))
        start = end
    return fonts


def _join_font(pieces, ranges) -> list:
    """Give the Hebrew inside each (start, end, font) range of a text's (class, text) pieces the
    class ("joined", font); words apart from it keep their own font."""
    result, at = [], 0
    for value, part in pieces:
        cuts = {0, len(part)}
        cuts.update(c - at for low, high, _ in ranges for c in (low, high) if 0 < c - at < len(part))
        for start, end in pairwise(sorted(cuts)):
            found = next((font for low, high, font in ranges if low <= at + start < high), False)
            joined = value == "he" and found is not False
            result.append((("joined", found) if joined else value, part[start:end]))
        at += len(part)
    return result


def _drawing_run_properties(open_tag: bytes, target: str) -> bytes:
    """Edit a DrawingML a:rPr start tag (lang is an unqualified attribute)."""
    language = _get_attr(open_tag, b"lang")
    if target == "he":
        return (
            open_tag
            if language == HEBREW_LANGUAGE
            else _set_attr(open_tag, b"lang", HEBREW_LANGUAGE.encode())
        )
    if _hebrew_language(language):
        return _set_attr(open_tag, b"lang", LATIN_LANGUAGE.encode())
    return open_tag


# ----------------------------------------------------------------------------------------------


def _ancestor(node, tags):
    node = node.parent
    while node is not None and node.tag not in tags:
        node = node.parent
    return node


def _child(node, local: str, namespaces):
    return next((c for c in node.children if _local(c, namespaces) == local), None)


def _descendants(node):
    stack = list(node.children)
    while stack:
        current = stack.pop()
        yield current
        stack.extend(current.children)


def _drawing_text(
    segment: str, text_name: bytes, line_break: bytes, encoding: str = "utf-8"
) -> bytes:
    lines = [
        escape(line.replace("\x00tab\x00", "\t")).encode(encoding, "xmlcharrefreplace")
        for line in segment.split("\x00br\x00")
    ]
    return line_break.join(
        b"<" + text_name + b">" + line + b"</" + text_name + b">" for line in lines
    )


_P_MAIN = "http://schemas.openxmlformats.org/presentationml/2006/main"
_A_MAIN = "http://schemas.openxmlformats.org/drawingml/2006/main"
_REL = "http://schemas.openxmlformats.org/package/2006/relationships"


class HyperSlideStyles:
    """Inherited paragraph alignment for one slide's shapes: slide layout, then slide master."""

    def __init__(self, archive: ZipFile, part: str):
        self.layouts: list = []
        self.master = None
        try:
            layout = self._related(archive, part, "slideLayout")
            master = self._related(archive, layout, "slideMaster") if layout else None
            self.layouts = [self._parse(archive.read(name)) for name in (layout, master) if name]
            self.master = self.layouts[-1] if master else None
        except (KeyError, etree.XMLSyntaxError):
            self.layouts, self.master = [], None

    @staticmethod
    def _parse(data: bytes):
        return etree.fromstring(
            data, parser=etree.XMLParser(resolve_entities=False, no_network=True)
        )

    @classmethod
    def _related(cls, archive: ZipFile, part: str, kind: str) -> str | None:
        folder, _, name = part.rpartition("/")
        rels = f"{folder}/_rels/{name}.rels"
        if rels not in archive.namelist():
            return None
        for rel in cls._parse(archive.read(rels)).iter(f"{{{_REL}}}Relationship"):
            if not rel.get("Type", "").endswith("/" + kind):
                continue
            target = rel.get("Target", "")
            pieces = (target[1:] if target.startswith("/") else f"{folder}/{target}").split("/")
            resolved: list[str] = []
            for piece in pieces:
                if piece == "..":
                    if resolved:
                        resolved.pop()
                elif piece not in ("", "."):
                    resolved.append(piece)
            return "/".join(resolved)
        return None

    def alignment(self, placeholder: tuple[str, str] | None, level: int) -> str | None:
        """Inherited algn of a placeholder (type, idx), or of another shape, at a list level."""
        return self.level_attribute(placeholder, level, "algn")

    def right_to_left(self, placeholder: tuple[str, str] | None, level: int) -> bool:
        """Inherited rtl of a placeholder (type, idx), or of another shape, at a list level."""
        return self.level_attribute(placeholder, level, "rtl") in ("1", "true")

    def level_attribute(
        self, placeholder: tuple[str, str] | None, level: int, name: str
    ) -> str | None:
        """An a:lvlNpPr attribute inherited from the slide layout, then the slide master."""
        lvl = f"{{{_A_MAIN}}}lvl{level + 1}pPr"
        if placeholder is not None:
            kind, index = placeholder
            for root in self.layouts:
                for shape in root.iter(f"{{{_P_MAIN}}}sp"):
                    ph = shape.find(f"{{{_P_MAIN}}}nvSpPr/{{{_P_MAIN}}}nvPr/{{{_P_MAIN}}}ph")
                    if ph is None or not (
                        (index and ph.get("idx") == index) or (ph.get("type") or "body") == kind
                    ):
                        continue
                    node = shape.find(f"{{{_P_MAIN}}}txBody/{{{_A_MAIN}}}lstStyle/{lvl}")
                    if node is not None and node.get(name):
                        return node.get(name)
                    break
        if self.master is None:
            return None
        style = "otherStyle"
        if placeholder is not None:
            style = "titleStyle" if placeholder[0] in ("title", "ctrTitle") else "bodyStyle"
        node = self.master.find(f"{{{_P_MAIN}}}txStyles/{{{_P_MAIN}}}{style}/{lvl}")
        return None if node is None else node.get(name)


def hyper_direction_styles(archive: ZipFile, part: str, kind: str):
    """The style resolver for one package part, or None."""
    if kind == "docx":
        return HyperWordStyles.from_package(archive)
    return HyperSlideStyles(archive, part) if part.startswith("ppt/slides/slide") else None


def hyper_direction_patches(
    data: bytes,
    changed: dict,
    styles,
    payload,
    *,
    physical_alignment: bool = False,
    rewrite_letters: tuple[int, int] | None = None,
):
    """Return (patches, handled) that write changed text with Hebrew direction and proofing.

    `changed` maps id(node) of each changed w:t/a:t to (node, new_text, marks); marks flag the
    written characters. `payload(data, node, text)` encodes Word text for a w:t. `handled` holds
    the ids of text nodes whose new text these patches already write. With
    `physical_alignment` (a new file, whose left and right mean the page sides), Word paragraph
    alignment mirrors with direction as PowerPoint's does. `rewrite_letters` marks the changes as
    whole-line rewrites (block edits, applied one at a time) and gives the part's right-to-left
    and Latin letters once every rewrite of the part is written.
    """
    styles = styles or HyperWordStyles(None)
    paragraphs: dict[int, tuple] = {}
    for node, text, marks in changed.values():
        ns = node.tag.rsplit("}", 1)[0]
        if node.parent is None or node.parent.tag != ns + "}r":
            continue
        if not any(
            hyper_is_hebrew(c) or (m and _is_latin(c)) for c, m in zip(text, marks, strict=True)
        ) and not any(
            any(marks[match.start() : match.end()]) for match in _SIGNED_NUMBER.finditer(text)
        ):
            # Written digits at a run edge may continue a number in the next run.
            if not text or not (
                (marks[0] and text[0].isdigit()) or (marks[-1] and text[-1].isdigit())
            ):
                continue
        paragraph = _ancestor(node, {ns + "}p"})
        if paragraph is not None:
            paragraphs.setdefault(id(paragraph), (paragraph, ns))
    patches: list[tuple[int, int, bytes]] = []
    handled: set[int] = set()
    letters: list[tuple[int, int]] = [rewrite_letters] if rewrite_letters is not None else []

    def letters_of_part() -> tuple[int, int]:
        """Right-to-left and Latin letters in the whole part, as written."""
        if not letters:
            letters.append(_part_letters(changed))
        return letters[0]

    for paragraph, ns in paragraphs.values():
        word = ns in _W
        prefix = _prefix(data, paragraph)
        if word and not prefix:
            continue  # Unprefixed WordprocessingML cannot carry w:val attributes.
        text_tag = ns + "}t"
        nodes = [
            node
            for node in sorted(_descendants(paragraph), key=lambda n: n.start)
            if node.tag == text_tag
            and node.parent is not None
            and node.parent.tag == ns + "}r"
            and _ancestor(node, {ns + "}p"}) is paragraph
        ]
        texts = []
        for node in nodes:
            if id(node) in changed:
                _, text, marks = changed[id(node)]
                texts.append((text, marks, True))
            else:
                # Untouched spaces, digits and punctuation may join the text around them.
                texts.append(
                    (node.text, [False] * len(node.text), not any(_direction(c) for c in node.text))
                )
        rtl, paragraph_patch = _paragraph_direction(
            data,
            paragraph,
            ns,
            prefix,
            texts,
            styles,
            physical_alignment,
            letters_of_part,
            None if rewrite_letters is not None else "".join(node.text for node in nodes),
        )
        if paragraph_patch:
            patches.append(paragraph_patch)
        segments = dict(
            zip((id(node) for node in nodes), hyper_resolve_classes(texts, rtl), strict=True)
        )
        if word:
            _join_split_numbers(data, nodes, texts, segments, prefix, paragraph, styles)
            joins = _joined_fonts(data, paragraph, nodes, texts, prefix, styles)
            for position, ranges in joins.items():
                key = id(nodes[position])
                segments[key] = _join_font(segments[key], ranges)
        runs: dict[int, object] = {}
        for node in nodes:
            if any(value != "keep" for value, _ in segments[id(node)]):
                runs.setdefault(id(node.parent), node.parent)
        for run in runs.values():
            if any(
                id(inner) in changed or id(inner) in segments
                for child in run.children
                if child.tag != text_tag
                for inner in _descendants(child)
            ):
                continue  # Text boxes inside this run are written by their own runs.
            patch = _run_patch(data, run, ns, prefix, paragraph, segments, styles, payload)
            if patch is not None:
                patches.append(patch)
            if patch is not None and patch[0] == run.start:  # The rebuilt runs carry the new text.
                handled.update(
                    id(child)
                    for child in run.children
                    if child.tag == text_tag and id(child) in changed
                )
    return patches, handled


def _join_split_numbers(data, nodes, texts, segments, prefix, paragraph, styles) -> None:
    """Digits written next to untouched digits in another run take that run's direction: Word
    orders the digits of a left-to-right run and a right-to-left run as two numbers."""
    digits = "0123456789"
    for left, right, (left_text, left_marks, _), (right_text, right_marks, _) in zip(
        nodes, nodes[1:], texts, texts[1:], strict=False
    ):
        if not (left_text[-1:].isdigit() and right_text[:1].isdigit()):
            continue
        if left_marks[-1] == right_marks[0]:
            continue
        at_end = left_marks[-1]
        written, other = (left, right) if at_end else (right, left)
        value = segments[id(other)][0 if at_end else -1][0]
        if value == "keep":
            run = other.parent
            props = _Properties(data, _child(run, "rPr", _W), prefix, _RPR_ORDER, b"rPr")
            paragraph_props = _child(paragraph, "pPr", _W)
            paragraph_style = _direct(
                _Properties(data, paragraph_props, prefix, _PPR_ORDER, b"pPr")
            ).get("pStyle")
            layers = styles.run_layers(_direct(props).get("rStyle"), paragraph_style)
            value = "he" if _first([_direct(props)] + layers, "rtl", False) else "lat"
        pieces = segments[id(written)]
        own, text = pieces[-1] if at_end else pieces[0]
        count = len(text) - len(text.rstrip(digits) if at_end else text.lstrip(digits))
        if own == value or not count:
            continue
        if at_end:
            pieces[-1:] = [(own, text[:-count]), (value, text[-count:])]
        else:
            pieces[:1] = [(value, text[:count]), (own, text[count:])]
        segments[id(written)] = [(v, t) for v, t in pieces if t]


def _run_patch(data, run, ns, prefix, paragraph, segments, styles, payload):
    word = ns in _W
    text_tag = ns + "}t"
    property_node = _child(run, "rPr", _W if word else _A)
    pieces: list[tuple[str, object, str]] = []  # (class, text node or kept bytes, text)
    for child in run.children:
        if child is property_node:
            continue
        if child.tag == text_tag and id(child) in segments:
            pieces.extend((value, child, text) for value, text in segments[id(child)])
        else:
            pieces.append(("keep", data[child.start : child.close_end], ""))
    original = (
        data[property_node.start : property_node.close_end] if property_node is not None else b""
    )
    rendered: dict[str, bytes] = {"keep": original}
    if word:
        paragraph_props = _child(paragraph, "pPr", _W)
        paragraph_style = _direct(
            _Properties(data, paragraph_props, prefix, _PPR_ORDER, b"pPr")
        ).get("pStyle")
        run_style = _direct(_Properties(data, property_node, prefix, _RPR_ORDER, b"rPr")).get(
            "rStyle"
        )
        layers = styles.run_layers(run_style, paragraph_style)
        hebrew = any(
            hyper_is_hebrew(char)
            for parts in segments.values()
            for _, text in parts
            for char in text
        )
    for value in {value for value, _, _ in pieces} - {"keep"}:
        if word:
            props = _Properties(data, property_node, prefix, _RPR_ORDER, b"rPr")
            if isinstance(value, tuple):  # Joined to a Hebrew word: ("joined", its font).
                _word_run_properties(props, layers, "he", hebrew, (value[1],))
            else:
                # A number made left to right keeps the font it showed in; words take the Latin font.
                no_letters = not any(
                    char.isalpha() for piece, _, text in pieces if piece == value for char in text
                )
                _word_run_properties(props, layers, value, hebrew, no_letters=no_letters)
            rendered[value] = props.render() if props.render() != props.original else original
        elif property_node is not None:
            tag = data[property_node.start : property_node.open_end]
            rendered[value] = _drawing_run_properties(tag, value) + original[len(tag) :]
        else:
            new = _drawing_run_properties(b"<" + prefix + b"rPr/>", value)
            rendered[value] = new if b"lang=" in new else b""
    groups: list[tuple[bytes, list]] = []
    for value, item, text in pieces:
        if groups and groups[-1][0] == rendered[value]:
            groups[-1][1].append((item, text))
        else:
            groups.append((rendered[value], [(item, text)]))
    # PowerPoint line breaks are written as new runs, so they must carry the new properties.
    breaks = not word and any(
        "\x00br\x00" in text for _, item, text in pieces if not isinstance(item, bytes)
    )
    if len(groups) == 1 and not (breaks and groups[0][0] != original):
        if groups[0][0] == original:
            return None
        if property_node is not None:
            return (property_node.start, property_node.close_end, groups[0][0])
        return (run.open_end, run.open_end, groups[0][0])
    # One run per direction, each keeping the original run's attributes.
    opening = data[run.start : run.open_end]
    run_prefix = _prefix(data, run)
    closing = b"</" + run_prefix + b"r>"
    encoding = (
        "ascii"
        if re.search(rb"encoding\s*=\s*['\"](?:us-ascii|ascii)['\"]", data[:200], re.I)
        else "utf-8"
    )
    out = []
    for properties, items in groups:
        if not word:
            # A DrawingML run holds exactly one a:t (PowerPoint refuses the file otherwise), so
            # pieces of different classes that render with the same properties share one text.
            merged: list[tuple[object, str]] = []
            for item, text in items:
                if merged and not isinstance(item, bytes) and not isinstance(merged[-1][0], bytes):
                    merged[-1] = (merged[-1][0], merged[-1][1] + text)
                else:
                    merged.append((item, text))
            items = merged
        body = []
        for item, text in items:
            if isinstance(item, bytes):
                body.append(item)
            elif word:
                text_name = _prefix(data, item) + b"t"
                body.append(
                    b"<"
                    + text_name
                    + b' xml:space="preserve">'
                    + payload(data, item, text)
                    + b"</"
                    + text_name
                    + b">"
                )
            else:
                body.append(
                    _drawing_text(
                        text,
                        _prefix(data, item) + b"t",
                        closing + b"<" + run_prefix + b"br/>" + opening + properties,
                        encoding,
                    )
                )
        out.append(opening + properties + b"".join(body) + closing)
    return (run.start, run.close_end, b"".join(out))


def _paragraph_direction(
    data,
    paragraph,
    ns,
    prefix,
    texts,
    styles,
    physical_alignment=False,
    part_letters=None,
    old_text=None,
):
    """Return (right_to_left, patch): a mostly Hebrew paragraph with written Hebrew becomes
    right-to-left, and one with written Latin and more Latin than right-to-left letters (of any
    script) becomes left-to-right.

    A mixed line, whose first letter is in one direction and most letters in the other ("Dear
    <Hebrew name>,", "בברכה, <English name>", "Microsoft <Hebrew sentence>"), changes direction
    only when its text really changed language. An exact edit that left whole words making up at
    least a third of the line's old letters (`old_text`) as they were, such as a replaced name,
    keeps the paragraph's direction. A new, rewritten (no `old_text`) or mostly replaced mixed
    line, such as a translation that kept a brand name, takes the direction of the rest of the
    part, when that has more letters of one direction. A rewritten line with no letters takes
    the direction of the part's letters."""
    written_hebrew = any(
        m and hyper_is_hebrew(c)
        for text, marks, _ in texts
        for c, m in zip(text, marks, strict=True)
    )
    written_latin = any(
        m and _is_latin(c) for text, marks, _ in texts for c, m in zip(text, marks, strict=True)
    )
    joined = _CONTROL.sub(" ", "".join(text for text, _, _ in texts))
    hebrew, right_to_left, latin = _letters(joined)
    target = None
    if hebrew > latin and written_hebrew:
        target = True
    elif latin > right_to_left and written_latin:
        target = False
    first = _first_direction(joined)
    # An exact edit (no `old_text` for a rewrite) that left some letters as they were.
    kept = old_text is not None and any(
        not m and _direction(unit)
        for text, marks, _ in texts
        for unit, m in _units(text, marks)
    )
    if (
        target is None
        and old_text is None
        and part_letters is not None
        and not (hebrew or right_to_left or latin)
        and any(any(marks) for _, marks, _ in texts)
    ):
        # A rewritten line without letters (a phone number, a date) follows the part, so a
        # translated letter's phone line sits on the same side as the text around it.
        part_rtl, part_latin = part_letters()
        if part_rtl != part_latin:
            target = part_rtl > part_latin
    if target is not None and first is not None and (first == "r") != target:
        old_letters = sum(_letters(_CONTROL.sub(" ", old_text or ""))[1:])
        # A line that had no letters ("...", "2025") had no words to keep: it follows the part.
        if old_letters and 3 * _kept_word_letters(texts) >= old_letters:
            target = None
        elif part_letters is not None:
            part_rtl, part_latin = part_letters()
            rest_rtl, rest_latin = part_rtl - right_to_left, part_latin - latin
            if rest_rtl != rest_latin:
                target = rest_rtl > rest_latin
    if ns in _W:
        props_node = _child(paragraph, "pPr", _W)
        props = _Properties(data, props_node, prefix, _PPR_ORDER, b"pPr")
        direct = _direct(props)
        layers = styles.paragraph_layers(direct.get("pStyle"))
        current = bool(_first([direct] + layers, "bidi", False))
        # A framed paragraph (framePr) is positioned by direction: keep its frame where it is.
        framed = props.get("framePr") is not None or _first(layers, "framePr", False)
        # A direction set on the paragraph itself (a code block is left to right whatever its
        # comments say) is kept in a new file, and left-to-right also when an exact edit kept
        # some of the paragraph's text.
        chosen = props.get("bidi") is not None and (physical_alignment or (not current and kept))
        if target is None or target == current or framed or chosen:
            return current, None
        props.put("bidi", None)
        if bool(_first(layers, "bidi", False)) != target:
            props.put("bidi", props.element("bidi", target))
        alignment = props.get("jc")
        if physical_alignment and alignment is not None:
            mirrored = {"left": b"right", "right": b"left"}.get(
                _get_attr(alignment.data, prefix + b"val") or ""
            )
            if mirrored:
                props.put("jc", _set_attr(alignment.data, prefix + b"val", mirrored))
        if props_node is not None:
            return target, (props_node.start, props_node.close_end, props.render())
        return target, (paragraph.open_end, paragraph.open_end, props.render())
    props_node = _child(paragraph, "pPr", _A)
    tag = data[props_node.start : props_node.open_end] if props_node is not None else None
    level = _get_attr(tag, b"lvl") if tag is not None else None
    level = int(level) if level and level.isdigit() else 0
    own = _get_attr(tag, b"rtl") if tag is not None else None
    current = own in ("1", "true")
    # A deck or text box whose styles are right-to-left already shows Hebrew right-to-left:
    # leave it, so its inherited alignment is not mirrored. Only Hebrew reads the inherited
    # direction; other paragraphs keep the paragraph's own rtl as before.
    if (
        target
        and own is None
        and _inherited_paragraph_attribute(paragraph, styles, level, "rtl") in ("1", "true")
    ):
        return True, None
    if target is None or target == current:
        return current, None
    new = _set_attr(tag or b"<" + prefix + b"pPr/>", b"rtl", b"1" if target else b"0")
    # PowerPoint alignment is physical: mirror left and right, as Word does by itself.
    alignment = _get_attr(new, b"algn")
    if alignment is None:
        alignment = _inherited_paragraph_attribute(paragraph, styles, level, "algn")
    mirrored = {"l": b"r", "r": b"l"}.get(alignment or "l")
    if mirrored:
        new = _set_attr(new, b"algn", mirrored)
    if tag is None:
        return target, (paragraph.open_end, paragraph.open_end, new)
    return target, (props_node.start, props_node.open_end, new)


def _inherited_paragraph_attribute(paragraph, styles, level: int, name: str) -> str | None:
    """A DrawingML paragraph's inherited algn or rtl: the text body's own list style, then the
    slide layout and master."""
    local = _child(paragraph.parent, "lstStyle", _A) if paragraph.parent else None
    local = local and _child(local, f"lvl{level + 1}pPr", _A)
    value = local.attrs.get(name) if local is not None else None
    if value is None and isinstance(styles, HyperSlideStyles):
        value = styles.level_attribute(_placeholder(paragraph), level, name)
    return value


def _placeholder(paragraph) -> tuple[str, str] | None:
    """The (type, idx) of the slide placeholder holding a DrawingML paragraph."""
    node = paragraph.parent
    while node is not None and node.tag != _P_MAIN + "}sp":
        node = node.parent
    if node is None:
        return None
    for child in _descendants(node):
        if child.tag == _P_MAIN + "}ph":
            return (child.attrs.get("type") or "body", child.attrs.get("idx") or "")
    return None
