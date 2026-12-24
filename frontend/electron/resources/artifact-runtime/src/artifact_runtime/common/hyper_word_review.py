"""Read a Word file before it is saved, for faults its writer must not make and blanks a fill left.

This is the file part of HyperTask's Word review. It needs no model, no Word and no renderer. It
compares the candidate with its source files (when there are any) block by block, so a fault the
owner's original already had is a note, not a fault of the edit.

Weights: a "fault" is wrong for sure, "unsure" needs the owner's eyes, a "note" is information.
The receipt also names the request and page checks; this module leaves both "not_checked", and
later review parts fill them in.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path
from zipfile import ZipFile

from lxml import etree

from artifact_runtime.common.files import require_file
from artifact_runtime.common.hyper_office import _TEXT, _xml_text_groups
from artifact_runtime.common.hyper_office_blocks import hyper_office_blocks
from artifact_runtime.common.hyper_office_direction import (
    HyperWordStyles,
    _first,
    _hebrew_language,
    _letters,
    _props_from,
    hyper_is_hebrew,
)
from artifact_runtime.errors import ArtifactError

REVIEW_VERSION = 1
MAX_FINDINGS = 10
EXCERPT = 80
MODES = ("fill", "keep")

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
# The parts a reader sees on the page. Comments and other parts are not reviewed.
_REVIEWED_PART = re.compile(r"word/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml")
_LEVELS = {"fault": 0, "unsure": 1, "note": 2}
# Expat names a tag "ns}t"; lxml names it "{ns}t".
_LXML_TEXT = {"{" + tag for tag in _TEXT}

# A number written with digits, letters and separators reads as one token ("04-1111111", "20XX").
_TOKEN = re.compile(r"[0-9A-Za-z]+(?:[./:,\-][0-9A-Za-z]+)*")
_PLACEHOLDER = re.compile(
    r"(?<![A-Za-z])(?:X{2,}|\d{2}XX)(?![A-Za-z])|\[[^\]\n]{1,40}\]|<<[^>\n]+>>|\{\{[^}\n]+\}\}"
)
_SLOT_WORDS = re.compile(
    r"\b(?:NAME|ADDRESS|NUMBER|PHONE|CITY|STATE|ZIP|COMPANY|RECIPIENT|SENDER|DATE|TITLE)\b"
)
_CAPITAL_WORDS = re.compile(r"\b[A-Z]{2,}(?: +[A-Z]{2,})*\b")


@dataclass
class _Paragraph:
    bidi: bool
    framed: bool
    hebrew: int = 0
    latin: int = 0


@dataclass
class _Block:
    id: str
    part: str
    index: int
    text: str
    # One entry per character: (right-to-left run, bidi language) or None when unknown.
    runs: list[tuple[bool, str | None] | None] = field(default_factory=list)
    paragraph: _Paragraph | None = None


def _placeholder(text: str) -> str | None:
    """The blank a line still shows, if any: XX, [..], <<..>>, {{..}}, or capital words that name
    a slot ("RECIPIENT NAME", "PHONE NUMBER", "Dear NAME,")."""
    match = _PLACEHOLDER.search(text)
    if match:
        return match[0]
    for words in _CAPITAL_WORDS.finditer(text):
        if _SLOT_WORDS.search(words[0]):
            return words[0]
    return None


def _excerpt(text: str) -> str:
    text = " ".join(text.split())
    return text if len(text) <= EXCERPT else text[: EXCERPT - 1] + "…"


def _read(path: Path) -> list[_Block]:
    """Blocks with the ids bot_artifact_inspect shows, and each character's run direction."""
    listed = hyper_office_blocks(path, kind="docx")["blocks"]
    blocks = {
        (b["part"], b["index"]): _Block(b["id"], b["part"], b["index"], b["text"]) for b in listed
    }
    with ZipFile(path) as archive:
        styles = HyperWordStyles.from_package(archive)
        for part in sorted({b["part"] for b in listed if _REVIEWED_PART.fullmatch(b["part"])}):
            data = archive.read(part)
            groups = _xml_text_groups(data)
            root = etree.fromstring(
                data, parser=etree.XMLParser(resolve_entities=False, no_network=True)
            )
            nodes = [n for n in root.iter() if n.tag in _LXML_TEXT and n.text]
            flat = [n for group in groups for n in group]
            if len(nodes) != len(flat) or any(
                a.text != b.text for a, b in zip(nodes, flat, strict=True)
            ):
                raise ArtifactError(
                    "The Word text could not be read run by run.", code="review_unreadable"
                )
            # Keyed by the element itself: holding it keeps lxml from reusing its proxy's id.
            paragraphs: dict[object, _Paragraph] = {}
            position = 0
            for index, group in enumerate(groups):
                block = blocks[(part, index)]
                for _ in group:
                    node = nodes[position]
                    position += 1
                    run = node.getparent()
                    paragraph = next(node.iterancestors(_W + "p"), None)
                    if run is None or run.tag != _W + "r" or paragraph is None:
                        block.runs.extend([None] * len(node.text))
                        continue
                    if paragraph not in paragraphs:
                        paragraphs[paragraph] = _paragraph(paragraph, styles)
                    block.paragraph = block.paragraph or paragraphs[paragraph]
                    p_style = paragraph.find(f"{_W}pPr/{_W}pStyle")
                    direct = _props_from(run.find(_W + "rPr"))
                    layers = [direct] + styles.run_layers(
                        direct.get("rStyle"), None if p_style is None else p_style.get(_W + "val")
                    )
                    info = (bool(_first(layers, "rtl", False)), _first(layers, "lang.bidi"))
                    block.runs.extend([info] * len(node.text))
            # A paragraph's letters decide its direction, as the writer does.
            for block in blocks.values():
                if block.part == part and block.paragraph is not None:
                    hebrew, _, latin = _letters(block.text)
                    block.paragraph.hebrew += hebrew
                    block.paragraph.latin += latin
    return [blocks[(b["part"], b["index"])] for b in listed]


