import json
import shutil
from pathlib import Path

import pytest
from docx import Document
from PIL import Image
from reportlab.pdfgen import canvas

from artifact_runtime.common.hyper_office_blocks import (
    hyper_apply_office_blocks,
    hyper_office_blocks,
)
from artifact_runtime.common.hyper_office_layout import _locate, hyper_check_office_layout


def test_split_identifier_is_included_in_original_paragraph_height():
    words = [
        {"norm": "part", "text": "Part", "top": 20, "bottom": 30, "x0": 10, "x1": 25},
        {"norm": "identifier", "text": "identifier", "top": 20, "bottom": 30, "x0": 30, "x1": 65},
        {"norm": "8768", "text": "8768", "top": 40, "bottom": 50, "x0": 10, "x1": 25},
        {"norm": "s", "text": "-S.", "top": 40, "bottom": 50, "x0": 26, "x1": 35},
    ]
    result = _locate("Part identifier 8768-S.", [{"page": 1, "words": words}])
    assert result and result["lines"] == 2 and result["bottom"] == 50


def test_gate_detects_a_moved_picture_and_text_fit_without_changing_files(tmp_path, monkeypatch):
    source, candidate = tmp_path / "source.docx", tmp_path / "candidate.docx"
    old = "Part acceptance must confirm the complete assembly identifier 8768-S."
    new = "Verify part 8768-S and record the inspection."
    doc = Document()
    doc.add_paragraph(old)
    doc.save(source)
    extracted = hyper_office_blocks(source, kind="docx")
    block = extracted["blocks"][0]
    plan = {
        "source_sha256": extracted["source_sha256"],
        "edits": [{"id": block["id"], "text": new}],
    }
    plan_path = tmp_path / "plan.json"
    plan_path.write_text(json.dumps(plan))
    hyper_apply_office_blocks(source, plan, candidate, kind="docx")
    raw_source, raw_candidate = source.read_bytes(), candidate.read_bytes()
    image = tmp_path / "image.png"
    Image.new("RGB", (20, 20), "blue").save(image)
    for path, lines, y in [
        (source, [old.rsplit(" ", 1)[0], old.rsplit(" ", 1)[1]], 450),
        (candidate, [new], 472.5),
    ]:
        c = canvas.Canvas(str(path.with_suffix(".pdf")), pagesize=(600, 800))
        for n, line in enumerate(lines):
            c.drawString(50, 720 - n * 22.5, line)
        c.drawImage(str(image), 50, y, width=100, height=100)
        c.save()

    def convert(path: Path, outdir: Path):
        outdir.mkdir(parents=True, exist_ok=True)
        target = outdir / (path.stem + ".pdf")
        shutil.copyfile(path.with_suffix(".pdf"), target)
        return target, "test-pdf-fixture"

    monkeypatch.setattr("artifact_runtime.common.hyper_office_layout.convert_to_pdf", convert)
    result = hyper_check_office_layout(
        source, candidate, plan_path, tmp_path / "check", kind="docx"
    )
    assert not result["ok"]
    assert any(i["type"] == "image_position" for i in result["issues"])
    assert any(
        i["type"] == "text_fit" and i["source_lines"] == 2 and i["generated_lines"] == 1
        for i in result["issues"]
    )
    assert source.read_bytes() == raw_source and candidate.read_bytes() == raw_candidate


def test_location_uses_shape_frame_for_duplicate_subtitles_and_hidden_wrapping():
    def word(text, x, y):
        return {
            "text": text,
            "norm": text.lower(),
            "x0": x,
            "x1": x + 25,
            "top": y,
            "bottom": y + 12,
        }

    pages = [
        {
            "page": 1,
            "words": [
                word("subtitle", 90, 20),
                word("subtitle", 90, 140),
                word("subtitle", 90, 260),
            ],
        }
    ]
    result = _locate("subtitle", pages, 1, frame=[60, 130, 130, 165])
    assert result and result["top"] == 140
    pages = [
        {
            "page": 1,
            "words": [
                word("new", 60, 20),
                word("hidden", 60, 40),
                word("text", 60, 60),
                word("new", 200, 40),
                word("visible", 230, 40),
            ],
        }
    ]
    result = _locate("new hidden text", pages, 1, frame=[50, 15, 100, 35])
    assert result and result["right"] < 110 and result["lines"] == 3


