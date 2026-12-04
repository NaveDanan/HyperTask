from __future__ import annotations

import math
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date, datetime, time
from decimal import Decimal
from typing import Any

from artifact_runtime.errors import ArtifactError, DependencyError

from .build import _bounds, _coordinate


@contextmanager
def _excel() -> Iterator[Any]:
    try:
        import pythoncom
        import pywintypes
        from win32com.client import GetActiveObject
    except ImportError as exc:
        raise DependencyError("Live Excel requires Windows and pywin32.") from exc

    pythoncom.CoInitialize()
    try:
        try:
            app = GetActiveObject("Excel.Application")
        except pywintypes.com_error as exc:
            raise ArtifactError(
                "No active Excel instance was found. Open Microsoft Excel and the workbook, then retry.",
                code="excel_not_running",
            ) from exc
        try:
            yield app
        except pywintypes.com_error as exc:
            detail = (exc.excepinfo or (None, None, None))[2] or exc.strerror
            raise ArtifactError(f"Excel could not complete the operation: {detail}", code="excel_error") from exc
        finally:
            del app
    finally:
        pythoncom.CoUninitialize()


def _identity(book: Any) -> dict[str, Any]:
    return {"name": str(book.Name), "path": str(book.FullName) if book.Path else None}


def _autosave(book: Any) -> bool:
    # AutoSaveOn exists only in Excel versions with AutoSave (OneDrive/SharePoint); older ones never save on their own.
    try:
        return bool(book.AutoSaveOn)
    except Exception:  # noqa: BLE001 - missing property or COM error: AutoSave is not on
        return False


def _resolve_exact(app: Any, name: str | None, path: str | None) -> Any:
    """The one open workbook whose name AND full path (None: never saved) are exactly these.

    Used for every change: no index, active-workbook or partial-name fallback, so a change never lands in a workbook
    other than the one approved (an unsaved "Book1" never resolves to "Book10"). The caller then uses this same COM
    object for the whole operation.
    """
    if not isinstance(name, str) or not name:
        raise ArtifactError("Changing a workbook needs its exact name and full path.", code="invalid_workbook_selector")
    books = app.Workbooks
    matches = []
    for number in range(1, books.Count + 1):
        book = books(number)
        if _identity(book) == {"name": name, "path": path}:
            matches.append(book)
    if len(matches) == 1:
        return matches[0]
    if matches:
        raise ArtifactError(f"Workbook {name!r} matches multiple open workbooks exactly.", code="ambiguous_workbook")
    where = f"at {path!r}" if path else "(never saved)"
    raise ArtifactError(f"No open workbook is exactly {name!r} {where}.", code="workbook_not_found")


def _resolve(app: Any, name: str | None, index: int | None) -> Any:
    books = app.Workbooks
    if name is not None and index is not None:
        raise ArtifactError("Specify either a workbook name or a 1-based index.", code="invalid_workbook_selector")
    if index is not None:
        if not isinstance(index, int) or isinstance(index, bool) or not 1 <= index <= books.Count:
            raise ArtifactError(
                f"Workbook index {index!r} is outside the open workbook list (1–{books.Count}).",
                code="workbook_not_found",
            )
        return books(index)
    if name is None:
        active = app.ActiveWorkbook
        if active is not None:
            return active
        raise ArtifactError(
            "Excel has no active workbook. Open or activate a workbook, then retry.",
            code="workbook_not_found",
        )
    if not isinstance(name, str) or not name.strip():
        raise ArtifactError("Workbook name must be a nonempty string.", code="invalid_workbook_selector")
    query = name.strip().casefold()
    exact_matches = []
    partial_matches = []
    for number in range(1, books.Count + 1):
        book = books(number)
        names = (str(book.Name).casefold(), str(book.FullName).casefold())
        if query in names:
            exact_matches.append(book)
        elif any(query in candidate for candidate in names):
            partial_matches.append(book)
    matches = exact_matches or partial_matches
    if len(matches) == 1:
        return matches[0]
    if matches:
        names = ", ".join(str(book.Name) for book in matches)
        raise ArtifactError(
            f"Workbook name {name!r} matches multiple open workbooks ({names}). Use a 1-based index.",
            code="ambiguous_workbook",
        )
    raise ArtifactError(f"No open workbook matches {name!r}.", code="workbook_not_found")