def _paragraph(paragraph, styles: HyperWordStyles) -> _Paragraph:
    props = _props_from(paragraph.find(_W + "pPr"))
    layers = [props] + styles.paragraph_layers(props.get("pStyle"))
    return _Paragraph(
        bidi=bool(_first(layers, "bidi", False)), framed=bool(_first(layers, "framePr", False))
    )


def _split_numbers(block: _Block) -> set[str]:
    """Numbers whose characters sit partly in right-to-left and partly in left-to-right runs.
    Word orders the two parts as two numbers ("2026" can read "2620")."""
    paragraph = block.paragraph
    if paragraph is None or not (paragraph.bidi or paragraph.hebrew):
        return set()
    found = set()
    for match in _TOKEN.finditer(block.text):
        if not any(c.isdigit() for c in match[0]):
            continue
        flags = {block.runs[i][0] for i in range(match.start(), match.end()) if block.runs[i]}
        if len(flags) > 1:
            found.add(match[0])
    return found


def _hebrew_runs(block: _Block) -> bool:
    """Hebrew letters written in a run that is not right-to-left with a Hebrew proofing language."""
    return any(
        info is not None and hyper_is_hebrew(c) and not (info[0] and _hebrew_language(info[1]))
        for c, info in zip(block.text, block.runs, strict=True)
    )


def _hebrew_paragraph(block: _Block) -> bool:
    """A mostly Hebrew paragraph that is not right-to-left (a framed one keeps its direction)."""
    paragraph = block.paragraph
    return (
        paragraph is not None
        and paragraph.hebrew > paragraph.latin
        and paragraph.bidi is False
        and not paragraph.framed
    )


def _align(before: list[_Block], after: list[_Block]):
    """Pair source and candidate blocks part by part. Returns {candidate id: source block or None}
    for changed candidate blocks, and the source blocks the edit changed or removed (by object:
    several sources share block ids)."""
    changed: dict[str, _Block | None] = {}
    touched: set[int] = set()
    for part in dict.fromkeys([b.part for b in after] + [b.part for b in before]):
        old = [b for b in before if b.part == part]
        new = [b for b in after if b.part == part]
        if len(old) == len(new):
            # A replace keeps every line in place: pair by position, in linear time.
            opcodes = [
                ("equal" if a.text == b.text else "replace", i, i + 1, i, i + 1)
                for i, (a, b) in enumerate(zip(old, new, strict=True))
            ]
        else:
            # Lines shared at the start and end need no matching; many repeated lines in the
            # middle (long tables) would make an exact match take minutes.
            head = 0
            while head < min(len(old), len(new)) and old[head].text == new[head].text:
                head += 1
            tail = 0
            while (
                tail < min(len(old), len(new)) - head and old[-1 - tail].text == new[-1 - tail].text
            ):
                tail += 1
            middle_old = [b.text for b in old[head : len(old) - tail]]
            middle_new = [b.text for b in new[head : len(new) - tail]]
            matcher = SequenceMatcher(
                None, middle_old, middle_new, autojunk=max(len(middle_old), len(middle_new)) > 500
            )
            opcodes = [
                (tag, i1 + head, i2 + head, j1 + head, j2 + head)
                for tag, i1, i2, j1, j2 in matcher.get_opcodes()
            ]
        for tag, i1, i2, j1, j2 in opcodes:
            if tag == "equal":
                continue
            touched.update(id(b) for b in old[i1:i2])
            for k, block in enumerate(new[j1:j2]):
                changed[block.id] = old[i1 + k] if i1 + k < i2 else None
    return changed, touched


