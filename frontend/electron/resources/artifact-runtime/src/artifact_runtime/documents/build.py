from __future__ import annotations

import os
import re
from datetime import UTC, datetime
from pathlib import Path

from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_ALIGN_VERTICAL, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_TAB_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor
from PIL import Image

from artifact_runtime.common.colors import contrast_text
from artifact_runtime.common.files import ensure_parent
from artifact_runtime.common.hyper_office import hyper_mark_office_direction
from artifact_runtime.common.hyper_office_direction import hyper_is_hebrew
from artifact_runtime.documents.xml import (
    add_field,
    clear_body,
    clear_table_borders,
    paragraph_alignment,
    set_alt_text,
    set_cant_split,
    set_cell_margins,
    set_cell_vertical_alignment,
    set_paragraph_page_break_before,
    set_repeat_table_header,
    set_run_font,
    set_run_shading,
    set_style_font,
    set_table_borders,
    set_table_fixed_layout,
    set_update_fields,
    shade_cell,
    shade_paragraph,
)
from artifact_runtime.errors import ArtifactError
from artifact_runtime.specs import (
    BulletsBlock,
    CodeBlock,
    DocumentSpec,
    HeadingBlock,
    ImageBlock,
    KeyValueBlock,
    NumberedBlock,
    ParagraphBlock,
    QuoteBlock,
    SpacerBlock,
    TableBlock,
    Theme,
)
from artifact_runtime.theme import extract_docx_theme

PAGE_SIZES = {
    "letter": (8.5, 11.0),
    "a4": (8.27, 11.69),
    "legal": (8.5, 14.0),
}
INLINE_RE = re.compile(r"(\*\*\*.+?\*\*\*|\*\*.+?\*\*|\*.+?\*|`.+?`)")


def _hex(value: str) -> str:
    return value.lstrip("#").upper()


def resolve_theme(theme: Theme, template: Path | None) -> Theme:
    if template is None:
        return theme
    extracted = extract_docx_theme(template)
    payload = theme.model_dump()
    explicit = theme.model_fields_set
    for field in Theme.model_fields:
        if field in explicit:
            continue
        if field in extracted and extracted[field] is not None:
            payload[field] = extracted[field]
    if isinstance(payload.get("margins_in"), list):
        payload["margins_in"] = tuple(payload["margins_in"])
    return Theme.model_validate(payload)


def _style(doc, name: str, *, base: str = "Normal"):
    try:
        return doc.styles[name]
    except KeyError:
        style = doc.styles.add_style(name, WD_STYLE_TYPE.PARAGRAPH)
        try:
            style.base_style = doc.styles[base]
        except KeyError:
            pass
        return style


