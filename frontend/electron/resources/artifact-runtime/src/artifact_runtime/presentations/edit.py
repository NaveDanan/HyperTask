from __future__ import annotations

import re
from bisect import bisect_right
from copy import deepcopy
from itertools import accumulate, groupby
from pathlib import Path

from pptx import Presentation
from pptx.oxml.text import CT_RegularTextRun
from pptx.oxml.xmlchemy import OxmlElement
from pptx.presentation import Presentation as Deck
from pptx.text.text import _Paragraph

from artifact_runtime.common.files import require_file
from artifact_runtime.errors import ArtifactError
from artifact_runtime.presentations.build import (
    _FOOTER_NAME,
    _LAYOUT_NAME_PREFIX,
    _delete_slide_entries,
    _read_theme,
    _save_deck,
    _set_notes,
    _SlideBuilder,
)
from artifact_runtime.presentations.inspect import _iter_shapes, _notes_frames, _shape_text_frames
from artifact_runtime.specs import SlideSpec


def _open_deck(path: Path) -> tuple[Path, Deck]:
    source = require_file(path, label="presentation")
    return source, Presentation(str(source))


def _replace_in_runs(runs: list[CT_RegularTextRun], match: re.Pattern[str], replacements: dict[str, str]) -> int:
    text = "".join(run.text for run in runs)
    offsets = list(accumulate((len(run.text) for run in runs), initial=0))
    occurrences = list(match.finditer(text))
    # Work backwards so earlier matches keep their offsets and unaffected runs retain their styles.
    for occurrence in reversed(occurrences):
        start, end = occurrence.span()
        first = bisect_right(offsets, start) - 1
        last = bisect_right(offsets, end - 1) - 1
        anchor = runs[first]
        prefix = anchor.text[: start - offsets[first]]
        suffix = runs[last].text[end - offsets[last] :]
        replacement = re.split(r"\r\n|[\n\r\v]", replacements[occurrence[0]])
        anchor.text = prefix + replacement[0]
        current = anchor
        for line in replacement[1:]:
            br = OxmlElement("a:br")
            current.addnext(br)
            current = deepcopy(anchor)
            current.text = line
            br.addnext(current)
        if first == last:
            current.text += suffix
        else:
            for run in runs[first + 1 : last]:
                run.text = ""
            runs[last].text = suffix
    return len(occurrences)


def _replace_in_paragraph(
    paragraph: _Paragraph, match: re.Pattern[str], replacements: dict[str, str]
) -> int:
    count = 0
    # Line breaks and fields are preserved as boundaries between editable runs.
    for editable, parts in groupby(paragraph._p.content_children, key=lambda part: isinstance(part, CT_RegularTextRun)):
        if editable:
            count += _replace_in_runs(list(parts), match, replacements)
    return count


def replace_text(path: Path, replacements: dict[str, str], out: Path | None = None) -> dict:
    source, deck = _open_deck(path)
    keys = [key for key in replacements if key]
    total = 0
    if keys:
        match = re.compile("|".join(re.escape(key) for key in sorted(keys, key=len, reverse=True)))
        for slide in deck.slides:
            for shape in _iter_shapes(slide.shapes):
                for frame in _shape_text_frames(shape):
                    for paragraph in frame.paragraphs:
                        total += _replace_in_paragraph(paragraph, match, replacements)
            for frame in _notes_frames(slide):
                for paragraph in frame.paragraphs:
                    total += _replace_in_paragraph(paragraph, match, replacements)
    target = _save_deck(deck, out or source)
    return {"ok": True, "output": str(target), "replacements": total}


def _validate_index(index: int, last: int) -> None:
    if type(index) is not int or not 1 <= index <= last:
        valid = f"Use a 1-based index between 1 and {last}." if last else "The presentation contains no slides."
        raise ArtifactError(f"Invalid slide index {index!r}. {valid}", code="invalid_index")


def set_notes(path: Path, index: int, text: str, out: Path | None = None) -> dict:
    source, deck = _open_deck(path)
    _validate_index(index, len(deck.slides))
    _set_notes(deck.slides[index - 1], text)
    target = _save_deck(deck, out or source)
    return {"ok": True, "output": str(target), "index": index}


def _renumber_footers(deck: Deck) -> None:
    for index, slide in enumerate(deck.slides, start=1):
        if not slide._element.cSld.get("name", "").startswith(_LAYOUT_NAME_PREFIX):
            continue
        for shape in slide.shapes:
            if shape.name == _FOOTER_NAME and shape.has_text_frame:
                paragraph = shape.text_frame.paragraphs[0]
                paragraph.text = str(index)
                break


def add_slides(
    path: Path, slides: list[SlideSpec], out: Path | None = None, *, before: int | None = None,
) -> dict:
    source, deck = _open_deck(path)
    previous_count = len(deck.slides)
    if before is not None:
        _validate_index(before, previous_count + 1)
    position = before if before is not None else previous_count + 1
    if slides:
        builder = _SlideBuilder(deck, _read_theme(deck, source), source.parent)
        for offset, spec in enumerate(slides):
            builder.add(spec, position + offset, credit=deck.core_properties.author if spec.layout == "title" else "")
        if position <= previous_count:
            entries = deck.slides._sldIdLst
            original = entries[position - 1]
            new_entries = list(entries)[previous_count:]
            for entry in new_entries:
                original.addprevious(entry)
        _renumber_footers(deck)
    target = _save_deck(deck, out or source)
    return {"ok": True, "output": str(target), "added": len(slides), "slides": len(deck.slides)}


def delete_slides(path: Path, indices: list[int], out: Path | None = None) -> dict:
    source, deck = _open_deck(path)
    for index in indices:
        _validate_index(index, len(deck.slides))
    positions = sorted({index - 1 for index in indices})
    _delete_slide_entries(deck, positions)
    if positions:
        _renumber_footers(deck)
    target = _save_deck(deck, out or source)
    return {"ok": True, "output": str(target), "deleted": len(positions), "slides": len(deck.slides)}

