from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass
from io import BytesIO
from math import ceil, isfinite, sqrt
from pathlib import Path

from PIL import Image, ImageOps
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LABEL_POSITION, XL_LEGEND_POSITION
from pptx.enum.shapes import PP_PLACEHOLDER
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.oxml.xmlchemy import OxmlElement
from pptx.presentation import Presentation as Deck
from pptx.slide import Slide
from pptx.table import _Cell
from pptx.text.text import Font, TextFrame, _Paragraph
from pptx.util import Inches, Pt

from artifact_runtime.common.colors import hex_to_rgb, luminance, palette
from artifact_runtime.common.files import atomic_write_bytes, ensure_parent, require_file
from artifact_runtime.common.hyper_office import hyper_mark_office_direction
from artifact_runtime.common.image import require_image
from artifact_runtime.common.textfit import _text_width, wrap_lines
from artifact_runtime.errors import SpecError
from artifact_runtime.specs import (
    Bullet,
    ChartData,
    DeckTheme,
    PresentationSpec,
    SlideImage,
    SlideSpec,
    SlideTable,
)
from artifact_runtime.theme import extract_pptx_theme, theme_fields

_LAYOUT_NAME_PREFIX = "Artifact Runtime: "
_TITLE_NAME = "Slide Title"
_FOOTER_NAME = "Slide Number"
_THEME_EXTENSION = "{CDDEFFB0-B10F-401D-A36A-46D3E1372B6D}"
_THEME_TAG = "{urn:artifact-runtime:presentation}theme"
_LINE_SPACING = 1.2
_CHART_TYPES = {
    "bar": XL_CHART_TYPE.BAR_CLUSTERED,
    "column": XL_CHART_TYPE.COLUMN_CLUSTERED,
    "line": XL_CHART_TYPE.LINE_MARKERS,
    "pie": XL_CHART_TYPE.PIE,
}


@dataclass(frozen=True)
class _Box:
    left: float
    top: float
    width: float
    height: float


def _resolve_theme(theme: DeckTheme, template: Path | None) -> DeckTheme:
    if template is None:
        return theme
    extracted = theme_fields(extract_pptx_theme(template))
    inherited = {
        field: extracted[field]
        for field in DeckTheme.model_fields.keys() - theme.model_fields_set
        if extracted.get(field) is not None
    }
    return DeckTheme.model_validate(theme.model_dump() | inherited)


def _save_deck(deck: Deck, output: Path, *, direction_parts: set[str] | None = None) -> Path:
    """Save the deck; with `direction_parts`, mark Hebrew in those parts (empty: every part)
    before publishing, so a failed marking leaves the output as it was."""
    target = output.expanduser().resolve()
    stream = BytesIO()
    deck.save(stream)
    if direction_parts is None:
        return atomic_write_bytes(target, stream.getvalue())
    temp = target.with_name(target.stem + ".building" + target.suffix)
    ensure_parent(temp)
    try:
        temp.write_bytes(stream.getvalue())
        hyper_mark_office_direction(temp, kind="pptx", parts=direction_parts or None)
        return atomic_write_bytes(target, temp.read_bytes())
    finally:
        temp.unlink(missing_ok=True)


def _remember_theme(deck: Deck, theme: DeckTheme) -> None:
    extensions = deck._element.find(qn("p:extLst"))
    if extensions is None:
        extensions = OxmlElement("p:extLst")
        deck._element.append(extensions)
    extension = extensions.find(f"{qn('p:ext')}[@uri='{_THEME_EXTENSION}']")
    if extension is None:
        extension = OxmlElement("p:ext")
        extension.set("uri", _THEME_EXTENSION)
        extensions.append(extension)
    theme_node = extension.find(_THEME_TAG)
    if theme_node is None:
        theme_node = extension.makeelement(_THEME_TAG, nsmap={"ar": "urn:artifact-runtime:presentation"})
        extension.append(theme_node)
    theme_node.text = theme.model_dump_json()