def apply_styles(doc, theme: Theme, *, template_mode: bool, explicit: set[str]) -> None:
    body_size = theme.body_size_pt
    body_font = theme.font or "Calibri"
    heading_font = theme.heading_font or body_font

    normal = doc.styles["Normal"]
    if not template_mode or explicit & {"font", "body_size_pt", "text"}:
        set_style_font(
            normal,
            name=theme.font if ("font" in explicit or not template_mode) else None,
            size=body_size if ("body_size_pt" in explicit or not template_mode) else None,
            bold=None,
            italic=None,
            color=theme.text if ("text" in explicit or not template_mode) else None,
        )
    normal.paragraph_format.space_after = Pt(6)
    normal.paragraph_format.line_spacing = 1.15

    title = _style(doc, "Title")
    set_style_font(
        title,
        name=heading_font if not template_mode else None,
        size=30 if not template_mode else None,
        bold=True if not template_mode else None,
        italic=False if not template_mode else None,
        color=theme.text if not template_mode else None,
    )
    if not template_mode:
        title.paragraph_format.space_before = Pt(72)
        title.paragraph_format.space_after = Pt(8)
        title.paragraph_format.keep_with_next = True
    title_ppr = title.element.get_or_add_pPr()
    for border in title_ppr.findall(qn("w:pBdr")):
        title_ppr.remove(border)

    subtitle = _style(doc, "Subtitle")
    set_style_font(
        subtitle,
        name=body_font if not template_mode else None,
        size=13 if not template_mode else None,
        bold=False if not template_mode else None,
        italic=False if not template_mode else None,
        color=theme.muted if not template_mode else None,
    )
    if not template_mode:
        subtitle.paragraph_format.space_after = Pt(24)

    heading_specs = {1: (20, 24, 8), 2: (14, 16, 4), 3: (12, 12, 3), 4: (11, 10, 2)}
    for level, (size, before, after) in heading_specs.items():
        style = _style(doc, f"Heading {level}")
        set_style_font(
            style,
            name=heading_font if not template_mode else None,
            size=size if not template_mode else None,
            bold=True if not template_mode else None,
            italic=False if not template_mode else None,
            color=theme.text if not template_mode else None,
        )
        if not template_mode:
            style.paragraph_format.space_before = Pt(before)
            style.paragraph_format.space_after = Pt(after)
            style.paragraph_format.keep_with_next = True
            style.font.color.rgb = RGBColor.from_string(_hex(theme.text))

    for name in ("List Bullet", "List Number"):
        style = _style(doc, name)
        if not template_mode:
            set_style_font(style, name=body_font, size=body_size, bold=None, italic=None, color=theme.text)
            style.paragraph_format.space_after = Pt(3)
            style.paragraph_format.line_spacing = 1.1

    quote = _style(doc, "Quote")
    if not template_mode:
        set_style_font(quote, name=body_font, size=body_size, bold=None, italic=True, color="#374151")
        quote.paragraph_format.left_indent = Inches(0.3)
        quote.paragraph_format.right_indent = Inches(0.3)
        quote.paragraph_format.space_before = Pt(8)
        quote.paragraph_format.space_after = Pt(8)

    caption = _style(doc, "Caption")
    if not template_mode:
        set_style_font(caption, name=body_font, size=8.5, bold=None, italic=False, color=theme.muted)
        caption.paragraph_format.space_before = Pt(3)
        caption.paragraph_format.space_after = Pt(8)


def apply_page_setup(doc, theme: Theme) -> None:
    width, height = PAGE_SIZES[theme.page_size]
    for section in doc.sections:
        section.page_width = Inches(width)
        section.page_height = Inches(height)
        top, right, bottom, left = theme.margins_in
        section.top_margin = Inches(top)
        section.right_margin = Inches(right)
        section.bottom_margin = Inches(bottom)
        section.left_margin = Inches(left)
        section.header_distance = Inches(0.4)
        section.footer_distance = Inches(0.4)


def _content_width(theme: Theme) -> float:
    width, _ = PAGE_SIZES[theme.page_size]
    return width - theme.margins_in[1] - theme.margins_in[3]


def add_inline(paragraph, text: str, theme: Theme, *, base_size: float | None = None,
               color: str | None = None) -> None:
    size = base_size or theme.body_size_pt
    for part in INLINE_RE.split(text):
        if not part:
            continue
        if part.startswith("***") and part.endswith("***") and len(part) > 6:
            run = paragraph.add_run(part[3:-3])
            run.bold = True
            run.italic = True
            set_run_font(run, name=theme.font, size=size, color=color or theme.text)
        elif part.startswith("**") and part.endswith("**") and len(part) > 4:
            run = paragraph.add_run(part[2:-2])
            run.bold = True
            set_run_font(run, name=theme.font, size=size, color=color or theme.text)
        elif part.startswith("`") and part.endswith("`") and len(part) > 2:
            run = paragraph.add_run(part[1:-1])
            set_run_font(run, name=theme.mono_font, size=size - 0.5, color=color or theme.text)
            set_run_shading(run, "#F3F4F6")
        elif part.startswith("*") and part.endswith("*") and len(part) > 2:
            run = paragraph.add_run(part[1:-1])
            run.italic = True
            set_run_font(run, name=theme.font, size=size, color=color or theme.text)
        else:
            run = paragraph.add_run(part)
            set_run_font(run, name=theme.font, size=size, color=color or theme.text)


