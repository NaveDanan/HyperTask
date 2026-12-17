from pathlib import Path

from docx import Document

from artifact_runtime.common.hyper_office_validation import hyper_validate_office_rewrite
from artifact_runtime.documents.edit import replace_text


def fixture(tmp_path: Path):
    source = tmp_path / "original.docx"
    doc = Document()
    doc.add_paragraph("Report 2024")
    doc.add_paragraph("The original review measures production quality and records observations.")
    doc.sections[0].header.paragraphs[0].text = "Company heading"
    doc.save(source)
    return source, tmp_path / "generated.docx"


def validate(source, output, **options):
    return hyper_validate_office_rewrite(
        source,
        output,
        allowed_parts=["word/document.xml"],
        required_text=[],
        minimum_changed_paragraphs=1,
        minimum_changed_letters=20,
        **options,
    )


def test_a_number_change_is_not_a_substantive_rewrite(tmp_path):
    source, output = fixture(tmp_path)
    replace_text(source, {"2024": "2025"}, output)
    result = validate(source, output)
    assert not result["ok"]
    assert result["changed_letters"] == 0


def test_new_prose_preserves_the_reference_structure(tmp_path):
    source, output = fixture(tmp_path)
    old = "The original review measures production quality and records observations."
    new = "Each acceptance decision now combines traceable evidence with a documented assessment."
    replace_text(source, {old: new}, output)
    result = validate(source, output, target_paragraphs={"word/document.xml": [old]})
    assert result["ok"]
    assert result["changed_paragraphs"] == 1
    assert result["nontext_structure_preserved"]
    assert result["all_targets_rewritten"]


def test_a_header_edit_is_rejected_when_only_body_rewrites_are_requested(tmp_path):
    source, output = fixture(tmp_path)
    replace_text(source, {"Company heading": "Changed heading"}, output)
    assert not validate(source, output)["ok"]


def test_unchanged_target_text_is_not_counted_as_rewritten(tmp_path):
    source, output = fixture(tmp_path)
    replace_text(source, {"Report": "Substantive inspection and evidence review"}, output)
    result = validate(
        source,
        output,
        target_paragraphs={
            "word/document.xml": [
                "The original review measures production quality and records observations."
            ]
        },
    )
    assert not result["ok"]
    assert not result["all_targets_rewritten"]


def test_a_rewritten_heading_can_retain_the_original_heading_as_context(tmp_path):
    source, output = fixture(tmp_path)
    replace_text(
        source, {"Report 2024": "Report 2024: acceptance evidence and quality review"}, output
    )
    result = validate(source, output, target_paragraphs={"word/document.xml": ["Report 2024"]})
    assert result["ok"]
    assert result["all_targets_rewritten"]


def test_textbox_labels_are_not_concatenated_into_the_surrounding_paragraph(tmp_path):
    from zipfile import ZipFile

    ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    old = f'<w:document xmlns:w="{ns}"><w:p><w:r><w:drawing><w:txbxContent><w:p><w:r><w:t>Chip Cover</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r><w:r><w:t>Original review description</w:t></w:r></w:p></w:document>'
    new = old.replace("Original review description", "Completely new acceptance review wording")
    source = tmp_path / "original.docx"
    output = tmp_path / "generated.docx"
    for path, text in [(source, old), (output, new)]:
        with ZipFile(path, "w") as archive:
            archive.writestr("word/document.xml", text)
    result = validate(source, output)
    assert result["ok"]
    assert result["changes"][0]["generated"] == "Completely new acceptance review wording"


def test_exact_heading_target_does_not_require_rewriting_substring_references(tmp_path):
    from artifact_runtime.common.hyper_office_blocks import (
        hyper_apply_office_blocks,
        hyper_office_blocks,
    )

    source, output = tmp_path / "original.docx", tmp_path / "generated.docx"
    doc = Document()
    doc.add_paragraph("Review title")
    doc.add_paragraph("See Review title for details.")
    doc.save(source)
    extracted = hyper_office_blocks(source, kind="docx")
    hyper_apply_office_blocks(
        source,
        {
            "source_sha256": extracted["source_sha256"],
            "edits": [
                {
                    "id": extracted["blocks"][0]["id"],
                    "text": "Acceptance evidence and inspection summary",
                }
            ],
        },
        output,
        kind="docx",
    )
    result = validate(source, output, target_paragraphs={"word/document.xml": ["Review title"]})
    assert result["ok"] and result["all_targets_rewritten"]
