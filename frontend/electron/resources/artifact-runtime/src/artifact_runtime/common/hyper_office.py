"""Edit Office text without round-tripping unrelated package parts through Office libraries.

Expat supplies namespace-aware text and byte positions. Only matched text payloads (and
xml:space when needed) are patched; all other XML bytes and package members survive.
"""

from __future__ import annotations

import os
import re
import shutil
import tempfile
from bisect import bisect_right
from collections import Counter
from dataclasses import dataclass, field
from difflib import SequenceMatcher, get_close_matches
from itertools import accumulate
from pathlib import Path
from xml.parsers import expat
from xml.sax.saxutils import escape
from zipfile import ZipFile

from artifact_runtime.common.files import ensure_parent, require_file
from artifact_runtime.common.hyper_office_direction import (
    HyperWordStyles,
    hyper_direction_patches,
    hyper_direction_styles,
)
from artifact_runtime.common.hyper_office_validation import hyper_drawing_markup_errors
from artifact_runtime.errors import ArtifactError

_WORD = {
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "http://purl.oclc.org/ooxml/wordprocessingml/main",
}
_DRAWING = {
    "http://schemas.openxmlformats.org/drawingml/2006/main",
    "http://purl.oclc.org/ooxml/drawingml/main",
}
_TEXT = {ns + "}t" for ns in _WORD | _DRAWING}
_PARAGRAPHS = {ns + "}p" for ns in _WORD | _DRAWING}
_BOUNDARIES = {
    ns + "}" + tag
    for ns in _WORD
    for tag in (
        "tab",
        "br",
        "cr",
        "fldChar",
        "instrText",
        "delText",
        "drawing",
        "pict",
        "object",
        "footnoteReference",
        "endnoteReference",
        "separator",
    )
} | {ns + "}" + tag for ns in _DRAWING for tag in ("br", "fld")}


@dataclass
class _HyperXmlElement:
    tag: str
    start: int
    open_end: int
    parent: _HyperXmlElement | None
    attrs: dict[str, str]
    end: int = 0
    close_end: int = 0
    text: str = ""
    children: list[_HyperXmlElement] = field(default_factory=list, repr=False)


def _tag_end(data: bytes, start: int) -> int:
    quote = 0
    for pos in range(start, len(data)):
        char = data[pos]
        if quote:
            if char == quote:
                quote = 0
        elif char in (34, 39):
            quote = char
        elif char == 62:
            return pos + 1
    raise ArtifactError("Unterminated Office XML tag.", code="invalid_office_xml")


def _xml_text_groups(data: bytes) -> list[list[_HyperXmlElement]]:
    parser = expat.ParserCreate(namespace_separator="}")
    stack: list[_HyperXmlElement] = []
    paragraphs: list[list[_HyperXmlElement]] = []
    groups: list[list[_HyperXmlElement]] = []

    def flush():
        if paragraphs and paragraphs[-1]:
            groups.append(paragraphs[-1][:])
            paragraphs[-1].clear()

    def declaration(version, encoding, standalone):
        if encoding and encoding.lower().replace("_", "-") not in ("utf-8", "us-ascii", "ascii"):
            raise ArtifactError(
                "Exact Office edits require UTF-8 XML.", code="unsupported_xml_encoding"
            )

    def reject_doctype(*args):
        raise ArtifactError("DTDs are unsupported in Office XML.", code="invalid_office_xml")

    def start(tag, attrs):
        if tag in _PARAGRAPHS:
            flush()
            paragraphs.append([])
        elif tag in _BOUNDARIES:
            flush()
        offset = parser.CurrentByteIndex
        node = _HyperXmlElement(
            tag, offset, _tag_end(data, offset), stack[-1] if stack else None, attrs
        )
        if stack:
            stack[-1].children.append(node)
        stack.append(node)

    def characters(text):
        if stack and stack[-1].tag in _TEXT:
            stack[-1].text += text

    def end(tag):
        node = stack.pop()
        # Expat reports the next tag for an empty element, rather than a closing tag.
        empty = data[node.start : node.open_end].rstrip().endswith(b"/>")
        node.end = node.open_end if empty else parser.CurrentByteIndex
        node.close_end = node.open_end if empty else _tag_end(data, node.end)
        if tag in _TEXT and node.text and paragraphs:
            paragraphs[-1].append(node)
        if tag in _PARAGRAPHS:
            flush()
            paragraphs.pop()
        elif tag in _BOUNDARIES:
            flush()

    parser.XmlDeclHandler = declaration
    parser.StartDoctypeDeclHandler = reject_doctype
    parser.StartElementHandler = start
    parser.CharacterDataHandler = characters
    parser.EndElementHandler = end
    try:
        parser.Parse(data, True)
    except expat.ExpatError as exc:
        raise ArtifactError(f"Invalid Office XML: {exc}.", code="invalid_office_xml") from exc
    return groups


