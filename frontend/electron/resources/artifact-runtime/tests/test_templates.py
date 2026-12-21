import json
from datetime import date
from pathlib import Path

import pytest
from docx import Document
from PIL import Image

from artifact_runtime.errors import ArtifactError, RenderError
from artifact_runtime.templates import preview
from artifact_runtime.templates.creator import create_template, inspect_template


def test_templates_preserve_hebrew_display_names_and_distinguish_shared_digits(tmp_path):
    reference = tmp_path / "source.md"
    reference.write_text("# Report", encoding="utf-8")
    for name, key in [("מכירות", "12084e7c30dd30d5"), ("תכנית 2026", "cfb83ba0f7b9b03f"), ("תבנית 2026", "3023e33ca16a5066")]:
        result = create_template(reference, tmp_path / "templates", name=name)
        assert result["manifest"]["name"] == name
        assert Path(result["path"]).name == f"artifact-template-u-{key}"


@pytest.mark.parametrize(
    ("suffix", "kind", "command"),
    [(".docx", "document", "docx"), (".md", "writing", "writing")],
)
def test_create_and_inspect_template(tmp_path, monkeypatch, suffix, kind, command):
    reference = tmp_path / f"stock-reference{suffix}"
    if suffix == ".docx":
        doc = Document()
        doc.add_heading("Stock checklist", level=1)
        doc.add_paragraph("Count the pins and clips.")
        doc.save(reference)

        def unavailable_renderer(*args, **kwargs):
            raise RenderError("No DOCX render backend in this test")

        monkeypatch.setattr(preview, "render_first_page", unavailable_renderer)
    else:
        reference.write_text("# Stock checklist\n\nCount the pins and clips.\n", encoding="utf-8")

    result = create_template(
        reference,
        tmp_path / "templates",
        name="Stock Checklist",
        description="Record shelf counts.",
        skill_name="count-stock",
    )

    assert result["ok"], result["issues"]
    package = Path(result["path"])
    assert package == tmp_path / "templates" / "artifact-template-stock-checklist"
    manifest_file = package / "artifact-template.json"
    manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
    assert manifest == result["manifest"]
    assert manifest["schema_version"] == 1
    assert manifest["name"] == "Stock Checklist"
    assert manifest["description"] == "Record shelf counts."
    assert manifest["skill_name"] == "count-stock"
    assert manifest["kind"] == kind
    assert manifest["extension"] == suffix
    assert date.fromisoformat(manifest["created"])
    assert manifest["reference"] == f"assets/reference{suffix}"
    assert manifest["preview"] == "assets/preview.png"
    assert isinstance(manifest["theme"], dict)
    assert manifest["theme"]["accent"].startswith("#")
    assert manifest["cli"]["command"] == command
    assert set(manifest["files"]) == {
        "SKILL.md",
        "artifact-template.json",
        "agents/openai.yaml",
        manifest["reference"],
        manifest["preview"],
    }
    assert (package / manifest["reference"]).read_bytes() == reference.read_bytes()
    assert "name: count-stock" in (package / "SKILL.md").read_text(encoding="utf-8")
    assert "Stock Checklist" in (package / "agents" / "openai.yaml").read_text(encoding="utf-8")
    with Image.open(package / manifest["preview"]) as image:
        assert image.format == "PNG"
        assert image.width > 0
        assert image.height > 0
        image.verify()

    assert inspect_template(package) == inspect_template(manifest_file) == result
    if suffix == ".docx":
        assert any(
            "No DOCX render backend in this test" in warning for warning in manifest["warnings"]
        )
    else:
        assert manifest["warnings"] == []


def test_force_replaces_an_existing_package(tmp_path):
    source = tmp_path / "checklist.md"
    source.write_text("# First revision\n", encoding="utf-8")
    outdir = tmp_path / "templates"
    first = create_template(source, outdir)
    package = Path(first["path"])
    bundled = package / first["manifest"]["reference"]
    old_preview = (package / first["manifest"]["preview"]).read_bytes()
    stale = package / "stale.txt"
    stale.write_text("old package only", encoding="utf-8")
    source.write_text("# Second revision\n\nNew inspection steps.\n", encoding="utf-8")

    with pytest.raises(ArtifactError, match="Template folder already exists") as exc:
        create_template(source, outdir)
    assert exc.value.code == "already_exists"
    assert bundled.read_text(encoding="utf-8") == "# First revision\n"
    assert stale.is_file()

    replacement = create_template(source, outdir, force=True)

    assert replacement["ok"]
    assert replacement["path"] == str(package)
    assert bundled.read_bytes() == source.read_bytes()
    assert (package / replacement["manifest"]["preview"]).read_bytes() != old_preview
    assert not stale.exists()
    assert inspect_template(package)["ok"]
