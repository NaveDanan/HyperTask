"""Validate rendered Office snapshots against the original and an unchanged render control."""

from __future__ import annotations

from collections import Counter
from difflib import SequenceMatcher
from math import ceil, floor
from pathlib import Path

import pdfplumber
from PIL import Image, ImageChops, ImageDraw

from artifact_runtime.common.files import ensure_dir
from artifact_runtime.common.render import pdf_page_count, render_pdf


def _changed_pixels(a: Image.Image, b: Image.Image) -> Image.Image:
    bands = ImageChops.difference(a.convert("RGB"), b.convert("RGB")).split()
    mask = ImageChops.lighter(ImageChops.lighter(bands[0], bands[1]), bands[2])
    return mask.point(lambda value: 255 if value else 0)


def _position(character: dict) -> tuple:
    return tuple(float(character[key]) for key in ("x0", "top", "x1", "bottom"))


def _page_text_changes(before: list[dict], after: list[dict], scale: float) -> tuple:
    original_text = "".join(char["text"] for char in before)
    generated_text = "".join(char["text"] for char in after)
    # pdfplumber can represent a ligature as multiple characters. Expand those without changing its geometry.
    original_chars = [dict(char, text=letter) for char in before for letter in char["text"]]
    generated_chars = [dict(char, text=letter) for char in after for letter in char["text"]]
    changes, boxes, shifted = [], [], 0
    for tag, i, j, a, b in SequenceMatcher(
        None, original_text, generated_text, autojunk=False
    ).get_opcodes():
        if tag == "equal":
            for old, new in zip(original_chars[i:j], generated_chars[a:b], strict=True):
                if any(
                    abs(x - y) > 0.15 for x, y in zip(_position(old), _position(new), strict=True)
                ):
                    shifted += 1
        else:
            changes.append((original_text[i:j], generated_text[a:b]))
            for char in original_chars[i:j] + generated_chars[a:b]:
                x0, y0, x1, y1 = _position(char)
                boxes.append(
                    (
                        floor(x0 * scale) - 3,
                        floor(y0 * scale) - 3,
                        ceil(x1 * scale) + 3,
                        ceil(y1 * scale) + 3,
                    )
                )
    return changes, boxes, shifted