def _new_numbering_id(doc) -> int | None:
    try:
        numbering = doc.part.numbering_part.element
    except Exception:  # noqa: BLE001
        return None
    try:
        style = doc.styles["List Number"]
        num_id = style.element.pPr.numPr.numId.val
    except Exception:  # noqa: BLE001
        return None
    abstract_id = None
    for num in numbering.findall(qn("w:num")):
        if num.get(qn("w:numId")) == str(num_id):
            ref = num.find(qn("w:abstractNumId"))
            if ref is not None:
                abstract_id = ref.get(qn("w:val"))
            break
    if abstract_id is None:
        return None
    existing = [
        int(node.get(qn("w:numId")))
        for node in numbering.findall(qn("w:num"))
        if (node.get(qn("w:numId")) or "").isdigit()
    ]
    new_id = max(existing + [0]) + 1
    num = OxmlElement("w:num")
    num.set(qn("w:numId"), str(new_id))
    ref = OxmlElement("w:abstractNumId")
    ref.set(qn("w:val"), abstract_id)
    num.append(ref)
    for level in range(5):
        override = OxmlElement("w:lvlOverride")
        override.set(qn("w:ilvl"), str(level))
        start = OxmlElement("w:startOverride")
        start.set(qn("w:val"), "1")
        override.append(start)
        num.append(override)
    numbering.append(num)
    return new_id


def _set_numbering(paragraph, num_id: int, level: int) -> None:
    p_pr = paragraph._p.get_or_add_pPr()
    num_pr = p_pr.find(qn("w:numPr"))
    if num_pr is None:
        num_pr = OxmlElement("w:numPr")
        p_pr.append(num_pr)
    for old in list(num_pr):
        num_pr.remove(old)
    ilvl = OxmlElement("w:ilvl")
    ilvl.set(qn("w:val"), str(level))
    num_id_node = OxmlElement("w:numId")
    num_id_node.set(qn("w:val"), str(num_id))
    num_pr.append(ilvl)
    num_pr.append(num_id_node)


def _add_heading(doc, block: HeadingBlock, theme: Theme) -> None:
    paragraph = doc.add_paragraph(style=f"Heading {min(block.level, 6)}")
    add_inline(paragraph, block.text, theme)
    if block.page_break_before:
        set_paragraph_page_break_before(paragraph)


def _add_paragraph(doc, block: ParagraphBlock, theme: Theme) -> None:
    paragraph = doc.add_paragraph()
    paragraph.alignment = paragraph_alignment(block.align)
    size = theme.body_size_pt + (1 if block.lead else 0)
    if block.bold_prefix:
        run = paragraph.add_run(block.bold_prefix)
        run.bold = True
        set_run_font(run, name=theme.font, size=size, color=theme.text)
    add_inline(paragraph, block.text, theme, base_size=size)


def _add_bullets(doc, block: BulletsBlock, theme: Theme) -> None:
    style_name = "List Bullet"
    if block.level and f"List Bullet {block.level + 1}" in [s.name for s in doc.styles]:
        style_name = f"List Bullet {block.level + 1}"
    for item in block.items:
        paragraph = doc.add_paragraph(style=style_name)
        paragraph.paragraph_format.left_indent = Inches(0.25 + 0.25 * block.level)
        paragraph.paragraph_format.first_line_indent = Inches(-0.18)
        add_inline(paragraph, item, theme)


def _add_numbered(doc, block: NumberedBlock, theme: Theme) -> None:
    num_id = _new_numbering_id(doc)
    for index, item in enumerate(block.items, start=1):
        paragraph = doc.add_paragraph(style="List Number")
        paragraph.paragraph_format.left_indent = Inches(0.3 + 0.25 * block.level)
        paragraph.paragraph_format.first_line_indent = Inches(-0.22)
        if num_id is not None:
            _set_numbering(paragraph, num_id, block.level)
        else:
            paragraph.style = doc.styles["Normal"]
            run = paragraph.add_run(f"{index}. ")
            set_run_font(run, name=theme.font, size=theme.body_size_pt, color=theme.text)
        add_inline(paragraph, item, theme)


