"""Mark written Hebrew text right-to-left with Hebrew proofing, the way Word and PowerPoint do.

Word proofs a run with its complex-script language (w:lang/@w:bidi) only when the run is
right-to-left (w:rtl) or complex script (w:cs); otherwise Hebrew letters are proofed with the
Latin language (w:lang/@w:val), for example en-US. A right-to-left run also takes its bold,
italic and size from bCs, iCs and szCs. So Hebrew written into an English run gets its own
run with w:rtl, w:lang val/bidi he-IL and matching complex-script formatting, Latin written
over Hebrew is proofed with a Latin language again, and a mostly Hebrew paragraph becomes
right-to-left (w:bidi). Word reads jc left/right as start/end in a right-to-left paragraph,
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
from dataclasses import dataclass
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


def hyper_resolve_classes(
    nodes: list[tuple[str, list[bool], bool]], rtl: bool
) -> list[list[tuple[str, str]]]:
    """Give each character of a paragraph a run class: "he", "lat" or "keep".

    `nodes` lists the paragraph's texts in order as (text, written marks, editable). Hebrew in
    an editable text is "he"; a Latin word with written letters is "lat"; other letters, and
    every character of a text that is not editable, are "keep". Digits join the letters before
    them, as when typed. Spaces and punctuation between text of one direction join it; between
    directions, and at the paragraph edges, they follow the paragraph direction (`rtl`), as the
    Unicode bidirectional algorithm resolves them. Returns (class, text) segments per node.
    """
    units: list[list] = []  # [char, class|None|"D", direction|None, node index, fixed]
    for index, (text, marks, editable) in enumerate(nodes):
        node_units = _units(text, marks)
        if not editable:
            directions = [_direction(char) for char, _ in node_units]
            own = next((d for d in directions if d), None)
            units.extend(
                [char, "keep", d or own, index, True]
                for (char, _), d in zip(node_units, directions, strict=True)
            )
            continue
        for char, _ in node_units:
            direction = _direction(char)
            value = (
                "he"
                if hyper_is_hebrew(char)
                else ("lat" if direction == "l" else ("keep" if direction else None))
            )
            units.append([char, value, direction, index, False])
        # A Latin word is "lat" when any of its letters was written, so a word never straddles runs.
        start = len(units) - len(node_units)
        position = start
        while position < len(units):
            if units[position][1] != "lat":
                position += 1
                continue
            end = position
            while end < len(units) and units[end][1] == "lat":
                end += 1
            if not any(node_units[i - start][1] for i in range(position, end)):
                for i in range(position, end):
                    units[i][1] = "keep"
            position = end
    edge = "r" if rtl else "l"
    count = len(units)
    for unit in units:
        if (
            unit[1] is None
            and len(unit[0]) == 1
            and unicodedata.bidirectional(unit[0]) in ("EN", "AN")
        ):
            unit[1] = "D"
    for i in range(1, count - 1):  # 14:00, 3.5, 555-1234
        if (
            units[i][1] is None
            and units[i][0] in ".,:/-"
            and units[i - 1][1] == "D"
            and units[i + 1][1] == "D"
        ):
            units[i][1] = "D"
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
    for char, value, _, index, _ in units:
        node = segments[index]
        if node and node[-1][0] == value:
            node[-1] = (value, node[-1][1] + char)
        else:
            node.append((value, char))
    return segments


def _letters(text: str) -> tuple[int, int]:
    hebrew = sum(
        1 for char in text if hyper_is_hebrew(char) and unicodedata.category(char).startswith("L")
    )
    latin = sum(
        1 for char in text if _is_latin(char) and unicodedata.category(char).startswith("L")
    )
    return hebrew, latin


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
        if name in ("b", "bCs", "i", "iCs", "rtl", "cs", "bidi"):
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
        return (
            opening
            + b"".join(child.data for child in self.children)
            + b"</"
            + self.prefix
            + self.tag
            + b">"
        )


def _direct(props: _Properties) -> dict:
    """Parse the direct properties the resolver needs from a _Properties list."""
    result: dict = {}
    p = props.prefix
    for child in props.children:
        if child.name in ("b", "bCs", "i", "iCs", "rtl", "cs", "bidi"):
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
    return result


def _word_run_properties(props: _Properties, layers: list[dict], target: str) -> None:
    """Edit a Word run's direct properties so Word displays and proofs it as `target`."""
    full = [_direct(props)] + layers
    complex_script = _first(full, "rtl", False) or _first(full, "cs", False)
    p = props.prefix
    if target == "he":
        if not complex_script:
            # Right-to-left text takes bCs/iCs/szCs: carry the visible formatting across.
            for plain, complex_name in (("b", "bCs"), ("i", "iCs")):
                shown = bool(_first(full, plain, False))
                if bool(_first(full, complex_name, False)) != shown:
                    props.put(complex_name, props.element(complex_name, shown))
            size = _first(full, "sz", 20)
            if _first(full, "szCs", 20) != size:
                props.put("szCs", props.element("szCs", value=str(size)))
        if not _first(full, "rtl", False):
            props.put("rtl", props.element("rtl"))
        if (
            _first(full, "lang.val") != HEBREW_LANGUAGE
            or _first(full, "lang.bidi") != HEBREW_LANGUAGE
        ):
            language = props.get("lang")
            tag = language.data if language else b"<" + p + b"lang/>"
            for attr in (b"val", b"bidi"):
                tag = _set_attr(tag, p + attr, HEBREW_LANGUAGE.encode())
            props.put("lang", tag)
        return
    # Latin text: left to right, proofed with a Latin language, in the formatting it showed.
    if complex_script:
        for plain, complex_name in (("b", "bCs"), ("i", "iCs")):
            shown = bool(_first(full, complex_name, False))
            if bool(_first(full, plain, False)) != shown:
                props.put(plain, props.element(plain, shown))
        size = _first(full, "szCs", 20)
        if _first(full, "sz", 20) != size:
            props.put("sz", props.element("sz", value=str(size)))
        for name in ("rtl", "cs"):
            props.put(name, None)
            if _first(layers, name, False):
                props.put(name, props.element(name, False))
    language = props.get("lang")
    if language is not None and _hebrew_language(_get_attr(language.data, p + b"val")):
        tag = _set_attr(language.data, p + b"val", None)
        props.put("lang", None if re.fullmatch(rb"<[^\s/>]+\s*/>", tag) else tag)
    if _hebrew_language(_first([_direct(props)] + layers, "lang.val")):
        language = props.get("lang")
        tag = language.data if language else b"<" + p + b"lang/>"
        props.put("lang", _set_attr(tag, p + b"val", LATIN_LANGUAGE.encode()))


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


