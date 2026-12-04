from __future__ import annotations

import math
import os
import re
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from copy import copy
from datetime import date
from itertools import count
from pathlib import Path
from typing import Any

from lxml import etree
from openpyxl import Workbook, load_workbook
from openpyxl.cell import Cell
from openpyxl.chart import BarChart, LineChart, PieChart, Reference
from openpyxl.chart.data_source import AxDataSource, StrRef
from openpyxl.formatting.rule import CellIsRule, ColorScaleRule, DataBarRule, FormulaRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils.cell import get_column_letter, range_boundaries
from openpyxl.utils.datetime import to_excel
from openpyxl.worksheet.cell_range import CellRange
from openpyxl.worksheet.datavalidation import DataValidation as ExcelValidation
from openpyxl.worksheet.worksheet import Worksheet
from openpyxl.writer.theme import theme_xml

from artifact_runtime.common.colors import mix
from artifact_runtime.common.files import ensure_parent, require_file
from artifact_runtime.errors import ArtifactError
from artifact_runtime.specs import (
    CellStyle,
    ConditionalFormat,
    DataValidation,
    SheetChart,
    SheetSpec,
    SpreadsheetCell,
    Theme,
    WorkbookSpec,
)
from artifact_runtime.theme import A_NS, extract_xlsx_theme, theme_fields

MAX_COLUMN = 16_384
MAX_ROW = 1_048_576
_CELL = r"\$?[A-Za-z]{1,3}\$?[1-9][0-9]{0,6}"
_ADDRESS = re.compile(rf"{_CELL}(?::{_CELL})?")
_INVALID_SHEET_NAME = re.compile(r"[\[\]:*?/\\\x00-\x1f]")


@contextmanager
def _atomic_target(output: Path) -> Iterator[Path]:
    ensure_parent(output)
    fd, name = tempfile.mkstemp(prefix=".workbook-", suffix=output.suffix, dir=output.parent)
    os.close(fd)
    temporary = Path(name)
    try:
        yield temporary
        os.replace(temporary, output)
    finally:
        temporary.unlink(missing_ok=True)


def _save_workbook(book: Workbook, output: Path) -> None:
    book.template = output.suffix.lower() in {".xltx", ".xltm"}
    with _atomic_target(output) as temporary:
        book.save(temporary)


def _load_workbook(path: Path, *, keep_vba: bool = False, **options: Any) -> Workbook:
    try:
        return load_workbook(path, keep_vba=keep_vba, **options)
    except Exception as exc:
        raise ArtifactError(f"Could not open workbook {path}: {exc}", code="invalid_workbook") from exc


def _sheet(book: Workbook, name: str) -> Worksheet:
    for worksheet in book.worksheets:
        if worksheet.title.casefold() == name.casefold():
            return worksheet
    raise ArtifactError(f"Worksheet not found: {name!r}", code="sheet_not_found")


def _validate_sheet_name(name: str, book: Workbook, *, current: str | None = None) -> None:
    if not name.strip() or len(name) > 31 or _INVALID_SHEET_NAME.search(name):
        raise ArtifactError(f"Invalid Excel worksheet name: {name!r}", code="invalid_sheet")
    if name.startswith("'") or name.endswith("'") or name.casefold() == "history":
        raise ArtifactError(f"Invalid Excel worksheet name: {name!r}", code="invalid_sheet")
    if any(existing != current and existing.casefold() == name.casefold() for existing in book.sheetnames):
        raise ArtifactError(f"Worksheet already exists: {name!r}", code="invalid_sheet")


def _temporary_title(reserved: set[str]) -> str:
    for index in count():
        candidate = f"_artifact_{index}"
        if candidate not in reserved:
            return candidate


def _assign_title(sheet: Worksheet, title: str) -> None:
    _validate_sheet_name(title, sheet.parent, current=sheet.title)
    if title != sheet.title and title.casefold() == sheet.title.casefold():
        sheet.title = _temporary_title({name.casefold() for name in sheet.parent.sheetnames})
    sheet.title = title


def _bounds(address: str, *, single: bool = False) -> tuple[int, int, int, int]:
    if not _ADDRESS.fullmatch(address) or (single and ":" in address):
        expected = "a cell" if single else "an A1 cell or rectangular range"
        raise ArtifactError(f"Expected {expected}, got {address!r}", code="invalid_address")
    first_col, first_row, last_col, last_row = range_boundaries(address.upper())
    if not (first_col <= last_col <= MAX_COLUMN and first_row <= last_row <= MAX_ROW):
        raise ArtifactError(f"Range is outside Excel's grid or reversed: {address!r}", code="invalid_address")
    return first_col, first_row, last_col, last_row


