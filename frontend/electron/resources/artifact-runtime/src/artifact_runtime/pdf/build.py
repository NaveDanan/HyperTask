from __future__ import annotations

import re
from pathlib import Path

from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4, LEGAL, LETTER
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import inch
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import (
    BaseDocTemplate,
    Frame,
    Image,
    KeepTogether,
    LongTable,
    NextPageTemplate,
    PageBreak,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
    XPreformatted,
)

from artifact_runtime.common.colors import contrast_text
from artifact_runtime.common.files import ensure_parent
from artifact_runtime.common.textfit import font_path
from artifact_runtime.errors import ArtifactError
from artifact_runtime.specs import (
    BulletsBlock,
    CodeBlock,
    HeadingBlock,
    ImageBlock,
    KeyValueBlock,
    NumberedBlock,
    ParagraphBlock,
    PdfSpec,
    QuoteBlock,
    SpacerBlock,
    TableBlock,
    Theme,
)

PAGE_SIZES = {"letter": LETTER, "a4": A4, "legal": LEGAL}
BASE_FONTS = {
    "helvetica": ("Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"),
    "times": ("Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"),
    "courier": ("Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"),
}
ALIGNMENTS = {"left": TA_LEFT, "center": TA_CENTER, "right": TA_RIGHT, "justify": TA_JUSTIFY}
_registered: dict[str, tuple[str, str, str, str]] = {}


def _variant(path: Path, suffixes: list[str]) -> Path | None:
    stem = path.stem
    for suffix in suffixes:
        candidate = path.with_name(f"{stem}{suffix}{path.suffix}")
        if candidate.exists():
            return candidate
    return None


def _register_family(name: str | None) -> tuple[str, str, str, str]:
    if not name:
        return BASE_FONTS["helvetica"]
    key = name.strip().lower()
    if key in BASE_FONTS:
        return BASE_FONTS[key]
    if key in _registered:
        return _registered[key]
    path = font_path(name)
    if not path:
        return ("Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique")
    regular_path = Path(path)
    bold_path = _variant(regular_path, ["b", "bd", "-Bold", " Bold"])
    italic_path = _variant(regular_path, ["i", "it", "-Italic", " Italic"])
    bold_italic_path = _variant(regular_path, ["bi", "z", "bi", "-BoldItalic"])
    alias = "Artifact-" + re.sub(r"[^A-Za-z0-9]+", "", name)
    try:
        family = {
            "normal": alias,
            "bold": alias + "-Bold",
            "italic": alias + "-Italic",
            "boldItalic": alias + "-BoldItalic",
        }
        pdfmetrics.registerFont(TTFont(family["normal"], str(regular_path)))
        pdfmetrics.registerFont(
            TTFont(family["bold"], str(bold_path if bold_path else regular_path))
        )
        pdfmetrics.registerFont(
            TTFont(family["italic"], str(italic_path if italic_path else regular_path))
        )
        pdfmetrics.registerFont(
            TTFont(
                family["boldItalic"],
                str(bold_italic_path if bold_italic_path else (bold_path or regular_path)),
            )
        )
        pdfmetrics.registerFontFamily(
            alias,
            normal=family["normal"],
            bold=family["bold"],
            italic=family["italic"],
            boldItalic=family["boldItalic"],
        )
        result = (family["normal"], family["bold"], family["italic"], family["boldItalic"])
        _registered[key] = result
        return result
    except Exception:  # noqa: BLE001 - fall back to built-in fonts
        return ("Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique")


def _inline(text: str) -> str:
    escaped = (
        text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    )
    escaped = re.sub(r"\*\*\*(.+?)\*\*\*", r"<b><i>\1</i></b>", escaped)
    escaped = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", escaped)
    escaped = re.sub(r"\*(.+?)\*", r"<i>\1</i>", escaped)
    escaped = re.sub(r"`(.+?)`", r"<font face='Courier'>\1</font>", escaped)
    return escaped