def _drawing_text(segment: str, text_name: bytes, line_break: bytes) -> bytes:
    lines = [
        escape(line.replace("\x00tab\x00", "\t")).encode("utf-8", "xmlcharrefreplace")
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
                    if node is not None and node.get("algn"):
                        return node.get("algn")
                    break
        if self.master is None:
            return None
        style = "otherStyle"
        if placeholder is not None:
            style = "titleStyle" if placeholder[0] in ("title", "ctrTitle") else "bodyStyle"
        node = self.master.find(f"{{{_P_MAIN}}}txStyles/{{{_P_MAIN}}}{style}/{lvl}")
        return None if node is None else node.get("algn")


def hyper_direction_styles(archive: ZipFile, part: str, kind: str):
    """The style resolver for one package part, or None."""
    if kind == "docx":
        return HyperWordStyles.from_package(archive)
    return HyperSlideStyles(archive, part) if part.startswith("ppt/slides/slide") else None


def hyper_direction_patches(data: bytes, changed: dict, styles, payload):
    """Return (patches, handled) that write changed text with Hebrew direction and proofing.

    `changed` maps id(node) of each changed w:t/a:t to (node, new_text, marks); marks flag the
    written characters. `payload(data, node, text)` encodes Word text for a w:t. `handled` holds
    the ids of text nodes whose new text these patches already write.
    """
    styles = styles or HyperWordStyles(None)
    paragraphs: dict[int, tuple] = {}
    for node, text, marks in changed.values():
        ns = node.tag.rsplit("}", 1)[0]
        if node.parent is None or node.parent.tag != ns + "}r":
            continue
        if not any(
            hyper_is_hebrew(c) or (m and _is_latin(c)) for c, m in zip(text, marks, strict=True)
        ):
            continue
        paragraph = _ancestor(node, {ns + "}p"})
        if paragraph is not None:
            paragraphs.setdefault(id(paragraph), (paragraph, ns))
    patches: list[tuple[int, int, bytes]] = []
    handled: set[int] = set()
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
        rtl, paragraph_patch = _paragraph_direction(data, paragraph, ns, prefix, texts, styles)
        if paragraph_patch:
            patches.append(paragraph_patch)
        segments = dict(
            zip((id(node) for node in nodes), hyper_resolve_classes(texts, rtl), strict=True)
        )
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
    for value in {value for value, _, _ in pieces} - {"keep"}:
        if word:
            props = _Properties(data, property_node, prefix, _RPR_ORDER, b"rPr")
            _word_run_properties(props, layers, value)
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
    if len(groups) == 1:
        if groups[0][0] == original:
            return None
        if property_node is not None:
            return (property_node.start, property_node.close_end, groups[0][0])
        return (run.open_end, run.open_end, groups[0][0])
    # One run per direction, each keeping the original run's attributes.
    opening = data[run.start : run.open_end]
    closing = b"</" + prefix + b"r>"
    text_name = prefix + b"t"
    out = []
    for properties, items in groups:
        body = []
        for item, text in items:
            if isinstance(item, bytes):
                body.append(item)
            elif word:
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
                        text, text_name, closing + b"<" + prefix + b"br/>" + opening + properties
                    )
                )
        out.append(opening + properties + b"".join(body) + closing)
    return (run.start, run.close_end, b"".join(out))


