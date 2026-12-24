from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE
from pptx.enum.text import MSO_AUTO_SIZE
from pptx.oxml.ns import qn
from pptx.shapes.base import BaseShape
from pptx.shapes.shapetree import _BaseShapes
from pptx.slide import Slide
from pptx.text.text import TextFrame

from artifact_runtime.common.files import require_file
from artifact_runtime.common.render import render_artifact, verify_pages
from artifact_runtime.common.textfit import _text_width, emu_to_pt
from artifact_runtime.common.verify import Report
from artifact_runtime.errors import ArtifactError
from artifact_runtime.presentations.build import (
    _FOOTER_NAME,
    _LAYOUT_NAME_PREFIX,
    _LINE_SPACING,
    _TITLE_NAME,
    _wrapped_lines,
)


def _iter_shapes(shapes: _BaseShapes) -> Iterator[BaseShape]:
    for shape in shapes:
        yield shape
        if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
            yield from _iter_shapes(shape.shapes)


def _shape_text_frames(shape: BaseShape) -> Iterator[TextFrame]:
    if shape.has_text_frame:
        yield shape.text_frame
    if shape.has_table:
        for cell in shape.table.iter_cells():
            if not cell.is_spanned:
                yield cell.text_frame
    if shape.has_chart:
        chart = shape.chart
        if chart.has_title and chart.chart_title.has_text_frame:
            yield chart.chart_title.text_frame
        for axis_name in ("category_axis", "value_axis"):
            try:
                axis = getattr(chart, axis_name)
            except ValueError:  # Pie charts have no axes.
                continue
            if axis.has_title and axis.axis_title.has_text_frame:
                yield axis.axis_title.text_frame


def _notes_frames(slide: Slide) -> Iterator[TextFrame]:
    if slide.has_notes_slide:
        notes = slide.notes_slide
        if notes.notes_text_frame is not None:
            yield notes.notes_text_frame
        for shape in _iter_shapes(notes.shapes):
            if not shape.is_placeholder:
                yield from _shape_text_frames(shape)


def _layout_name(slide: Slide) -> str:
    name = slide._element.cSld.get("name", "")
    return name.removeprefix(_LAYOUT_NAME_PREFIX) if name.startswith(_LAYOUT_NAME_PREFIX) else slide.slide_layout.name


def _slide_title(slide: Slide, shapes: list[BaseShape]) -> str:
    placeholder = slide.shapes.title
    if placeholder is not None and placeholder.text.strip():
        return placeholder.text.strip().replace("\v", "\n")
    for shape in shapes:
        if shape.name.casefold() in {_TITLE_NAME.casefold(), "title"} and shape.has_text_frame:
            return shape.text.strip().replace("\v", "\n")
    return ""


def _font_and_size(frame: TextFrame, fonts: set[str], width: float, height: float) -> bool:
    height_needed = 0.0
    horizontal_risk = False
    for para in frame.paragraphs:
        if not para.text.strip():
            # Empty paragraphs between lines still occupy vertical space.
            if len(frame.paragraphs) == 1:
                continue
        text_runs = [run for run in para.runs if run.text.strip()]
        para_font = para.font.name
        if para_font:
            fonts.add(para_font)
        explicit_fonts = [run.font.name for run in text_runs if run.font.name]
        fonts.update(explicit_fonts)

        sizes = [run.font.size or para.font.size for run in text_runs] or [para.font.size]
        # Existing decks often inherit their font size from a master or a table style.
        size = max(length.pt if length is not None else 18 for length in sizes)
        font = para_font or next(iter(explicit_fonts), None)
        props = para._p.pPr
        indent = emu_to_pt(int(props.get("marL", "0")) + int(props.get("marR", "0"))) if props is not None else 0.0
        usable_width = max(1.0, (width - indent) * 0.96)
        if frame.word_wrap is False:
            unwrapped = para.text.replace("\v", "\n").split("\n")
            lines = len(unwrapped)
            horizontal_risk |= any(_text_width(line, font, size) > usable_width for line in unwrapped)
        else:
            lines = _wrapped_lines(para.text, font, size, usable_width)
        spacing = para.line_spacing
        if spacing is None:
            line_height = size * _LINE_SPACING
        elif isinstance(spacing, float):
            line_height = size * spacing
        else:
            line_height = spacing.pt
        height_needed += lines * line_height
        height_needed += (para.space_before or 0) / 12700 + (para.space_after or 0) / 12700
    if frame.auto_size in {MSO_AUTO_SIZE.SHAPE_TO_FIT_TEXT, MSO_AUTO_SIZE.TEXT_TO_FIT_SHAPE}:
        return False
    return horizontal_risk or height_needed > height + 0.25


def _inspect_frame(
    frame: TextFrame,
    width: float,
    height: float,
    fonts: set[str],
    *,
    margin_x: float | None = None,
    margin_y: float | None = None,
) -> bool:
    if margin_x is None:
        margin_x = frame.margin_left.pt + frame.margin_right.pt
    if margin_y is None:
        margin_y = frame.margin_top.pt + frame.margin_bottom.pt
    return _font_and_size(frame, fonts, width - margin_x, height - margin_y)


def _table_overflow(shape: BaseShape, fonts: set[str]) -> bool:
    table = shape.table
    risk = False
    for i, row in enumerate(table.rows):
        for j, cell in enumerate(row.cells):
            if cell.is_spanned:
                continue
            width = sum(table.columns[n].width.pt for n in range(j, j + cell.span_width))
            height = sum(table.rows[n].height.pt for n in range(i, i + cell.span_height))
            risk |= _inspect_frame(
                cell.text_frame,
                width,
                height,
                fonts,
                margin_x=cell.margin_left.pt + cell.margin_right.pt,
                margin_y=cell.margin_top.pt + cell.margin_bottom.pt,
            )
    return risk