def _coordinate(address: str, *, single: bool = False) -> str:
    _bounds(address, single=single)
    return address.upper().replace("$", "")


def _merge_range(sheet: Worksheet, address: str) -> None:
    target = CellRange(_coordinate(address))
    for existing in sheet.merged_cells.ranges:
        if existing.coord == target.coord:
            return
        if not target.isdisjoint(existing):
            raise ArtifactError(
                f"Range {address} overlaps existing merge {existing.coord}.", code="invalid_merge",
            )
    if target.min_row != target.max_row or target.min_col != target.max_col:
        sheet.merge_cells(target.coord)


def _rgb(color: str) -> str:
    return "FF" + color.removeprefix("#")


def _fill(color: str) -> PatternFill:
    return PatternFill("solid", fgColor=_rgb(color))


def _apply_style(cell: Cell, style: CellStyle) -> None:
    font_field_map = {"bold": "bold", "italic": "italic", "font": "name", "size_pt": "size"}
    font_changes = {
        target: getattr(style, key)
        for key, target in font_field_map.items()
        if key in style.model_fields_set and getattr(style, key) is not None
    }
    if "underline" in style.model_fields_set:
        font_changes["underline"] = "single" if style.underline else None
    if style.color is not None:
        font_changes["color"] = _rgb(style.color)
    if font_changes:
        font = copy(cell.font)
        for key, value in font_changes.items():
            setattr(font, key, value)
        if style.font is not None:
            font.scheme = None
        cell.font = font
    if style.fill is not None:
        cell.fill = _fill(style.fill)
    if style.number_format is not None:
        cell.number_format = style.number_format
    if style.align is not None or style.wrap is not None:
        alignment = copy(cell.alignment)
        if style.align is not None:
            alignment.horizontal = style.align
        if style.wrap is not None:
            alignment.wrap_text = style.wrap
        cell.alignment = alignment


def _set_value(cell: Cell, value: Any, *, literal: bool = False) -> None:
    if isinstance(value, float) and not math.isfinite(value):
        raise ArtifactError(f"Non-finite number at {cell.coordinate}.", code="invalid_cell_value")
    if isinstance(value, str) and len(value) > 32_767:
        raise ArtifactError(f"Text exceeds Excel's cell limit at {cell.coordinate}.", code="invalid_cell_value")
    cell.value = value
    if literal and isinstance(value, str):
        cell.data_type = "s"


def _header_cell(cell: Cell, value: str, font: Font, fill: PatternFill) -> None:
    _set_value(cell, value, literal=True)
    cell.font = font
    cell.fill = fill
    cell.alignment = Alignment(vertical="center")


def _display_width(value: Any, *, formula: bool = False) -> int:
    if value is None:
        return 0
    if formula:
        return 12
    return max((len(line) for line in str(value).splitlines()), default=0)


def _auto_width(length: int) -> float:
    return min(40, max(10, length + 3))


def _rule_formulas(rule: ConditionalFormat, expected: int) -> list[str]:
    formulas = [rule.formula] if isinstance(rule.formula, str) else (rule.formula or [])
    normalized = [formula.strip().removeprefix("=") for formula in formulas]
    if len(normalized) != expected or not all(normalized):
        raise ArtifactError(
            f"Conditional format for {rule.range} requires {expected} formula value(s).",
            code="invalid_conditional_format",
        )
    return normalized


def _conditional_format(sheet: Worksheet, rule: ConditionalFormat, theme: Theme) -> None:
    ranges = " ".join(_coordinate(address) for address in rule.range.split())
    highlight = _rgb(rule.color or theme.accent)
    if rule.type == "color_scale":
        formatting = ColorScaleRule(
            start_type="min", start_color=_rgb(rule.fill or theme.background),
            end_type="max", end_color=highlight,
        )
    elif rule.type == "data_bar":
        formatting = DataBarRule(start_type="min", end_type="max", color=highlight)
    else:
        fmt_fill = _fill(rule.fill or rule.color or mix(theme.background, theme.accent, 0.18))
        font = Font(color=_rgb(rule.font_color)) if rule.font_color else None
        if rule.type == "cell":
            expected = 2 if rule.operator == "between" else 1
            formatting = CellIsRule(
                operator=rule.operator, formula=_rule_formulas(rule, expected),
                fill=fmt_fill, font=font,
            )
        else:
            formatting = FormulaRule(formula=_rule_formulas(rule, 1), fill=fmt_fill, font=font)
    sheet.conditional_formatting.add(ranges, formatting)


