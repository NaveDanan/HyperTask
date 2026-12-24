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
    _CONTROL,
    HyperWordStyles,
    _first,
    _first_direction,
    _hebrew_language,
    _letters,
    _props_from,
    hyper_is_hebrew,
    hyper_text_letters,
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
    r"(?<![A-Za-z])(?:X{2,}|\d{2}XX|x{2,}|\d{2}xx)(?![A-Za-z])|<<[^>\n]+>>|\{\{[^}\n]+\}\}"
)
# Blanks are judged as the rewrite judges them (hyperOfficePlaceholders in HyperOfficeRewrite.ts):
# bracketed text is one only when it names a field, so "[1]" and "[Draft]" are not, and a capital
# run only when every word does, so "PHONE NUMBER" is one and "COMPANY OVERVIEW" is a heading.
_BRACKETED = re.compile(r"\[[^\]\n]{1,80}\]|<[^>\n]{1,80}>|\{[^}\n]{1,80}\}")
_SLOT_HINT = re.compile(
    r"\b(?:name|phone|number|e-?mail|address|street|city|town|zip|date|title|company|recipient|"
    r"sender|signature|insert|enter|your)\b|שם|תאריך|טלפון|כתובת|נמען|שולח|חתימה|מיקוד|הכנס",
    re.IGNORECASE,
)
_SLOT_WORDS = frozenset(
    "NAME NAMES FIRST LAST FULL PHONE NUMBER TEL TELEPHONE FAX MOBILE CELL EMAIL E-MAIL ADDRESS "
    "STREET CITY TOWN STATE ZIP CODE POSTCODE COUNTRY DATE DAY MONTH YEAR TITLE COMPANY "
    "ORGANIZATION ORGANISATION RECIPIENT SENDER POSITION JOB SIGNATURE WEBSITE".split()
)
_SLOT_JOINERS = frozenset({"AND", "OR", "OF", "&"})
_CAPITAL_WORDS = re.compile(
    r"(?<![^\W_])[A-Z][A-Z’'&-]*(?:[ \t]+[A-Z][A-Z’'&-]*)*(?![^\W_])"
)
_POSSESSIVE = re.compile(r"[’']S?$")
# A capitalized role word and the field it names, in any case: "Sender’s Name", "Your Title",
# "Recipient's first and last name". Only in a short line; "Phone Number" alone may be a table
# header, so a field word needs a role word in front of it.
_ROLE_WORDS = frozenset(
    "YOUR SENDER RECIPIENT CLIENT CUSTOMER OWNER CONTACT APPLICANT SIGNER".split()
)
_WORD = re.compile(r"[^\W\d_](?:[^\W\d_]|[’'-])*|&")
_XX = re.compile(r"(?<![^\W_])\d*(?:X{2,}|x{2,})\d*(?![^\W_])")
_UNDERLINE = re.compile(r"_{3,}")
_DOUBLE = re.compile(r"<<[^>\n]{1,80}>>|\{\{[^}\n]{1,80}\}\}")
_MONTH = (
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|"
    r"sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?|"
    r"ב?(?:ינואר|פברואר|מרץ|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)"
)
# A sample date ("16, 20XX", "16 June 20XX") is one blank with its day and month, as SAMPLE_DATE in
# HyperOfficeBlanks.ts; the rest of the line ("Town, ", "Date: ") stays.
_SAMPLE_DATE = re.compile(
    rf"(?<![^\W_])(?:(?:{_MONTH}|\d{{1,2}}(?:st|nd|rd|th)?)(?![^\W_])[ \t,./-]+){{1,3}}"
    r"(?:\d{2}XX|XXXX)(?![^\W_])",
    re.IGNORECASE,
)


def _labelled(text: str, end: int) -> bool:
    """A field name used as a label before its value ("Your Name: ____") is not a blank itself."""
    return re.match(r"\s*:\s*\S", text[end:]) is not None