def _picture_info(shape: BaseShape) -> tuple[bool, bool]:
    picture = shape._element
    if picture.tag != qn("p:pic"):
        return False, False
    alt = picture.nvPicPr.cNvPr.get("descr", "")
    return True, bool(alt.strip())


def inspect_deck(path: Path) -> dict:
    source = require_file(path, label="presentation")
    deck = Presentation(str(source))
    core = deck.core_properties
    fonts: set[str] = set()
    issues: list[dict] = []
    slides: list[dict] = []

    for index, slide in enumerate(deck.slides, start=1):
        shapes = list(_iter_shapes(slide.shapes))
        title = _slide_title(slide, shapes)
        text: list[str] = []
        overflow = False
        pictures = tables = charts = 0
        has_nontext = False
        for shape in shapes:
            if shape.name == _FOOTER_NAME and slide._element.cSld.get("name", "").startswith(_LAYOUT_NAME_PREFIX):
                continue
            picture, has_alt = _picture_info(shape)
            if picture:
                pictures += 1
                if not has_alt:
                    issues.append({
                        "severity": "warning", "slide": index, "code": "missing_alt_text",
                        "message": f"Slide {index}, picture {pictures} has no alt text.",
                    })
            if shape.has_table:
                tables += 1
                overflow |= _table_overflow(shape, fonts)
            if shape.has_chart:
                charts += 1
            if shape.has_text_frame:
                width = shape.width.pt if shape.width is not None else float("inf")
                height = shape.height.pt if shape.height is not None else float("inf")
                overflow |= _inspect_frame(shape.text_frame, width, height, fonts)
                if not shape.is_placeholder and shape.shape_type != MSO_SHAPE_TYPE.TEXT_BOX:
                    has_nontext |= shape.fill.type is not None or shape.line.fill.type is not None
            elif shape.shape_type != MSO_SHAPE_TYPE.GROUP and not shape.is_placeholder:
                has_nontext = True
            for frame in _shape_text_frames(shape):
                if frame.text.strip():
                    text.append(frame.text.strip().replace("\v", "\n"))
                if shape.has_chart:
                    _font_and_size(frame, fonts, float("inf"), float("inf"))

        issue_details = (
            (not (text or pictures or tables or charts or has_nontext), "empty_slide", "is empty"),
            (not title, "no_title", "has no title"),
            (overflow, "overflow", "has text likely to overflow its bounds"),
        )
        for applies, code, message in issue_details:
            if applies:
                issues.append({
                    "severity": "warning", "slide": index, "code": code,
                    "message": f"Slide {index} {message}.",
                })

        slides.append({
            "index": index,
            "layout": _layout_name(slide),
            "title": title,
            "text_preview": "\n".join(text)[:500],
            "shape_count": len(shapes),
            "picture_count": pictures,
            "table_count": tables,
            "chart_count": charts,
            "notes": "\n".join(frame.text for frame in _notes_frames(slide) if frame.text.strip()),
            "overflow_risk": overflow,
            "hidden": slide._element.get("show") in {"0", "false"},
        })

    return {
        "ok": True,
        "file": str(source),
        "bytes": source.stat().st_size,
        "metadata": {
            "title": core.title or "",
            "author": core.author or "",
            "subject": core.subject or "",
            "keywords": core.keywords or "",
            "created": core.created.isoformat() if core.created else None,
            "modified": core.modified.isoformat() if core.modified else None,
        },
        "slide_size": {"width_in": round(deck.slide_width.inches, 3), "height_in": round(deck.slide_height.inches, 3)},
        "slide_count": len(slides),
        "slides": slides,
        "fonts": sorted(fonts, key=str.casefold),
        "issues": issues,
    }


def verify_deck(path: Path, *, outdir: Path | None = None, dpi: int = 144) -> dict:
    source = path.expanduser().resolve()
    report = Report(str(source))
    try:
        inspection = inspect_deck(source)
    except Exception as exc:
        report.error("presentation_opens", str(exc))
        return report.as_dict()

    count = inspection["slide_count"]
    report.check("presentation_opens", True, "python-pptx opened the file")
    report.check("has_slides", count > 0, f"{count} slide(s)")
    for issue in inspection["issues"]:
        report.warn(issue["code"], issue["message"])
    report.extra.update(inspection=inspection, slide_count=count)
    target = outdir.expanduser().resolve() if outdir is not None else source.parent / ".render" / source.stem
    try:
        rendered = render_artifact(source, target, kind="pptx", dpi=dpi, keep_pdf=False)
        pages = verify_pages(rendered["pages"])
        report.checks.extend(pages["checks"])
        report.warnings.extend(pages["warnings"])
        page_count = rendered["page_count"]
        visible_count = sum(not slide["hidden"] for slide in inspection["slides"])
        report.check(
            "slide_page_count", page_count in {count, visible_count},
            f"{page_count} rendered page(s), {count} slide(s), {visible_count} visible",
        )
        report.extra["render"] = {
            "ok": True,
            "backend": rendered["backend"], "page_count": page_count, "outdir": rendered["outdir"],
        }
    except Exception as exc:
        report.error("render", str(exc))
        if isinstance(exc, ArtifactError) and exc.details:
            report.errors[-1]["details"] = exc.details
    return report.as_dict()