def _finding(level: str, code: str, block: _Block, message: str, **extra) -> dict:
    return {
        "level": level,
        "code": code,
        "block": block.id,
        "part": block.part,
        "text": _excerpt(block.text),
        "message": message,
        **extra,
    }


def hyper_word_review(candidate: Path, sources: list[Path] | None = None, *, mode: str) -> dict:
    """The file part of the review receipt for `candidate`, made from `sources` (none for a new file).

    mode "fill": the edit wrote values into the source (replace, rewrite, template), so blanks left
    and copies of one line changed differently are reported too. mode "keep": the edit only
    rearranged existing text (merge, strip comments, accept changes).
    """
    if mode not in MODES:
        raise ArtifactError(f"Review mode must be one of {', '.join(MODES)}.", code="invalid_input")
    candidate = require_file(candidate)
    sources = [require_file(source, label="source") for source in sources or []]
    after = _read(candidate)
    before = [block for source in sources for block in _read(source)]
    if sources:
        changed, touched = _align(before, after)
    else:
        changed, touched = {block.id: None for block in after}, set()
    findings: list[dict] = []

    for block in after:
        if not _REVIEWED_PART.fullmatch(block.part):
            continue
        is_changed = block.id in changed
        old = changed.get(block.id)
        # Numbers split between directions: the edit's fault, unless the original already did it.
        old_split = _split_numbers(old) if old else set()
        for token in sorted(_split_numbers(block)):
            if is_changed and token not in old_split:
                findings.append(
                    _finding(
                        "fault",
                        "split_number",
                        block,
                        f'The number "{token}" is written partly right-to-left and partly '
                        "left-to-right, so Word can show its digits in the wrong order.",
                        value=token,
                    )
                )
            else:
                findings.append(
                    _finding(
                        "note",
                        "split_number",
                        block,
                        f'The number "{token}" was already written in two directions in the original.',
                        value=token,
                    )
                )
        if not is_changed:
            continue
        for code, check, fault in (
            (
                "hebrew_run",
                _hebrew_runs,
                "Hebrew text in this line is not marked right-to-left with Hebrew proofing.",
            ),
            (
                "hebrew_paragraph",
                _hebrew_paragraph,
                "This mostly Hebrew line is not set right-to-left.",
            ),
        ):
            if check(block):
                if old is not None and check(old):
                    findings.append(
                        _finding(
                            "note",
                            code,
                            block,
                            "The original line already had this direction: "
                            + fault[0].lower()
                            + fault[1:],
                        )
                    )
                else:
                    findings.append(_finding("fault", code, block, fault))

    if mode == "fill":
        for block in after:
            if not _REVIEWED_PART.fullmatch(block.part):
                continue
            blank = _placeholder(block.text)
            if blank:
                findings.append(
                    _finding(
                        "unsure",
                        "placeholder",
                        block,
                        f'This line still looks like a blank to fill: "{_excerpt(blank)}".',
                        value=_excerpt(blank),
                    )
                )
        if sources:
            copies: dict[str, list[_Block]] = {}
            for block in before:
                if _REVIEWED_PART.fullmatch(block.part) and len(block.text.strip()) >= 3:
                    copies.setdefault(block.text.strip(), []).append(block)
            unchanged = {b.text.strip(): b for b in after if b.id not in changed}
            for text, group in copies.items():
                edited = sum(id(block) in touched for block in group)
                if len(group) > 1 and 0 < edited < len(group) and text in unchanged:
                    findings.append(
                        _finding(
                            "unsure",
                            "copies_differ",
                            unchanged[text],
                            f"The original had this line {len(group)} times; the edit changed "
                            f"{edited} of them and left this one as it was.",
                        )
                    )

    # One finding per line and kind is enough, faults first, then in document order.
    seen, unique = set(), []
    for item in findings:
        key = (item["level"], item["code"], item["block"], item.get("value"))
        if key not in seen:
            seen.add(key)
            unique.append(item)
    order = {block.id: position for position, block in enumerate(after)}
    unique.sort(key=lambda item: (_LEVELS[item["level"]], order[item["block"]]))
    counts = {level: sum(item["level"] == level for item in unique) for level in _LEVELS}
    return {
        "ok": True,
        "version": REVIEW_VERSION,
        "sha256": hashlib.sha256(candidate.read_bytes()).hexdigest(),
        "mode": mode,
        "checks": {
            "request": "not_checked",
            "file": "needs_review" if counts["fault"] or counts["unsure"] else "checked",
            "pages": "not_checked",
        },
        "counts": counts,
        "findings": unique[:MAX_FINDINGS],
        "more": max(0, len(unique) - MAX_FINDINGS),
    }