def hyper_compare_office_snapshots(
    original_pdf: Path,
    generated_pdf: Path,
    control_pdf: Path,
    outdir: Path,
    *,
    expected_changes: list[tuple[str, str]],
    dpi: int = 144,
    expected_page_count: int | None = None,
) -> dict:
    """Require equal page counts, unchanged text geometry, and zero changed pixels outside approved glyphs.

    The control must render byte-identical Office content independently. Expected changes come
    from the requested text edits; a visual delta does not approve itself.
    """
    outdir = ensure_dir(outdir).resolve()
    counts = [pdf_page_count(path) for path in (original_pdf, generated_pdf, control_pdf)]
    same_count = len(set(counts)) == 1
    coverage = expected_page_count is None or all(count == expected_page_count for count in counts)
    snapshots = {}
    for label, path in [
        ("original", original_pdf),
        ("generated", generated_pdf),
        ("control", control_pdf),
    ]:
        snapshots[label] = render_pdf(
            path, outdir / label, dpi=dpi, max_pages=counts[0] if same_count else max(counts)
        )
    pages, actual_changes = [], []
    differences = ensure_dir(outdir / "differences")
    with pdfplumber.open(original_pdf) as original, pdfplumber.open(generated_pdf) as generated:
        for index in range(min(counts)):
            image_paths = {label: Path(items[index]["path"]) for label, items in snapshots.items()}
            with (
                Image.open(image_paths["original"]) as old,
                Image.open(image_paths["generated"]) as new,
                Image.open(image_paths["control"]) as control,
            ):
                sizes_match = old.size == new.size == control.size
                if not sizes_match:
                    pages.append(
                        {"page": index + 1, "ok": False, "error": "Snapshot dimensions changed."}
                    )
                    continue
                changes, boxes, shifted = _page_text_changes(
                    original.pages[index].chars, generated.pages[index].chars, dpi / 72
                )
                actual_changes.extend(changes)
                # Only expected text edits may contribute allowed pixel regions.
                remaining = Counter(expected_changes)
                for previous in pages:
                    remaining.subtract(tuple(pair) for pair in previous.get("text_changes", []))
                allowed_changes = Counter(changes) <= remaining
                mask = _changed_pixels(old, new)
                changed = mask.histogram()[255]
                control_pixels = _changed_pixels(old, control).histogram()[255]
                outside = mask.copy()
                if allowed_changes:
                    drawing = ImageDraw.Draw(outside)
                    for box in boxes:
                        drawing.rectangle(box, fill=0)
                unexpected_pixels = outside.histogram()[255]
                diff_path = differences / f"page-{index + 1}.png"
                view = Image.blend(new.convert("RGB"), Image.new("RGB", new.size, "white"), 0.65)
                view.paste(Image.new("RGB", view.size, "#db2777"), mask=mask)
                if allowed_changes:
                    for box in boxes:
                        ImageDraw.Draw(view).rectangle(box, outline="#2563eb", width=2)
                view.save(diff_path, "PNG")
                pages.append(
                    {
                        "page": index + 1,
                        "ok": control_pixels == 0
                        and unexpected_pixels == 0
                        and shifted == 0
                        and allowed_changes,
                        "original": str(image_paths["original"]),
                        "generated": str(image_paths["generated"]),
                        "difference": str(diff_path),
                        "width": old.width,
                        "height": old.height,
                        "changed_pixels": changed,
                        "unexpected_pixels": unexpected_pixels,
                        "control_changed_pixels": control_pixels,
                        "shifted_unchanged_characters": shifted,
                        "text_changes": changes,
                        "text_changes_expected": allowed_changes,
                        "allowed_glyph_boxes": boxes if allowed_changes else [],
                    }
                )
    text_matches = Counter(actual_changes) == Counter(expected_changes)
    return {
        "ok": same_count and coverage and text_matches and all(page["ok"] for page in pages),
        "expected_page_count": expected_page_count,
        "all_expected_pages_rendered": coverage,
        "dpi": dpi,
        "original_pages": counts[0],
        "generated_pages": counts[1],
        "control_pages": counts[2],
        "same_page_count": same_count,
        "expected_text_changes": expected_changes,
        "observed_text_changes": actual_changes,
        "text_changes_match": text_matches,
        "identical_pages": sum(page.get("changed_pixels") == 0 for page in pages),
        "changed_pages": [page["page"] for page in pages if page.get("changed_pixels", 0)],
        "unexpected_pixels": sum(page.get("unexpected_pixels", 0) for page in pages),
        "control_changed_pixels": sum(page.get("control_changed_pixels", 0) for page in pages),
        "shifted_unchanged_characters": sum(
            page.get("shifted_unchanged_characters", 0) for page in pages
        ),
        "pages": pages,
    }