def _validation_threshold(value: str, *, kind: str, book: Workbook) -> str:
    value = value.strip().removeprefix("=")
    if not value:
        raise ArtifactError("Data validation bounds must be nonempty.", code="invalid_validation")
    if kind == "date":
        try:
            day = date.fromisoformat(value)
        except ValueError:
            pass
        else:
            return str(to_excel(day, book.epoch))
    return value


def _data_validation(sheet: Worksheet, spec: DataValidation) -> None:
    addresses = [_coordinate(address) for address in spec.range.split()]
    formula1 = formula2 = operator = None
    if spec.type == "list":
        if spec.formula is not None:
            formula1 = _validation_threshold(spec.formula, kind=spec.type, book=sheet.parent)
        else:
            joined = ",".join(spec.values)
            if len(joined) > 255 or any(re.search(r'[,"\r\n]', item) for item in spec.values):
                raise ArtifactError(
                    f"List validation for {spec.range} needs a range formula for these values.",
                    code="invalid_validation",
                )
            if not spec.values:
                raise ArtifactError(
                    f"List validation for {spec.range} requires values or a formula.",
                    code="invalid_validation",
                )
            formula1 = f'"{joined}"'
    else:
        values = ([spec.formula] if spec.formula is not None else []) + spec.values
        if len(values) not in {1, 2}:
            raise ArtifactError(
                f"{spec.type} validation for {spec.range} requires one or two bounds.",
                code="invalid_validation",
            )
        formula1 = _validation_threshold(values[0], kind=spec.type, book=sheet.parent)
        operator = "greaterThanOrEqual"
        if len(values) == 2:
            formula2 = _validation_threshold(values[1], kind=spec.type, book=sheet.parent)
            operator = "between"
    validation = ExcelValidation(
        type=spec.type, operator=operator, formula1=formula1, formula2=formula2,
        allow_blank=spec.allow_blank, prompt=spec.prompt, showInputMessage=bool(spec.prompt),
        showErrorMessage=True,
    )
    for address in addresses:
        validation.add(address)
    sheet.add_data_validation(validation)


def _add_chart(sheet: Worksheet, spec: SheetChart, header_rows: dict[str, int | None]) -> None:
    name, separator, address = spec.data_range.rpartition("!")
    source = sheet
    if separator:
        if name.startswith("'") and name.endswith("'"):
            name = name[1:-1].replace("''", "'")
        source = _sheet(sheet.parent, name)
    first_col, first_row, last_col, last_row = _bounds(address)
    with_header = first_row == header_rows[source.title] and first_row < last_row
    data_row = first_row + int(with_header)
    if spec.type == "pie":
        chart = PieChart()
    elif spec.type == "line":
        chart = LineChart()
    else:
        chart = BarChart()
        chart.type = "col" if spec.type == "column" else "bar"

    first_value = source.cell(data_row, first_col)
    text_categories = (
        isinstance(first_value.value, str) and first_value.data_type != "f"
        or isinstance(first_value.value, date)
    )
    has_categories = first_col < last_col and (text_categories or spec.type == "pie")
    min_col = first_col + int(has_categories)
    chart.add_data(
        Reference(
            source, min_col=min_col, min_row=first_row,
            max_col=min_col if spec.type == "pie" else last_col, max_row=last_row,
        ),
        titles_from_data=with_header,
    )
    if has_categories:
        categories = Reference(
            source, min_col=first_col, max_col=first_col, min_row=data_row, max_row=last_row,
        )
        if isinstance(first_value.value, str):
            for series in chart.series:
                series.cat = AxDataSource(strRef=StrRef(f=str(categories)))
        else:
            chart.set_categories(categories)
    chart.title = spec.title
    chart.width = spec.width_cm
    chart.height = spec.height_cm
    if spec.type == "bar":
        chart.x_axis.axPos = "l"
        chart.y_axis.axPos = "b"
        chart.y_axis.delete = False
    elif spec.type != "pie":
        chart.x_axis.axPos = "b"
        chart.y_axis.axPos = "l"
        chart.x_axis.delete = False
    if chart.legend is not None:
        chart.legend.position = "t"
    sheet.add_chart(chart, _coordinate(spec.anchor, single=True))