def list_workbooks() -> list[dict]:
    with _excel() as app:
        books = app.Workbooks
        active = app.ActiveWorkbook
        active_path = str(active.FullName).casefold() if active is not None else None
        records = []
        for index in range(1, books.Count + 1):
            book = books(index)
            sheets = book.Sheets
            records.append({
                **_identity(book),
                "index": index,
                "saved": bool(book.Saved),
                "autosave": _autosave(book),
                "active": str(book.FullName).casefold() == active_path,
                "sheets": [str(sheets(i).Name) for i in range(1, sheets.Count + 1)],
            })
        return records


def _worksheet(book: Any, name: str) -> Any:
    worksheets = book.Worksheets
    for index in range(1, worksheets.Count + 1):
        sheet = worksheets(index)
        if str(sheet.Name).casefold() == name.casefold():
            return sheet
    raise ArtifactError(f"Worksheet not found: {name!r}", code="sheet_not_found")


def _json_value(value: Any) -> Any:
    if isinstance(value, (date, time)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value) if value.is_finite() and math.isfinite(float(value)) else None
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def _matrix(value: Any, height: int, width: int) -> list[list[Any]]:
    if height == width == 1 and not isinstance(value, (tuple, list)):
        return [[_json_value(value)]]
    return [[_json_value(cell) for cell in row] for row in value]


def _formulas(target: Any, height: int, width: int) -> list[list[str | None]]:
    has_formula = target.HasFormula
    if has_formula is False:
        return [[None] * width for _ in range(height)]
    formulas = _matrix(target.Formula, height, width)
    if has_formula is None:
        for row, values in enumerate(formulas, 1):
            for column, value in enumerate(values, 1):
                if not (
                    isinstance(value, str) and value.startswith("=")
                    and target.Cells(row, column).HasFormula
                ):
                    values[column - 1] = None
    return formulas


def _number_formats(target: Any, height: int, width: int) -> list[list[str | None]]:
    number_format = target.NumberFormat
    if number_format is not None:
        return [[number_format] * width for _ in range(height)]
    return [
        [target.Cells(row, column).NumberFormat for column in range(1, width + 1)]
        for row in range(1, height + 1)
    ]


def _shape(address: str) -> tuple[str, int, int]:
    first_col, first_row, last_col, last_row = _bounds(address)
    return _coordinate(address), last_row - first_row + 1, last_col - first_col + 1


def read_range(
    sheet: str, address: str, *, workbook: str | None = None, index: int | None = None,
    headers: bool = True,
) -> dict:
    address, height, width = _shape(address)
    with _excel() as app:
        book = _resolve(app, workbook, index)
        worksheet = _worksheet(book, sheet)
        target = worksheet.Range(address)
        values = _matrix(target.Value, height, width)
        return {
            "ok": True, "workbook": _identity(book), "sheet": str(worksheet.Name), "address": address,
            "values": values, "formulas": _formulas(target, height, width),
            "number_formats": _number_formats(target, height, width),
            "headers": values[0] if headers else None,
        }


def _write_values(values: list[list[object]] | list[object], height: int, width: int) -> list[list[object]]:
    if not isinstance(values, list):
        raise ArtifactError("'values' must be a list.", code="invalid_range_shape")
    if all(isinstance(row, list) for row in values):
        rows = values
    elif any(isinstance(row, list) for row in values):
        raise ArtifactError("'values' must consistently use rows or scalar cells.", code="invalid_range_shape")
    elif height == 1:
        rows = [values]
    elif width == 1:
        rows = [[value] for value in values]
    else:
        raise ArtifactError("Use one list per row for a multi-row, multi-column range.", code="invalid_range_shape")
    if len(rows) != height or any(len(row) != width for row in rows):
        raise ArtifactError(
            f"The target range requires {height} row(s) and {width} column(s).",
            code="invalid_range_shape",
        )
    for row in rows:
        for value in row:
            if isinstance(value, dict):
                formula = value.get("formula")
                if set(value) != {"formula"} or not isinstance(formula, str) or not formula.strip().startswith("="):
                    raise ArtifactError('A formula cell is {"formula": "=..."}.', code="invalid_cell_value")
                if len(formula) > 8_192:
                    raise ArtifactError("Formula exceeds Excel's formula limit.", code="invalid_cell_value")
                continue
            if value is not None and not isinstance(value, (str, bool, int, float, Decimal, date)):
                raise ArtifactError("Excel values must be scalar values.", code="invalid_cell_value")
            if (
                isinstance(value, Decimal) and not value.is_finite()
                or isinstance(value, (float, Decimal)) and not math.isfinite(value)
            ):
                raise ArtifactError("Excel values cannot contain a non-finite number.", code="invalid_cell_value")
            if isinstance(value, str) and len(value) > 32_767:
                raise ArtifactError("Text exceeds Excel's cell limit.", code="invalid_cell_value")
    return rows