def _qname(data: bytes, node: _HyperXmlElement) -> bytes:
    return re.match(rb"<([^\s/>]+)", data[node.start : node.open_end])[1]


def _text_payload(data: bytes, node: _HyperXmlElement, text: str) -> bytes:
    """Encode requested controls as real Office breaks, retaining the surrounding run style."""
    ns = node.tag.rsplit("}", 1)[0]
    name = _qname(data, node)
    prefix = name.rsplit(b":", 1)[0] + b":" if b":" in name else b""
    close_text = b"</" + name + b">"
    open_text = b"<" + name + b' xml:space="preserve">'
    tokens = re.split(r"(\x00(?:br|tab)\x00)", text)
    encoding = (
        "ascii"
        if re.search(rb"encoding\s*=\s*['\"](?:us-ascii|ascii)['\"]", data[:200], re.I)
        else "utf-8"
    )
    encoded = []
    for token in tokens:
        if token not in ("\x00br\x00", "\x00tab\x00"):
            encoded.append(escape(token).encode(encoding, "xmlcharrefreplace"))
        elif ns in _WORD:
            control = b"tab" if token == "\x00tab\x00" else b"br"
            encoded.append(close_text + b"<" + prefix + control + b"/>" + open_text)
        elif token == "\x00tab\x00":
            encoded.append(b"\t")
        else:
            run = node.parent
            if run is None or run.tag != ns + "}r":
                raise ArtifactError(
                    "Cannot insert a line break in this Office text field.", code="unsupported_edit"
                )
            # a:br is a sibling of a:r. Clone only the run opening and its rPr for each new line.
            opening = data[run.start : node.start] + open_text
            closing = data[node.end : run.close_end]
            encoded.append(closing + b"<" + prefix + b"br/>" + opening)
    return b"".join(encoded)