def _infer_align(header: str | None, values: list[str]) -> str:
    cleaned = [value.replace(",", "").replace("$", "").replace("%", "").strip() for value in values]
    numeric = [value for value in cleaned if value]
    if numeric and all(re.fullmatch(r"-?\d+(\.\d+)?", value) for value in numeric):
        return "right"
    if header and len(header) <= 8 and len(values) <= 8:
        return "center"
    return "left"


def _auto_widths(block: TableBlock, available: float) -> list[float]:
    columns = len(block.header) if block.header else len(block.rows[0])
    if block.widths_in:
        widths = list(block.widths_in)
    else:
        weights = []
        for index in range(columns):
            lengths = []
            if block.header:
                lengths.append(len(block.header[index]))
            for row in block.rows:
                lengths.append(len(str(row[index] or "")))
            longest = max(lengths or [1])
            weights.append(max(8, min(42, longest)))
        total = sum(weights)
        widths = [max(0.8, available * weight / total) for weight in weights]
    if sum(widths) > available:
        scale = available / sum(widths)
        widths = [width * scale for width in widths]
    return widths


def _add_table(doc, block: TableBlock, theme: Theme, table_number: int) -> None:
    columns = len(block.header) if block.header else len(block.rows[0])
    total_rows = (1 if block.header else 0) + len(block.rows)
    available = _content_width(theme)
    widths = _auto_widths(block, available)

    if block.caption:
        caption = doc.add_paragraph()
        caption.paragraph_format.space_before = Pt(8)
        caption.paragraph_format.space_after = Pt(4)
        caption.paragraph_format.keep_with_next = True
        run = caption.add_run(f"Table {table_number}. ")
        run.bold = True
        set_run_font(run, name=theme.font, size=8.5, color=theme.muted)
        add_inline(caption, block.caption, theme, base_size=8.5, color=theme.muted)

    table = doc.add_table(rows=total_rows, cols=columns)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    set_table_borders(table, "#D9D9D9", 4)
    set_cell_margins(table, top=70, start=110, bottom=70, end=110)
    set_table_fixed_layout(table, widths)

    header_fill = block.header_fill
    header_color = (
        block.header_color
        if "header_color" in block.model_fields_set
        else contrast_text(header_fill)
    )
    alignments = []
    for index in range(columns):
        values = [str(row[index] or "") for row in block.rows]
        header = block.header[index] if block.header else None
        if block.align:
            alignments.append(block.align[index])
        else:
            alignments.append(_infer_align(header, values))

    for column, width in enumerate(widths):
        for row_index in range(total_rows):
            table.cell(row_index, column).width = int(width * 914400)

    row_offset = 0
    if block.header:
        row = table.rows[0]
        set_repeat_table_header(row)
        set_cant_split(row)
        for column, value in enumerate(block.header):
            cell = row.cells[column]
            shade_cell(cell, header_fill)
            set_cell_vertical_alignment(cell, WD_ALIGN_VERTICAL.CENTER)
            paragraph = cell.paragraphs[0]
            paragraph.alignment = paragraph_alignment("center" if alignments[column] == "right" else alignments[column])
            paragraph.paragraph_format.space_after = Pt(0)
            run = paragraph.add_run(value)
            run.bold = True
            set_run_font(run, name=theme.font, size=block.font_size_pt, color=header_color)
        row_offset = 1

    for row_index, values in enumerate(block.rows):
        row = table.rows[row_index + row_offset]
        set_cant_split(row)
        for column in range(columns):
            cell = row.cells[column]
            set_cell_vertical_alignment(cell, WD_ALIGN_VERTICAL.CENTER)
            if block.zebra and row_index % 2 == 1:
                shade_cell(cell, "#F9FAFB")
            paragraph = cell.paragraphs[0]
            paragraph.alignment = paragraph_alignment(alignments[column])
            paragraph.paragraph_format.space_after = Pt(0)
            paragraph.paragraph_format.line_spacing = 1.0
            value = values[column] if column < len(values) else ""
            text = "" if value is None else str(value)
            add_inline(paragraph, text, theme, base_size=block.font_size_pt, color=theme.text)

    spacer = doc.add_paragraph()
    spacer.paragraph_format.space_after = Pt(0)
    run = spacer.add_run("")
    set_run_font(run, size=4)