def test_invisible_wrap_requires_pixel_neutrality(tmp_path):
    from artifact_runtime.common.hyper_office_layout import _nonvisual_text

    paths = [tmp_path / name for name in ("original.pdf", "invisible.pdf", "visible.pdf")]
    for path in paths:
        c = canvas.Canvas(str(path), pagesize=(400, 300))
        if path.name == "visible.pdf":
            c.setFillColorRGB(0, 0, 1)
            c.rect(40, 190, 140, 60, fill=1, stroke=0)
        c.setFillColorRGB(1, 1, 1)
        c.drawString(50, 230, "Hidden text")
        if path.name != "original.pdf":
            c.drawString(50, 210, "wrapped")
        c.save()
    old = {"page": 1, "left": 50, "right": 160, "top": 55, "bottom": 75}
    new = {**old, "bottom": 95}
    assert _nonvisual_text(paths[0], paths[1], old, new)
    assert not _nonvisual_text(paths[0], paths[2], old, new)


def test_mixed_script_title_with_letter_spacing_matches_one_baseline():
    words = []
    for x, text in enumerate(["A", "I", "תי", "נ", "כ", "ת"]):
        words.append(
            {
                "text": text,
                "norm": text.casefold(),
                "x0": x * 20,
                "x1": x * 20 + 15,
                "top": 25,
                "bottom": 50,
                "baseline": 45,
            }
        )
    box = _locate("תכנית AI", [{"page": 1, "words": words}])
    assert box and box["score"] == 1 and box["lines"] == 1 and box["left"] == 0


def test_rtl_prefix_attached_to_a_latin_identifier_is_included_in_the_box():
    words = []
    for x, text in enumerate(["SNDV-ו", "SNST", "ניטריד"]):
        words.append(
            {
                "text": text,
                "norm": text.replace("-", "").casefold(),
                "x0": x * 50,
                "x1": x * 50 + 40,
                "top": 20,
                "bottom": 32,
            }
        )
    box = _locate("ניטריד SNST ו-SNDV", [{"page": 1, "words": words}])
    assert box and box["left"] == 0 and box["score"] == 1


def test_mixed_script_trailing_token_on_a_new_line_is_not_dropped():
    words = [
        {"text": t, "norm": t.casefold(), "x0": x, "x1": x + 40, "top": y, "bottom": y + 12}
        for t, x, y in [("תכנית", 100, 20), ("לוכיאה", 50, 20), ("RIEBHF", 100, 40)]
    ]
    box = _locate("תכנית האיכול-RIE+BHF", [{"page": 1, "words": words}])
    assert box and box["score"] == 1 and box["lines"] == 2 and box["bottom"] == 52


def test_overlapping_textboxes_and_latin_lists_are_located_from_pdf_stream(tmp_path):
    from artifact_runtime.common.hyper_office_layout import _pdf_data

    pdf = tmp_path / "overlap.pdf"
    c = canvas.Canvas(str(pdf), pagesize=(400, 300))
    c.drawString(40, 200, "Original overlapping sentence")
    c.drawString(40, 200.8, "Independent heading")
    c.drawString(40, 140, "Gas Box")
    c.save()
    pages = _pdf_data(pdf)
    heading = _locate("Independent heading", pages)
    sentence = _locate("Original overlapping sentence", pages)
    assert heading and heading["score"] == 1 and heading["lines"] == 1
    assert sentence and sentence["score"] == 1 and sentence["lines"] == 1


def test_mixed_script_visibility_accepts_pdf_reading_order_without_changing_letters():
    from artifact_runtime.common.hyper_office_layout import _bidi_variants

    assert "heב" in _bidi_variants("בhe")
    assert "heא" not in _bidi_variants("בhe")


