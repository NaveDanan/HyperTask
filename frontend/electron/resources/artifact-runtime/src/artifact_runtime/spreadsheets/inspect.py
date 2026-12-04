from __future__ import annotations

import os
import re
from collections import defaultdict
from datetime import date, time, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

from openpyxl.cell import Cell
from openpyxl.cell.rich_text import CellRichText
from openpyxl.utils.cell import get_column_letter, range_boundaries
from openpyxl.worksheet.worksheet import Worksheet

from artifact_runtime.common.files import ensure_dir, require_file
from artifact_runtime.common.render import render_artifact, verify_pages
from artifact_runtime.common.verify import Report

from .build import _load_workbook

_TOTAL = re.compile(r"^(?:sub\s*total|grand\s+total|total)\b|\b(?:sub\s*total|total)$", re.I)
_FORMULA_TEXT = re.compile(r"^\s*'?\s*=\s*\S")


def _report_value(value: Any) -> Any:
    if isinstance(value, (date, time)):
        return value.isoformat()
    if isinstance(value, (CellRichText, timedelta)):
        return str(value)
    if isinstance(value, (type(None), str, bool, int, float)):
        return value
    # Array formulas have an expression; what-if data tables have a target range.
    if hasattr(value, "ref"):
        return getattr(value, "text", None) or {"ref": value.ref}
    return str(value)


def _header_rows(sheet: Worksheet, populated: dict[int, list[Cell]]) -> list[int]:
    filter_refs = [sheet.auto_filter.ref]
    filter_refs.extend(table.ref for table in sheet.tables.values() if table.headerRowCount)
    explicit = {range_boundaries(ref)[1] for ref in filter_refs if ref}
    if explicit:
        return sorted(row for row in explicit if row in populated)

    row_numbers = sorted(populated)
    for index, row in enumerate(row_numbers[:5]):
        entries = populated[row]
        if not all(isinstance(cell.value, (str, CellRichText)) and cell.data_type != "f" for cell in entries):
            continue
        if all(cell.font.bold and cell.fill.patternType == "solid" for cell in entries):
            return [row]
        if index + 1 < len(row_numbers):
            following = populated[row_numbers[index + 1]]
            if len(entries) >= 2 and len(following) >= 2:
                labels = [str(cell.value).strip().casefold() for cell in entries]
                if all(labels) and len(set(labels)) == len(labels):
                    return [row]
            if sheet.freeze_panes == f"A{row + 1}":
                return [row]
    return []


def _chart_info(chart: Any) -> dict[str, Any]:
    anchor = chart.anchor
    if not isinstance(anchor, str):
        marker = getattr(anchor, "_from", None)
        anchor = f"{get_column_letter(marker.col + 1)}{marker.row + 1}" if marker else None
    tx = chart.title.tx if chart.title is not None else None
    title = None
    if tx is not None and tx.rich is not None:
        title = "\n".join("".join(run.t for run in (paragraph.r or [])) for paragraph in tx.rich.p)
    elif tx is not None and tx.strRef is not None:
        title = tx.strRef.f
    return {
        "type": type(chart).__name__,
        "direction": getattr(chart, "type", None),
        "title": title,
        "anchor": anchor,
        "series": len(chart.series),
    }