def _resolve_image(path: str, base_dir: Path | None, theme: Theme) -> tuple[Path, float]:
    candidate = Path(path).expanduser()
    if not candidate.is_absolute():
        roots = []
        if base_dir:
            roots.append(base_dir)
        roots.append(Path.cwd())
        for root in roots:
            if (root / candidate).exists():
                candidate = root / candidate
                break
    candidate = candidate.resolve()
    if not candidate.exists():
        raise ArtifactError(f"Image not found: {candidate}", code="image_not_found")
    with Image.open(candidate) as image:
        width_px, height_px = image.size
    return candidate, height_px / width_px if width_px else 0.5


def _add_image(doc, block: ImageBlock, theme: Theme, base_dir: Path | None, figure_number: int) -> None:
    path, aspect = _resolve_image(block.path, base_dir, theme)
    width = min(block.width_in, _content_width(theme))
    max_height = PAGE_SIZES[theme.page_size][1] - theme.margins_in[0] - theme.margins_in[2] - 1.2
    if width * aspect > max_height:
        width = max_height / aspect

    paragraph = doc.add_paragraph()
    paragraph.alignment = paragraph_alignment("center")
    paragraph.paragraph_format.space_before = Pt(6)
    paragraph.paragraph_format.space_after = Pt(3)
    paragraph.paragraph_format.keep_with_next = bool(block.caption)
    run = paragraph.add_run()
    shape = run.add_picture(str(path), width=Inches(width))
    set_alt_text(shape, block.caption or path.stem, block.alt or block.caption or path.stem)

    if block.caption:
        caption = doc.add_paragraph()
        caption.alignment = paragraph_alignment("center")
        caption.paragraph_format.space_after = Pt(10)
        run = caption.add_run(f"Figure {figure_number}. ")
        run.bold = True
        set_run_font(run, name=theme.font, size=8.5, color=theme.muted)
        add_inline(caption, block.caption, theme, base_size=8.5, color=theme.muted)


def _add_quote(doc, block: QuoteBlock, theme: Theme) -> None:
    paragraph = doc.add_paragraph(style="Quote")
    add_inline(paragraph, block.text, theme, base_size=theme.body_size_pt + 0.5)
    if block.attribution:
        attribution = doc.add_paragraph()
        attribution.alignment = paragraph_alignment("right")
        attribution.paragraph_format.space_before = Pt(0)
        run = attribution.add_run(f"- {block.attribution}")
        set_run_font(run, name=theme.font, size=8.5, color=theme.muted)


# w:pPr children that follow w:bidi in the schema sequence.
_AFTER_BIDI = (
    "w:adjustRightInd", "w:snapToGrid", "w:spacing", "w:ind", "w:contextualSpacing",
    "w:mirrorIndents", "w:suppressOverlap", "w:jc", "w:textDirection", "w:textAlignment",
    "w:textboxTightWrap", "w:outlineLvl", "w:divId", "w:cnfStyle", "w:rPr", "w:sectPr",
    "w:pPrChange",
)