def test_multiline_paragraph_keeps_pdf_flow_order_when_another_textbox_overlaps():
    def word(text, x, y):
        return {
            "text": text,
            "norm": text,
            "x0": x,
            "x1": x + 20,
            "top": y,
            "bottom": y + 12,
            "baseline": y + 10,
        }

    flow = [
        word("הקספ", 10, 10),
        word("תליחת", 40, 10),
        word("טפשמה", 10, 40),
        word("םויס", 40, 40),
        word("תרתוכ", 30, 39.2),
    ]
    page = {"page": 1, "words": [word("corrupted", 10, 10)], "flow_words": flow}
    box = _locate("תחילת פסקה סיום המשפט", [page])
    assert box and box["score"] == 1 and box["lines"] == 2 and box["bottom"] == 52


def test_exact_match_prefers_one_compact_line_over_a_distant_duplicate_word():
    def word(text,x,y):
        return {"text":text,"norm":text.casefold(),"x0":x,"x1":x+25,"top":y,"bottom":y+12}
    page={"page":1,"words":[word("AI",10,20),word("Heading",50,20),word("AI",100,100)]}
    box=_locate("Heading AI",[page])
    assert box and box["score"]==1 and box["lines"]==1 and box["bottom"]==32


def test_repeated_table_label_owns_its_glyphs_and_unedited_footer_stays_checked(tmp_path, monkeypatch):
    source, candidate = tmp_path / "source.docx", tmp_path / "candidate.docx"
    doc = Document()
    doc.add_paragraph("Shared local workspace")
    doc.add_table(rows=1, cols=1).cell(0, 0).text = "local workspace"
    doc.add_paragraph("Unedited footer")
    doc.save(source)
    blocks = hyper_office_blocks(source, kind="docx")
    plan = {
        "source_sha256": blocks["source_sha256"],
        "edits": [
            {"id": blocks["blocks"][0]["id"], "text": "Shared MEMS laboratory"},
            {"id": blocks["blocks"][1]["id"], "text": "MEMS laboratory"},
        ],
    }
    plan_path = tmp_path / "plan.json"
    plan_path.write_text(json.dumps(plan))
    hyper_apply_office_blocks(source, plan, candidate, kind="docx")
    footer = "unchanged"

    def convert(path: Path, outdir: Path):
        target = outdir / (path.stem + ".pdf")
        c = canvas.Canvas(str(target), pagesize=(600, 800))
        original = path == source
        c.drawString(50, 740, "Shared local workspace" if original else "Shared MEMS laboratory")
        # Word's table label and subtitle have different font runs/geometry.
        c.drawString(320, 650, "local " if original else "MEMS ")
        c.setFont("Helvetica-Bold", 12)
        c.drawString(360, 650, "workspace" if original else "laboratory")
        c.setFont("Helvetica", 12)
        if original or footer != "missing":
            c.drawString(50, 100 if original or footer == "unchanged" else 80, "Unedited footer")
        c.save()
        return target, "test-word-like-pdf"

    monkeypatch.setattr("artifact_runtime.common.hyper_office_layout.convert_to_pdf", convert)
    result = hyper_check_office_layout(source, candidate, plan_path, tmp_path / "check", kind="docx")
    assert result["ok"], result["issues"]
    assert result["metrics"][1]["original"]["top"] > 100
    assert result["metrics"][1]["generated"]["top"] > 100
    for footer in ("moved", "missing"):
        result = hyper_check_office_layout(source, candidate, plan_path, tmp_path / footer, kind="docx")
        assert not result["ok"]
        assert any(i["type"] == "unchanged_text_position" and i["source_only"] for i in result["issues"])


def _paragraph_layout_fixture(tmp_path, monkeypatch, texts, replacements, draw):
    source, candidate = tmp_path / "source.docx", tmp_path / "candidate.docx"
    doc = Document()
    for text in texts:
        doc.add_paragraph(text)
    doc.save(source)
    blocks = hyper_office_blocks(source, kind="docx")
    plan = {
        "source_sha256": blocks["source_sha256"],
        "edits": [{"id": blocks["blocks"][i]["id"], "text": text} for i, text in replacements.items()],
    }
    plan_path = tmp_path / "plan.json"
    plan_path.write_text(json.dumps(plan))
    hyper_apply_office_blocks(source, plan, candidate, kind="docx")

    def convert(path, outdir):
        target = outdir / (path.stem + ".pdf")
        c = canvas.Canvas(str(target), pagesize=(600, 800))
        draw(c, path == source)
        c.save()
        return target, "test-pdf-fixture"

    monkeypatch.setattr("artifact_runtime.common.hyper_office_layout.convert_to_pdf", convert)
    return hyper_check_office_layout(source, candidate, plan_path, tmp_path / "check", kind="docx")


