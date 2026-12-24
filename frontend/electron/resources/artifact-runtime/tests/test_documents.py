import json
import subprocess
import sys
from xml.etree import ElementTree
from zipfile import ZipFile

import pytest
from docx import Document

from artifact_runtime.common.render import available_backends
from artifact_runtime.documents.build import build_document
from artifact_runtime.documents.edit import replace_text, set_core_properties
from artifact_runtime.documents.inspect import inspect_document, verify_document
from artifact_runtime.specs import DocumentSpec


@pytest.fixture
def stock_document(tmp_path):
    path = tmp_path / "inventory.docx"
    spec = DocumentSpec.model_validate(
        {
            "title": "Warehouse inventory",
            "subtitle": "Packing bench audit",
            "author": "Robin Chen",
            "subject": "Stock check",
            "keywords": ["warehouse", "inventory"],
            "cover": True,
            "toc": True,
            "blocks": [
                {"type": "heading", "text": "Counts by shelf"},
                {"type": "paragraph", "text": "Counted on the packing bench."},
                {"type": "table", "header": ["Item", "Count"], "rows": [["Steel pins", 12]]},
                {"type": "keyvalue", "items": [{"label": "Location", "value": "North aisle"}]},
                {"type": "quote", "text": "Leave the aisle clear.", "attribution": "Shift lead"},
                {"type": "code", "text": "count = 12\nprint(count)", "language": "python"},
            ],
        }
    )

    result = build_document(spec, path)

    assert result["ok"]
    assert result["output"] == str(path)
    assert result["stats"]["blocks"] == len(spec.blocks)
    return path


def test_build_and_inspect_document(stock_document):
    info = inspect_document(stock_document)

    assert info["ok"]
    assert info["file"] == str(stock_document)
    assert info["metadata"]["title"] == "Warehouse inventory"
    assert info["metadata"]["author"] == "Robin Chen"
    assert info["metadata"]["subject"] == "Stock check"
    assert info["metadata"]["keywords"] == "warehouse, inventory"
    assert info["headings"] == [
        {"level": 0, "text": "Warehouse inventory"},
        {"level": 1, "text": "Counts by shelf"},
    ]
    assert info["tables"] == [
        {"rows": 2, "columns": 2, "header": ["Item", "Count"]},
        {"rows": 1, "columns": 2, "header": ["Location", "North aisle"]},
    ]
    assert info["fields"] > 0
    assert info["issues"] == []

    document = Document(stock_document)
    paragraphs = {paragraph.text: paragraph for paragraph in document.paragraphs}
    assert "Packing bench audit" in paragraphs
    assert "Contents" in paragraphs
    assert paragraphs["Leave the aisle clear."].style.name == "Quote"
    assert "- Shift lead" in paragraphs
    assert "count = 12\nprint(count)" in paragraphs
    assert [cell.text for cell in document.tables[0].rows[1].cells] == ["Steel pins", "12"]
    with ZipFile(stock_document) as archive:
        assert b' TOC \\o "1-3"' in archive.read("word/document.xml")


def test_replace_text_edits_body_table_and_text_split_across_runs(tmp_path, stock_document):
    source = Document(stock_document)
    paragraph = source.add_paragraph()
    paragraph.add_run("Recount: Steel ").bold = True
    paragraph.add_run("pins")
    source.save(stock_document)
    edited = tmp_path / "edited.docx"

    result = replace_text(
        stock_document, {"Steel pins": "Brass pins", "packing bench": "loading dock"}, edited
    )

    assert result["ok"]
    assert result["output"] == str(edited)
    assert result["replacements"] == 3
    assert result["paragraphs_rebuilt"] == 1
    document = Document(edited)
    texts = [paragraph.text for paragraph in document.paragraphs]
    assert "Recount: Brass pins" in texts
    assert "Counted on the loading dock." in texts
    assert document.tables[0].cell(1, 0).text == "Brass pins"
    assert Document(stock_document).tables[0].cell(1, 0).text == "Steel pins"


def test_replace_text_handles_mixed_run_boundaries(tmp_path):
    path = tmp_path / "mixed-runs.docx"
    document = Document()
    paragraph = document.add_paragraph()
    paragraph.add_run("Steel pins and Steel ")
    paragraph.add_run("pins")
    document.save(path)

    replace_text(path, {"Steel pins": "Brass pins"})

    assert Document(path).paragraphs[0].text == "Brass pins and Brass pins"