def _excel_value(value: object) -> object:
    # Only an explicit {"formula": "=..."} becomes a formula. Text is entered with Excel's text prefix (an apostrophe,
    # not part of the value), so "+1-212-555-0100", "=x", "00123" or "1/2" stay exactly the text given.
    if isinstance(value, dict):
        return value["formula"].strip()
    if isinstance(value, str):
        return "'" + value if value else value
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, date) and not isinstance(value, datetime):
        return datetime.combine(value, time.min)
    return value


def _writable(worksheet: Any, target: Any) -> None:
    # A protected sheet refuses changes to locked cells: refuse before anything is written.
    if worksheet.ProtectContents and target.Locked is not False:
        raise ArtifactError(
            "The worksheet is protected and the range has locked cells. Unprotect it in Excel first.",
            code="sheet_protected",
        )


def write_range(
    sheet: str, address: str, values: list[list[object]] | list[object], *,
    workbook: str, path: str | None,
) -> dict:
    """Write into the workbook whose name and full path are exactly these (see _resolve_exact).

    Every check happens before the write. A failure while Excel writes is reported as ``excel_write_incomplete``
    (some cells may have changed); a failure reading the result back after a completed write is reported in the
    result (``readback_error``), never as a failed write.
    """
    address, height, width = _shape(address)
    rows = _write_values(values, height, width)
    payload = tuple(tuple(_excel_value(value) for value in row) for row in rows)
    with _excel() as app:
        book = _resolve_exact(app, workbook, path)
        worksheet = _worksheet(book, sheet)
        target = worksheet.Range(address)
        _writable(worksheet, target)
        before = _matrix(target.Value, height, width)
        try:
            target.Formula = payload[0][0] if height == width == 1 else payload
        except Exception as exc:  # noqa: BLE001 - Excel may have changed some cells before it failed
            info = getattr(exc, "excepinfo", None)
            detail = (info[2] if info and len(info) > 2 else None) or str(exc)
            raise ArtifactError(f"Excel stopped while writing; some cells may have changed: {detail}", code="excel_write_incomplete") from exc
        result: dict[str, Any] = {
            "ok": True, "written": True, "workbook": _identity(book), "sheet": str(worksheet.Name), "address": address,
            "old_values": before,
        }
        try:
            result["new_values"] = _matrix(target.Value, height, width)
        except Exception as exc:  # noqa: BLE001 - the write itself completed
            result["new_values"] = None
            result["readback_error"] = f"The write completed, but reading the cells back failed: {exc}"
        return result


def live_recalculate(*, workbook: str | None = None, index: int | None = None) -> dict:
    with _excel() as app:
        book = _resolve(app, workbook, index)
        app.CalculateFullRebuild()
        return {"ok": True, "workbook": _identity(book)}


def live_save(*, workbook: str, path: str | None, expect_saved: bool = False) -> dict:
    """Save the workbook whose name and full path are exactly these.

    ``expect_saved``: the owner approved saving a workbook shown as already saved, so edits made since are refused
    (``workbook_changed``) instead of being saved. A failure while Excel saves is ``excel_save_incomplete``.
    """
    with _excel() as app:
        book = _resolve_exact(app, workbook, path)
        if not book.Path or book.ReadOnly:
            raise ArtifactError(
                "Save this workbook to a writable file in Excel first.",
                code="workbook_requires_save_as",
            )
        if expect_saved and not bool(book.Saved):
            raise ArtifactError(
                "The workbook has changes made after the save was approved; nothing was saved.",
                code="workbook_changed",
            )
        try:
            book.Save()
        except Exception as exc:  # noqa: BLE001 - Excel may have written part of the file
            raise ArtifactError(f"Excel stopped while saving: {exc}", code="excel_save_incomplete") from exc
        return {"ok": True, "workbook": _identity(book), "saved": bool(book.Saved)}