def test_edited_glyphs_cannot_mask_a_missing_unedited_duplicate(tmp_path, monkeypatch):
    def draw(c, original):
        if original:
            c.drawString(50, 740, "Original label")
            c.drawString(50, 650, "Original label")
        else:
            # The edited label occupies the missing unedited label's position.
            c.drawString(50, 650, "Revised label")

    result = _paragraph_layout_fixture(
        tmp_path, monkeypatch, ["Original label", "Original label"], {0: "Revised label"}, draw
    )
    assert not result["ok"]
    assert any(i["type"] == "unchanged_text_position" and i["source_only"] for i in result["issues"])


def test_wrapped_duplicate_is_claimed_before_a_later_compact_block(tmp_path, monkeypatch):
    def draw(c, original):
        c.drawString(50, 740, "Heading")
        c.drawString(50, 720, "AI")
        # Mixed-direction extraction offers the compact occurrence first in
        # reverse PDF stream order, even though it is the second document block.
        c.drawString(50, 650, "AI")
        c.drawString(90, 650, "Heading" if original else "Final")

    result = _paragraph_layout_fixture(
        tmp_path, monkeypatch, ["Heading AI", "Heading AI"], {1: "Final AI"}, draw
    )
    assert result["ok"], result["issues"]
    metric = result["metrics"][0]
    assert metric["original"]["lines"] == metric["generated"]["lines"] == 1
    assert metric["original"]["top"] > 100


def test_fourth_page_duplicate_is_ranked_after_claimed_glyphs_are_removed(tmp_path, monkeypatch):
    def draw(c, original):
        for page in range(4):
            c.drawString(50, 740, "Updated label" if page == 3 and not original else "Repeated label")
            c.showPage()

    result = _paragraph_layout_fixture(
        tmp_path, monkeypatch, ["Repeated label"] * 4, {3: "Updated label"}, draw
    )
    metric = result["metrics"][0]
    assert metric["original"] and metric["original"]["page"] == 4
    assert metric["generated"] and metric["generated"]["page"] == 4
    assert result["ok"], result["issues"]


def test_split_punctuation_keeps_the_same_word_glyph_owner_in_both_pools(tmp_path, monkeypatch):
    def draw(c, original):
        c.drawString(180, 650, "Original" if original else "Revised")
        x = 50 if original else 60
        # Like Word, a space overlaps the period in geometric order, splitting
        # it from its word; PDF stream order still extracts the complete word.
        c.drawString(x + 0.12, 650, " ")
        c.drawString(x, 650, ".")
        c.drawString(x + 3.336, 650, "result" if original else "sample")
        # A terminal period can also follow the last word in stream order,
        # while appearing on its other side visually in an RTL paragraph.
        c.drawString(180, 500, "Other" if original else "Next")
        c.drawString(x + 3.336, 500, "label" if original else "part")
        c.drawString(x + 0.12, 500, " ")
        c.drawString(x, 500, ".")
        c.drawString(50, 100, ".")

    result = _paragraph_layout_fixture(
        tmp_path, monkeypatch, ["Original result.", "Other label.", "."],
        {0: "Revised sample.", 1: "Next part."}, draw,
    )
    assert result["ok"], result["issues"]