_HEBREW = re.compile(r"[\u0590-\u05FF\uFB1D-\uFB4F]")
_LETTER = re.compile(r"[^\W\d_]")


def _short_line(text: str) -> bool:
    return len(text.split()) <= 6


def _bare(word: str) -> str:
    return _POSSESSIVE.sub("", word.upper())


def _role_spans(text: str) -> list[tuple[int, int]]:
    """Mixed-case blanks led by a role word ("Sender’s Name"), as hyperOfficePlaceholders finds."""
    if not _short_line(text):
        return []
    words = list(_WORD.finditer(text))
    spans = []
    i = 0
    while i < len(words):
        word = words[i]
        if not word[0][0].isupper() or _bare(word[0]) not in _ROLE_WORDS:
            i += 1
            continue
        end = -1
        for j in range(i + 1, len(words)):
            if not re.fullmatch(r"[ \t]+", text[words[j - 1].end() : words[j].start()]):
                break
            bare = _bare(words[j][0])
            if bare in _SLOT_WORDS:
                end = j
            elif bare not in _SLOT_JOINERS:
                break
        if end > i and not _labelled(text, words[end].end()):
            spans.append((word.start(), words[end].end()))
            i = end
        i += 1
    return spans


def _blank_spans(text: str) -> list[tuple[int, int]]:
    """Where a source line's blanks are, by the rules of hyperOfficeBlankSpans in
    HyperOfficeBlanks.ts. A fill replaces only these; the text between them stays."""
    spans = list(_role_spans(text))
    spans.extend(blank.span() for blank in _DOUBLE.finditer(text))
    for run in _CAPITAL_WORDS.finditer(text):
        words = [_POSSESSIVE.sub("", word) for word in run[0].split()]
        if (
            any(word in _SLOT_WORDS for word in words)
            and all(word in _SLOT_WORDS or word in _SLOT_JOINERS for word in words)
            and (len(words) > 1 or _short_line(text))
            and not _labelled(text, run.end())
        ):
            spans.append(run.span())
    spans.extend(blank.span() for blank in _XX.finditer(text))
    for blank in _BRACKETED.finditer(text):
        if _SLOT_HINT.search(blank[0]):
            spans.append(blank.span())
    spans.extend(blank.span() for blank in _UNDERLINE.finditer(text))
    if spans:
        spans.extend(blank.span() for blank in _SAMPLE_DATE.finditer(text))
    merged: list[tuple[int, int]] = []
    for start, end in sorted(spans):
        if merged and start < merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    return merged


def _frame_changed(old: str, new: str) -> str | None:
    """The first fixed piece of a source blank line ("Dear ", ",", " | ") the candidate lost, or
    None when every piece is still there in order around nonblank values. A line translated
    into another script is not compared."""
    old, new = " ".join(old.split()), " ".join(new.split())
    spans = _blank_spans(old)
    if not spans:
        return None
    pieces, at = [], 0
    for start, end in spans:
        pieces.append(old[at:start])
        at = end
    pieces.append(old[at:])
    # A line translated into another script may change the fixed words, never the separators:
    # "Address: " may become "כתובת: ", and " | " must stay.
    translated = bool(_HEBREW.search(old)) != bool(_HEBREW.search(new)) and not any(
        _LETTER.search(piece) and piece.strip() in new for piece in pieces
    )

    # In a translated line, a comma, period or semicolon between two blanks ("CITY, STATE AND ZIP
    # CODE") belongs to the values: the owner's own value ("חיפה 3432100") need not carry it.
    def optional(index: int) -> bool:
        return (
            translated
            and 0 < index < len(pieces) - 1
            and bool(re.fullmatch(r"[\s,.;]+", pieces[index]))
        )

    def fixed(index: int, piece: str) -> str:
        if not translated:
            return re.escape(piece)
        if optional(index):
            return f"(?:{re.escape(piece)}|\\s*)"
        return ".+?".join(re.escape(part) for part in re.split(r"[^\W\d_]+", piece))

    pattern = "(.+?)".join(fixed(index, piece) for index, piece in enumerate(pieces))
    if re.fullmatch(pattern, new, re.DOTALL):
        return None
    if translated:
        for index, piece in enumerate(pieces):
            marks = _LETTER.sub("", piece).strip()
            if marks and marks not in new and not optional(index):
                return piece
        return pieces[0]
    if not new.startswith(pieces[0]):
        return pieces[0]
    position = len(pieces[0])
    for piece in pieces[1:-1]:
        found = new.find(piece, position + 1)
        if found < 0:
            return piece
        position = found + len(piece)
    return pieces[-1]