def _add_code(doc, block: CodeBlock, theme: Theme) -> None:
    if block.caption:
        caption = doc.add_paragraph()
        caption.paragraph_format.space_before = Pt(6)
        caption.paragraph_format.space_after = Pt(2)
        caption.paragraph_format.keep_with_next = True
        add_inline(caption, block.caption, theme, base_size=8.5, color=theme.muted)
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.left_indent = Inches(0.12)
    paragraph.paragraph_format.right_indent = Inches(0.12)
    paragraph.paragraph_format.space_before = Pt(4)
    paragraph.paragraph_format.space_after = Pt(8)
    paragraph.paragraph_format.line_spacing = 1.0
    shade_paragraph(paragraph, "#F3F4F6")
    # Code reads left to right, even with Hebrew comments or strings in it.
    bidi = OxmlElement("w:bidi")
    bidi.set(qn("w:val"), "0")
    paragraph._p.get_or_add_pPr().insert_element_before(bidi, *_AFTER_BIDI)
    lines = block.text.split("\n")
    for index, line in enumerate(lines):
        run = paragraph.add_run(line)
        set_run_font(run, name=theme.mono_font, size=8.5, color="#1F2937")
        if index < len(lines) - 1:
            run.add_break()


def _add_keyvalue(doc, block: KeyValueBlock, theme: Theme) -> None:
    if block.columns == 1:
        for item in block.items:
            paragraph = doc.add_paragraph()
            paragraph.paragraph_format.space_after = Pt(2)
            run = paragraph.add_run(f"{item.label}: ")
            run.bold = True
            set_run_font(run, name=theme.font, size=9.5, color=theme.text)
            add_inline(paragraph, item.value, theme, base_size=9.5)
        return
    available = _content_width(theme)
    widths = [min(1.7, available * 0.3), available - min(1.7, available * 0.3)]
    table = doc.add_table(rows=len(block.items), cols=2)
    table.autofit = False
    clear_table_borders(table)
    set_cell_margins(table, top=30, start=0, bottom=30, end=80)
    set_table_fixed_layout(table, widths)
    for index, item in enumerate(block.items):
        label_cell, value_cell = table.rows[index].cells
        label_paragraph = label_cell.paragraphs[0]
        label_paragraph.paragraph_format.space_after = Pt(0)
        run = label_paragraph.add_run(item.label)
        run.bold = True
        set_run_font(run, name=theme.font, size=9, color=theme.muted)
        value_paragraph = value_cell.paragraphs[0]
        value_paragraph.paragraph_format.space_after = Pt(0)
        add_inline(value_paragraph, item.value, theme, base_size=9.5)


def _add_spacer(doc, block: SpacerBlock) -> None:
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.space_before = Pt(block.height_pt)
    paragraph.paragraph_format.space_after = Pt(0)
    run = paragraph.add_run("")
    set_run_font(run, size=1)


def _clear_container(container) -> None:
    element = container._element
    for child in list(element):
        if child.tag == qn("w:p"):
            element.remove(child)
    container.add_paragraph()


def _configure_header_footer(section, spec_header, spec_footer, theme: Theme) -> None:
    content_width = _content_width(theme)
    if spec_header:
        header = section.header
        header.is_linked_to_previous = False
        _clear_container(header)
        paragraph = header.paragraphs[0]
        paragraph.paragraph_format.tab_stops.add_tab_stop(
            Inches(content_width), WD_TAB_ALIGNMENT.RIGHT
        )
        if spec_header.text:
            run = paragraph.add_run(spec_header.text)
            set_run_font(run, name=theme.font, size=8.5, color=theme.muted)
        if spec_header.page_number:
            if spec_header.text:
                paragraph.add_run("\t")
            add_field(
                paragraph,
                " PAGE ",
                font=theme.font,
                size=8.5,
                color=theme.muted,
            )
    if spec_footer:
        footer = section.footer
        footer.is_linked_to_previous = False
        _clear_container(footer)
        paragraph = footer.paragraphs[0]
        paragraph.paragraph_format.tab_stops.add_tab_stop(
            Inches(content_width), WD_TAB_ALIGNMENT.RIGHT
        )
        if spec_footer.text:
            run = paragraph.add_run(spec_footer.text)
            set_run_font(run, name=theme.font, size=8.5, color=theme.muted)
        if spec_footer.page_number:
            if spec_footer.text:
                paragraph.add_run("\t")
            add_field(
                paragraph,
                " PAGE ",
                font=theme.font,
                size=8.5,
                color=theme.muted,
            )
            # A Hebrew footer reads right to left, where "3 of 4" would show as "4 of 3". It is
            # Hebrew, like its paragraph direction, when most of its letters are.
            letters = [char for char in spec_footer.text or "" if char.isalpha()]
            hebrew = 2 * sum(hyper_is_hebrew(char) for char in letters) > len(letters)
            run = paragraph.add_run(" \u05de\u05ea\u05d5\u05da " if hebrew else " of ")
            set_run_font(run, name=theme.font, size=8.5, color=theme.muted)
            add_field(
                paragraph,
                " NUMPAGES ",
                font=theme.font,
                size=8.5,
                color=theme.muted,
            )