def _replace_xml(
    data: bytes,
    pattern: re.Pattern[str] | None,
    deltas: dict | None,
    *,
    group_edits: dict[int, tuple[re.Pattern[str], dict]] | None = None,
    styles=None,
    rewrite_letters: tuple[int, int] | None = None,
    same_text_groups: frozenset[int] = frozenset(),
):
    """Replace text in one part. Hebrew is written right-to-left with Hebrew proofing; `styles`
    (HyperWordStyles) resolves inherited Word formatting for that; `rewrite_letters` is passed to
    hyper_direction_patches. Groups in `same_text_groups` are written again with the same text, so
    their paragraphs' direction is judged like that of any written line.

    `group_edits` maps text group indexes to their own (pattern, deltas) and limits the edit to
    those groups; counts are then keyed by group index. All edits of one part go through one
    call, so direction is judged on each paragraph's finished text, not on a half-edited one.
    """
    counts: Counter = Counter()
    rebuilds = 0
    changed: dict[int, tuple[_HyperXmlElement, str, list[bool]]] = {}
    for group_index, nodes in enumerate(_xml_text_groups(data)):
        if group_edits is not None:
            if group_index not in group_edits:
                continue
            pattern, deltas = group_edits[group_index]
        text = "".join(node.text for node in nodes)
        offsets = list(accumulate((len(node.text) for node in nodes), initial=0))
        updates = {index: node.text for index, node in enumerate(nodes)}
        # Flags the characters each replacement wrote, so untouched text keeps its runs.
        marks = {index: [False] * len(node.text) for index, node in enumerate(nodes)}
        for occurrence in reversed(list(pattern.finditer(text))):
            old = occurrence[0]
            counts[group_index if group_edits is not None else old] += 1
            match_first = bisect_right(offsets, occurrence.start()) - 1
            match_last = bisect_right(offsets, occurrence.end() - 1) - 1
            rebuilds += int(match_first != match_last and bool(deltas[old]))
            # Equal text inside a larger replacement stays in its original runs and keeps its formatting.
            for begin, finish, replacement in reversed(deltas[old]):
                start = occurrence.start() + begin
                end = occurrence.start() + finish
                # A word suffix at a run boundary inherits the preceding word; a prefix inherits the first matched run.
                anchor = start - 1 if start == end and start > occurrence.start() else start
                first = min(bisect_right(offsets, anchor) - 1, len(nodes) - 1)
                last = first if start == end else bisect_right(offsets, end - 1) - 1
                prefix = updates[first][: start - offsets[first]]
                suffix = updates[last][end - offsets[last] :]
                prefix_marks = marks[first][: start - offsets[first]]
                suffix_marks = marks[last][end - offsets[last] :]
                written = [True] * len(replacement)
                if first == last:
                    updates[first] = prefix + replacement + suffix
                    marks[first] = prefix_marks + written + suffix_marks
                else:
                    updates[first] = prefix + replacement
                    marks[first] = prefix_marks + written
                    for index in range(first + 1, last):
                        updates[index] = ""
                        marks[index] = []
                    updates[last] = suffix
                    marks[last] = suffix_marks
        for index, node in enumerate(nodes):
            if updates[index] != node.text or (
                group_index in same_text_groups and any(marks[index])
            ):
                changed[id(node)] = (node, updates[index], marks[index])
    patches, handled = hyper_direction_patches(
        data, changed, styles, _text_payload, rewrite_letters=rewrite_letters
    )
    for key, (node, new, _) in changed.items():
        if key in handled:
            continue
        payload = _text_payload(data, node, new)
        patches.append((node.open_end, node.end, payload))
        if new[:1].isspace() or new[-1:].isspace():
            if "http://www.w3.org/XML/1998/namespace}space" not in node.attrs:
                patches.append((node.open_end - 1, node.open_end - 1, b' xml:space="preserve"'))
    for start, end, payload in sorted(patches, reverse=True):
        data = data[:start] + payload + data[end:]
    if patches:
        _xml_text_groups(data)  # Reject malformed injected XML before any package is published.
    return data, counts, rebuilds


def hyper_write_office_package(source: Path, target: Path, changes: dict[str, bytes]) -> dict:
    """Publish atomically, retaining ZIP entry metadata, order and all untouched part bytes."""
    invalid = [error for name, data in changes.items() for error in hyper_drawing_markup_errors(name, data)]
    if invalid:
        # Never publish a deck PowerPoint refuses to open.
        raise ArtifactError(
            "The edit would write slide markup PowerPoint cannot open; no file was written.",
            code="invalid_office_xml",
            details={"errors": invalid[:5]},
        )
    ensure_parent(target)
    fd, filename = tempfile.mkstemp(prefix="hyper-office-", suffix=target.suffix, dir=target.parent)
    os.close(fd)
    temp = Path(filename)
    try:
        if not changes:
            if source == target:
                return {"mode": "preserve-package", "changed_parts": [], "text_may_reflow": False}
            shutil.copyfile(source, temp)
        else:
            with ZipFile(source) as original, ZipFile(temp, "w") as updated:
                updated.comment = original.comment
                for info in original.infolist():
                    updated.writestr(info, changes.get(info.filename, original.read(info)))
                for name in sorted(set(changes) - set(original.namelist())):
                    updated.writestr(name, changes[name])
            with ZipFile(source) as original, ZipFile(temp) as updated:
                expected_names = original.namelist() + sorted(
                    set(changes) - set(original.namelist())
                )
                if expected_names != updated.namelist() or any(
                    updated.read(name) != changes.get(name, original.read(name))
                    for name in original.namelist()
                ):
                    raise ArtifactError(
                        "Office package preservation failed.", code="fidelity_check_failed"
                    )
        os.replace(temp, target)
    finally:
        temp.unlink(missing_ok=True)
    return {
        "mode": "preserve-package",
        "changed_parts": sorted(changes),
        "text_may_reflow": bool(changes),
    }