def _paragraph_direction(data, paragraph, ns, prefix, texts, styles):
    """Return (right_to_left, patch): a mostly Hebrew paragraph with written Hebrew becomes
    right-to-left, and a mostly Latin one with written Latin becomes left-to-right."""
    written_hebrew = any(
        editable and any(hyper_is_hebrew(c) for c in text) for text, _, editable in texts
    )
    written_latin = any(
        m and _is_latin(c) for text, marks, _ in texts for c, m in zip(text, marks, strict=True)
    )
    hebrew, latin = _letters(_CONTROL.sub(" ", "".join(text for text, _, _ in texts)))
    target = None
    if hebrew > latin and written_hebrew:
        target = True
    elif latin > hebrew and written_latin:
        target = False
    if ns in _W:
        props_node = _child(paragraph, "pPr", _W)
        props = _Properties(data, props_node, prefix, _PPR_ORDER, b"pPr")
        direct = _direct(props)
        layers = styles.paragraph_layers(direct.get("pStyle"))
        current = bool(_first([direct] + layers, "bidi", False))
        # A framed paragraph (framePr) is positioned by direction: keep its frame where it is.
        framed = props.get("framePr") is not None or _first(layers, "framePr", False)
        if target is None or target == current or framed:
            return current, None
        props.put("bidi", None)
        if bool(_first(layers, "bidi", False)) != target:
            props.put("bidi", props.element("bidi", target))
        if props_node is not None:
            return target, (props_node.start, props_node.close_end, props.render())
        return target, (paragraph.open_end, paragraph.open_end, props.render())
    props_node = _child(paragraph, "pPr", _A)
    tag = data[props_node.start : props_node.open_end] if props_node is not None else None
    current = tag is not None and _get_attr(tag, b"rtl") in ("1", "true")
    if target is None or target == current:
        return current, None
    new = _set_attr(tag or b"<" + prefix + b"pPr/>", b"rtl", b"1" if target else b"0")
    # PowerPoint alignment is physical: mirror left and right, as Word does by itself.
    alignment = _get_attr(new, b"algn")
    if alignment is None and isinstance(styles, HyperSlideStyles):
        level = _get_attr(new, b"lvl")
        alignment = styles.alignment(
            _placeholder(paragraph), int(level) if level and level.isdigit() else 0
        )
    mirrored = {"l": b"r", "r": b"l"}.get(alignment or "l")
    if mirrored:
        new = _set_attr(new, b"algn", mirrored)
    if tag is None:
        return target, (paragraph.open_end, paragraph.open_end, new)
    return target, (props_node.start, props_node.open_end, new)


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