def _add_cover(doc, spec: DocumentSpec, theme: Theme) -> None:
    for _ in range(2):
        doc.add_paragraph()
    if spec.subject:
        kicker = doc.add_paragraph()
        kicker.paragraph_format.space_after = Pt(10)
        run = kicker.add_run(spec.subject.upper())
        run.bold = True
        set_run_font(run, name=theme.font, size=9.5, color=theme.accent)
    title = doc.add_paragraph(style="Title")
    add_inline(title, spec.title, theme, base_size=30)
    if spec.subtitle:
        subtitle = doc.add_paragraph(style="Subtitle")
        add_inline(subtitle, spec.subtitle, theme, base_size=13, color=theme.muted)
    metadata_parts = [part for part in (spec.author, spec.date) if part]
    if metadata_parts:
        metadata = doc.add_paragraph()
        metadata.paragraph_format.space_before = Pt(28)
        run = metadata.add_run("  |  ".join(metadata_parts))
        set_run_font(run, name=theme.font, size=9.5, color=theme.muted)
    doc.add_page_break()


def _add_body_date(doc, spec: DocumentSpec, theme: Theme):
    """Without a cover the date has no other place, so it opens the body."""
    if not spec.date or spec.cover:
        return None
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.space_after = Pt(12)
    run = paragraph.add_run(spec.date)
    set_run_font(run, name=theme.font, size=theme.body_size_pt, color=theme.text)
    return paragraph


def _drop_repeated_date(doc, paragraph, date: str | None) -> None:
    """Removes the added date line when the visible body text already shows that date."""
    if paragraph is None or not date:
        return
    pattern = re.compile(rf"(?<!\w){re.escape(date)}(?!\w)")
    texts = [other.text for other in doc.paragraphs if other._p is not paragraph._p]
    texts += [cell.text for table in doc.tables for row in table.rows for cell in row.cells]
    if any(pattern.search(text) for text in texts):
        paragraph._p.getparent().remove(paragraph._p)


def _unused_fields(spec: DocumentSpec) -> list[dict]:
    """Spec fields that only a cover shows; without one they would be left out silently."""
    if spec.cover or not spec.subtitle:
        return []
    return [
        {
            "name": "unused_field",
            "field": "subtitle",
            "detail": "The subtitle is shown only on a cover page and cover is false, so it is not in the "
            "document. Add it as a paragraph block or set cover to true.",
        }
    ]


def _add_toc(doc, theme: Theme) -> None:
    heading = doc.add_paragraph()
    heading.paragraph_format.space_after = Pt(10)
    run = heading.add_run("Contents")
    run.bold = True
    set_run_font(run, name=theme.font, size=12, color=theme.text)
    field = doc.add_paragraph()
    add_field(
        field,
        ' TOC \\o "1-3" \\h \\z \\u ',
        placeholder="Update this field in Word (F9) to build the table of contents.",
        font=theme.font,
        size=10,
        color=theme.muted,
    )
    doc.add_page_break()