def _replacement_suggestions(
    source: Path, missing: list[str], parts: list[str] | None, kind: str
) -> list[dict]:
    """Offer exact source passages after a refusal; never select or apply a fuzzy edit."""
    candidates: dict[str, list[str]] = {}
    with ZipFile(source) as archive:
        for name in archive.namelist():
            if (
                not name.startswith("word/" if kind == "docx" else "ppt/")
                or not name.endswith(".xml")
                or (parts is not None and name not in parts)
            ):
                continue
            for group in _xml_text_groups(archive.read(name)):
                text = "".join(node.text for node in group)
                if text and len(text) <= 4000:
                    candidates.setdefault(text, []).append(name)
    suggestions = []
    for key in missing[:10]:
        matches = get_close_matches(key, candidates, n=2, cutoff=0.8)
        if matches:
            suggestions.append(
                {
                    "requested": key,
                    "candidates": [
                        {"part": name, "text": text}
                        for text in matches
                        for name in candidates[text][:2]
                    ],
                }
            )
    return suggestions


def hyper_replace_office_text(
    path: Path,
    replacements: dict[str, str],
    out: Path | None,
    *,
    kind: str,
    parts: list[str] | None = None,
) -> dict:
    source = require_file(path, label="document" if kind == "docx" else "presentation")
    target = (out or source).expanduser().resolve()
    if any(
        not isinstance(key, str) or not key or not isinstance(value, str)
        for key, value in replacements.items()
    ):
        raise ArtifactError(
            "Replacements must map nonempty text to text.", code="invalid_replacement"
        )
    if any(
        re.search(r"[\x00-\x08\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", value)
        for value in replacements.values()
    ):
        raise ArtifactError(
            "Replacement contains invalid XML characters.", code="invalid_replacement"
        )
    counts: Counter[str] = Counter()
    changes: dict[str, bytes] = {}
    rebuilds = 0
    with ZipFile(source) as archive:
        names = archive.namelist()
        if len(set(names)) != len(names):
            raise ArtifactError(
                "Office package has duplicate part names.", code="invalid_office_package"
            )
        required = "word/document.xml" if kind == "docx" else "ppt/presentation.xml"
        if required not in names:
            raise ArtifactError(
                "Office package is missing its main part.", code="invalid_office_package"
            )
        selected = set(parts) if parts is not None else None
        if selected is not None:
            prefix = "word/" if kind == "docx" else "ppt/"
            if not selected or any(
                name not in names or not name.startswith(prefix) or not name.endswith(".xml")
                for name in selected
            ):
                raise ArtifactError(
                    "Every selected text part must exist in the source Office package.",
                    code="invalid_text_part",
                )
        if replacements:
            pattern = re.compile(
                "|".join(re.escape(key) for key in sorted(replacements, key=len, reverse=True))
            )
            # Diff the requested passage before mapping edits to runs. Context and unchanged words retain their styles.
            deltas = {}
            for old, new in replacements.items():
                deltas[old] = [
                    (
                        i,
                        j,
                        re.sub(
                            r"\r\n|[\r\n\v\t]",
                            lambda match: "\x00tab\x00" if match[0] == "\t" else "\x00br\x00",
                            new[a:b],
                        ),
                    )
                    for tag, i, j, a, b in SequenceMatcher(
                        None, old, new, autojunk=False
                    ).get_opcodes()
                    if tag != "equal"
                ]
            styles = HyperWordStyles.from_package(archive) if kind == "docx" else None
            for name in names:
                # Include headers, footers, foot/endnotes, textboxes, tables, slides, notes and diagram text.
                prefix = "word/" if kind == "docx" else "ppt/"
                if (
                    not name.startswith(prefix)
                    or not name.endswith(".xml")
                    or (selected is not None and name not in selected)
                ):
                    continue
                original = archive.read(name)
                updated, found, rebuilt = _replace_xml(
                    original,
                    pattern,
                    deltas,
                    styles=styles or hyper_direction_styles(archive, name, kind),
                )
                counts.update(found)
                rebuilds += rebuilt
                if updated != original:
                    changes[name] = updated
    missing = [key for key in replacements if not counts[key]]
    if missing:
        raise ArtifactError(
            "Requested replacement text was not found. Inspect the original and use its exact text.",
            code="replacement_not_found",
            details={
                "missing": missing,
                "suggestions": _replacement_suggestions(source, missing, parts, kind),
            },
        )
    fidelity = hyper_write_office_package(source, target, changes)
    return {
        "ok": True,
        "output": str(target),
        "replacements": sum(counts.values()),
        "replacement_counts": dict(counts),
        "paragraphs_rebuilt": rebuilds,
        "fidelity": fidelity,
    }


