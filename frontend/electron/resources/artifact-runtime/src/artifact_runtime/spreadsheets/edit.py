from __future__ import annotations

import math
import os
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
from zipfile import ZipFile

from openpyxl import Workbook
from openpyxl.cell.cell import MergedCell
from openpyxl.formula.tokenizer import Tokenizer, TokenizerError
from openpyxl.utils.cell import get_column_letter, quote_sheetname
from openpyxl.worksheet.cell_range import CellRange
from openpyxl.worksheet.worksheet import Worksheet
from pydantic import ValidationError

from artifact_runtime.common.files import ensure_parent, require_file
from artifact_runtime.common.render import recalculate_workbook
from artifact_runtime.errors import ArtifactError
from artifact_runtime.specs import CellStyle

from .build import (
    MAX_COLUMN,
    MAX_ROW,
    _apply_style,
    _assign_title,
    _coordinate,
    _load_workbook,
    _merge_range,
    _save_workbook,
    _set_value,
    _sheet,
    _validate_sheet_name,
)


def _invalid(message: str) -> ArtifactError:
    return ArtifactError(message, code="invalid_operation")


def _name(op: dict, key: str) -> str:
    value = op.get(key)
    if not isinstance(value, str) or not value.strip():
        raise _invalid(f"{key!r} must be a nonempty string.")
    return value


def _style(value: Any) -> CellStyle:
    if not isinstance(value, dict):
        raise _invalid("'style' must be an object.")
    return CellStyle.model_validate(value)


def _scalar(value: Any) -> None:
    if value is not None and not isinstance(value, (str, bool, int, float)):
        raise _invalid("Cell values must be strings, numbers, booleans, or null.")


def _set(sheet: Worksheet, op: dict) -> int:
    cell = sheet[_coordinate(_name(op, "cell"), single=True)]
    if isinstance(cell, MergedCell):
        raise _invalid(f"{cell.coordinate} is inside a merge. Set the top-left cell of the merged range.")
    if ("formula" in op) == ("value" in op):
        raise _invalid("A set operation requires exactly one of 'value' and 'formula'.")
    if "formula" in op:
        formula = _name(op, "formula").strip().lstrip("=").strip()
        if not formula:
            raise _invalid("'formula' must contain an Excel expression.")
        _set_value(cell, "=" + formula)
    else:
        value = op["value"]
        _scalar(value)
        _set_value(cell, value, literal=True)
    if "style" in op:
        _apply_style(cell, _style(op["style"]))
    return 1


def _append(sheet: Worksheet, op: dict) -> int:
    rows = op.get("rows")
    if not isinstance(rows, list) or any(not isinstance(row, list) for row in rows):
        raise _invalid("'rows' must be a list of row lists.")
    # Merged cells and loaded blank rows can extend the worksheet beyond its values.
    # Worksheet.append uses the sheet's tracked current row for the same reason.
    if sheet._current_row + len(rows) > MAX_ROW:
        raise _invalid("Appending these rows would exceed Excel's row limit.")
    for row in rows:
        if len(row) > MAX_COLUMN:
            raise _invalid("A row exceeds Excel's column limit.")
        for value in row:
            _scalar(value)
        sheet.append([])
        for index, value in enumerate(row, 1):
            _set_value(sheet.cell(sheet._current_row, index), value)
    return len(rows)


def _width(sheet: Worksheet, op: dict) -> None:
    column = op.get("column")
    if isinstance(column, int) and not isinstance(column, bool) and 1 <= column <= MAX_COLUMN:
        column = get_column_letter(column)
    if not isinstance(column, str) or not column.isascii() or not column.isalpha():
        raise _invalid("'column' must be a column letter or a 1-based column number.")
    column = _coordinate(f"{column}1", single=True)[:-1]
    width = op.get("width")
    if (
        not isinstance(width, (int, float)) or isinstance(width, bool)
        or not 0 < width <= 255 or not math.isfinite(width)
    ):
        raise _invalid("'width' must be a number greater than 0 and at most 255.")
    sheet.column_dimensions[column].width = width