# A small model fills template placeholders on lines that also hold separators
# ("|", "&", "-", "____"). Those glyphs have no letter or digit, so they are not
# part of any PDF word; they still belong to the edited line, not to unedited text.
@pytest.mark.parametrize(
    ("old", "new"),
    [
        ("ROAD LINE | TOWN LINE", "7 Elm Road | Leeds"),
        ("FIRM TITLE", "Smith & Co"),
        ("Dates: May 1 - May 9", "Dates: June 12 - June 30"),
        ("Name: ____________", "Name: Ada Stone"),
        ("Name:    ____________", "Name:    Ada Stone"),
        ("Signed: Ada Stone", "Signed: ____________"),
    ],
)
def test_symbols_on_an_edited_line_belong_to_that_line(tmp_path, monkeypatch, old, new):
    def draw(c, original):
        c.drawString(50, 740, old if original else new)
        c.drawString(50, 100, "Unedited footer | page")

    result = _paragraph_layout_fixture(
        tmp_path, monkeypatch, [old, "Unedited footer | page"], {0: new}, draw
    )
    assert result["ok"], result["issues"]


def test_a_paragraph_of_only_symbols_can_be_filled_in(tmp_path, monkeypatch):
    def draw(c, original):
        c.drawString(50, 740, "____________" if original else "Ada Stone")
        c.drawString(50, 650, "- - -")
        c.drawString(50, 100, "Unedited footer")

    result = _paragraph_layout_fixture(
        tmp_path, monkeypatch, ["____________", "- - -", "Unedited footer"], {0: "Ada Stone"}, draw
    )
    assert result["ok"], result["issues"]
    assert result["metrics"][0]["original"]["lines"] == 1


def test_an_unedited_symbol_that_moves_is_refused_and_named(tmp_path, monkeypatch):
    def draw(c, original):
        c.drawString(50, 740, "ROAD LINE | TOWN" if original else "7 Elm Road | Leeds")
        # Only the unedited separator moves; its words stay in place.
        c.drawString(50, 650, "Phone")
        c.drawString(90 if original else 120, 650, "|")
        c.drawString(150, 650, "Fax")
        c.drawString(50, 550, "____" if original else "")
        c.drawString(50, 100, "Unedited footer")

    blocks = ["ROAD LINE | TOWN", "Phone | Fax", "____", "Unedited footer"]
    result = _paragraph_layout_fixture(
        tmp_path, monkeypatch, blocks, {0: "7 Elm Road | Leeds"}, draw
    )
    assert not result["ok"]
    [issue] = [i for i in result["issues"] if i["type"] == "unchanged_text_position"]
    assert issue["source_only"] == 5 and issue["generated_only"] == 1
    assert issue["source_only_text"] == "| ____" and issue["generated_only_text"] == "|"
    assert issue["nearby_blocks"] == [result["metrics"][0]["id"]]


def test_a_neighbouring_cells_separator_on_the_same_row_stays_checked(tmp_path, monkeypatch):
    def draw(c, original):
        c.drawString(50, 740, "| A" if original else "| B")
        # The next cell's separator moves; only its word stays in place.
        c.drawString(200 if original else 240, 740, "|")
        c.drawString(260, 740, "Phone")
        c.drawString(50, 100, "Unedited footer")

    result = _paragraph_layout_fixture(
        tmp_path, monkeypatch, ["| A", "| Phone", "Unedited footer"], {0: "| B"}, draw
    )
    assert not result["ok"]
    [issue] = [i for i in result["issues"] if i["type"] == "unchanged_text_position"]
    assert issue["source_only_text"] == issue["generated_only_text"] == "|"


def test_a_larger_separator_on_the_same_baseline_belongs_to_the_line(tmp_path, monkeypatch):
    def draw(c, original):
        for x, text, size in (
            [(50, "ROAD LINE", 11), (150, "|", 14), (160, "TOWN LINE", 11)]
            if original
            else [(50, "7 Elm Road", 11), (130, "|", 14), (140, "Leeds", 11)]
        ):
            c.setFont("Helvetica", size)
            c.drawString(x, 740, text)
        c.drawString(50, 100, "Unedited footer")

    result = _paragraph_layout_fixture(
        tmp_path, monkeypatch, ["ROAD LINE | TOWN LINE", "Unedited footer"],
        {0: "7 Elm Road | Leeds"}, draw,
    )
    assert result["ok"], result["issues"]


