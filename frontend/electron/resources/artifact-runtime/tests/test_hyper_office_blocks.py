from zipfile import ZipFile

import pytest
from docx import Document

from artifact_runtime.common.hyper_office_blocks import (
    hyper_apply_office_blocks,
    hyper_office_blocks,
)
from artifact_runtime.errors import ArtifactError


def test_ids_target_one_duplicate_and_preserve_runs_and_other_parts(tmp_path):
    source, output = tmp_path / "source.docx", tmp_path / "out.docx"
    doc = Document()
    for _ in range(2):
        p = doc.add_paragraph()
        p.add_run("Shared ").bold = True
        p.add_run("source text.").italic = True
    doc.save(source)
    extracted = hyper_office_blocks(source, kind="docx")
    blocks = [b for b in extracted["blocks"] if b["body"]]
    result = hyper_apply_office_blocks(
        source,
        {
            "source_sha256": extracted["source_sha256"],
            "edits": [{"id": blocks[1]["id"], "text": "Shared rewritten text."}],
        },
        output,
        kind="docx",
    )
    updated = Document(output)
    assert [p.text for p in updated.paragraphs] == ["Shared source text.", "Shared rewritten text."]
    assert updated.paragraphs[1].runs[0].bold and updated.paragraphs[1].runs[1].italic
    with ZipFile(source) as a, ZipFile(output) as b:
        assert [n for n in a.namelist() if a.read(n) != b.read(n)] == ["word/document.xml"]
    assert result["changed_blocks"] == [blocks[1]["id"]]


def test_unknown_or_stale_blocks_fail_atomically(tmp_path):
    source, output = tmp_path / "source.docx", tmp_path / "out.docx"
    doc = Document()
    doc.add_paragraph("Original content")
    doc.save(source)
    original = source.read_bytes()
    extracted = hyper_office_blocks(source, kind="docx")
    block = extracted["blocks"][0]
    for digest, second_id in [
        (extracted["source_sha256"], "word/document.xml#999:absent"),
        ("0" * 64, block["id"]),
    ]:
        with pytest.raises(ArtifactError):
            hyper_apply_office_blocks(
                source,
                {
                    "source_sha256": digest,
                    "edits": [
                        {"id": block["id"], "text": "New content"},
                        {"id": second_id, "text": "Other content"},
                    ],
                },
                output,
                kind="docx",
            )
        assert not output.exists() and source.read_bytes() == original


def test_block_rewrite_rejects_breaks_and_duplicate_ids(tmp_path):
    source, output = tmp_path / "source.docx", tmp_path / "out.docx"
    doc = Document()
    doc.add_paragraph("Original content")
    doc.save(source)
    extracted = hyper_office_blocks(source, kind="docx")
    block = extracted["blocks"][0]
    for edits in [
        [{"id": block["id"], "text": "New\nparagraph"}],
        [{"id": block["id"], "text": "One"}, {"id": block["id"], "text": "Two"}],
    ]:
        with pytest.raises(ArtifactError):
            hyper_apply_office_blocks(
                source,
                {"source_sha256": extracted["source_sha256"], "edits": edits},
                output,
                kind="docx",
            )
        assert not output.exists()


def _text_box_document(path, boxes):
    """A Word file with one text box per entry, saved the way Word does: shown copy plus hidden backup."""
    doc = Document()
    doc.add_paragraph("BOXES")
    doc.save(path)
    content = lambda lines: "<w:txbxContent>%s</w:txbxContent>" % "".join(  # noqa: E731
        f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>" for text in lines
    )
    boxes_xml = "".join(
        '<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">'
        f'<mc:Choice Requires="wps"><w:drawing>{content(lines)}</w:drawing></mc:Choice>'
        f"<mc:Fallback><w:pict>{content(lines)}</w:pict></mc:Fallback>"
        "</mc:AlternateContent></w:r></w:p>"
        for lines in boxes
    )
    with ZipFile(path) as archive:
        parts = {name: archive.read(name) for name in archive.namelist()}
    xml = parts["word/document.xml"].decode()
    start = xml.index("<w:p>", xml.index("<w:body>")) if "<w:p>" in xml else xml.index("<w:p ")
    end = xml.index("</w:p>", start) + len("</w:p>")
    assert "BOXES" in xml[start:end]
    parts["word/document.xml"] = (xml[:start] + boxes_xml + xml[end:]).encode()
    with ZipFile(path, "w") as archive:
        for name, data in parts.items():
            archive.writestr(name, data)


def test_text_box_backup_copies_are_marked_and_paired_with_their_shown_line(tmp_path):
    source = tmp_path / "boxes.docx"
    _text_box_document(source, [["SENDER", "PHONE NUMBER"], ["RECIPIENT", "PHONE NUMBER"]])
    blocks = {b["text"] + "@" + b["id"]: b for b in hyper_office_blocks(source, kind="docx")["blocks"]}
    shown = [b for b in blocks.values() if b["text"] == "PHONE NUMBER" and not b.get("backup")]
    hidden = [b for b in blocks.values() if b["text"] == "PHONE NUMBER" and b.get("backup")]
    assert [b["id"] for b in shown] == ["b2", "b6"]
    assert [b["id"] for b in hidden] == ["b4", "b8"]
    assert [b["backup_id"] for b in shown] == ["b4", "b8"]
    assert all("backup_id" not in b for b in hidden)
