import json

import pytest
from pydantic import ValidationError

from artifact_runtime.errors import SpecError
from artifact_runtime.specs import (
    DocumentSpec,
    PresentationSpec,
    SheetSpec,
    SlideTable,
    TableBlock,
    Theme,
    WorkbookSpec,
    load_spec,
    write_schemas,
)


@pytest.mark.parametrize("color", ["#1a2b3c", "1a2b3c", "  #1A2B3C  "])
def test_spec_colors_normalize_six_digit_hex(color):
    assert Theme(accent=color).accent == "#1A2B3C"


@pytest.mark.parametrize("color", ["#abc", "#12345678", "#12XY56", "blue", ""])
def test_spec_colors_reject_invalid_hex(color):
    with pytest.raises(ValidationError, match="six-digit hex color"):
        Theme(accent=color)


def test_tables_accept_matching_columns():
    block = TableBlock(
        header=["Item", "Count"], rows=[["Pins", 7]], widths_in=[2, 1], align=["left", "right"]
    )
    headerless = TableBlock(rows=[["Pins", 7], ["Clips", 6]])
    slide_table = SlideTable(header=block.header, rows=block.rows, widths_in=block.widths_in)

    assert block.rows == slide_table.rows == [["Pins", 7]]
    assert headerless.rows[1] == ["Clips", 6]


@pytest.mark.parametrize(
    ("payload", "message"),
    [
        ({}, "table needs a header or at least one row"),
        ({"header": ["A", "B"], "rows": [[1]]}, "every table row must have 2 cells"),
        ({"rows": [[1, 2], [3]]}, "every table row must have 2 cells"),
        ({"header": ["A", "B"], "widths_in": [1]}, "widths_in must have 2 values"),
        ({"header": ["A", "B"], "align": ["left"]}, "align must have 2 values"),
    ],
)
def test_table_block_rejects_invalid_shapes(payload, message):
    with pytest.raises(ValidationError, match=message):
        TableBlock.model_validate(payload)


@pytest.mark.parametrize(
    ("payload", "message"),
    [
        ({"rows": [[1, 2]]}, "every table row must have 1 cells"),
        ({"widths_in": [1, 2]}, "widths_in must have 1 values"),
    ],
)
def test_slide_table_rejects_invalid_shapes(payload, message):
    with pytest.raises(ValidationError, match=message):
        SlideTable.model_validate({"header": ["Count"], **payload})


def test_workbook_sheet_names_are_unique_case_insensitively():
    north = {"name": "North", "columns": [{"header": "Count"}]}
    south = {**north, "name": "South"}
    duplicate = {**north, "name": "nOrTh"}

    workbook = WorkbookSpec.model_validate({"title": "Stock counts", "sheets": [north, south]})
    assert [sheet.name for sheet in workbook.sheets] == ["North", "South"]
    with pytest.raises(ValidationError, match="sheet names must be unique"):
        WorkbookSpec.model_validate({"title": "Stock counts", "sheets": [north, duplicate]})


def test_sheet_allows_short_rows_and_rejects_rows_with_extra_cells():
    payload = {"name": "Stock", "columns": [{"header": "Item"}, {"header": "Count"}]}

    sheet = SheetSpec.model_validate({**payload, "rows": [["Pins", 7], ["Clips"]]})
    assert sheet.rows == [["Pins", 7], ["Clips"]]
    with pytest.raises(ValidationError, match="row 2 has 3 cells but the sheet defines 2 columns"):
        SheetSpec.model_validate({**payload, "rows": [["Pins"], ["Clips", 7, 8]]})


def test_load_spec_accepts_model_names_and_classes_and_utf8_bom(tmp_path):
    path = tmp_path / "report.json"
    path.write_text('{"title": "Café inventory"}', encoding="utf-8-sig")

    assert (
        load_spec(path, "document")
        == load_spec(path, DocumentSpec)
        == DocumentSpec(title="Café inventory")
    )


def test_load_spec_rejects_unknown_model(tmp_path):
    with pytest.raises(SpecError, match="Unknown spec model: brochure"):
        load_spec(tmp_path / "brochure.json", "brochure")


def test_load_spec_reports_missing_file(tmp_path):
    path = tmp_path / "missing.json"
    with pytest.raises(SpecError, match="Spec not found") as exc:
        load_spec(path, DocumentSpec)
    assert str(path) in str(exc.value)


def test_load_spec_reports_invalid_json_position(tmp_path):
    path = tmp_path / "broken.json"
    path.write_text('{\n  "title": }', encoding="utf-8")

    with pytest.raises(SpecError, match=r"Invalid JSON .* at line 2, column 12"):
        load_spec(path, DocumentSpec)


def test_load_spec_reports_nested_validation_paths(tmp_path):
    path = tmp_path / "invalid.json"
    path.write_text(
        json.dumps({"title": "", "blocks": [{"type": "heading", "text": "", "level": 0}]}),
        encoding="utf-8",
    )

    with pytest.raises(SpecError, match="Spec validation failed for invalid.json") as exc:
        load_spec(path, "document")

    assert exc.value.code == "invalid_spec"
    details = {entry["path"]: entry["message"] for entry in exc.value.details}
    assert set(details) == {"title", "blocks.0.heading.text", "blocks.0.heading.level"}
    assert all(details.values())


def test_write_schemas_outputs_parseable_json(tmp_path):
    outdir = tmp_path / "generated" / "schemas"
    expected = {
        "document.schema.json": ("DocumentSpec", "blocks"),
        "pdf.schema.json": ("PdfSpec", "blocks"),
        "presentation.schema.json": ("PresentationSpec", "slides"),
        "spreadsheet.schema.json": ("WorkbookSpec", "sheets"),
    }

    paths = write_schemas(outdir)

    assert {path.name for path in paths} == set(expected)
    for path in paths:
        assert path.parent == outdir
        schema = json.loads(path.read_text(encoding="utf-8"))
        title, content_property = expected[path.name]
        assert schema["title"] == title
        assert schema["type"] == "object"
        assert schema["properties"][content_property]["type"] == "array"
        assert "title" in schema["required"]


def test_load_presentation_spec_validates_json(tmp_path):
    path = tmp_path / "deck.json"
    path.write_text(
        json.dumps({"title": "Inventory", "slides": [{"layout": "title", "title": "Inventory"}]}),
        encoding="utf-8",
    )

    spec = load_spec(path, "presentation")

    assert isinstance(spec, PresentationSpec)
    assert spec.slides[0].title == "Inventory"