def test_a_separator_line_does_not_take_an_earlier_worded_lines_separators(tmp_path, monkeypatch):
    def draw(c, original):
        # The worded line comes first in the PDF but second in the document.
        c.drawString(50, 760, "Ref: ______")
        c.drawString(50, 700, "______" if original else "Ada Stone")
        c.drawString(50, 100, "Unedited footer")

    result = _paragraph_layout_fixture(
        tmp_path, monkeypatch, ["______", "Ref: ______", "Unedited footer"], {0: "Ada Stone"}, draw
    )
    assert result["ok"], result["issues"]


def test_an_inner_separator_that_wraps_with_the_next_word_belongs_to_the_line(tmp_path, monkeypatch):
    def draw(c, original):
        # The separator starts the second line before, and ends the first after.
        c.drawString(50, 740, "ROAD LINE" if original else "7 Elm Rd |")
        c.drawString(50, 720, "| TOWN" if original else "Bristol")
        c.drawString(50, 100, "Unedited footer")

    result = _paragraph_layout_fixture(
        tmp_path, monkeypatch, ["ROAD LINE | TOWN", "Unedited footer"],
        {0: "7 Elm Rd | Bristol"}, draw,
    )
    assert result["ok"], result["issues"]


def test_a_right_to_left_trailing_blank_before_the_words_in_pdf_order_is_owned():
    from artifact_runtime.common.hyper_office_layout import _block_locations

    # Visual PDF order puts the logical end of "שם: ______" first.
    chars = [["_", 10 + i * 6, 20, 16 + i * 6, 32, "F", 12] for i in range(6)]
    chars += [[":", 49, 20, 52, 32, "F", 12], ["ם", 52, 20, 59, 32, "F", 12], ["ש", 59, 20, 67, 32, "F", 12]]
    word = {"text": ":םש", "norm": "םש", "x0": 49, "x1": 67, "top": 20, "bottom": 32,
            "char_indices": [6, 7, 8]}
    page = {"page": 1, "words": [word], "flow_words": [], "characters": chars}
    block = {"id": "b1", "part": "word/document.xml", "text": "שם: ______"}
    box = _block_locations([block], [page], {}, {})["b1"]
    assert sorted(box["char_indices"]) == list(range(9))


def test_a_mixed_direction_cell_takes_its_own_leading_separator_not_the_next_cells():
    from artifact_runtime.common.hyper_office_layout import _block_locations

    # "| שם" in a left-to-right cell, then the next cell's "| Phone" on the same row.
    chars = [["|", 50, 20, 53, 32, "F", 12], ["ש", 56, 20, 63, 32, "F", 12], ["ם", 63, 20, 70, 32, "F", 12]]
    chars += [["|", 90, 20, 93, 32, "F", 12]]
    chars += [[c, 96 + i * 7, 20, 103 + i * 7, 32, "F", 12] for i, c in enumerate("Phone")]

    def word(text, norm, indices):
        boxes = [chars[i] for i in indices]
        return {"text": text, "norm": norm, "x0": boxes[0][1], "x1": boxes[-1][3], "top": 20,
                "bottom": 32, "char_indices": indices}

    page = {"page": 1, "words": [word("שם", "שם", [1, 2]), word("Phone", "phone", [4, 5, 6, 7, 8])],
            "flow_words": [], "characters": chars}
    blocks = [{"id": "b1", "part": "word/document.xml", "text": "| שם"},
              {"id": "b2", "part": "word/document.xml", "text": "| Phone"}]
    boxes = _block_locations(blocks, [page], {}, {})
    assert sorted(boxes["b1"]["char_indices"]) == [0, 1, 2]
    assert sorted(boxes["b2"]["char_indices"]) == [3, 4, 5, 6, 7, 8]


