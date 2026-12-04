from __future__ import annotations

import csv
import math
import re
from collections import Counter
from collections.abc import Iterator
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Font
from openpyxl.utils.cell import get_column_letter

from artifact_runtime.common.files import require_file
from artifact_runtime.errors import ArtifactError

from .build import (
    MAX_COLUMN,
    MAX_ROW,
    _assign_title,
    _atomic_target,
    _auto_width,
    _display_width,
    _fill,
    _header_cell,
    _load_workbook,
    _save_workbook,
    _set_value,
)

_INTEGER = re.compile(r"[+-]?(?:0|[1-9][0-9]*)")
_NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")
_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


def _csv_rows(path: Path) -> Iterator[list[str]]:
    try:
        with path.open("r", encoding="utf-8-sig", newline="") as stream:
            for row in csv.reader(stream, strict=True):
                if row:
                    yield row
    except (UnicodeDecodeError, csv.Error) as exc:
        raise ArtifactError(f"Could not read CSV {path}: {exc}", code="invalid_csv") from exc


def _infer(value: str, *, excel: bool = False) -> tuple[str, Any]:
    raw = value.strip()
    if raw.casefold() in {"true", "false"}:
        return "boolean", raw.casefold() == "true"
    if _INTEGER.fullmatch(raw):
        if len(raw.lstrip("+-")) <= (15 if excel else 308):
            return "integer", int(raw)
    elif _NUMBER.fullmatch(raw):
        if not re.match(r"[+-]?0[0-9]", raw):
            number = float(raw)
            if math.isfinite(number):
                return "number", number
    elif _DATE.fullmatch(raw):
        try:
            return "date", date.fromisoformat(raw)
        except ValueError:
            pass
    elif len(raw) > 10 and _DATE.fullmatch(raw[:10]) and raw[10] in {"T", " "}:
        try:
            stamp = datetime.fromisoformat(raw)
        except ValueError:
            pass
        else:
            if stamp.tzinfo is None:
                return "datetime", stamp
    return "string", value


def _column_summary(name: str, index: int, values: Counter[str], row_count: int) -> dict:
    parsed = [(_infer(value), count) for value, count in values.items()]
    kinds = {kind for (kind, _), _ in parsed}
    if not kinds:
        kind = "empty"
    elif kinds <= {"integer", "number"}:
        kind = "number" if "number" in kinds else "integer"
    elif len(kinds) == 1:
        kind = next(iter(kinds))
    else:
        kind = "string"
    nonempty = sum(values.values())
    record = {
        "name": name, "index": index, "type": kind,
        "null_count": row_count - nonempty, "unique_count": len(values),
    }
    if kind in {"integer", "number"}:
        numerics = [(value, count) for (_, value), count in parsed]
        total = sum(Decimal(str(value)) * count for value, count in numerics)
        record.update(
            min=min(value for value, _ in numerics),
            max=max(value for value, _ in numerics),
            mean=float(total / nonempty),
        )
    return record


def summarize_csv(path: Path, *, max_rows: int = 20) -> dict:
    source = require_file(path, label="CSV")
    if not isinstance(max_rows, int) or isinstance(max_rows, bool) or max_rows < 0:
        raise ArtifactError("'max_rows' must be a nonnegative integer.", code="invalid_limit")
    with_rows = _csv_rows(source)
    headers = next(with_rows, [])
    counters: list[Counter[str]] = [Counter() for _ in headers]
    sample = []
    row_count = 0
    for row in with_rows:
        row_count += 1
        if len(sample) < max_rows:
            sample.append(row)
        counters.extend(Counter() for _ in range(len(counters), len(row)))
        for column, value in zip(counters, row, strict=False):
            if value.strip():
                column[value] += 1
    column_count = len(counters)
    names = _header_names(headers, column_count)
    return {
        "ok": True,
        "file": str(source),
        "row_count": row_count,
        "column_count": column_count,
        "headers": names,
        "columns": [
            _column_summary(name, index, counts, row_count)
            for index, (name, counts) in enumerate(zip(names, counters, strict=True), 1)
        ],
        "sample_rows": [row + [None] * (column_count - len(row)) for row in sample],
    }


def _header_names(headers: list[str], width: int) -> list[str]:
    return [
        headers[index] if index < len(headers) and headers[index].strip() else f"Column {index + 1}"
        for index in range(width)
    ]


