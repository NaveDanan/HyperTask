"""Validate substantive reference-based rewrites without prescribing the model's new prose."""

from __future__ import annotations

from difflib import SequenceMatcher
from pathlib import Path
from zipfile import ZipFile

from lxml import etree

from artifact_runtime.common.hyper_office_direction import (
    HyperSlideStyles,
    HyperWordStyles,
    _first,
    _props_from,
    hyper_direction_styles,
)

_TEXT = {
    "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t",
    "{http://schemas.openxmlformats.org/drawingml/2006/main}t",
}
_PARAGRAPH = {tag[:-1] + "p" for tag in _TEXT}
_SPACE = "{http://www.w3.org/XML/1998/namespace}space"


def _parse(data: bytes):
    return etree.fromstring(data, parser=etree.XMLParser(resolve_entities=False, no_network=True))


def _paragraphs(root):
    paragraphs = []
    for node in root.iter():
        if node.tag not in _PARAGRAPH:
            continue
        text = []
        for child in node.iter():
            if child.tag not in _TEXT:
                continue
            nearest = next(
                (parent for parent in child.iterancestors() if parent.tag in _PARAGRAPH), None
            )
            if nearest is node:
                text.append(child.text or "")
        paragraphs.append("".join(text))
    return paragraphs


_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
# Written Hebrew is marked right-to-left with Hebrew proofing (hyper_office_direction): runs split
# by direction, and these run and paragraph properties change. They are not design changes.
# The bold, italic and size a run shows, through its styles, are still compared: right-to-left
# (rtl or cs) text shows bCs, iCs and szCs, other text b, i and sz. The complex-script font
# (rFonts cs and cstheme) is pointed at the font Hebrew showed before it became right-to-left.
_DIRECTION_ELEMENTS = {_W + name for name in ("rtl", "cs", "lang", "noProof", "bidi")}
_DIRECTION_FONT_ATTRIBUTES = (_W + "cs", _W + "cstheme")
_SHOWN = ("b", "bCs", "i", "iCs", "sz", "szCs")
_MIRROR = {"l": "r", "r": "l"}
_P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"


_DRAWING = (
    "http://schemas.openxmlformats.org/drawingml/2006/main",
    "http://purl.oclc.org/ooxml/drawingml/main",
)


def hyper_drawing_markup_errors(name: str, data: bytes) -> list[str]:
    """Slide markup PowerPoint refuses to open (it reports the file as damaged): a part that is
    not well-formed XML, for example with a control character, or a text run (a:r) that is not
    an optional a:rPr followed by exactly one a:t. Returns one message per problem; parts
    outside ppt/ are not checked."""
    if not (name.startswith("ppt/") and name.endswith(".xml")):
        return []
    try:
        root = _parse(data)
    except etree.XMLSyntaxError as exc:
        return [f"{name} is not well-formed XML: {exc}"]
    errors = []
    for ns in _DRAWING:
        for run in root.iter(f"{{{ns}}}r"):
            children = [
                child.tag.rsplit("}", 1)[-1] for child in run if isinstance(child.tag, str)
            ]
            if children not in (["t"], ["rPr", "t"]):
                text = "".join(run.itertext())[:60]
                errors.append(
                    f"{name}: a text run must hold one a:rPr and one a:t, not "
                    f"{', '.join(children) or 'nothing'} ({text!r})"
                )
    return errors


def _c14n(node):
    return None if node is None else etree.tostring(node, method="c14n")


def _shown_formatting(root, styles: HyperWordStyles) -> None:
    """Replace each run's b/bCs, i/iCs and sz/szCs with the bold, italic and size it shows."""
    for run in root.iter(_W + "r"):
        properties = run.find(_W + "rPr")
        paragraph = next(run.iterancestors(_W + "p"), None)
        style = None if paragraph is None else paragraph.find(f"{_W}pPr/{_W}pStyle")
        direct = _props_from(properties)
        full = [direct] + styles.run_layers(
            direct.get("rStyle"), None if style is None else style.get(_W + "val")
        )
        complex_script = _first(full, "rtl", False) or _first(full, "cs", False)
        suffix = "Cs" if complex_script else ""
        shown = [(name, None) for name in ("b", "i") if _first(full, name + suffix, False)] + [
            ("sz", {_W + "val": str(_first(full, "sz" + suffix, 20))})
        ]
        if properties is None:
            properties = etree.Element(_W + "rPr")
            run.insert(0, properties)
        for child in list(properties):
            if child.tag in {_W + name for name in _SHOWN}:
                properties.remove(child)
        for name, attributes in shown:
            etree.SubElement(properties, _W + name, attributes or {})