def _hex(value: str):
    return colors.HexColor(value)


def _styles(theme: Theme):
    regular, bold, italic, _ = _register_family(theme.font)
    heading_regular, heading_bold, heading_italic, _ = _register_family(
        theme.heading_font or theme.font
    )
    mono_family = _register_family("Consolas" if Path(r"C:\Windows\Fonts\consola.ttf").exists() else None)
    mono = mono_family[0]
    base = theme.body_size_pt
    common = {
        "textColor": _hex(theme.text),
        "fontName": regular,
    }
    styles = {
        "body": ParagraphStyle(
            "body",
            fontSize=base,
            leading=base * 1.4,
            spaceAfter=7,
            **common,
        ),
        "lead": ParagraphStyle(
            "lead",
            parent=None,
            fontSize=base + 1,
            leading=(base + 1) * 1.4,
            spaceAfter=9,
            **common,
        ),
        "title": ParagraphStyle(
            "title",
            fontName=heading_bold,
            fontSize=27,
            leading=32,
            textColor=_hex(theme.text),
            spaceAfter=8,
        ),
        "subtitle": ParagraphStyle(
            "subtitle",
            fontName=heading_regular,
            fontSize=13,
            leading=18,
            textColor=_hex(theme.muted),
            spaceAfter=22,
        ),
        "kicker": ParagraphStyle(
            "kicker",
            fontName=heading_bold,
            fontSize=9.5,
            leading=13,
            textColor=_hex(theme.accent),
            spaceAfter=10,
        ),
        "meta": ParagraphStyle(
            "meta",
            fontName=regular,
            fontSize=9.5,
            leading=14,
            textColor=_hex(theme.muted),
        ),
        "caption": ParagraphStyle(
            "caption",
            fontName=regular,
            fontSize=8.5,
            leading=11,
            textColor=_hex(theme.muted),
            spaceBefore=3,
            spaceAfter=8,
        ),
        "quote": ParagraphStyle(
            "quote",
            fontName=italic,
            fontSize=base + 0.5,
            leading=(base + 0.5) * 1.4,
            textColor=colors.HexColor("#374151"),
            leftIndent=18,
            rightIndent=18,
            spaceBefore=8,
            spaceAfter=4,
        ),
        "attribution": ParagraphStyle(
            "attribution",
            fontName=regular,
            fontSize=8.5,
            leading=12,
            textColor=_hex(theme.muted),
            alignment=TA_RIGHT,
            spaceAfter=8,
        ),
        "code": ParagraphStyle(
            "code",
            fontName=mono,
            fontSize=8.5,
            leading=11,
            textColor=colors.HexColor("#1F2937"),
            backColor=colors.HexColor("#F3F4F6"),
            borderPadding=6,
            leftIndent=6,
            rightIndent=6,
            spaceBefore=4,
            spaceAfter=8,
        ),
        "table_header": ParagraphStyle(
            "table_header",
            fontName=bold,
            fontSize=8.5,
            leading=10.5,
            textColor=colors.white,
        ),
        "table_cell": ParagraphStyle(
            "table_cell",
            fontName=regular,
            fontSize=8.5,
            leading=10.5,
            textColor=_hex(theme.text),
        ),
        "table_cell_center": ParagraphStyle(
            "table_cell_center",
            parent=None,
            fontName=regular,
            fontSize=8.5,
            leading=10.5,
            textColor=_hex(theme.text),
            alignment=TA_CENTER,
        ),
        "table_cell_right": ParagraphStyle(
            "table_cell_right",
            parent=None,
            fontName=regular,
            fontSize=8.5,
            leading=10.5,
            textColor=_hex(theme.text),
            alignment=TA_RIGHT,
        ),
    }
    for level, size in ((1, 18), (2, 14), (3, 12), (4, 11), (5, 10.5), (6, 10.5)):
        styles[f"h{level}"] = ParagraphStyle(
            f"h{level}",
            fontName=heading_bold,
            fontSize=size,
            leading=size * 1.25,
            textColor=_hex(theme.text),
            spaceBefore=16 if level == 1 else 12,
            spaceAfter=6 if level <= 2 else 4,
            keepWithNext=True,
        )
    for level in range(5):
        styles[f"bullet{level}"] = ParagraphStyle(
            f"bullet{level}",
            fontName=regular,
            fontSize=base,
            leading=base * 1.35,
            textColor=_hex(theme.text),
            leftIndent=14 + level * 16,
            bulletIndent=2 + level * 16,
            spaceAfter=2,
        )
    return styles, (regular, bold, italic, _), mono