def test_a_widely_spaced_own_separator_wins_over_a_closer_neighbouring_cells():
    from artifact_runtime.common.hyper_office_layout import _block_locations

    # "|" + eight spaces + "A", four trailing spaces, then the next cell's "| Phone".
    chars = [["|", 50, 20, 53, 32, "F", 12]]
    chars += [[" ", 53 + i * 3, 20, 56 + i * 3, 32, "F", 12] for i in range(8)]
    chars += [["A", 77, 20, 84, 32, "F", 12]]
    chars += [[" ", 84 + i * 3, 20, 87 + i * 3, 32, "F", 12] for i in range(4)]
    chars += [["|", 98, 20, 101, 32, "F", 12]]
    chars += [[c, 104 + i * 7, 20, 111 + i * 7, 32, "F", 12] for i, c in enumerate("Phone")]
    words = [
        {"text": "A", "norm": "a", "x0": 77, "x1": 84, "top": 20, "bottom": 32, "char_indices": [9]},
        {"text": "Phone", "norm": "phone", "x0": 104, "x1": 139, "top": 20, "bottom": 32,
         "char_indices": [15, 16, 17, 18, 19]},
    ]
    page = {"page": 1, "words": words, "flow_words": [], "characters": chars}
    blocks = [{"id": "b1", "part": "word/document.xml", "text": "|        A    "},
              {"id": "b2", "part": "word/document.xml", "text": "| Phone"}]
    boxes = _block_locations(blocks, [page], {}, {})
    assert sorted(boxes["b1"]["char_indices"]) == [0, 9]
    assert sorted(boxes["b2"]["char_indices"]) == [14, 15, 16, 17, 18, 19]


def test_the_same_separator_at_both_ends_is_claimed_once_each():
    from artifact_runtime.common.hyper_office_layout import _block_locations

    chars = [["|", 50, 20, 53, 32, "F", 12], [" ", 53, 20, 56, 32, "F", 12],
             ["A", 57, 20, 64, 32, "F", 12], [" ", 64, 20, 67, 32, "F", 12],
             ["|", 68, 20, 71, 32, "F", 12]]
    word = {"text": "A", "norm": "a", "x0": 57, "x1": 64, "top": 20, "bottom": 32, "char_indices": [2]}
    page = {"page": 1, "words": [word], "flow_words": [], "characters": chars}
    box = _block_locations([{"id": "b1", "part": "p", "text": "| A |"}], [page], {}, {})["b1"]
    assert sorted(box["char_indices"]) == [0, 2, 4]


def test_a_separator_only_placeholder_is_found_in_its_own_shape_frame():
    from artifact_runtime.common.hyper_office_layout import _block_locations

    # The lower shape's "____" comes first in PDF order.
    chars = [["_", 50 + i * 6, 200, 56 + i * 6, 212, "F", 12] for i in range(4)]
    chars += [["_", 50 + i * 6, 40, 56 + i * 6, 52, "F", 12] for i in range(4)]
    page = {"page": 1, "words": [], "flow_words": [], "characters": chars}
    blocks = [{"id": "upper", "part": "ppt/slides/slide1.xml", "text": "____", "frame": [40, 35, 200, 60]},
              {"id": "lower", "part": "ppt/slides/slide1.xml", "text": "____", "frame": [40, 195, 200, 220]}]
    boxes = _block_locations(blocks, [page], {}, {})
    assert boxes["upper"]["char_indices"] == [4, 5, 6, 7]
    assert boxes["lower"]["char_indices"] == [0, 1, 2, 3]


def test_a_right_to_left_leading_dash_behind_a_trailing_blank_in_pdf_order_is_owned():
    from artifact_runtime.common.hyper_office_layout import _block_locations

    # Word writes "- שם: ____" (right to left) as "-", " ", "____", " ", ":", letters.
    chars = [["-", 347, 20, 351, 32, "F", 12], [" ", 344, 20, 347, 32, "F", 12]]
    chars += [["_", 300 + i * 6, 20, 306 + i * 6, 32, "F", 12] for i in range(4)]
    chars += [[" ", 324, 20, 327, 32, "F", 12], [":", 327, 20, 330, 32, "F", 12],
              ["ם", 330, 20, 337, 32, "F", 12], ["ש", 337, 20, 344, 32, "F", 12]]
    word = {"text": ":םש", "norm": "םש", "x0": 327, "x1": 344, "top": 20, "bottom": 32,
            "char_indices": [7, 8, 9]}
    page = {"page": 1, "words": [word], "flow_words": [], "characters": chars}
    box = _block_locations([{"id": "b1", "part": "p", "text": "- שם: ____"}], [page], {}, {})["b1"]
    assert sorted(box["char_indices"]) == [0, 2, 3, 4, 5, 7, 8, 9]