def _read_theme(deck: Deck, source: Path) -> DeckTheme:
    theme_node = deck._element.find(
        f"{qn('p:extLst')}/{qn('p:ext')}[@uri='{_THEME_EXTENSION}']/{_THEME_TAG}"
    )
    if theme_node is not None and theme_node.text:
        return DeckTheme.model_validate_json(theme_node.text)
    # The existing presentation supplies the physical canvas even for sizes outside DeckTheme.
    return _resolve_theme(DeckTheme(slide_width_in=13.333, slide_height_in=7.5), source)


def _set_font(font: Font, name: str, size: float, color: str, *, bold: bool = False) -> None:
    font.name = name
    font.size = Pt(size)
    font.bold = bold
    font.color.rgb = RGBColor(*hex_to_rgb(color))


def _wrapped_lines(text: str, font: str | None, size: float, width: float) -> int:
    text = text.replace("\v", "\n")
    lines = wrap_lines(text, font, size, width)
    # The shared wrapper counts an overlong word as one line. PowerPoint can wrap it mid-word.
    for token in re.findall(r"\S+", text):
        token_width = _text_width(token, font, size)
        if token_width > width:
            lines += ceil(token_width / max(width, 1)) - 1
    return lines


def _text_height(text: str, font: str | None, size: float, width: float) -> float:
    return _wrapped_lines(text, font, size, width * 0.96) * size * _LINE_SPACING


def _style_paragraph(
    paragraph: _Paragraph,
    text: str,
    font: str,
    size: float,
    color: str,
    *,
    bold: bool = False,
    align: PP_ALIGN = PP_ALIGN.LEFT,
    after: float = 0,
) -> None:
    paragraph.text = text.replace("\r\n", "\n").replace("\r", "\n")
    paragraph.alignment = align
    paragraph.line_spacing = _LINE_SPACING
    paragraph.space_before = Pt(0)
    paragraph.space_after = Pt(after)
    _set_font(paragraph.font, font, size, color, bold=bold)


def _configure_frame(frame: TextFrame, *, horizontal: float = 0, vertical: float = 0) -> None:
    frame.margin_left = frame.margin_right = Pt(horizontal)
    frame.margin_top = frame.margin_bottom = Pt(vertical)
    frame.vertical_anchor = MSO_ANCHOR.TOP
    frame.auto_size = MSO_AUTO_SIZE.NONE
    frame.word_wrap = True


def _native_bullet(paragraph: _Paragraph, *, level: int, indent: float, font: str) -> None:
    paragraph.level = level
    props = paragraph._p.get_or_add_pPr()
    props.set("marL", str(Pt(indent)))
    props.set("indent", str(Pt(-indent / (level + 1))))
    bullet_font = OxmlElement("a:buFont")
    bullet_font.set("typeface", font)
    bullet_char = OxmlElement("a:buChar")
    bullet_char.set("char", "•" if level == 0 else "–")
    for element in (bullet_font, bullet_char):
        props.insert_element_before(element, "a:tabLst", "a:defRPr", "a:extLst")


def _cell_borders(cell: _Cell) -> None:
    props = cell._tc.get_or_add_tcPr()
    for index, side in enumerate(("L", "R", "T", "B")):
        line = OxmlElement(f"a:ln{side}")
        line.set("w", str(Pt(0.5)))
        fill = OxmlElement("a:solidFill")
        color = OxmlElement("a:srgbClr")
        color.set("val", "D9D9D9")
        fill.append(color)
        line.append(fill)
        props.insert(index, line)


def _image_stream(spec: SlideImage, base_dir: Path | None) -> tuple[BytesIO, int, int]:
    path = Path(spec.path).expanduser()
    if not path.is_absolute() and base_dir is not None:
        candidate = base_dir / path
        if candidate.is_file():
            path = candidate
    path = require_image(path)
    with Image.open(path) as image:
        # PowerPoint supports fewer image formats than Pillow and ignores EXIF orientation.
        if image.format in {"BMP", "GIF", "JPEG", "PNG", "TIFF", "WMF"} and image.getexif().get(274, 1) == 1:
            return BytesIO(path.read_bytes()), image.width, image.height
        image = ImageOps.exif_transpose(image)
        stream = BytesIO()
        image.convert("RGBA").save(stream, "PNG")
        stream.seek(0)
        return stream, image.width, image.height