@dataclass
class _Paragraph:
    bidi: bool
    framed: bool
    # Set left-to-right on the paragraph itself (a code block, say).
    explicit_ltr: bool = False
    hebrew: int = 0
    right_to_left: int = 0
    latin: int = 0
    # The direction of the first character that has one, and whether the writer leaves a mostly
    # Hebrew paragraph like this one left-to-right.
    first: str | None = None
    keeps_left: bool = False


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
    """The blank a line still shows, if any: XX, <<..>>, {{..}}, brackets that name a field,
    capital words that only name one ("RECIPIENT NAME", "PHONE NUMBER", "Dear NAME,"), or a role
    word and its field in any case ("Sender’s Name", "Your Title")."""
    match = _PLACEHOLDER.search(text)
    if match:
        return match[0]
    for blank in _BRACKETED.finditer(text):
        if _SLOT_HINT.search(blank[0]):
            return blank[0]
    for start, end in _role_spans(text):
        return text[start:end]
    for run in _CAPITAL_WORDS.finditer(text):
        # A label before its value ("DATE: 3 May") is not a blank; "Dear RECIPIENT NAME:" still is.
        if _labelled(text, run.end()):
            continue
        words = [_POSSESSIVE.sub("", word) for word in run[0].split()]
        if any(word in _SLOT_WORDS for word in words) and all(
            word in _SLOT_WORDS or word in _SLOT_JOINERS for word in words
        ):
            return run[0]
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
            in_part = [block for block in blocks.values() if block.part == part]
            for block in in_part:
                if block.paragraph is None:
                    continue
                text = _CONTROL.sub(" ", block.text)
                hebrew, right_to_left, latin = _letters(text)
                block.paragraph.hebrew += hebrew
                block.paragraph.right_to_left += right_to_left
                block.paragraph.latin += latin
                if block.paragraph.first is None:
                    block.paragraph.first = _first_direction(text)
            part_rtl, part_latin = hyper_text_letters(block.text for block in in_part)
            for paragraph in paragraphs.values():
                # A mixed line that starts in Latin ("Dear <Hebrew name>,") stays left-to-right
                # unless the rest of the part reads right to left.
                rest_is_hebrew = (
                    part_rtl - paragraph.right_to_left > part_latin - paragraph.latin
                )
                paragraph.keeps_left = paragraph.explicit_ltr or (
                    paragraph.first == "l" and not rest_is_hebrew
                )
    return [blocks[(b["part"], b["index"])] for b in listed]