def _resolve_theme(spec: Theme, template: Path | None) -> Theme:
    inherited = theme_fields(extract_xlsx_theme(template)) if template else {}
    inherited.update(spec.model_dump(exclude_unset=True, exclude_none=True))
    theme = Theme.model_validate(inherited)
    theme.font = theme.font or "Calibri"
    theme.heading_font = theme.heading_font or theme.font
    return theme


def _set_native_theme(book: Workbook, theme: Theme) -> None:
    root = etree.fromstring(theme_xml.encode("utf-8"))
    ns = {"a": A_NS}
    colors = {
        "dk1": theme.text, "dk2": theme.muted, "lt1": theme.background,
        "accent1": theme.accent, "accent2": theme.accent2,
    }
    for name, value in colors.items():
        if value is None:
            continue
        parent = root.find(f"a:themeElements/a:clrScheme/a:{name}", ns)
        parent[:] = []
        etree.SubElement(parent, f"{{{A_NS}}}srgbClr", val=value.removeprefix("#"))
    for name, value in (("majorFont", theme.heading_font), ("minorFont", theme.font)):
        node = root.find(f"a:themeElements/a:fontScheme/a:{name}/a:latin", ns)
        node.set("typeface", value)
    book.loaded_theme = etree.tostring(root, encoding="UTF-8", xml_declaration=True)


def _populate_sheet(sheet: Worksheet, spec: SheetSpec, theme: Theme) -> int | None:
    title_rows = int(spec.title is not None)
    header_row = title_rows + 1 if spec.header else None
    first_data_row = title_rows + int(spec.header) + 1
    num_columns = len(spec.columns)
    if num_columns > MAX_COLUMN or first_data_row - 1 + len(spec.rows) > MAX_ROW:
        raise ArtifactError(f"Worksheet {spec.name!r} exceeds Excel's grid.", code="invalid_sheet")
    sheet.sheet_view.showGridLines = spec.show_gridlines
    if spec.tab_color:
        sheet.sheet_properties.tabColor = _rgb(spec.tab_color)
    top, right, bottom, left = theme.margins_in
    for edge, value in (("top", top), ("right", right), ("bottom", bottom), ("left", left)):
        setattr(sheet.page_margins, edge, value)
    sheet.page_setup.paperSize = {
        "letter": sheet.PAPERSIZE_LETTER,
        "a4": sheet.PAPERSIZE_A4,
        "legal": sheet.PAPERSIZE_LEGAL,
    }[theme.page_size]

    if spec.title is not None:
        title = sheet.cell(1, 1)
        _set_value(title, spec.title, literal=True)
        title.font = Font(
            name=theme.heading_font, size=max(16, theme.body_size_pt + 4),
            bold=True, color=_rgb(theme.text),
        )
        sheet.row_dimensions[1].height = max(24, theme.body_size_pt + 10)
    if header_row is not None:
        header_font = Font(
            name=theme.font, size=theme.body_size_pt, color=_rgb(spec.header_color), bold=True,
        )
        header_fill = _fill(spec.header_fill)
        for col, definition in enumerate(spec.columns, 1):
            _header_cell(sheet.cell(header_row, col), definition.header, header_font, header_fill)
        sheet.row_dimensions[header_row].height = max(19, theme.body_size_pt + 7)

    font = Font(name=theme.font, size=theme.body_size_pt, color=_rgb(theme.text))
    background = _fill(theme.background) if theme.background != "#FFFFFF" else None
    zebra = _fill(mix(theme.background, theme.accent, 0.07)) if spec.zebra else None
    widths = [_display_width(column.header) if spec.header else 0 for column in spec.columns]
    if spec.title is not None and num_columns == 1:
        widths[0] = max(widths[0], _display_width(spec.title))
    for row_number, row in enumerate(spec.rows, first_data_row):
        row_fill = zebra if zebra and (row_number - first_data_row) % 2 else background
        for col, definition in enumerate(spec.columns, 1):
            cell = sheet.cell(row_number, col)
            data = row[col - 1] if col <= len(row) else None
            value = data
            style = None
            if isinstance(data, SpreadsheetCell):
                value = f"={data.formula}" if data.formula is not None else data.value
                style = data.style
            _set_value(cell, value, literal=isinstance(data, SpreadsheetCell) and data.formula is None)
            cell.font = font
            if row_fill is not None:
                cell.fill = row_fill
            if definition.number_format is not None:
                cell.number_format = definition.number_format
            cell.alignment = Alignment(horizontal=definition.align, vertical="center")
            if style is not None:
                _apply_style(cell, style)
            is_formula = cell.data_type == "f"
            widths[col - 1] = max(
                widths[col - 1], _display_width(value, formula=is_formula),
            )

    for col, definition in enumerate(spec.columns, 1):
        width = definition.width if definition.width is not None else _auto_width(widths[col - 1])
        sheet.column_dimensions[get_column_letter(col)].width = width

    for merged in spec.merged:
        first_col, first_row, last_col, last_row = _bounds(merged)
        if (
            header_row is not None
            and first_row <= header_row <= last_row
            and first_col < last_col
        ):
            raise ArtifactError(
                f"Merged range {merged} covers the generated header row {header_row} "
                "and would discard the column headings. Remove that merge or set header=false.",
                code="invalid_merge",
            )
        _merge_range(sheet, merged)
    for index, height in spec.row_heights.items():
        if not re.fullmatch(r"[1-9][0-9]{0,6}", index) or int(index) > MAX_ROW:
            raise ArtifactError(f"Invalid row number for height: {index!r}", code="invalid_address")
        if not math.isfinite(height) or not 0 <= height <= 409:
            raise ArtifactError(f"Invalid row height for row {index}: {height}", code="invalid_sheet")
        sheet.row_dimensions[int(index)].height = height

    if spec.freeze is not None:
        sheet.freeze_panes = _coordinate(spec.freeze, single=True)
    elif header_row is not None and first_data_row <= MAX_ROW:
        sheet.freeze_panes = f"A{first_data_row}"
    if spec.autofilter:
        start = header_row or first_data_row
        end = max(start, first_data_row + len(spec.rows) - 1)
        sheet.auto_filter.ref = f"A{start}:{get_column_letter(num_columns)}{end}"
    for rule in spec.conditional_formats:
        _conditional_format(sheet, rule, theme)
    for validation in spec.data_validations:
        _data_validation(sheet, validation)
    return header_row