def _format(sheet: Worksheet, op: dict) -> int:
    target = CellRange(_coordinate(_name(op, "range")))
    style = _style(op.get("style"))
    changed = 0
    for row, col in target.cells:
        cell = sheet.cell(row, col)
        if not isinstance(cell, MergedCell):
            _apply_style(cell, style)
            changed += 1
    return changed


def _rename_reference(expression: str, old: str, new: str) -> str:
    if "!" not in expression:
        return expression
    is_formula = expression.startswith("=")
    try:
        formula = Tokenizer(expression if is_formula else "=" + expression)
    except TokenizerError:
        return expression
    previous = {old.casefold(), quote_sheetname(old).casefold()}
    changed = False
    for token in formula.items:
        if token.type != "OPERAND" or token.subtype != "RANGE":
            continue
        prefix, _, address = token.value.rpartition("!")
        if prefix.casefold() in previous:
            token.value = f"{quote_sheetname(new)}!{address}"
            changed = True
    if not changed:
        return expression
    rendered = formula.render()
    return rendered if is_formula else rendered[1:]


def _rename(book: Workbook, sheet: Worksheet, new: str) -> None:
    old = sheet.title
    if old == new:
        return
    _assign_title(sheet, new)
    for worksheet in book.worksheets:
        for cell in worksheet._cells.values():
            if cell.data_type != "f":
                continue
            if isinstance(cell.value, str):
                cell.value = _rename_reference(cell.value, old, new)
            elif getattr(cell.value, "text", None):
                cell.value.text = _rename_reference(cell.value.text, old, new)
        for defined_name in worksheet.defined_names.values():
            if defined_name.attr_text:
                defined_name.attr_text = _rename_reference(defined_name.attr_text, old, new)
        for validation in worksheet.data_validations.dataValidation:
            if validation.formula1:
                validation.formula1 = _rename_reference(validation.formula1, old, new)
            if validation.formula2:
                validation.formula2 = _rename_reference(validation.formula2, old, new)
        for group in worksheet.conditional_formatting:
            for rule in worksheet.conditional_formatting[group]:
                rule.formula = [_rename_reference(formula, old, new) for formula in rule.formula]
        for chart in worksheet._charts:
            for series in chart.series:
                references = (
                    getattr(series.val, "numRef", None),
                    getattr(series.cat, "numRef", None),
                    getattr(series.cat, "strRef", None),
                    getattr(series.tx, "strRef", None),
                )
                for reference in references:
                    if reference is not None and reference.f:
                        reference.f = _rename_reference(reference.f, old, new)
    for defined_name in book.defined_names.values():
        if defined_name.attr_text:
            defined_name.attr_text = _rename_reference(defined_name.attr_text, old, new)


def _add_sheet(book: Workbook, op: dict) -> None:
    name = _name(op, "name")
    _validate_sheet_name(name, book)
    columns = op.get("columns", [])
    if (
        not isinstance(columns, list) or len(columns) > MAX_COLUMN
        or any(not isinstance(header, str) or not header.strip() for header in columns)
    ):
        raise _invalid("'columns' must be a list of nonempty header strings within Excel's column limit.")
    sheet = book.create_sheet(name)
    for col, header in enumerate(columns, 1):
        _set_value(sheet.cell(1, col), header, literal=True)


def _optional_address(op: dict, key: str, *aliases: str) -> str | None:
    value = next((op[field] for field in (key, *aliases) if field in op), None)
    if value is not None and not isinstance(value, str):
        raise _invalid(f"{key!r} must be an Excel address or null.")
    return value