def build_document(
    spec: DocumentSpec,
    output: Path,
    *,
    template: Path | None = None,
    base_dir: Path | None = None,
) -> dict:
    output = output.expanduser().resolve()
    ensure_parent(output)
    template = template.expanduser().resolve() if template else None
    if template and not template.exists():
        raise ArtifactError(f"Template not found: {template}", code="file_not_found")
    if template and template.suffix.lower() not in {".docx", ".dotx"}:
        raise ArtifactError("Document templates must be .docx or .dotx files.", code="invalid_template")

    if template:
        doc = Document(str(template))
        clear_body(doc)
    else:
        doc = Document()

    theme = resolve_theme(spec.theme, template)
    explicit = set(spec.theme.model_fields_set)
    apply_styles(doc, theme, template_mode=template is not None, explicit=explicit)
    if template is None or explicit & {"page_size", "margins_in"}:
        apply_page_setup(doc, theme)

    if spec.cover and doc.sections:
        doc.sections[0].different_first_page_header_footer = True
    _configure_header_footer(doc.sections[0], spec.header, spec.footer, theme)

    date_paragraph = None
    if spec.cover:
        _add_cover(doc, spec, theme)
    else:
        date_paragraph = _add_body_date(doc, spec, theme)
    if spec.toc:
        _add_toc(doc, theme)

    table_number = 0
    figure_number = 0
    for block in spec.blocks:
        if isinstance(block, HeadingBlock):
            _add_heading(doc, block, theme)
        elif isinstance(block, ParagraphBlock):
            _add_paragraph(doc, block, theme)
        elif isinstance(block, BulletsBlock):
            _add_bullets(doc, block, theme)
        elif isinstance(block, NumberedBlock):
            _add_numbered(doc, block, theme)
        elif isinstance(block, TableBlock):
            table_number += 1
            _add_table(doc, block, theme, table_number)
        elif isinstance(block, ImageBlock):
            figure_number += 1
            _add_image(doc, block, theme, base_dir, figure_number)
        elif isinstance(block, QuoteBlock):
            _add_quote(doc, block, theme)
        elif isinstance(block, CodeBlock):
            _add_code(doc, block, theme)
        elif isinstance(block, KeyValueBlock):
            _add_keyvalue(doc, block, theme)
        elif isinstance(block, SpacerBlock):
            _add_spacer(doc, block)
        else:
            paragraph = doc.add_paragraph()
            paragraph.add_run(" ")
            doc.add_page_break()

    _drop_repeated_date(doc, date_paragraph, spec.date)
    set_update_fields(doc)

    properties = doc.core_properties
    properties.title = spec.title
    # python-docx's blank document says it was made by python-docx on 2013-12-23; this file is new now.
    library_author = properties.author == "python-docx"
    properties.author = spec.author or ("" if library_author else properties.author) or ""
    if properties.comments == "generated by python-docx":
        properties.comments = ""
    now = datetime.now(UTC).replace(microsecond=0)
    properties.created = now
    properties.modified = now
    properties.subject = spec.subject or ""
    properties.keywords = ", ".join(spec.keywords)
    properties.last_modified_by = spec.author or ""
    properties.revision = max(1, int(properties.revision or 1))

    temp = output.with_name(output.stem + ".building" + output.suffix)
    try:
        doc.save(str(temp))
        hyper_mark_office_direction(temp, kind="docx")
        os.replace(temp, output)
    finally:
        temp.unlink(missing_ok=True)

    words = 0
    for paragraph in doc.paragraphs:
        words += len(re.findall(r"\b\w+\b", paragraph.text))
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                words += len(re.findall(r"\b\w+\b", cell.text))
    result = {
        "ok": True,
        "output": str(output),
        "bytes": output.stat().st_size,
        "template": str(template) if template else None,
        "theme": theme.model_dump(),
        "stats": {
            "blocks": len(spec.blocks),
            "images": len(doc.inline_shapes),
            "sections": len(doc.sections),
            "tables": len(doc.tables),
            "words": words,
        },
    }
    warnings = _unused_fields(spec)
    if warnings:
        result["warnings"] = warnings
    return result