def _inherited(paragraph, styles, name: str) -> str | None:
    """A DrawingML paragraph's inherited algn or rtl: its text body's list style, then the
    slide layout and master."""
    properties = paragraph.find(_A + "pPr")
    level = properties.get("lvl") if properties is not None else None
    level = int(level) if level and level.isdigit() else 0
    body = paragraph.getparent()
    local = None if body is None else body.find(f"{_A}lstStyle/{_A}lvl{level + 1}pPr")
    if local is not None and local.get(name):
        return local.get(name)
    if not isinstance(styles, HyperSlideStyles):
        return None
    shape = next(paragraph.iterancestors(_P + "sp"), None)
    ph = None if shape is None else shape.find(f"{_P}nvSpPr/{_P}nvPr/{_P}ph")
    placeholder = None if ph is None else (ph.get("type") or "body", ph.get("idx") or "")
    return styles.level_attribute(placeholder, level, name)


def _drop_direction_markup(root, styles=None):
    _shown_formatting(
        root, styles if isinstance(styles, HyperWordStyles) else HyperWordStyles(None)
    )
    for node in list(root.iter(*_DIRECTION_ELEMENTS)):
        parent = node.getparent()
        if parent is not None and parent.tag in (_W + "rPr", _W + "pPr"):
            parent.remove(node)
    for node in list(root.iter(_W + "rFonts")):
        parent = node.getparent()
        if parent is not None and parent.tag == _W + "rPr":
            for name in _DIRECTION_FONT_ATTRIBUTES:
                node.attrib.pop(name, None)
            if not node.attrib:
                parent.remove(node)
    for node in root.iter(_A + "rPr"):
        node.attrib.pop("lang", None)
    # PowerPoint alignment is physical and mirrors with direction: compare the alignment each
    # paragraph shows (direct or inherited) as start/end, in the direction it shows (direct or
    # inherited).
    for paragraph in root.iter(_A + "p"):
        node = paragraph.find(_A + "pPr")
        alignment = None if node is None else node.attrib.pop("algn", None)
        alignment = alignment or _inherited(paragraph, styles, "algn") or "l"
        rtl = None if node is None else node.attrib.pop("rtl", None)
        if rtl is None:
            rtl = _inherited(paragraph, styles, "rtl")
        if rtl in ("1", "true"):
            alignment = _MIRROR.get(alignment, alignment)
        if alignment != "l":
            if node is None:
                node = etree.Element(_A + "pPr")
                paragraph.insert(0, node)
            node.set("algn", alignment)
    for node in list(root.iter(_W + "rPr", _W + "pPr", _A + "rPr", _A + "pPr")):
        if len(node) == 0 and not node.attrib and node.getparent() is not None:
            node.getparent().remove(node)
    # Rejoin runs that differ only by direction, then adjacent text elements inside one run.
    for run_tag, property_tag, text_tag in (
        (_W + "r", _W + "rPr", _W + "t"),
        (_A + "r", _A + "rPr", _A + "t"),
    ):
        for run in list(root.iter(run_tag)):
            previous = run.getprevious()
            if (
                previous is None
                or previous.tag != run_tag
                or dict(previous.attrib) != dict(run.attrib)
            ):
                continue
            mine = run.find(property_tag)
            theirs = previous.find(property_tag)
            if _c14n(mine) != _c14n(theirs):
                continue
            for child in list(run):
                if child.tag != property_tag:
                    previous.append(child)
            run.getparent().remove(run)
        for text in list(root.iter(text_tag)):
            previous = text.getprevious()
            if previous is not None and previous.tag == text_tag and text.getparent() is not None:
                text.getparent().remove(text)


def _structure(root, styles=None):
    """Comparable structure of a part; `styles` is hyper_part_styles() for that part."""
    _drop_direction_markup(root, styles)
    for node in root.iter():
        if node.tag in _TEXT:
            node.text = "__EDITABLE_TEXT__"
            node.attrib.pop(_SPACE, None)
    return etree.tostring(root, method="c14n")