def _set_notes(slide: Slide, text: str) -> None:
    notes = slide.notes_slide
    frame = notes.notes_text_frame
    if frame is None:
        shapes = notes.shapes
        master_body = notes.part.notes_master.placeholders.get(ph_type=PP_PLACEHOLDER.BODY)
        if master_body is not None:
            shapes.clone_placeholder(master_body)
        else:
            indices = {placeholder.placeholder_format.idx for placeholder in notes.placeholders}
            index = next(i for i in range(len(indices) + 1) if i not in indices)
            shape = shapes._spTree.add_placeholder(
                shapes._next_shape_id, "Speaker Notes", PP_PLACEHOLDER.BODY, "horz", "full", index,
            )
            shape.x, shape.y = Inches(0.5), Inches(5)
            shape.cx, shape.cy = Inches(6.5), Inches(3)
        frame = notes.notes_text_frame
        assert frame is not None
    frame.text = text.replace("\r\n", "\n").replace("\r", "\n")


class _SlideBuilder:
    def __init__(self, deck: Deck, theme: DeckTheme, base_dir: Path | None) -> None:
        self.deck = deck
        self.theme = theme
        self.base_dir = base_dir
        self.font = theme.font or "Aptos"
        self.heading_font = theme.heading_font or theme.font or "Aptos Display"
        self.width = deck.slide_width.pt
        self.height = deck.slide_height.pt
        top, right, bottom, left = theme.margins_in
        self.left = min(left * 72, self.width * 0.14)
        self.right = min(right * 72, self.width * 0.14)
        self.top = min(top * 72, self.height * 0.14)
        self.bottom = min(bottom * 72, self.height * 0.14)
        self.content_width = self.width - self.left - self.right
        layouts = tuple(layout for master in deck.slide_masters for layout in master.slide_layouts)
        self.blank = next(
            (layout for layout in layouts if layout._element.get("type") == "blank"),
            next((layout for layout in layouts if not list(layout.iter_cloneable_placeholders())), layouts[0]),
        )

    def add(
        self,
        spec: SlideSpec,
        index: int,
        *,
        subtitle: str | None = None,
        credit: str = "",
    ) -> Slide:
        slide = self.deck.slides.add_slide(self.blank)
        for placeholder in list(slide.placeholders):
            element = placeholder._element
            element.getparent().remove(element)
        slide._element.set("showMasterSp", "0")
        slide._element.cSld.set("name", _LAYOUT_NAME_PREFIX + spec.layout)

        background = spec.background or self.theme.background
        fill = slide.background.fill
        fill.solid()
        fill.fore_color.rgb = RGBColor(*hex_to_rgb(background))

        if spec.layout in {"title", "section"}:
            self._cover(slide, spec, subtitle, credit)
        else:
            body = self._heading(slide, spec)
            if spec.layout == "bullets":
                self._bullets(slide, spec.bullets, body, "Bullets")
            elif spec.layout == "two_column":
                self._columns(slide, spec, body)
            elif spec.table is not None and spec.layout == "table":
                self._table(slide, spec.table, body, background)
            elif spec.chart is not None and spec.layout == "chart":
                self._chart(slide, spec.chart, body)
            elif spec.image is not None and spec.layout == "image":
                self._image(slide, spec.image, body)
            elif spec.layout == "quote":
                self._quote(slide, spec, body)
            self._text(
                slide, str(index), _Box(self.left, self.height - 28, self.content_width, 17),
                name=_FOOTER_NAME, size=10, color=self.theme.muted, align=PP_ALIGN.RIGHT,
            )
        if spec.notes is not None:
            _set_notes(slide, spec.notes)
        return slide

    def _frame(self, slide: Slide, box: _Box, name: str) -> TextFrame:
        shape = slide.shapes.add_textbox(Pt(box.left), Pt(box.top), Pt(box.width), Pt(box.height))
        shape.name = name
        frame = shape.text_frame
        _configure_frame(frame)
        return frame

    def _text(
        self,
        slide: Slide,
        text: str,
        box: _Box,
        *,
        name: str,
        size: float,
        color: str,
        heading: bool = False,
        align: PP_ALIGN = PP_ALIGN.LEFT,
    ) -> float:
        font = self.heading_font if heading else self.font
        minimum = min(size, 12 if heading else 8)
        height = _text_height(text, font, size, box.width)
        while size > minimum and height > box.height:
            size = max(minimum, size - 1)
            height = _text_height(text, font, size, box.width)
        actual = min(box.height, height + 1.5)
        frame = self._frame(slide, _Box(box.left, box.top, box.width, actual), name)
        _style_paragraph(frame.paragraphs[0], text, font, size, color, bold=heading, align=align)
        return actual

    def _cover(self, slide: Slide, spec: SlideSpec, subtitle: str | None, credit: str) -> None:
        width = self.content_width * 0.9
        y = self.height * 0.25
        gap = min(12, self.height * 0.022)
        credit_height = min(34, self.height * 0.12) if credit else 0
        credit_top = self.height - self.bottom - credit_height
        limit = credit_top - (gap if credit else 0)
        subtitle = spec.subtitle or subtitle
        if spec.kicker:
            y += self._text(
                slide, spec.kicker, _Box(self.left, y, width, self.height * 0.11),
                name="Kicker", size=12, color=self.theme.accent,
            ) + gap
        subtitle_height = min(self.height * 0.14, (limit - y) * 0.3) if subtitle else 0
        title_height = limit - y - (subtitle_height + gap if subtitle else 0)
        y += self._text(
            slide, spec.title or "", _Box(self.left, y, width, title_height),
            name=_TITLE_NAME, size=self.theme.title_size_pt, color=self.theme.text, heading=True,
        ) + gap
        if subtitle:
            self._text(
                slide, subtitle, _Box(self.left, y, width, subtitle_height),
                name="Subtitle", size=self.theme.body_size_pt, color=self.theme.muted,
            )
        if credit:
            self._text(
                slide, credit, _Box(self.left, credit_top, width, credit_height),
                name="Author and Date", size=11, color=self.theme.muted,
            )

    def _heading(self, slide: Slide, spec: SlideSpec) -> _Box:
        y = self.top
        if spec.kicker:
            y += self._text(
                slide, spec.kicker, _Box(self.left, y, self.content_width, self.height * 0.09),
                name="Kicker", size=11, color=self.theme.accent,
            ) + 5
        if spec.title:
            y += self._text(
                slide, spec.title, _Box(self.left, y, self.content_width, self.height * 0.19),
                name=_TITLE_NAME, size=self.theme.title_size_pt, color=self.theme.text, heading=True,
            ) + 8
        if spec.subtitle:
            y += self._text(
                slide, spec.subtitle, _Box(self.left, y, self.content_width, self.height * 0.12),
                name="Subtitle", size=self.theme.body_size_pt, color=self.theme.muted,
            ) + 6
        y += min(12, self.height * 0.02)
        return _Box(self.left, y, self.content_width, self.height - y - max(self.bottom, 31))

    def _bullets(self, slide: Slide, bullets: list[Bullet], box: _Box, name: str) -> None:
        # Cap indentation relative to the column width for narrow decks.
        step = min(17, box.width * 0.09)
        size = self.theme.body_size_pt
        while True:
            gap = min(9, size * 0.38)
            height = sum(
                _text_height(item.text, self.font, size, box.width - (item.level + 1) * step)
                for item in bullets
            ) + gap * (len(bullets) - 1)
            if height <= box.height or size <= 8:
                break
            size = max(8, size - 1)
        frame = self._frame(slide, box, name)
        for i, item in enumerate(bullets):
            paragraph = frame.add_paragraph() if i else frame.paragraphs[0]
            _style_paragraph(
                paragraph, item.text, self.font, size, self.theme.text,
                after=gap if i < len(bullets) - 1 else 0,
            )
            _native_bullet(paragraph, level=item.level, indent=(item.level + 1) * step, font=self.font)

    def _columns(self, slide: Slide, spec: SlideSpec, body: _Box) -> None:
        gap = min(38, body.width * 0.08)
        width = (body.width - gap) / 2
        columns = (
            ("Left", body.left, spec.left_title, spec.left),
            ("Right", body.left + width + gap, spec.right_title, spec.right),
        )
        header_height = 0.0
        for label, left, title, _ in columns:
            if title:
                header_height = max(
                    header_height,
                    self._text(
                        slide, title, _Box(left, body.top, width, body.height * 0.23),
                        name=f"{label} Heading", size=self.theme.body_size_pt, color=self.theme.text,
                        heading=True,
                    ) + 8,
                )
        for label, left, _, bullets in columns:
            box = _Box(left, body.top + header_height, width, body.height - header_height)
            self._bullets(slide, bullets, box, f"{label} Bullets")

    def _caption(self, slide: Slide, caption: str | None, box: _Box) -> _Box:
        if caption:
            size = min(12, self.theme.body_size_pt)
            height = min(box.height * 0.24, _text_height(caption, self.font, size, box.width) + 2)
            top = box.top + box.height - height
            self._text(
                slide, caption, _Box(box.left, top, box.width, height),
                name="Caption", size=size, color=self.theme.muted,
            )
            return _Box(box.left, box.top, box.width, box.height - height - 8)
        return box

    def _table(self, slide: Slide, spec: SlideTable, body: _Box, background: str) -> None:
        rows = [[str(value) if value is not None else "" for value in row] for row in (spec.header, *spec.rows)]
        box = self._caption(slide, spec.caption, body)
        cols = len(spec.header)
        if spec.widths_in:
            if any(not isfinite(value) or value <= 0 for value in spec.widths_in):
                raise SpecError("Slide table column widths must be positive finite numbers.")
            widths = [value * 72 for value in spec.widths_in]
            total_width = sum(widths)
            if not isfinite(total_width):
                raise SpecError("Slide table column widths are too large.")
            if total_width > box.width:
                widths = [value / total_width * box.width for value in widths]
        else:
            weights = [
                sqrt(max(6, min(60, max(len(row[i]) for row in rows))))
                for i in range(cols)
            ]
            widths = [box.width * weight / sum(weights) for weight in weights]

        size = spec.font_size_pt
        horizontal = min(7, min(widths) / 6)
        vertical = min(4, box.height / (len(rows) * 8))
        while True:
            heights = [
                max(
                    _text_height(value, self.font, size, width - 2 * horizontal)
                    for value, width in zip(row, widths, strict=True)
                ) + 2 * vertical + 1
                for row in rows
            ]
            if sum(heights) <= box.height or size <= 6:
                break
            size = max(6, size - 1)
        scale = min(1, box.height / sum(heights))
        table_shape = slide.shapes.add_table(
            len(rows), cols, Pt(box.left), Pt(box.top), Pt(sum(widths)), Pt(sum(heights) * scale)
        )
        table_shape.name = "Table"
        table = table_shape.table
        table.first_row = table.horz_banding = False
        header_fill = spec.header_fill or self.theme.accent
        fill_luminance = luminance(header_fill)
        light_contrast = 1.05 / (fill_luminance + 0.05)
        dark_contrast = (fill_luminance + 0.05) / (luminance("#111827") + 0.05)
        header_color = spec.header_color or ("#FFFFFF" if light_contrast >= dark_contrast else "#111827")
        for column, width in zip(table.columns, widths, strict=True):
            column.width = Pt(width)
        for i, row in enumerate(rows):
            table.rows[i].height = Pt(heights[i] * scale)
            for j, value in enumerate(row):
                cell = table.cell(i, j)
                cell.fill.solid()
                cell.fill.fore_color.rgb = RGBColor(*hex_to_rgb(header_fill if i == 0 else background))
                cell.margin_left = cell.margin_right = Pt(horizontal)
                cell.margin_top = cell.margin_bottom = Pt(vertical)
                frame = cell.text_frame
                frame.word_wrap = True
                frame.auto_size = MSO_AUTO_SIZE.NONE
                frame.vertical_anchor = MSO_ANCHOR.MIDDLE
                _style_paragraph(
                    frame.paragraphs[0], value, self.font, size, header_color if i == 0 else self.theme.text,
                    bold=i == 0,
                )
                _cell_borders(cell)

    def _chart(self, slide: Slide, spec: ChartData, body: _Box) -> None:
        if spec.type != "pie" or len(spec.series) == 1:
            self._native_chart(slide, spec, body)
            return
        # A native pie plot displays one series. Give each series its own editable chart.
        cols = ceil(sqrt(len(spec.series) * body.width / body.height))
        cols = min(cols, len(spec.series))
        rows = ceil(len(spec.series) / cols)
        width, height = body.width / cols, body.height / rows
        for i, series in enumerate(spec.series):
            box = _Box(body.left + i % cols * width, body.top + i // cols * height, width, height)
            title = f"{spec.title} · {series.name}" if spec.title else series.name
            self._native_chart(slide, spec.model_copy(update={"series": [series], "title": title}), box)

    def _native_chart(self, slide: Slide, spec: ChartData, box: _Box) -> None:
        data = CategoryChartData(number_format=spec.number_format)
        data.categories = spec.categories
        for series in spec.series:
            data.add_series(series.name, series.values, spec.number_format)
        chart = slide.shapes.add_chart(
            _CHART_TYPES[spec.type], Pt(box.left), Pt(box.top), Pt(box.width), Pt(box.height), data,
        ).chart
        chart.has_legend = spec.legend
        if chart.has_legend:
            chart.legend.position = XL_LEGEND_POSITION.BOTTOM
            _set_font(chart.legend.font, self.font, 10, self.theme.text)
        if spec.title:
            chart.has_title = True
            _style_paragraph(chart.chart_title.text_frame.paragraphs[0], spec.title, self.heading_font, 14,
                             self.theme.text, bold=True, align=PP_ALIGN.CENTER)
        colors = palette(self.theme.accent)
        for index, series in enumerate(chart.series):
            color = RGBColor(*hex_to_rgb(colors[index % len(colors)]))
            if spec.type == "pie":
                for point_index, point in enumerate(series.points):
                    point.format.fill.solid()
                    point.format.fill.fore_color.rgb = RGBColor(*hex_to_rgb(colors[point_index % len(colors)]))
            elif spec.type == "line":
                series.format.line.color.rgb = color
                series.marker.format.fill.solid()
                series.marker.format.fill.fore_color.rgb = color
                series.marker.format.line.color.rgb = color
            else:
                series.format.fill.solid()
                series.format.fill.fore_color.rgb = color
        if spec.type != "pie":
            for axis in (chart.category_axis, chart.value_axis):
                _set_font(axis.tick_labels.font, self.font, 10, self.theme.muted)
            chart.value_axis.tick_labels.number_format = spec.number_format
        plot = chart.plots[0]
        plot.has_data_labels = True
        labels = plot.data_labels
        labels.show_value = True
        labels.number_format = spec.number_format
        positions = {
            "bar": XL_LABEL_POSITION.OUTSIDE_END,
            "column": XL_LABEL_POSITION.OUTSIDE_END,
            "line": XL_LABEL_POSITION.ABOVE,
            "pie": XL_LABEL_POSITION.BEST_FIT,
        }
        labels.position = positions[spec.type]
        _set_font(labels.font, self.font, 9, self.theme.text)

    def _image(self, slide: Slide, spec: SlideImage, body: _Box) -> None:
        stream, width, height = _image_stream(spec, self.base_dir)
        box = self._caption(slide, spec.caption, body)
        scale = min(box.width / width, box.height / height)
        width, height = width * scale, height * scale
        picture = slide.shapes.add_picture(
            stream, Pt(box.left + (box.width - width) / 2), Pt(box.top + (box.height - height) / 2),
            Pt(width), Pt(height),
        )
        picture.name = "Slide Image"
        description = picture._element.nvPicPr.cNvPr
        # python-pptx otherwise supplies the source filename as the description.
        if spec.alt:
            description.set("descr", spec.alt)
        else:
            description.attrib.pop("descr", None)

    def _quote(self, slide: Slide, spec: SlideSpec, body: _Box) -> None:
        top = body.top + body.height * 0.14
        quote_height = body.height * (0.56 if spec.attribution else 0.78)
        height = self._text(
            slide, spec.quote or "", _Box(body.left, top, body.width * 0.88, quote_height),
            name="Quote", size=self.theme.title_size_pt * 0.95, color=self.theme.text, heading=True,
        )
        if spec.attribution:
            self._text(
                slide, spec.attribution, _Box(body.left, top + height + 12, body.width * 0.88, body.height * 0.18),
                name="Attribution", size=self.theme.body_size_pt, color=self.theme.muted,
            )


def _delete_slide_entries(deck: Deck, positions: list[int]) -> None:
    if not positions:
        return
    entries = deck.slides._sldIdLst
    removed = [entries[index] for index in positions]
    removed_parts = {deck.part.related_slide(entry.rId).part for entry in removed}
    removed_ids = {str(entry.id) for entry in removed}
    for entry in removed:
        for reference in deck._element.xpath(".//p:custShow/p:sldLst/p:sld"):
            if reference.get(qn("r:id")) == entry.rId:
                reference.getparent().remove(reference)
        entries.remove(entry)
        deck.part.drop_rel(entry.rId)

    section_tag = "{http://schemas.microsoft.com/office/powerpoint/2010/main}sldId"
    for node in deck._element.iter(section_tag):
        if node.get("id") in removed_ids:
            node.getparent().remove(node)

    # Slide jumps on retained slides must not keep deleted slide parts in the package.
    for part in list(deck.part.package.iter_parts()):
        if part in removed_parts or not hasattr(part, "_element"):
            continue
        for rel in list(part.rels.values()):
            if rel.is_external or rel.target_part not in removed_parts:
                continue
            for tag in (qn("a:hlinkClick"), qn("a:hlinkMouseOver")):
                for node in list(part._element.iter(tag)):
                    if node.get(qn("r:id")) == rel.rId:
                        node.getparent().remove(node)
            part.drop_rel(rel.rId)
    deck.part.rename_slide_parts(entry.rId for entry in entries)


def build_deck(
    spec: PresentationSpec,
    output: Path,
    *,
    template: Path | None = None,
    base_dir: Path | None = None,
) -> dict:
    template = require_file(template, label="template") if template is not None else None
    theme = _resolve_theme(spec.theme, template)
    deck = Presentation(str(template)) if template else Presentation()
    _delete_slide_entries(deck, list(range(len(deck.slides))))
    deck.slide_width = Inches(theme.slide_width_in)
    deck.slide_height = Inches(theme.slide_height_in)
    properties = deck.core_properties
    properties.title = spec.title
    properties.author = spec.author or ""
    properties.subject = spec.subject or ""
    properties.keywords = ", ".join(spec.keywords)
    _remember_theme(deck, theme)
    builder = _SlideBuilder(deck, theme, base_dir)
    credit = " · ".join(filter(None, (spec.author, spec.date)))
    for index, slide in enumerate(spec.slides, start=1):
        if slide.layout == "title":
            builder.add(slide, index, subtitle=spec.subtitle, credit=credit)
        else:
            builder.add(slide, index)
    target = _save_deck(deck, output, direction_parts=set())
    return {
        "ok": True,
        "output": str(target),
        "bytes": target.stat().st_size,
        "slides": len(deck.slides),
        "theme": theme.model_dump(mode="json"),
        "template": str(template) if template else None,
        "stats": dict(Counter(slide.layout for slide in spec.slides)),
    }
