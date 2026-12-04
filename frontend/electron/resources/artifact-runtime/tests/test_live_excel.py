"""HyperTask: live Excel changes resolve one exact workbook, write text literally and never save inline.

Excel is replaced by small fakes of the COM objects live.py uses, so these run on any platform.
"""
from __future__ import annotations

from contextlib import contextmanager

import pytest

from artifact_runtime import cli
from artifact_runtime.errors import ArtifactError
from artifact_runtime.spreadsheets import live


class FakeRange:
    def __init__(self, sheet: "FakeSheet", height: int, width: int) -> None:
        self.sheet, self.height, self.width = sheet, height, width
        self.Locked = sheet.locked

    @property
    def Value(self):  # noqa: N802 - COM name
        if self.sheet.fail_readback and self.sheet.written is not None:
            raise RuntimeError("read failed")
        if self.height == self.width == 1:
            return None
        return tuple(tuple(None for _ in range(self.width)) for _ in range(self.height))

    @property
    def Formula(self):  # noqa: N802 - COM name
        return self.sheet.written

    @Formula.setter
    def Formula(self, payload):  # noqa: N802 - COM name
        if self.sheet.fail_write:
            raise RuntimeError("Excel is busy")
        self.sheet.written = payload


class FakeSheet:
    def __init__(self, name: str, *, protected: bool = False, locked: bool = True) -> None:
        self.Name, self.ProtectContents, self.locked = name, protected, locked
        self.written = None
        self.fail_write = self.fail_readback = False

    def Range(self, address: str) -> FakeRange:  # noqa: N802 - COM name
        first, _, last = address.partition(":")
        width = 1 if not last else ord(last[0]) - ord(first[0]) + 1
        height = 1 if not last else int(last[1:]) - int(first[1:]) + 1
        return FakeRange(self, height, width)


class FakeCollection:
    def __init__(self, items: list) -> None:
        self.items = items

    @property
    def Count(self) -> int:  # noqa: N802 - COM name
        return len(self.items)

    def __call__(self, index: int):
        return self.items[index - 1]


class FakeBook:
    def __init__(self, name: str, path: str | None, *, saved: bool = True, sheets: list[FakeSheet] | None = None) -> None:
        self.Name = name
        self.FullName = path or name
        self.Path = path.rsplit("\\", 1)[0] if path else ""
        self.Saved, self.ReadOnly, self.AutoSaveOn = saved, False, False
        self.Worksheets = self.Sheets = FakeCollection(sheets or [FakeSheet("Sheet1")])
        self.saves = 0

    def Save(self) -> None:  # noqa: N802 - COM name
        self.saves += 1
        self.Saved = True


class FakeApp:
    def __init__(self, books: list[FakeBook]) -> None:
        self.Workbooks = FakeCollection(books)
        self.ActiveWorkbook = books[0] if books else None


@pytest.fixture
def excel(monkeypatch):
    state: dict = {}

    @contextmanager
    def fake():
        yield state["app"]

    monkeypatch.setattr(live, "_excel", fake)

    def use(*books: FakeBook) -> FakeApp:
        state["app"] = FakeApp(list(books))
        return state["app"]

    return use


def test_changes_need_the_exact_name_and_path_without_partial_fallback(excel):
    book10 = FakeBook("Book10", None, saved=False)
    excel(book10)
    # The approved unsaved Book1 was closed; Book10 must never be chosen for it.
    with pytest.raises(ArtifactError) as error:
        live.write_range("Sheet1", "A1", [[1]], workbook="Book1", path=None)
    assert error.value.code == "workbook_not_found"
    with pytest.raises(ArtifactError):
        live.live_save(workbook="Book1", path=None)
    assert book10.Worksheets(1).written is None and book10.saves == 0

    # Same name, another file: the full path must match too.
    saved = FakeBook("Budget.xlsx", "C:\\Work\\Budget.xlsx")
    excel(saved)
    with pytest.raises(ArtifactError) as error:
        live.write_range("Sheet1", "A1", [[1]], workbook="Budget.xlsx", path="D:\\Copy\\Budget.xlsx")
    assert error.value.code == "workbook_not_found"
    result = live.write_range("Sheet1", "A1", [[1]], workbook="Budget.xlsx", path="C:\\Work\\Budget.xlsx")
    assert result["workbook"] == {"name": "Budget.xlsx", "path": "C:\\Work\\Budget.xlsx"} and result["written"] is True