def hyper_part_styles(archive: ZipFile, part: str):
    """The style resolver _structure needs for one package part."""
    return hyper_direction_styles(archive, part, "docx" if part.startswith("word/") else "pptx")


def hyper_validate_office_rewrite(
    original: Path,
    generated: Path,
    *,
    allowed_parts: list[str],
    required_text: list[str],
    minimum_changed_paragraphs: int,
    minimum_changed_letters: int,
    target_paragraphs: dict[str, list[str]] | None = None,
) -> dict:
    """Require substantial new letter content and preserve every nontext package property."""
    changes, violations, changed_parts = [], [], []
    generated_text = []
    targets_changed = []
    with ZipFile(original) as before, ZipFile(generated) as after:
        names_match = before.namelist() == after.namelist()
        if not names_match:
            violations.append("Package part names or ordering changed.")
        for name in before.namelist():
            if name not in after.namelist():
                continue
            old_data, new_data = before.read(name), after.read(name)
            markup = hyper_drawing_markup_errors(name, new_data) if old_data != new_data else []
            if markup:
                violations.extend(markup)
                changed_parts.append(name)
                continue
            if name.endswith(".xml") and name.startswith(("word/", "ppt/")):
                root = _parse(new_data)
                generated_text.extend(node.text or "" for node in root.iter() if node.tag in _TEXT)
            if old_data == new_data:
                continue
            changed_parts.append(name)
            if name not in allowed_parts:
                violations.append(f"Unselected part changed: {name}")
                continue
            a, b = _parse(old_data), _parse(new_data)
            old_paragraphs, new_paragraphs = _paragraphs(a), _paragraphs(b)
            styles = hyper_part_styles(before, name)
            if _structure(a, styles) != _structure(b, styles):
                violations.append(f"Formatting or nontext structure changed: {name}")
            if len(old_paragraphs) != len(new_paragraphs):
                violations.append(f"Paragraph count changed: {name}")
            for index, (old, new) in enumerate(zip(old_paragraphs, new_paragraphs, strict=False)):
                if old == new:
                    continue
                edits = SequenceMatcher(None, old, new, autojunk=False).get_opcodes()
                letters = sum(
                    sum(c.isalpha() for c in old[i:j] + new[x:y])
                    for tag, i, j, x, y in edits
                    if tag != "equal"
                )
                changes.append(
                    {
                        "part": name,
                        "paragraph": index,
                        "original": old,
                        "generated": new,
                        "changed_letters": letters,
                    }
                )
            for text in (target_paragraphs or {}).get(name, []):
                positions = [
                    index for index, value in enumerate(old_paragraphs)
                    if value == text or value.strip() == text.strip()
                ]
                if not positions:
                    positions = [index for index, value in enumerate(old_paragraphs) if text in value]
                targets_changed.append(
                    {
                        "part": name,
                        "source_text": text,
                        "ok": bool(positions)
                        and all(
                            index < len(new_paragraphs)
                            and new_paragraphs[index] != old_paragraphs[index]
                            for index in positions
                        ),
                    }
                )
        # Unchanged parts containing selected text are still failures of the requested rewrite.
        for name, texts in (target_paragraphs or {}).items():
            if name in changed_parts:
                continue
            targets_changed.extend(
                {"part": name, "source_text": text, "ok": False} for text in texts
            )
    changed_letters = sum(change["changed_letters"] for change in changes)
    substantive_paragraphs = sum(change["changed_letters"] >= 4 for change in changes)
    fulltext = "\n".join(generated_text)
    missing = [
        text
        for text in required_text
        if text not in fulltext and text not in "".join(generated_text)
    ]
    all_targets = all(target["ok"] for target in targets_changed)
    return {
        "ok": not violations
        and not missing
        and all_targets
        and substantive_paragraphs >= minimum_changed_paragraphs
        and changed_letters >= minimum_changed_letters,
        "original": str(original),
        "generated": str(generated),
        "package_parts_match": names_match,
        "nontext_structure_preserved": not violations,
        "changed_parts": changed_parts,
        "violations": violations,
        "changed_paragraphs": substantive_paragraphs,
        "minimum_changed_paragraphs": minimum_changed_paragraphs,
        "changed_letters": changed_letters,
        "minimum_changed_letters": minimum_changed_letters,
        "required_text_missing": missing,
        "all_targets_rewritten": all_targets,
        "targets": targets_changed,
        "changes": changes,
    }