def hyper_edit_office(
    path: Path,
    replacements: dict[str, str],
    out: Path,
    *,
    kind: str,
    metadata: dict | None = None,
    notes: list[tuple[int, str]] | None = None,
    parts: list[str] | None = None,
) -> dict:
    """Apply a complete CLI edit transaction before publishing any output."""
    source = require_file(path)
    target = out.expanduser().resolve()
    ensure_parent(target)
    result = {}
    with tempfile.TemporaryDirectory(prefix="hyper-office-edit-", dir=target.parent) as temp:
        working = source
        staged = Path(temp) / ("edited." + kind)
        for index, text in notes or []:
            from artifact_runtime.presentations.edit import set_notes

            result.update(set_notes(working, index, text, staged))
            working = staged
        if replacements:
            result.update(
                hyper_replace_office_text(working, replacements, staged, kind=kind, parts=parts)
            )
            working = staged
        if metadata:
            from artifact_runtime.documents.edit import set_core_properties

            result.update(set_core_properties(working, staged, **metadata))
            working = staged
        changes = {}
        with ZipFile(source) as original, ZipFile(working) as edited:
            for name in edited.namelist():
                content = edited.read(name)
                if name not in original.namelist() or content != original.read(name):
                    changes[name] = content
        fidelity = hyper_write_office_package(source, target, changes)
    result.update(ok=True, output=str(target), fidelity=fidelity)
    return result


def hyper_mark_office_direction(path: Path, *, kind: str, parts: set[str] | None = None) -> dict:
    """Mark Hebrew in newly written text right-to-left with Hebrew proofing, in place.

    All text in a new file (or in its new `parts`) was written, so every paragraph there is
    considered. Text bytes stay as they are.
    """
    prefix = "word/" if kind == "docx" else "ppt/"
    changes: dict[str, bytes] = {}
    with ZipFile(path) as archive:
        styles = HyperWordStyles.from_package(archive) if kind == "docx" else None
        for name in archive.namelist():
            if (
                not name.startswith(prefix)
                or not name.endswith(".xml")
                or (parts is not None and name not in parts)
            ):
                continue
            data = archive.read(name)
            nodes = [node for group in _xml_text_groups(data) for node in group]
            changed = {id(node): (node, node.text, [True] * len(node.text)) for node in nodes}
            patches, _ = hyper_direction_patches(
                data,
                changed,
                styles or hyper_direction_styles(archive, name, kind),
                _text_payload,
                physical_alignment=True,
            )
            if not patches:
                continue
            for start, end, payload in sorted(patches, reverse=True):
                data = data[:start] + payload + data[end:]
            _xml_text_groups(data)
            changes[name] = data
    if changes:
        hyper_write_office_package(path, path, changes)
    return {"direction_parts": sorted(changes)}


def hyper_extract_office_text(path: Path, *, kind: str) -> dict:
    """Return the exact editable text segments, including stories not exposed by Office libraries."""
    source = require_file(path)
    sections = []
    with ZipFile(source) as archive:
        prefix = "word/" if kind == "docx" else "ppt/"
        for name in archive.namelist():
            if name.startswith(prefix) and name.endswith(".xml"):
                paragraphs = [
                    "".join(node.text for node in group)
                    for group in _xml_text_groups(archive.read(name))
                ]
                if paragraphs:
                    sections.append(f"===== {name} =====\n" + "\n".join(paragraphs))
    text = "\n\n".join(sections)
    return {"ok": True, "input": str(source), "text": text, "characters": len(text)}