def _operate(book: Workbook, op: dict, action: str, counts: Counter[str]) -> None:
    if action == "add_sheet":
        _add_sheet(book, op)
        return

    sheet = _sheet(book, _name(op, "sheet"))
    if action == "set":
        counts["cells_set"] += _set(sheet, op)
    elif action == "append":
        counts["rows_appended"] += _append(sheet, op)
    elif action == "rename_sheet":
        new_name_key = "new_name" if "new_name" in op else "name"
        _rename(book, sheet, _name(op, new_name_key))
    elif action == "delete_sheet":
        book.remove(sheet)
    elif action == "width":
        _width(sheet, op)
    elif action == "merge":
        _merge_range(sheet, _name(op, "range"))
    elif action == "format":
        counts["cells_formatted"] += _format(sheet, op)
    elif action == "freeze":
        address = _optional_address(op, "cell", "address", "panes")
        if sheet.sheet_view.pane is not None:
            sheet.sheet_view.pane = None
            selection = sheet.sheet_view.selection[-1]
            selection.pane = None
            sheet.sheet_view.selection = [selection]
        sheet.freeze_panes = _coordinate(address, single=True) if address is not None else None
    elif action == "autofilter":
        address = op.get("range", sheet.calculate_dimension())
        if address is not None and not isinstance(address, str):
            raise _invalid("'range' must be an Excel address or null.")
        if address is None:
            sheet.auto_filter = type(sheet.auto_filter)()
        else:
            sheet.auto_filter.ref = _coordinate(address)


def apply_operations(path: Path, operations: list[dict], out: Path | None = None) -> dict:
    source = require_file(path, label="workbook")
    target = (out or source).expanduser().resolve()
    if not isinstance(operations, list):
        raise _invalid("Operations must be a list of objects.")
    book = _load_workbook(
        source, rich_text=True,
        keep_vba=source.suffix.lower() in {".xlsm", ".xltm"} and target.suffix.lower() in {".xlsm", ".xltm"},
    )
    actions: Counter[str] = Counter()
    counts: Counter[str] = Counter(cells_set=0, rows_appended=0, cells_formatted=0)
    supported = {
        "set", "append", "rename_sheet", "delete_sheet", "add_sheet",
        "width", "merge", "format", "freeze", "autofilter",
    }
    try:
        active = book.active
        for index, op in enumerate(operations, 1):
            try:
                if not isinstance(op, dict):
                    raise _invalid("Each operation must be an object.")
                action = _name(op, "action")
                if action not in supported:
                    raise _invalid(f"Unknown operation: {action!r}.")
                _operate(book, op, action, counts)
                actions[action] += 1
            except ArtifactError as exc:
                raise ArtifactError(
                    f"Operation {index}: {exc}", code=exc.code,
                    details={"operation": index, "details": exc.details},
                ) from exc
            except (ValidationError, TypeError, ValueError) as exc:
                raise _invalid(f"Operation {index}: {exc}") from exc
        visible = [book[name] for name in book.sheetnames if book[name].sheet_state == "visible"]
        if not visible:
            raise _invalid("Excel requires at least one visible sheet.")
        book.active = active if active in visible else visible[0]
        _save_workbook(book, target)
        return {
            "ok": True, "input": str(source), "output": str(target), "bytes": target.stat().st_size,
            "operations": len(operations), "counts": dict(actions), **counts, "sheets": book.sheetnames,
        }
    finally:
        book.close()


def recalc_workbook(path: Path, out: Path | None = None) -> dict:
    source = require_file(path, label="workbook")
    target = (out or source.with_name(f"{source.stem}.recalculated{source.suffix}")).expanduser().resolve()
    if target.suffix.lower() not in {".xlsx", ".xlsm"}:
        raise ArtifactError("Recalculated workbooks require an .xlsx or .xlsm output.", code="invalid_path")
    ensure_parent(target)
    with TemporaryDirectory(prefix=".recalculate-", dir=target.parent) as staging:
        staged_output = Path(staging) / f"recalculated{target.suffix}"
        result = recalculate_workbook(source, Path(staging), output=staged_output)
        if result.get("ok"):
            artifact = Path(result["output"])
            if target.suffix.lower() == ".xlsm":
                with ZipFile(artifact) as archive:
                    if b"application/vnd.ms-excel.sheet.macroEnabled.main+xml" not in archive.read("[Content_Types].xml"):
                        raise ArtifactError(
                            "The recalculation backend did not preserve the .xlsm format.",
                            code="recalc_format_changed",
                        )
            os.replace(artifact, target)
            result = {**result, "output": str(target)}
        return result

