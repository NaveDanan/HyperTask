import pytest

from artifact_runtime.specs import WorkbookSpec
from artifact_runtime.spreadsheets.build import build_workbook
from artifact_runtime.spreadsheets.csvtools import csv_to_xlsx, sheet_to_csv, summarize_csv
from artifact_runtime.spreadsheets.edit import apply_operations
from artifact_runtime.spreadsheets.inspect import inspect_workbook


@pytest.fixture
def workbook(tmp_path):
    spec = WorkbookSpec.model_validate(
        {
            "title": "Pilot model",
            "subject": "Weekly pickup volume",
            "sheets": [
                {
                    "name": "Weekly",
                    "title": "Weekly pickup",
                    "freeze": "B3",
                    "merged": ["A1:D1"],
                    "columns": [
                        {"header": "Week of", "width": 14},
                        {"header": "Orders", "number_format": "#,##0", "align": "right"},
                        {"header": "Ready", "number_format": "#,##0", "align": "right"},
                        {"header": "On time", "number_format": "0.0%", "align": "right"},
                    ],
                    "rows": [
                        ["2 Nov", 640, 576, {"formula": "C3/B3"}],
                        ["9 Nov", 690, 635, {"formula": "C4/B4"}],
                    ],
                    "conditional_formats": [
                        {
                            "range": "D3:D4",
                            "type": "cell",
                            "operator": "lessThan",
                            "formula": "0.95",
                            "font_color": "#991B1B",
                        }
                    ],
                    "data_validations": [
                        {"range": "A3:A4", "type": "list", "values": ["Open", "Reviewed"]}
                    ],
                },
                {
                    "name": "Summary",
                    "columns": [{"header": "Stage"}, {"header": "Orders"}],
                    "rows": [["Ready", 576], ["Missed", 64]],
                    "charts": [{"type": "pie", "data_range": "A2:B3", "anchor": "D3"}],
                },
            ],
        }
    )
    path = tmp_path / "model.xlsx"
    result = build_workbook(spec, path)
    assert result["ok"]
    return path


def test_build_and_inspect_workbook(workbook):
    info = inspect_workbook(workbook)

    assert info["ok"]
    assert info["sheet_names"] == ["Weekly", "Summary"]
    weekly = info["sheets"][0]
    assert weekly["freeze_panes"] == "B3"
    assert weekly["merged_ranges"] == ["A1:D1"]
    assert weekly["formulas"] == 2
    assert weekly["conditional_formats"][0]["range"] == "D3:D4"
    assert weekly["data_validations"][0]["formula1"] == '"Open,Reviewed"'
    assert weekly["preview"][2][3] == "=C3/B3"
    summary = info["sheets"][1]
    assert summary["charts"][0]["type"] == "PieChart"
    assert summary["charts"][0]["series"] == 1
    assert info["issues"] == []


def test_edit_workbook_operations(workbook):
    result = apply_operations(
        workbook,
        [
            {"action": "append", "sheet": "Weekly", "rows": [["16 Nov", 700, 650]]},
            {"action": "set", "sheet": "Weekly", "cell": "D5", "formula": "C5/B5"},
            {
                "action": "format",
                "sheet": "Weekly",
                "range": "D5",
                "style": {"bold": True, "number_format": "0.0%"},
            },
            {"action": "width", "sheet": "Weekly", "column": "A", "width": 18},
            {"action": "rename_sheet", "sheet": "Weekly", "name": "Pilot"},
        ],
    )

    assert result["ok"]
    assert result["rows_appended"] == 1
    assert result["cells_set"] == 1
    assert result["cells_formatted"] == 1
    assert result["sheets"] == ["Pilot", "Summary"]

    info = inspect_workbook(workbook)
    pilot = info["sheets"][0]
    assert pilot["preview"][4] == ["16 Nov", 700, 650, "=C5/B5"]
    assert pilot["column_widths"]["A"] == 18.0
    assert pilot["formulas"] == 3


def test_csv_round_trip(tmp_path):
    source = tmp_path / "pickups.csv"
    source.write_text(
        "Week,Orders,Ready\n2 Nov,640,576\n9 Nov,690,635\n",
        encoding="utf-8",
    )

    summary = summarize_csv(source)
    assert summary["ok"]
    assert summary["row_count"] == 2
    assert summary["column_count"] == 3
    assert summary["headers"] == ["Week", "Orders", "Ready"]

    workbook = tmp_path / "pickups.xlsx"
    assert csv_to_xlsx(source, workbook)["ok"]
    assert inspect_workbook(workbook)["sheets"][0]["preview"][1] == ["2 Nov", 640, 576]

    restored = tmp_path / "restored.csv"
    assert sheet_to_csv(workbook, "Sheet1", restored)["ok"]
    assert restored.read_text(encoding="utf-8-sig").splitlines()[2] == "9 Nov,690,635"