def _page_size(theme: Theme):
    return PAGE_SIZES[theme.page_size]


def _content_width(theme: Theme) -> float:
    width, _ = _page_size(theme)
    return width - (theme.margins_in[1] + theme.margins_in[3]) * inch


def _add_paragraph(paragraph, text: str, styles, block: ParagraphBlock | None = None):
    style = styles["lead"] if block and block.lead else styles["body"]
    if block and block.align:
        style = ParagraphStyle(
            "body_" + block.align,
            parent=style,
            alignment=ALIGNMENTS[block.align],
        )
    if block and block.bold_prefix:
        paragraph.append(
            Paragraph(f"<b>{_inline(block.bold_prefix)}</b> {_inline(text)}", style)
        )
    else:
        paragraph.append(Paragraph(_inline(text), style))


def _table(block: TableBlock, theme: Theme, styles, table_number: int, available: float):
    columns = len(block.header) if block.header else len(block.rows[0])
    if block.widths_in:
        widths = [width * inch for width in block.widths_in]
    else:
        weights = []
        for index in range(columns):
            lengths = []
            if block.header:
                lengths.append(len(block.header[index]))
            for row in block.rows:
                lengths.append(len(str(row[index] or "")))
            weights.append(max(8, min(42, max(lengths or [1]))))
        total = sum(weights)
        widths = [available * weight / total for weight in weights]

    data = []
    if block.header:
        data.append([Paragraph(_inline(value), styles["table_header"]) for value in block.header])
    for row in block.rows:
        cells = []
        for index in range(columns):
            value = row[index] if index < len(row) else ""
            text = "" if value is None else str(value)
            align = block.align[index] if block.align else "left"
            style_name = {"center": "table_cell_center", "right": "table_cell_right"}.get(
                align, "table_cell"
            )
            cells.append(Paragraph(_inline(text), styles[style_name]))
        data.append(cells)

    table = LongTable(data, colWidths=widths, repeatRows=1 if block.header else 0, hAlign="LEFT")
    commands = [
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#D9D9D9")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]
    if block.header:
        commands.append(("BACKGROUND", (0, 0), (-1, 0), _hex(block.header_fill)))
        commands.append(("TEXTCOLOR", (0, 0), (-1, 0), _hex(contrast_text(block.header_fill))))
    if block.zebra:
        for index in range(1 if block.header else 0, len(data)):
            if index % 2 == 0:
                commands.append(("BACKGROUND", (0, index), (-1, index), colors.HexColor("#F9FAFB")))
    table.setStyle(TableStyle(commands))

    story = []
    if block.caption:
        story.append(
            Paragraph(f"<b>Table {table_number}.</b> {_inline(block.caption)}", styles["caption"])
        )
    story.append(table)
    story.append(Spacer(1, 8))
    return story


class NumberedCanvas(canvas.Canvas):
    def __init__(self, *args, page_number_drawer=None, **kwargs):
        self._page_number_drawer = page_number_drawer
        self._saved_page_states = []
        super().__init__(*args, **kwargs)

    def showPage(self):
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        total = len(self._saved_page_states)
        for index, state in enumerate(self._saved_page_states, start=1):
            self.__dict__.update(state)
            if self._page_number_drawer:
                self._page_number_drawer(self, index, total)
            canvas.Canvas.showPage(self)
        canvas.Canvas.save(self)


def build_pdf(spec: PdfSpec, output: Path, *, base_dir: Path | None = None) -> dict:
    output = output.expanduser().resolve()
    ensure_parent(output)
    theme = spec.theme
    page_size = _page_size(theme)
    width, height = page_size
    left = theme.margins_in[3] * inch
    right = theme.margins_in[1] * inch
    top = theme.margins_in[0] * inch
    bottom = theme.margins_in[2] * inch
    frame = Frame(
        left,
        bottom,
        width - left - right,
        height - top - bottom,
        id="body",
        leftPadding=0,
        rightPadding=0,
        topPadding=0,
        bottomPadding=0,
    )
    styles, (regular, bold, italic, _), mono = _styles(theme)

    def draw_header_footer(canvas_obj, doc):
        canvas_obj.saveState()
        canvas_obj.setFillColor(_hex(theme.muted))
        canvas_obj.setFont(regular, 8.5)
        if spec.header:
            if spec.header.text:
                canvas_obj.drawString(left, height - top * 0.5, spec.header.text)
            if spec.header.page_number:
                canvas_obj.drawRightString(width - right, height - top * 0.5, str(doc.page))
        if spec.footer:
            if spec.footer.text:
                canvas_obj.drawString(left, bottom * 0.45, spec.footer.text)
            if spec.footer.page_number and not spec.header.page_number:
                canvas_obj.drawRightString(width - right, bottom * 0.45, f"Page {doc.page}")
        canvas_obj.restoreState()

    def draw_cover(canvas_obj, doc):
        canvas_obj.saveState()
        canvas_obj.restoreState()

    body_template = PageTemplate(
        id="body", frames=[frame], onPage=draw_header_footer, pagesize=page_size
    )
    cover_template = PageTemplate(id="cover", frames=[frame], onPage=draw_cover, pagesize=page_size)
    doc = BaseDocTemplate(
        str(output),
        pagesize=page_size,
        leftMargin=left,
        rightMargin=right,
        topMargin=top,
        bottomMargin=bottom,
        title=spec.title,
        author=spec.author or "",
        subject=spec.subject or "",
        keywords=", ".join(spec.keywords),
        creator="Artifact Runtime",
    )
    doc.addPageTemplates([cover_template, body_template] if spec.cover else [body_template])

    story = []
    if spec.cover:
        story.append(Spacer(1, 1.4 * inch))
        if spec.subject:
            story.append(Paragraph(_inline(spec.subject.upper()), styles["kicker"]))
        story.append(Paragraph(_inline(spec.title), styles["title"]))
        if spec.subtitle:
            story.append(Paragraph(_inline(spec.subtitle), styles["subtitle"]))
        meta = "  |  ".join(part for part in (spec.author, spec.date) if part)
        if meta:
            story.append(Spacer(1, 0.2 * inch))
            story.append(Paragraph(meta, styles["meta"]))
        story.append(NextPageTemplate("body"))
        story.append(PageBreak())

    table_number = 0
    figure_number = 0
    for block in spec.blocks:
        if isinstance(block, HeadingBlock):
            story.append(Paragraph(_inline(block.text), styles[f"h{min(block.level, 6)}"]))
        elif isinstance(block, ParagraphBlock):
            _add_paragraph(story, block.text, styles, block)
        elif isinstance(block, BulletsBlock):
            for item in block.items:
                story.append(
                    Paragraph(
                        _inline(item),
                        styles[f"bullet{min(block.level, 4)}"],
                        bulletText="•",
                    )
                )
            story.append(Spacer(1, 3))
        elif isinstance(block, NumberedBlock):
            for index, item in enumerate(block.items, start=1):
                story.append(
                    Paragraph(
                        _inline(item),
                        styles[f"bullet{min(block.level, 4)}"],
                        bulletText=f"{index}.",
                    )
                )
            story.append(Spacer(1, 3))
        elif isinstance(block, TableBlock):
            table_number += 1
            story.extend(_table(block, theme, styles, table_number, _content_width(theme)))
        elif isinstance(block, ImageBlock):
            figure_number += 1
            candidate = Path(block.path).expanduser()
            if not candidate.is_absolute():
                roots = [base_dir] if base_dir else []
                roots.append(Path.cwd())
                for root in roots:
                    if (root / candidate).exists():
                        candidate = root / candidate
                        break
            candidate = candidate.resolve()
            if not candidate.exists():
                raise ArtifactError(f"Image not found: {candidate}", code="image_not_found")
            with PILImage.open(candidate) as image:
                width_px, height_px = image.size
            aspect = height_px / width_px if width_px else 0.5
            image_width = min(block.width_in * inch, _content_width(theme))
            if image_width * aspect > 6.5 * inch:
                image_width = 6.5 * inch / aspect
            flow = Image(str(candidate), width=image_width, height=image_width * aspect)
            flow.hAlign = "CENTER"
            if block.caption:
                story.append(
                    KeepTogether(
                        [
                            flow,
                            Paragraph(
                                f"<b>Figure {figure_number}.</b> {_inline(block.caption)}",
                                styles["caption"],
                            ),
                        ]
                    )
                )
            else:
                story.append(flow)
                story.append(Spacer(1, 8))
        elif isinstance(block, QuoteBlock):
            quote_story = [Paragraph(_inline(block.text), styles["quote"])]
            if block.attribution:
                quote_story.append(
                    Paragraph(f"- {_inline(block.attribution)}", styles["attribution"])
                )
            story.append(KeepTogether(quote_story))
        elif isinstance(block, CodeBlock):
            code_story = []
            if block.caption:
                code_story.append(Paragraph(_inline(block.caption), styles["caption"]))
            code_story.append(XPreformatted(_inline(block.text), styles["code"]))
            story.append(KeepTogether(code_story))
        elif isinstance(block, KeyValueBlock):
            rows = []
            for item in block.items:
                rows.append(
                    [
                        Paragraph(f"<b>{_inline(item.label)}</b>", styles["table_cell"]),
                        Paragraph(_inline(item.value), styles["table_cell"]),
                    ]
                )
            if rows:
                table = Table(rows, colWidths=[1.6 * inch, _content_width(theme) - 1.6 * inch])
                table.setStyle(
                    TableStyle(
                        [
                            ("VALIGN", (0, 0), (-1, -1), "TOP"),
                            ("LEFTPADDING", (0, 0), (-1, -1), 0),
                            ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                            ("TOPPADDING", (0, 0), (-1, -1), 2),
                            ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
                        ]
                    )
                )
                story.append(KeepTogether([table, Spacer(1, 6)]))
        elif isinstance(block, SpacerBlock):
            story.append(Spacer(1, block.height_pt))
        else:
            story.append(PageBreak())

    def number_drawer(canvas_obj, page_number, total):
        if spec.cover and page_number == 1:
            return
        if spec.header and spec.header.page_number:
            return
        if spec.footer and spec.footer.page_number:
            canvas_obj.saveState()
            canvas_obj.setFillColor(_hex(theme.muted))
            canvas_obj.setFont(regular, 8.5)
            canvas_obj.drawRightString(
                width - right, bottom * 0.45, f"Page {page_number} of {total}"
            )
            canvas_obj.restoreState()

    doc.build(
        story,
        canvasmaker=lambda *args, **kwargs: NumberedCanvas(
            *args, page_number_drawer=number_drawer, **kwargs
        ),
    )
    return {
        "ok": True,
        "output": str(output),
        "bytes": output.stat().st_size,
        "pages": doc.page,
        "theme": theme.model_dump(),
        "stats": {
            "blocks": len(spec.blocks),
            "tables": table_number,
            "images": figure_number,
        },
    }