def csv_to_xlsx(path: Path, output: Path, *, sheet: str = "Sheet1") -> dict:
    source = require_file(path, label="CSV")
    target = output.expanduser().resolve()
    if target == source:
        raise ArtifactError("CSV input and workbook output must use different paths.", code="invalid_path")
    workbook = Workbook()
    try:
        worksheet = workbook.active
        _assign_title(worksheet, sheet)
        worksheet.sheet_view.showGridLines = False
        rows = _csv_rows(source)
        headers = next(rows, [])
        if len(headers) > MAX_COLUMN:
            raise ArtifactError("CSV exceeds Excel's column limit.", code="invalid_csv")
        widths = [0] * len(headers)
        row_count = 0
        for index, row in enumerate(rows, 2):
            if index > MAX_ROW or len(row) > MAX_COLUMN:
                raise ArtifactError("CSV exceeds Excel's grid limits.", code="invalid_csv")
            row_count += 1
            widths.extend([0] * max(0, len(row) - len(widths)))
            for column, value in enumerate(row, 1):
                if not value:
                    continue
                _, converted = _infer(value, excel=True)
                _set_value(worksheet.cell(index, column), converted, literal=True)
                widths[column - 1] = max(widths[column - 1], _display_width(value))
        if widths:
            font = Font(name="Calibri", bold=True, color="FFFFFFFF")
            fill = _fill("#1F2937")
            for index, (name, width) in enumerate(zip(_header_names(headers, len(widths)), widths, strict=True), 1):
                _header_cell(worksheet.cell(1, index), name, font, fill)
                worksheet.column_dimensions[get_column_letter(index)].width = _auto_width(
                    max(_display_width(name), width),
                )
            worksheet.row_dimensions[1].height = 20
            worksheet.freeze_panes = "A2"
            worksheet.auto_filter.ref = f"A1:{get_column_letter(len(widths))}{row_count + 1}"

        _save_workbook(workbook, target)
        return {
            "ok": True, "input": str(source), "output": str(target), "bytes": target.stat().st_size,
            "sheet": worksheet.title, "row_count": row_count, "column_count": len(widths),
        }
    finally:
        workbook.close()


def sheet_to_csv(path: Path, sheet: str, out: Path | None = None) -> dict:
    source = require_file(path, label="workbook")
    formulas = _load_workbook(source, read_only=True)
    try:
        names = {name.casefold(): name for name in formulas.sheetnames}
        name = names.get(sheet.casefold())
        if name is None or name not in {worksheet.title for worksheet in formulas.worksheets}:
            raise ArtifactError(f"Worksheet not found: {sheet!r}", code="sheet_not_found")
        actual = formulas[name]
        safe_name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)
        target = (out or source.with_name(f"{source.stem}.{safe_name}.csv")).expanduser().resolve()
        if target == source:
            raise ArtifactError("Workbook input and CSV output must use different paths.", code="invalid_path")
        cached = _load_workbook(source, data_only=True, read_only=True)
        try:
            row_count = column_count = 0
            with _atomic_target(target) as temporary:
                with temporary.open("w", encoding="utf-8", newline="") as stream:
                    writer = csv.writer(stream)
                    pending_blank_rows: list[int] = []
                    actual_rows = actual.iter_rows(values_only=True)
                    cached_rows = cached[name].iter_rows(values_only=True)
                    for formula_row, cached_row in zip(actual_rows, cached_rows, strict=True):
                        row = [
                            fallback if value is None else value
                            for fallback, value in zip(formula_row, cached_row, strict=True)
                        ]
                        if all(value is None for value in row):
                            pending_blank_rows.append(len(row))
                            continue
                        for width in pending_blank_rows:
                            writer.writerow([None] * width)
                        row_count += len(pending_blank_rows) + 1
                        pending_blank_rows.clear()
                        writer.writerow([_csv_value(value) for value in row])
                        column_count = max(column_count, len(row))
        finally:
            cached.close()
    finally:
        formulas.close()
    return {
        "ok": True, "input": str(source), "output": str(target), "bytes": target.stat().st_size,
        "sheet": name, "row_count": row_count, "column_count": column_count,
    }


def _csv_value(value: Any) -> Any:
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    if hasattr(value, "ref"):
        return getattr(value, "text", None) or value.ref
    return value