def build_workbook(spec: WorkbookSpec, output: Path, *, template: Path | None = None) -> dict:
    target = output.expanduser().resolve()
    template = require_file(template, label="template") if template is not None else None
    keep_vba = (
        template is not None
        and template.suffix.lower() in {".xlsm", ".xltm"}
        and target.suffix.lower() in {".xlsm", ".xltm"}
    )
    book = _load_workbook(template, keep_vba=keep_vba, rich_text=True) if template else Workbook()
    try:
        theme = _resolve_theme(spec.theme, template)
        if template is None:
            _set_native_theme(book, theme)

        previous = [book[name] for name in book.sheetnames]
        # Keep a visible sheet during replacement, even if a requested name already exists.
        reserved = {item.name.casefold() for item in spec.sheets} | {
            name.casefold() for name in book.sheetnames
        }
        temporary = book.create_sheet(_temporary_title(reserved))
        book.active = temporary
        for worksheet in previous:
            book.remove(worksheet)

        header_rows: dict[str, int | None] = {}
        for item in spec.sheets:
            _validate_sheet_name(item.name, book)
            worksheet = book.create_sheet(item.name)
            header_rows[item.name] = _populate_sheet(worksheet, item, theme)
        book.remove(temporary)
        book.active = 0
        for item in spec.sheets:
            for chart in item.charts:
                _add_chart(book[item.name], chart, header_rows)

        book.properties.title = spec.title
        book.properties.subject = spec.subject
        if spec.author is not None:
            book.properties.creator = spec.author
        book.properties.keywords = ", ".join(spec.keywords)
        _save_workbook(book, target)
    finally:
        book.close()
    return {
        "ok": True,
        "output": str(target),
        "bytes": target.stat().st_size,
        "sheets": book.sheetnames,
        "theme": theme.model_dump(),
        "template": str(template) if template else None,
        "stats": {
            "sheets": len(spec.sheets),
            "rows": sum(len(sheet.rows) for sheet in spec.sheets),
            "formulas": sum(
                cell.data_type == "f" for sheet in book.worksheets for cell in sheet._cells.values()
            ),
            "charts": sum(len(sheet.charts) for sheet in spec.sheets),
            "conditional_formats": sum(len(sheet.conditional_formats) for sheet in spec.sheets),
            "data_validations": sum(len(sheet.data_validations) for sheet in spec.sheets),
        },
    }

