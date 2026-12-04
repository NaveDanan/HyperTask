import json
from pathlib import Path

import pytest

from artifact_runtime.cli import main


def test_doctor_json(capsys):
    status = main(["doctor", "--json"])
    output = capsys.readouterr()
    report = json.loads(output.out)

    assert status == 0
    assert output.err == ""
    assert report["python"]
    assert report["packages"]["pydantic"]
    assert report["packages"]["python-docx"]
    assert report["backends"]["pdf"] == ["pdfium"]
    assert set(report["backends"]) == {"docx", "pdf", "pptx", "xlsx"}
    assert report["ok"] == all(report["backends"].values())


def test_schemas_command_writes_files(tmp_path, capsys):
    outdir = tmp_path / "generated schemas"

    status = main(["schemas", "--out", str(outdir)])
    assert status == 0
    assert capsys.readouterr().err == ""
    names = {path.name for path in outdir.glob("*.schema.json")}
    assert names == {
        "document.schema.json",
        "pdf.schema.json",
        "presentation.schema.json",
        "spreadsheet.schema.json",
    }
    assert json.loads((outdir / "document.schema.json").read_text(encoding="utf-8"))["title"] == (
        "DocumentSpec"
    )


@pytest.mark.parametrize("format", ["docx", "pdf"])
def test_create_and_inspect_json(tmp_path, capsys, format):
    path = tmp_path / "spec.json"
    path.write_text(
        json.dumps(
            {
                "title": "Stock reconciliation",
                "author": "Robin Chen",
                "blocks": [
                    {"type": "heading", "text": "Packing bench"},
                    {"type": "paragraph", "text": "Count twelve steel pins."},
                ],
            }
        ),
        encoding="utf-8",
    )
    destination = tmp_path / f"stock report.{format}"

    status = main([format, "create", "--spec", str(path), "--out", str(destination), "--json"])
    output = capsys.readouterr()
    created = json.loads(output.out)

    assert status == 0, created
    assert output.err == ""
    assert created["ok"]
    assert Path(created["output"]) == destination
    assert created["bytes"] == destination.stat().st_size > 0

    status = main([format, "inspect", "--input", str(destination), "--json"])
    output = capsys.readouterr()
    info = json.loads(output.out)

    assert status == 0, info
    assert output.err == ""
    assert info["ok"]
    assert Path(info["file"]) == destination
    assert info["metadata"]["title"] == "Stock reconciliation"
    assert info["metadata"]["author"] == "Robin Chen"
    if format == "docx":
        assert {"level": 1, "text": "Packing bench"} in info["headings"]
    else:
        assert info["pages"] == info["text"]["pages_with_text"] == 1


def test_invalid_spec_exits_one_with_json_validation_error(tmp_path, capsys):
    path = tmp_path / "invalid.json"
    path.write_text(
        json.dumps({"title": "Stock", "blocks": [{"type": "heading"}]}), encoding="utf-8"
    )
    destination = tmp_path / "invalid.docx"

    status = main(["docx", "create", "--spec", str(path), "--out", str(destination), "--json"])
    output = capsys.readouterr()
    error = json.loads(output.out)

    assert status == 1
    assert output.err == ""
    assert error["ok"] is False
    assert error["code"] == "invalid_spec"
    assert "invalid.json" in error["error"]
    assert [detail["path"] for detail in error["details"]] == ["blocks.0.heading.text"]
    assert not destination.exists()


def test_missing_input_exits_one_with_json_error(tmp_path, capsys):
    path = tmp_path / "missing.pdf"

    status = main(["pdf", "inspect", "--input", str(path), "--json"])
    output = capsys.readouterr()
    error = json.loads(output.out)

    assert status == 1
    assert output.err == ""
    assert error["ok"] is False
    assert error["code"] == "file_not_found"
    assert str(path) in error["error"]