def _paragraph(paragraph, styles: HyperWordStyles) -> _Paragraph:
    props = _props_from(paragraph.find(_W + "pPr"))
    layers = [props] + styles.paragraph_layers(props.get("pStyle"))
    return _Paragraph(
        bidi=bool(_first(layers, "bidi", False)),
        framed=bool(_first(layers, "framePr", False)),
        explicit_ltr=props.get("bidi") is False,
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
    """A mostly Hebrew paragraph that is not right-to-left. A framed one, one set left-to-right
    itself and a mixed one in left-to-right text keep their direction, as the writer keeps it."""
    paragraph = block.paragraph
    return (
        paragraph is not None
        and paragraph.hebrew > paragraph.latin
        and paragraph.bidi is False
        and not paragraph.framed
        and not paragraph.keeps_left
    )


# Past this many added and removed lines the shortest edit script costs too much to keep.
_MAX_LINE_EDITS = 1000


def _line_opcodes(old: list[str], new: list[str]):
    """Opcodes pairing two lists of lines by their shortest edit script (Myers). Its cost grows with
    the number of lines changed, not with how often a line repeats, and it leaves every repeated
    line of a long table paired with itself."""
    n, m = len(old), len(new)
    reach = {1: 0}  # diagonal x - y: the furthest x reached on it
    trace = []
    for edits in range(min(n + m, _MAX_LINE_EDITS) + 1):
        trace.append(dict(reach))
        for k in range(-edits, edits + 1, 2):
            down = k == -edits or (k != edits and reach[k - 1] < reach[k + 1])
            x = reach[k + 1] if down else reach[k - 1] + 1
            while x < n and x - k < m and old[x] == new[x - k]:
                x += 1
            reach[k] = x
            if x >= n and x - k >= m:
                return _between_equal_lines(trace, n, m)
    return SequenceMatcher(None, old, new).get_opcodes()


def _between_equal_lines(trace: list[dict[int, int]], n: int, m: int):
    """The stretches that differ, read back from the steps `_line_opcodes` took."""
    x, y = n, m
    equal = []
    for edits in range(len(trace) - 1, -1, -1):
        reach, k = trace[edits], x - y
        down = k == -edits or (k != edits and reach[k - 1] < reach[k + 1])
        start = reach[k + 1 if down else k - 1]
        start_y = start - (k + 1 if down else k - 1)
        while x > start and y > start_y:
            x, y = x - 1, y - 1
            equal.append((x, y))
        x, y = start, start_y
    opcodes = []
    i = j = 0
    for x, y in [*reversed(equal), (n, m)]:
        if x > i or y > j:
            opcodes.append(("replace", i, x, j, y))
        i, j = x + 1, y + 1
    return opcodes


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
            opcodes = _line_opcodes([b.text for b in old], [b.text for b in new])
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
        paragraph = block.paragraph
        if (
            paragraph is not None
            and paragraph.framed
            and paragraph.bidi is False
            and paragraph.hebrew > paragraph.latin
        ):
            # Word places a frame by its paragraph's direction, so a framed line keeps left-to-right
            # to stay where it was; the owner is told, as asked right-to-left paragraphs are not it.
            findings.append(
                _finding(
                    "note",
                    "frame_direction",
                    block,
                    "This line sits in a frame, so it kept its left-to-right paragraph direction "
                    "to keep the frame in place. Its Hebrew text is still marked right-to-left.",
                )
            )

    if mode == "fill":
        # A template fill: the edit wrote into at least one blank of its source. A blank it left
        # then is a line it missed, not a field the owner keeps for later.
        filled = any(
            id(block) in touched
            and _REVIEWED_PART.fullmatch(block.part)
            and _blank_spans(block.text)
            for block in before
        )
        for block in after:
            if not _REVIEWED_PART.fullmatch(block.part):
                continue
            blank = _placeholder(block.text)
            if blank:
                findings.append(
                    _finding(
                        "fault" if filled else "unsure",
                        "placeholder",
                        block,
                        f'This line still looks like a blank to fill: "{_excerpt(blank)}".',
                        value=_excerpt(blank),
                    )
                )
            old = changed.get(block.id) if sources else None
            lost = _frame_changed(old.text, block.text) if old is not None else None
            if lost is not None:
                piece = lost.strip() or lost
                findings.append(
                    _finding(
                        "fault",
                        "frame_changed",
                        block,
                        f'The fixed text around the blank changed: "{_excerpt(piece)}" from the '
                        f'original line "{_excerpt(old.text)}" is missing or different.',
                        value=_excerpt(piece),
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
