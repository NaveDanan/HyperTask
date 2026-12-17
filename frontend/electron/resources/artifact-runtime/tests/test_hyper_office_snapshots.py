from pathlib import Path

import pytest
from reportlab.pdfgen.canvas import Canvas

from artifact_runtime.common.hyper_office_snapshots import hyper_compare_office_snapshots


def pdf(path: Path, text: str, *, extra_shape=False, extra_page=False):
    canvas = Canvas(str(path), pagesize=(300, 200))
    canvas.setFont("Helvetica", 12)
    canvas.drawString(40, 150, text)
    if extra_shape:
        canvas.setFillColorRGB(0, 0, 1)
        canvas.rect(200, 20, 40, 40, fill=1)
    if extra_page:
        canvas.showPage()
        canvas.drawString(40, 150, "Extra page")
    canvas.save()
    return path


def compare(
    tmp_path,
    *,
    generated="Total 2",
    expected=None,
    extra_shape=False,
    extra_page=False,
    bad_control=False,
):
    return hyper_compare_office_snapshots(
        pdf(tmp_path / "original.pdf", "Total 1"),
        pdf(tmp_path / "generated.pdf", generated, extra_shape=extra_shape, extra_page=extra_page),
        pdf(tmp_path / "control.pdf", "Total 1", extra_shape=bad_control),
        tmp_path / "snapshots",
        expected_changes=[("1", "2")] if expected is None else expected,
        dpi=72,
    )


def test_approved_glyph_change_preserves_every_other_pixel(tmp_path):
    result = compare(tmp_path)
    assert result["ok"]
    assert result["original_pages"] == result["generated_pages"] == 1
    assert result["changed_pages"] == [1]
    assert result["unexpected_pixels"] == result["control_changed_pixels"] == 0
    assert result["shifted_unchanged_characters"] == 0
    assert result["pages"][0]["changed_pixels"] > 0
    for key in ("original", "generated", "difference"):
        assert Path(result["pages"][0][key]).is_file()


@pytest.mark.parametrize(
    "options",
    [
        {"extra_shape": True},
        {"extra_page": True},
        {"bad_control": True},
        {"generated": "Total 3"},
    ],
)
def test_unapproved_visual_or_text_changes_fail(tmp_path, options):
    assert not compare(tmp_path, **options)["ok"]


def test_missing_requested_change_fails_even_when_images_match(tmp_path):
    result = compare(tmp_path, generated="Total 1")
    assert not result["ok"]
    assert not result["text_changes_match"]
    assert result["identical_pages"] == 1


def test_identical_copy_with_no_requested_changes_passes(tmp_path):
    result = compare(tmp_path, generated="Total 1", expected=[])
    assert result["ok"]
    assert result["identical_pages"] == 1


def test_all_hidden_slides_must_be_rendered_even_when_visible_pages_match(tmp_path):
    result = hyper_compare_office_snapshots(
        pdf(tmp_path / "original.pdf", "Total 1"),
        pdf(tmp_path / "generated.pdf", "Total 1"),
        pdf(tmp_path / "control.pdf", "Total 1"),
        tmp_path / "snapshots",
        expected_changes=[],
        expected_page_count=2,
        dpi=72,
    )
    assert not result["ok"]
    assert not result["all_expected_pages_rendered"]


def test_substantive_rewrite_validation_checks_new_prose_visibility(tmp_path):
    from artifact_runtime.common.hyper_office_snapshots import (
        hyper_compare_office_rewrite_snapshots,
    )

    content = {
        "ok": True,
        "nontext_structure_preserved": True,
        "all_targets_rewritten": True,
        "changed_paragraphs": 1,
        "changed_letters": 25,
        "changes": [
            {
                "part": "word/document.xml",
                "paragraph": 0,
                "original": "Old review",
                "generated": "New acceptance review",
            }
        ],
    }
    result = hyper_compare_office_rewrite_snapshots(
        pdf(tmp_path / "original.pdf", "Old review"),
        pdf(tmp_path / "generated.pdf", "New acceptance review"),
        pdf(tmp_path / "control.pdf", "Old review"),
        tmp_path / "snapshots",
        content_validation=content,
        dpi=72,
        expected_page_count=1,
    )
    assert result["ok"]
    assert result["validation_mode"] == "substantive-rewrite"
    assert not result["missing_rendered_words"]
    assert result["rendered_image_assets_match"]
    assert result["unexpected_pixels"] is None


def test_substantive_rewrite_rejects_text_that_is_not_visible(tmp_path):
    from artifact_runtime.common.hyper_office_snapshots import (
        hyper_compare_office_rewrite_snapshots,
    )

    content = {
        "ok": True,
        "nontext_structure_preserved": True,
        "all_targets_rewritten": True,
        "changed_paragraphs": 1,
        "changed_letters": 25,
        "changes": [
            {
                "part": "word/document.xml",
                "paragraph": 0,
                "original": "Old review",
                "generated": "New acceptance review",
            }
        ],
    }
    generated = tmp_path / "generated.pdf"
    canvas = Canvas(str(generated), pagesize=(300, 200))
    canvas.drawString(400, 150, "New acceptance review")
    canvas.save()
    result = hyper_compare_office_rewrite_snapshots(
        pdf(tmp_path / "original.pdf", "Old review"),
        generated,
        pdf(tmp_path / "control.pdf", "Old review"),
        tmp_path / "snapshots",
        content_validation=content,
        dpi=72,
    )
    assert not result["ok"]
    assert result["missing_rendered_words"]


def test_rendered_word_fragments_are_reassembled_by_position(tmp_path):
    from reportlab.pdfbase.pdfmetrics import stringWidth

    from artifact_runtime.common.hyper_office_snapshots import (
        hyper_compare_office_rewrite_snapshots,
    )

    generated = tmp_path / "generated.pdf"
    canvas = Canvas(str(generated), pagesize=(300, 200))
    canvas.setFont("Helvetica", 12)
    canvas.drawString(40 + stringWidth("ac", "Helvetica", 12), 150, "ceptance")
    canvas.drawString(40, 150, "ac")
    canvas.save()
    content = {
        "ok": True,
        "nontext_structure_preserved": True,
        "all_targets_rewritten": True,
        "changed_paragraphs": 1,
        "changed_letters": 12,
        "changes": [
            {
                "part": "word/document.xml",
                "paragraph": 0,
                "original": "Old review",
                "generated": "acceptance",
            }
        ],
    }
    result = hyper_compare_office_rewrite_snapshots(
        pdf(tmp_path / "original.pdf", "Old review"),
        generated,
        pdf(tmp_path / "control.pdf", "Old review"),
        tmp_path / "snapshots",
        content_validation=content,
        dpi=72,
    )
    assert result["ok"]
    assert not result["missing_rendered_words"]