def _inspect_sheet(sheet: Worksheet) -> dict:
    issues: list[dict[str, Any]] = []

    def warn(code: str, message: str, **details: Any) -> None:
        issues.append({"severity": "warning", "code": code, "sheet": sheet.title, "message": message, **details})

    populated: dict[int, list[Cell]] = defaultdict(list)
    values = {}
    formulas = 0
    likely_formulas = []
    # Inspection needs the full worksheet for charts and styles. Iterate stored cells
    # to handle sparse sheets without traversing the rectangle between distant cells.
    for cell in sheet._cells.values():
        if not isinstance(cell, Cell) or cell.value is None or cell.value == "":
            continue
        populated[cell.row].append(cell)
        values[cell.row, cell.column] = cell.value
        if cell.data_type == "f":
            formulas += 1
        elif isinstance(cell.value, str) and _FORMULA_TEXT.match(cell.value):
            likely_formulas.append(cell.coordinate)

    headers = _header_rows(sheet, populated)
    if not populated:
        warn("empty_sheet", f"Worksheet {sheet.title!r} has no cell values.")
    elif not headers:
        warn("missing_header", f"No header row was detected in {sheet.title!r}.")
    if likely_formulas:
        warn(
            "formula_like_text", f"{len(likely_formulas)} formula-looking value(s) are stored as text.",
            cells=likely_formulas[:10], count=len(likely_formulas),
        )

    hardcoded = []
    for row, entries in populated.items():
        if row in headers:
            continue
        label = min(entries, key=lambda cell: cell.column).value
        if isinstance(label, (str, CellRichText)) and _TOTAL.search(str(label).strip().rstrip(":")):
            hardcoded.extend(
                cell.coordinate for cell in entries
                if cell.data_type == "n" and isinstance(cell.value, (int, float))
            )
    if hardcoded:
        warn(
            "hardcoded_totals", f"{len(hardcoded)} numeric value(s) in total rows are hardcoded.",
            cells=hardcoded[:10], count=len(hardcoded),
        )

    widths = {key: width.width for key, width in sheet.column_dimensions.items()}
    for column, width in widths.items():
        if width > 40:
            warn("wide_column", f"Column {column} has a width of {width:g}.", column=column, width=width)

    row_count = sheet.max_row if populated else 0
    column_count = sheet.max_column if populated else 0
    preview = [
        [_report_value(values.get((row, col))) for col in range(1, min(column_count, 8) + 1)]
        for row in range(1, min(row_count, 6) + 1)
    ]
    return {
        "name": sheet.title,
        "state": sheet.sheet_state,
        "dimensions": sheet.calculate_dimension(),
        "row_count": row_count,
        "column_count": column_count,
        "header_rows": headers,
        "formulas": formulas,
        "merged_ranges": sorted(str(item) for item in sheet.merged_cells.ranges),
        "charts": [_chart_info(chart) for chart in sheet._charts],
        "conditional_formats": [
            {"range": str(group.sqref), "types": [rule.type for rule in sheet.conditional_formatting[group]]}
            for group in sheet.conditional_formatting
        ],
        "data_validations": [
            {
                "range": str(rule.sqref), "type": rule.type, "operator": rule.operator,
                "formula1": rule.formula1, "formula2": rule.formula2,
            }
            for rule in sheet.data_validations.dataValidation
        ],
        "freeze_panes": sheet.freeze_panes,
        "autofilter": sheet.auto_filter.ref,
        "column_widths": widths,
        "preview": preview,
        "issues": issues,
    }


def inspect_workbook(path: Path) -> dict:
    source = require_file(path, label="workbook")
    book = _load_workbook(source, rich_text=True)
    try:
        sheets = [_inspect_sheet(sheet) for sheet in book.worksheets]
        properties = book.properties
        return {
            "ok": True,
            "file": str(source),
            "bytes": source.stat().st_size,
            "metadata": {
                "title": properties.title or "",
                "author": properties.creator or "",
                "subject": properties.subject or "",
                "keywords": properties.keywords or "",
                "created": _report_value(properties.created),
                "modified": _report_value(properties.modified),
            },
            "sheet_names": book.sheetnames,
            "sheets": sheets,
            "formulas": sum(sheet["formulas"] for sheet in sheets),
            "issues": [issue for sheet in sheets for issue in sheet["issues"]],
        }
    finally:
        book.close()


def verify_workbook(path: Path, *, outdir: Path | None = None, dpi: int = 144) -> dict:
    source = path.expanduser().resolve()
    report = Report(str(source))
    try:
        info = inspect_workbook(source)
    except Exception as exc:
        report.error("workbook_opens", str(exc))
        return report.as_dict()
    report.check("workbook_opens", True, "openpyxl opened the file")
    report.check("has_sheets", bool(info["sheets"]), f"{len(info['sheets'])} worksheet(s)")
    for issue in info["issues"]:
        report.warn(issue["code"], f"{issue['sheet']}: {issue['message']}")
    report.extra["inspection"] = info

    target = (outdir or source.parent / ".render" / source.stem).expanduser().resolve()
    try:
        ensure_dir(target)
        with TemporaryDirectory(prefix=".verify-", dir=target) as staging:
            rendered = render_artifact(source, Path(staging), kind="xlsx", dpi=dpi, keep_pdf=False)
            for page in rendered["pages"]:
                image = Path(page["path"])
                published = target / image.name
                os.replace(image, published)
                page["path"] = str(published)
        rendered["outdir"] = str(target)
        pages = verify_pages(rendered["pages"])
    except Exception as exc:
        report.error("render", str(exc))
        return report.as_dict()
    report.check("render_backend", True, rendered["backend"])
    report.checks.extend(pages["checks"])
    report.warnings.extend(pages["warnings"])
    report.extra["render"] = rendered
    return report.as_dict()

