from __future__ import annotations

from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from pptx import Presentation
from pptx.presentation import Presentation as Deck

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
from artifact_runtime.specs import SlideSpec


def _open_deck(path: Path) -> tuple[Path, Deck]:
    source = require_file(path, label="presentation")
    return source, Presentation(str(source))


def replace_text(path: Path, replacements: dict[str, str], out: Path | None = None) -> dict:
    from artifact_runtime.common.hyper_office import hyper_replace_office_text

    return hyper_replace_office_text(path, replacements, out, kind="pptx")


def _validate_index(index: int, last: int) -> None:
    if type(index) is not int or not 1 <= index <= last:
        valid = f"Use a 1-based index between 1 and {last}." if last else "The presentation contains no slides."
        raise ArtifactError(f"Invalid slide index {index!r}. {valid}", code="invalid_index")


def set_notes(path: Path, index: int, text: str, out: Path | None = None) -> dict:
    source, deck = _open_deck(path)
    _validate_index(index, len(deck.slides))
    from artifact_runtime.common.hyper_office import hyper_write_office_package

    slide = deck.slides[index - 1]
    had_notes = slide.has_notes_slide
    _set_notes(slide, text)
    notes_name = str(slide.notes_slide.part.partname).lstrip("/")
    buffer = BytesIO()
    deck.save(buffer)
    with ZipFile(source) as original, ZipFile(buffer) as edited:
        changes = {notes_name: edited.read(notes_name)}
        if not had_notes:
            # Adding a notes part may also create its master and package relationships.
            slide_name = str(slide.part.partname).lstrip("/")
            folder, name = slide_name.rsplit("/", 1)
            links = {f"{folder}/_rels/{name}.rels", "[Content_Types].xml",
                     "ppt/presentation.xml", "ppt/_rels/presentation.xml.rels"}
            links.update(set(edited.namelist()) - set(original.namelist()))
            changes.update({name: edited.read(name) for name in links if name in edited.namelist()})
        changes = {name: data for name, data in changes.items()
                   if name not in original.namelist() or original.read(name) != data}
    target = (out or source).expanduser().resolve()
    fidelity = hyper_write_office_package(source, target, changes)
    return {"ok": True, "output": str(target), "index": index, "fidelity": fidelity}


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
    existing = {slide.part.partname for slide in deck.slides}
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
    added = {str(slide.part.partname).lstrip("/") for slide in deck.slides} - {
        str(name).lstrip("/") for name in existing
    }
    if added:
        from artifact_runtime.common.hyper_office import hyper_mark_office_direction

        hyper_mark_office_direction(target, kind="pptx", parts=added)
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