def test_set_core_properties_persists_updates(tmp_path, stock_document):
    output = tmp_path / "reviewed.docx"
    values = {"title": "Reviewed inventory", "author": "Ellis West", "keywords": "reviewed, stock"}

    result = set_core_properties(stock_document, output, **values)

    assert result["ok"]
    assert result["properties"] == values
    metadata = inspect_document(output)["metadata"]
    assert {key: metadata[key] for key in values} == values
    assert metadata["subject"] == "Stock check"
    assert inspect_document(stock_document)["metadata"]["title"] == "Warehouse inventory"


def test_merge_documents_preserves_order_and_first_document_metadata(tmp_path, stock_document):
    appendix = tmp_path / "appendix.docx"
    spec = DocumentSpec.model_validate(
        {
            "title": "Stock appendix",
            "author": "Ellis West",
            "blocks": [{"type": "heading", "text": "Rack labels"}],
        }
    )
    build_document(spec, appendix)
    output = tmp_path / "merged.docx"

    # docxcompose changes python-docx's namespace map at import time.
    process = subprocess.run(
        [
            sys.executable,
            "-m",
            "artifact_runtime.cli",
            "docx",
            "merge",
            "--input",
            str(stock_document),
            "--input",
            str(appendix),
            "--out",
            str(output),
            "--json",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    result = json.loads(process.stdout)

    assert result["ok"]
    assert result["documents"] == 2
    info = inspect_document(output)
    assert [heading["text"] for heading in info["headings"]] == [
        "Warehouse inventory",
        "Counts by shelf",
        "Rack labels",
    ]
    assert len(info["tables"]) == 2
    assert info["metadata"]["title"] == "Warehouse inventory"
    assert info["metadata"]["author"] == "Robin Chen"
    assert info["metadata"]["subject"] == "Stock check"


def test_build_after_merge_uses_core_property_namespace(tmp_path, stock_document):
    merged = tmp_path / "merged.docx"
    output = tmp_path / "after-merge.docx"
    script = """
import sys
from pathlib import Path

from artifact_runtime.documents.build import build_document
from artifact_runtime.documents.edit import merge_documents
from artifact_runtime.specs import DocumentSpec

source, merged, output = map(Path, sys.argv[1:])
merge_documents([source, source], merged)
build_document(DocumentSpec(title="After merge", keywords=["stock"]), output)
"""
    subprocess.run(
        [sys.executable, "-c", script, str(stock_document), str(merged), str(output)],
        check=True,
    )

    with ZipFile(output) as archive:
        properties = ElementTree.fromstring(archive.read("docProps/core.xml"))
    namespace = "{http://schemas.openxmlformats.org/package/2006/metadata/core-properties}"
    assert properties.findtext(f"{namespace}keywords") == "stock"


@pytest.mark.render
def test_verify_document_renders_pages(tmp_path):
    if not available_backends("docx"):
        pytest.skip("DOCX rendering needs Microsoft Word or LibreOffice")

    path = tmp_path / "renderable.docx"
    spec = DocumentSpec.model_validate(
        {
            "title": "Rack inspection",
            "blocks": [
                {"type": "heading", "text": "Inspection notes"},
                {"type": "paragraph", "text": "All labels and shelves are readable."},
            ],
        }
    )
    build_document(spec, path)
    outdir = tmp_path / "rendered"

    report = verify_document(path, outdir=outdir, dpi=72)

    assert report["ok"], report.get("errors", report["checks"])
    pages = list(outdir.glob("*.png"))
    assert len(pages) == report["render"]["page_count"] == 1
    assert pages[0].stat().st_size > 0


def _letter_spec(**fields):
    # HyperTask change: a letter without a cover, as a small free model wrote it (ledger N12, N34).
    return DocumentSpec.model_validate(
        {
            "title": "Thank-you letter",
            "author": "Roni Levi",
            "blocks": [
                {"type": "paragraph", "text": "Dear Dana,"},
                {"type": "paragraph", "text": "Thank you for the meeting."},
            ],
            **fields,
        }
    )


def test_date_without_cover_opens_the_body(tmp_path):
    path = tmp_path / "letter.docx"
    result = build_document(_letter_spec(date="24 בדצמבר 2026"), path)

    texts = [paragraph.text for paragraph in Document(path).paragraphs]
    assert texts[0] == "24 בדצמבר 2026"
    assert texts.count("24 בדצמבר 2026") == 1
    assert "warnings" not in result


def test_date_already_in_a_block_is_not_repeated(tmp_path):
    path = tmp_path / "letter.docx"
    spec = _letter_spec(date="March 3, 2027")
    spec.blocks.insert(0, DocumentSpec.model_validate(
        {"title": "x", "blocks": [{"type": "paragraph", "text": "Haifa, March 3, 2027"}]}
    ).blocks[0])
    build_document(spec, path)

    texts = [paragraph.text for paragraph in Document(path).paragraphs]
    assert texts[0] == "Haifa, March 3, 2027"
    assert sum("March 3, 2027" in text for text in texts) == 1


def test_date_is_kept_when_a_block_shows_only_a_longer_date(tmp_path):
    path = tmp_path / "letter.docx"
    spec = _letter_spec(date="1/2/2026")
    spec.blocks.append(_letter_spec(blocks=[{"type": "paragraph", "text": "Paid on 11/2/2026."}]).blocks[0])
    build_document(spec, path)

    assert [paragraph.text for paragraph in Document(path).paragraphs][0] == "1/2/2026"


def test_date_hidden_in_an_image_name_still_opens_the_body(tmp_path):
    from PIL import Image

    Image.new("RGB", (40, 20), "white").save(tmp_path / "photo-2026-12-24.png")
    path = tmp_path / "letter.docx"
    spec = _letter_spec(date="2026-12-24")
    spec.blocks.append(_letter_spec(blocks=[{"type": "image", "path": "photo-2026-12-24.png"}]).blocks[0])
    build_document(spec, path, base_dir=tmp_path)

    assert [paragraph.text for paragraph in Document(path).paragraphs][0] == "2026-12-24"


def test_date_already_in_a_table_cell_is_not_repeated(tmp_path):
    path = tmp_path / "letter.docx"
    spec = _letter_spec(date="March 3, 2027")
    spec.blocks.append(
        _letter_spec(blocks=[{"type": "table", "header": ["Date"], "rows": [["March 3, 2027"]]}]).blocks[0]
    )
    build_document(spec, path)

    assert not any("March 3, 2027" in paragraph.text for paragraph in Document(path).paragraphs)


def test_date_with_cover_stays_on_the_cover_only(tmp_path):
    path = tmp_path / "report.docx"
    build_document(_letter_spec(date="March 3, 2027", cover=True), path)

    texts = [paragraph.text for paragraph in Document(path).paragraphs]
    assert sum("March 3, 2027" in text for text in texts) == 1
    assert "Roni Levi  |  March 3, 2027" in texts


def test_subtitle_without_cover_is_reported_not_dropped_silently(tmp_path):
    result = build_document(_letter_spec(subtitle="Solar farm visit"), tmp_path / "letter.docx")

    assert [warning["field"] for warning in result["warnings"]] == ["subtitle"]
    assert "cover" in result["warnings"][0]["detail"]


def test_new_document_carries_real_dates_and_no_library_placeholders(tmp_path):
    from datetime import UTC, datetime

    path = tmp_path / "letter.docx"
    before = datetime.now(UTC).replace(microsecond=0)
    build_document(_letter_spec(author=None), path)
    after = datetime.now(UTC)

    properties = Document(path).core_properties
    assert before <= properties.created <= after
    assert before <= properties.modified <= after
    assert properties.comments == ""
    assert properties.author == ""
    assert "python-docx" not in ZipFile(path).read("docProps/core.xml").decode("utf-8")


def test_verify_document_render_entry_says_ok(tmp_path, monkeypatch):
    # HyperTask change: a passing render was reported as ok:false because the entry had no ok (ledger N13).
    import artifact_runtime.common.render as render

    path = tmp_path / "letter.docx"
    build_document(_letter_spec(), path)
    page = tmp_path / "page-1.png"
    page.write_bytes(b"png")
    monkeypatch.setattr(
        render,
        "render_artifact",
        lambda *_args, **_kwargs: {
            "backend": "stub",
            "page_count": 1,
            "outdir": str(tmp_path),
            "pages": [{"page": 1, "path": str(page), "width": 10, "height": 10, "blank": False}],
        },
    )
    monkeypatch.setattr(render, "verify_pages", lambda _pages: {"ok": True, "checks": [], "warnings": []})

    report = verify_document(path)

    assert report["render"]["ok"] is True
    assert report["render"]["page_count"] == 1