def hyper_compare_office_rewrite_snapshots(
    original_pdf: Path,
    generated_pdf: Path,
    control_pdf: Path,
    outdir: Path,
    *,
    content_validation: dict,
    dpi: int = 144,
    expected_page_count: int | None = None,
) -> dict:
    """Validate complete new prose by its source structure and visibility, not pixel equality of changed words."""
    import hashlib
    import re
    import unicodedata

    from artifact_runtime.common.hyper_office_layout import _bidi_variants

    def normalized(text):
        return "".join(
            char.casefold() for char in unicodedata.normalize("NFKC", text) if char.isalnum()
        )

    outdir = ensure_dir(outdir).resolve()
    counts = [pdf_page_count(path) for path in (original_pdf, generated_pdf, control_pdf)]
    same_count = len(set(counts)) == 1
    coverage = expected_page_count is None or all(count == expected_page_count for count in counts)
    snapshots = {
        label: render_pdf(path, outdir / label, dpi=dpi, max_pages=max(counts))
        for label, path in [
            ("original", original_pdf),
            ("generated", generated_pdf),
            ("control", control_pdf),
        ]
    }
    image_sets = []
    with pdfplumber.open(original_pdf) as original, pdfplumber.open(generated_pdf) as generated:
        visible = []
        for page in generated.pages:
            visible.extend(
                char["text"]
                for char in page.chars
                if char["x0"] >= -1
                and char["x1"] <= page.width + 1
                and char["top"] >= -1
                and char["bottom"] <= page.height + 1
            )
        # RTL text may be emitted in separate run fragments. Also reconstruct physical lines,
        # so a visually intact word is not mistaken for clipped text because of PDF stream ordering.
        physical_lines = "\n".join(
            page.within_bbox((0, 0, page.width, page.height)).extract_text() or ""
            for page in generated.pages
        )
        visible_text = normalized("".join(visible) + "\n" + physical_lines)
        for pdf in (original, generated):
            images = []
            for page in pdf.pages:
                for item in page.images:
                    images.append(hashlib.sha256(item["stream"].get_data()).hexdigest())
            image_sets.append(Counter(images))
    missing = []
    for change in content_validation["changes"]:
        old_words = {normalized(word) for word in re.findall(r"[^\W\d_]+", change["original"])}
        new_words = {normalized(word) for word in re.findall(r"[^\W\d_]+", change["generated"])}
        novel = [word for word in new_words - old_words if len(word) >= 3]
        not_seen = [
            word
            for word in novel
            if not any(variant in visible_text for variant in _bidi_variants(word))
        ]
        if not_seen:
            missing.append(
                {
                    "part": change["part"],
                    "paragraph": change["paragraph"],
                    "missing_words": not_seen,
                    "new_words": len(novel),
                }
            )
    pages = []
    difference_dir = ensure_dir(outdir / "differences")
    for index in range(min(counts)):
        paths = {label: Path(items[index]["path"]) for label, items in snapshots.items()}
        with (
            Image.open(paths["original"]) as old,
            Image.open(paths["generated"]) as new,
            Image.open(paths["control"]) as control,
        ):
            same_size = old.size == new.size == control.size
            if not same_size:
                pages.append(
                    {"page": index + 1, "ok": False, "error": "Snapshot dimensions changed."}
                )
                continue
            changes = _changed_pixels(old, new)
            control_pixels = _changed_pixels(old, control).histogram()[255]
            difference = Image.blend(new.convert("RGB"), Image.new("RGB", new.size, "white"), 0.65)
            difference.paste(Image.new("RGB", difference.size, "#db2777"), mask=changes)
            diff_path = difference_dir / f"page-{index + 1}.png"
            difference.save(diff_path, "PNG")
            pages.append(
                {
                    "page": index + 1,
                    "ok": control_pixels == 0,
                    "original": str(paths["original"]),
                    "generated": str(paths["generated"]),
                    "difference": str(diff_path),
                    "width": old.width,
                    "height": old.height,
                    "changed_pixels": changes.histogram()[255],
                    "unexpected_pixels": None,
                    "control_changed_pixels": control_pixels,
                    "allowed_glyph_boxes": [],
                    "difference_bounds": changes.getbbox(),
                    "comparison_mode": "substantive-rewrite",
                }
            )
    images_match = image_sets[0] == image_sets[1]
    return {
        "ok": content_validation["ok"]
        and same_count
        and coverage
        and images_match
        and not missing
        and all(page["ok"] for page in pages),
        "validation_mode": "substantive-rewrite",
        "dpi": dpi,
        "original_pages": counts[0],
        "generated_pages": counts[1],
        "control_pages": counts[2],
        "same_page_count": same_count,
        "all_expected_pages_rendered": coverage,
        "rendered_image_assets_match": images_match,
        "missing_rendered_words": missing,
        "template_structure_preserved": content_validation["nontext_structure_preserved"],
        "all_targets_rewritten": content_validation["all_targets_rewritten"],
        "changed_paragraphs": content_validation["changed_paragraphs"],
        "changed_letters": content_validation["changed_letters"],
        "identical_pages": sum(page.get("changed_pixels") == 0 for page in pages),
        "changed_pages": [page["page"] for page in pages if page.get("changed_pixels", 0)],
        "control_changed_pixels": sum(page.get("control_changed_pixels", 0) for page in pages),
        "unexpected_pixels": None,
        "pages": pages,
    }