def test_text_is_written_literally_and_only_explicit_formulas_are_formulas(excel):
    book = FakeBook("Contacts.xlsx", "C:\\Work\\Contacts.xlsx")
    excel(book)
    live.write_range("Sheet1", "A1:D1", [["+1-212-555-0100", "=1+1", {"formula": "=SUM(B2:B5)"}, 7]],
                     workbook="Contacts.xlsx", path="C:\\Work\\Contacts.xlsx")
    assert book.Worksheets(1).written == (("'+1-212-555-0100", "'=1+1", "=SUM(B2:B5)", 7),)
    with pytest.raises(ArtifactError) as error:
        live.write_range("Sheet1", "A1", [[{"formula": "SUM(A1)"}]], workbook="Contacts.xlsx", path="C:\\Work\\Contacts.xlsx")
    assert error.value.code == "invalid_cell_value"


def test_refuses_protected_ranges_before_writing_and_reports_a_partial_outcome(excel):
    protected = FakeSheet("Sheet1", protected=True)
    book = FakeBook("Locked.xlsx", "C:\\Work\\Locked.xlsx", sheets=[protected])
    excel(book)
    with pytest.raises(ArtifactError) as error:
        live.write_range("Sheet1", "A1", [[1]], workbook="Locked.xlsx", path="C:\\Work\\Locked.xlsx")
    assert error.value.code == "sheet_protected" and protected.written is None

    sheet = FakeSheet("Sheet1")
    excel(FakeBook("Data.xlsx", "C:\\Work\\Data.xlsx", sheets=[sheet]))
    sheet.fail_write = True
    with pytest.raises(ArtifactError) as error:
        live.write_range("Sheet1", "A1", [[1]], workbook="Data.xlsx", path="C:\\Work\\Data.xlsx")
    assert error.value.code == "excel_write_incomplete"
    sheet.fail_write, sheet.fail_readback = False, True
    result = live.write_range("Sheet1", "A1", [[1]], workbook="Data.xlsx", path="C:\\Work\\Data.xlsx")
    assert result["written"] is True and result["new_values"] is None and "readback_error" in result


def test_save_refuses_edits_made_after_an_already_saved_approval(excel):
    book = FakeBook("Plan.xlsx", "C:\\Work\\Plan.xlsx", saved=False)
    excel(book)
    with pytest.raises(ArtifactError) as error:
        live.live_save(workbook="Plan.xlsx", path="C:\\Work\\Plan.xlsx", expect_saved=True)
    assert error.value.code == "workbook_changed" and book.saves == 0
    assert live.live_save(workbook="Plan.xlsx", path="C:\\Work\\Plan.xlsx")["saved"] is True
    assert book.saves == 1


def test_lists_autosave(excel):
    book = FakeBook("Cloud.xlsx", "https://contoso.sharepoint.com/Cloud.xlsx")
    book.AutoSaveOn = True
    excel(book)
    assert live.list_workbooks()[0]["autosave"] is True


def test_cli_write_has_no_inline_save_and_changes_need_name_and_path():
    parser = cli.build_parser()
    with pytest.raises(SystemExit):
        parser.parse_args(["excel", "write", "--sheet=S", "--range=A1", "--values=v.json", "--workbook=B.xlsx", "--path=", "--save"])
    with pytest.raises(SystemExit):
        parser.parse_args(["excel", "write", "--sheet=S", "--range=A1", "--values=v.json", "--workbook=B.xlsx"])
    with pytest.raises(SystemExit):
        parser.parse_args(["excel", "save", "--index=1"])
    args = parser.parse_args(["excel", "save", "--workbook=B.xlsx", "--path=C:\\B.xlsx", "--expect-saved"])
    assert args.expect_saved is True
