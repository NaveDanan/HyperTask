"""The file part of the Word review, on made-up letters.

Each fixture builds the run markup Word reads (w:rtl, w:lang w:bidi, w:bidi) by hand, so a test
names exactly the fault it plants.
"""

import json
from pathlib import Path

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

from artifact_runtime.cli import main
from artifact_runtime.common.hyper_word_review import MAX_FINDINGS, hyper_word_review
from artifact_runtime.documents.edit import replace_text

HE = "he-IL"


def _letter(path: Path, paragraphs) -> Path:
    """paragraphs: a list of (runs, bidi), each run (text, rtl, bidi language or None)."""
    doc = Document()
    for runs, bidi in paragraphs:
        paragraph = doc.add_paragraph()
        if bidi:
            paragraph._p.get_or_add_pPr().append(OxmlElement("w:bidi"))
        for text, rtl, language in runs:
            run = paragraph.add_run(text)
            props = run._r.get_or_add_rPr()
            if rtl:
                props.append(OxmlElement("w:rtl"))
            if language:
                lang = OxmlElement("w:lang")
                lang.set(qn("w:bidi"), language)
                props.append(lang)
    doc.save(path)
    return path


def _hebrew(text):
    return ([(text, True, HE)], True)


def _english(text):
    return ([(text, False, None)], False)


def _codes(receipt, level=None):
    return [(f["level"], f["code"]) for f in receipt["findings"] if level in (None, f["level"])]


def test_a_date_split_between_directions_is_a_fault(tmp_path):
    source = _letter(
        tmp_path / "source.docx", [_hebrew("תל אביב, 16 במרץ 20XX"), _english("Closing")]
    )
    # The year's "20" sits in the right-to-left run and "26" in a left-to-right one: Word shows 2620.
    candidate = _letter(
        tmp_path / "candidate.docx",
        [([("תל אביב, 16 במרץ 20", True, HE), ("26", False, None)], True), _english("Closing")],
    )
    receipt = hyper_word_review(candidate, [source], mode="fill")
    assert _codes(receipt) == [("fault", "split_number")]
    finding = receipt["findings"][0]
    assert finding["value"] == "2026" and finding["block"] == "b1"
    assert finding["text"] == "תל אביב, 16 במרץ 2026"
    assert receipt["checks"] == {
        "request": "not_checked",
        "file": "needs_review",
        "pages": "not_checked",
    }
    assert receipt["counts"] == {"fault": 1, "unsure": 0, "note": 0}


def test_a_number_in_one_direction_is_clean(tmp_path):
    source = _letter(
        tmp_path / "source.docx", [_hebrew("תל אביב, 16 במרץ 20XX"), _english("Closing")]
    )
    candidate = _letter(
        tmp_path / "candidate.docx", [_hebrew("תל אביב, 16 במרץ 2026"), _english("Closing")]
    )
    receipt = hyper_word_review(candidate, [source], mode="fill")
    assert receipt["findings"] == [] and receipt["more"] == 0
    assert receipt["checks"]["file"] == "checked"
    assert len(receipt["sha256"]) == 64


def test_a_split_the_original_already_had_is_a_note(tmp_path):
    split = ([("טלפון 04-55", True, HE), ("51234", False, None)], True)
    source = _letter(tmp_path / "source.docx", [split, _hebrew("שם: PHONE NUMBER")])
    # The edit fills the second line and leaves the owner's own split phone line alone.
    candidate = _letter(tmp_path / "candidate.docx", [split, _hebrew("שם: נועה לוי")])
    receipt = hyper_word_review(candidate, [source], mode="fill")
    assert _codes(receipt) == [("note", "split_number")]
    assert receipt["findings"][0]["value"] == "04-5551234"
    assert receipt["checks"]["file"] == "checked"


def test_a_changed_line_that_keeps_the_originals_split_is_a_note(tmp_path):
    source = _letter(
        tmp_path / "source.docx", [([("מספר 12", True, HE), ("34 NAME", False, None)], True)]
    )
    candidate = _letter(
        tmp_path / "candidate.docx", [([("מספר 12", True, HE), ("34 נועה", False, None)], True)]
    )
    receipt = hyper_word_review(candidate, [source], mode="keep")
    assert ("note", "split_number") in _codes(receipt)
    assert ("fault", "split_number") not in _codes(receipt)


def test_changed_hebrew_must_be_right_to_left_with_hebrew_proofing(tmp_path):
    source = _letter(
        tmp_path / "source.docx", [_english("Dear RECIPIENT NAME,"), _english("Closing")]
    )
    # Hebrew written left-to-right, with the template's ar-SA bidi language.
    candidate = _letter(
        tmp_path / "candidate.docx",
        [([("שלום נועה לוי,", False, "ar-SA")], False), _english("Closing")],
    )
    receipt = hyper_word_review(candidate, [source], mode="fill")
    assert _codes(receipt) == [("fault", "hebrew_run"), ("fault", "hebrew_paragraph")]
    # Right-to-left runs in a left-to-right paragraph: only the paragraph is wrong.
    candidate = _letter(
        tmp_path / "candidate2.docx", [([("שלום נועה לוי,", True, HE)], False), _english("Closing")]
    )
    assert _codes(hyper_word_review(candidate, [source], mode="fill")) == [
        ("fault", "hebrew_paragraph")
    ]


def test_hebrew_the_writer_puts_into_an_english_letter_passes(tmp_path):
    source = _letter(
        tmp_path / "source.docx",
        [_english("Dear RECIPIENT NAME,"), _english("Phone: 04-0000000"), _english("Closing")],
    )
    out = tmp_path / "out.docx"
    replace_text(
        source, {"Dear RECIPIENT NAME,": "שלום נועה לוי,", "04-0000000": "04-5551234"}, out
    )
    receipt = hyper_word_review(out, [source], mode="fill")
    assert receipt["findings"] == [], receipt["findings"]


def test_an_unchanged_line_is_not_judged_for_direction(tmp_path):
    left_to_right = ([("שורה ישנה", False, None)], False)
    source = _letter(tmp_path / "source.docx", [left_to_right, _english("NAME")])
    candidate = _letter(tmp_path / "candidate.docx", [left_to_right, _english("Erin Watts")])
    assert hyper_word_review(candidate, [source], mode="fill")["findings"] == []


def test_blanks_a_fill_left_are_faults_and_copies_filled_differently_need_review(tmp_path):
    source = _letter(
        tmp_path / "source.docx",
        [
            _english("Town, 16, 20XX"),
            _english("PHONE NUMBER"),
            _english("Reference: [number]"),
            _english("PHONE NUMBER"),
        ],
    )
    candidate = _letter(
        tmp_path / "candidate.docx",
        [
            _english("Town, 16 March 2026"),
            _english("04-5551234"),
            _english("Reference: [number]"),
            _english("PHONE NUMBER"),
        ],
    )
    receipt = hyper_word_review(candidate, [source], mode="fill")
    # The edit filled the phone above, so the blanks it left are lines it missed.
    assert _codes(receipt) == [
        ("fault", "placeholder"),
        ("fault", "placeholder"),
        ("unsure", "copies_differ"),
    ]
    blanks = [f for f in receipt["findings"] if f["code"] == "placeholder"]
    assert [(f["block"], f["value"]) for f in blanks] == [
        ("b3", "[number]"),
        ("b4", "PHONE NUMBER"),
    ]
    copies = receipt["findings"][-1]
    assert copies["block"] == "b4" and "2 times" in copies["message"]
    assert receipt["checks"]["file"] == "needs_review"


def test_keep_mode_does_not_ask_for_blanks(tmp_path):
    source = _letter(tmp_path / "source.docx", [_english("Town, 16, 20XX")])
    assert hyper_word_review(source, [source], mode="keep")["findings"] == []
    # Without a source (a new file) every line is new, and blanks count in fill mode.
    assert _codes(hyper_word_review(source, [], mode="fill")) == [("unsure", "placeholder")]


def test_merge_sources_count_as_one_original(tmp_path):
    first = _letter(tmp_path / "a.docx", [([("מספר 12", True, HE), ("34", False, None)], True)])
    second = _letter(tmp_path / "b.docx", [_hebrew("שורה שנייה")])
    merged = _letter(
        tmp_path / "merged.docx",
        [([("מספר 12", True, HE), ("34", False, None)], True), _hebrew("שורה שנייה")],
    )
    assert _codes(hyper_word_review(merged, [first, second], mode="keep")) == [
        ("note", "split_number")
    ]


def test_findings_are_capped_faults_first(tmp_path):
    lines = [_english(f"Line {n} NAME XX") for n in range(12)]
    source = _letter(tmp_path / "source.docx", lines + [_english("Dear friend")])
    candidate = _letter(
        tmp_path / "candidate.docx", lines + [([("שלום", True, HE), ("נועה", False, None)], True)]
    )
    receipt = hyper_word_review(candidate, [source], mode="fill")
    assert len(receipt["findings"]) == MAX_FINDINGS
    assert receipt["findings"][0]["code"] == "hebrew_run"
    assert receipt["more"] == receipt["counts"]["unsure"] + 1 - MAX_FINDINGS


def test_cli_prints_the_receipt(tmp_path, capsys):
    source = _letter(tmp_path / "source.docx", [_english("NAME")])
    candidate = _letter(tmp_path / "candidate.docx", [_english("Erin Watts")])
    code = main(
        [
            "docx",
            "review",
            "--input",
            str(candidate),
            "--source",
            str(source),
            "--mode",
            "fill",
            "--json",
        ]
    )
    assert code == 0
    receipt = json.loads(capsys.readouterr().out)
    assert receipt["ok"] is True and receipt["version"] == 1 and receipt["findings"] == []


def test_capital_slot_words_inside_a_sentence_are_a_blank(tmp_path):
    source = _letter(
        tmp_path / "source.docx", [_english("Dear RECIPIENT NAME,"), _english("ACME Ltd")]
    )
    receipt = hyper_word_review(source, [], mode="fill")
    assert [(f["code"], f["value"]) for f in receipt["findings"]] == [
        ("placeholder", "RECIPIENT NAME")
    ]


def test_a_hebrew_name_in_an_english_letter_is_not_a_fault(tmp_path):
    body = _english("I am writing about the annual report and the plan for next year.")
    source = _letter(tmp_path / "source.docx", [_english("Dear RECIPIENT NAME,"), body])
    greeting = ([("Dear ", False, None), ("אברהם", True, HE), (",", False, None)], False)
    candidate = _letter(tmp_path / "candidate.docx", [greeting, body])
    assert hyper_word_review(candidate, [source], mode="fill")["findings"] == []


def test_a_latin_first_line_in_a_hebrew_letter_must_still_be_right_to_left(tmp_path):
    line = ([("HyperTask ", False, None), ("מאפשרת ניהול משימות ומסמכים", True, HE)], False)
    candidate = _letter(
        tmp_path / "candidate.docx", [_hebrew("שלום רב, זהו מכתב בעברית על הדוח השנתי"), line]
    )
    assert _codes(hyper_word_review(candidate, [], mode="fill")) == [("fault", "hebrew_paragraph")]


def test_headings_and_reference_marks_are_not_blanks(tmp_path):
    kept = [
        _english("COMPANY OVERVIEW"),
        _english("PROJECT TITLE PAGE"),
        _english("INVOICE DATE"),
        _english("See the survey [1] and the [Draft] copy."),
    ]
    source = _letter(tmp_path / "source.docx", [*kept, _english("RECIPIENT NAME")])
    candidate = _letter(tmp_path / "candidate.docx", [*kept, _english("Noa Levin")])
    assert hyper_word_review(candidate, [source], mode="fill")["findings"] == []
    blanks = ["Dear NAME,", "[Your address]", "SENDER’S FIRST AND LAST NAME"]
    left = _letter(tmp_path / "left.docx", [_english(line) for line in blanks])
    assert _codes(hyper_word_review(left, [], mode="fill")) == [("unsure", "placeholder")] * 3


def test_a_long_table_of_repeated_cells_is_reviewed_quickly(tmp_path):
    import time

    lines = [_english("0.00") for _ in range(3000)]
    source = _letter(tmp_path / "source.docx", lines)
    filled = [_english("1.25") if n % 7 == 0 else line for n, line in enumerate(lines)]
    candidate = _letter(tmp_path / "candidate.docx", filled)
    merged = _letter(tmp_path / "merged.docx", filled + [_english("Added line")])
    start = time.perf_counter()
    assert hyper_word_review(candidate, [source], mode="fill")["counts"]["fault"] == 0
    assert hyper_word_review(merged, [source], mode="keep")["counts"]["fault"] == 0
    assert time.perf_counter() - start < 20


def test_a_label_before_a_colon_is_not_a_blank(tmp_path):
    lines = [_english("DATE: 24 December 2026"), _english("PHONE NUMBER : 04-5551234")]
    filled = _letter(tmp_path / "filled.docx", lines)
    assert hyper_word_review(filled, [], mode="fill")["findings"] == []


def test_a_line_added_to_a_long_list_leaves_the_other_lines_paired_with_themselves(tmp_path):
    # Every item line has a direction fault of its own, which the edit never touched.
    items = ["מברג", "פטיש", "מסמר", "בורג", "דבק"]
    rows = [
        line
        for n in range(190)
        for line in ([_english(items[n % 5]), _english("0"), _english("0.00")])
    ]
    middle = len(rows) // 2
    source = _letter(
        tmp_path / "source.docx",
        [_english("[DATE]")]
        + rows[:middle]
        + [_english("[NOTES]")]
        + rows[middle:]
        + [_english("[NAME]")],
    )
    candidate = _letter(
        tmp_path / "candidate.docx",
        [_english("24/12/2026")]
        + rows[:middle]
        + [_english("Deliver by Friday"), _english("Call first")]
        + rows[middle:]
        + [_english("Dana")],
    )
    assert hyper_word_review(candidate, [source], mode="fill")["counts"]["fault"] == 0


def _form(path: Path, lines, header=("Item", "Phone Number")) -> Path:
    """A letter's lines, then a small table whose header names a field without being a blank."""
    doc = Document()
    for line in lines:
        doc.add_paragraph(line)
    table = doc.add_table(rows=2, cols=len(header))
    for cell, text in zip(table.rows[0].cells, header, strict=True):
        cell.text = text
    table.rows[1].cells[0].text = "Panel"
    table.rows[1].cells[1].text = "555-0100"
    doc.save(path)
    return path


_TEMPLATE = [
    "Dear CLIENT NAME,",
    "Thank you for your order.",
    "Owner’s Name",
    "STREET ADDRESS | CITY NAME",
]


def test_a_fill_that_misses_a_mixed_case_blank_or_changes_the_text_around_one_is_a_fault(tmp_path):
    source = _form(tmp_path / "source.docx", _TEMPLATE)
    candidate = _form(
        tmp_path / "candidate.docx",
        ["Dearest Mia Stone,", "Thank you for your order.", "Owner’s Name", "4 Elm Street, Leeds"],
    )
    receipt = hyper_word_review(candidate, [source], mode="fill")
    assert [(f["level"], f["code"], f["block"], f["value"]) for f in receipt["findings"]] == [
        ("fault", "frame_changed", "b1", "Dear"),
        ("fault", "placeholder", "b3", "Owner’s Name"),
        ("fault", "frame_changed", "b4", "|"),
    ]
    assert receipt["checks"]["file"] == "needs_review"


def test_a_correct_fill_is_clean_and_a_table_header_is_not_a_blank(tmp_path):
    source = _form(tmp_path / "source.docx", _TEMPLATE)
    candidate = _form(
        tmp_path / "candidate.docx",
        ["Dear Mia Stone,", "Thank you for your order.", "Noa Levin", "4 Elm Street | Leeds"],
    )
    receipt = hyper_word_review(candidate, [source], mode="fill")
    assert receipt["findings"] == [] and receipt["checks"]["file"] == "checked"


def test_blanks_in_any_case_and_the_fixed_text_around_them():
    from artifact_runtime.common.hyper_word_review import _frame_changed, _placeholder

    assert _placeholder("Sender’s Name") == "Sender’s Name"
    assert _placeholder("Your Title") == "Your Title"
    assert _placeholder("Recipient's first and last name") == "Recipient's first and last name"
    for kept in (
        "Phone Number",
        "Your name: Noa Levin",
        "Thank you for your name and title today.",
    ):
        assert _placeholder(kept) is None, kept
    assert _frame_changed("Dear CLIENT NAME,", "Dear Mia Stone,") is None
    assert _frame_changed("Dear CLIENT NAME,", "Dear Mia Stone") == ","
    # A sample date is one blank with its day: the owner's date replaces the sample day too.
    assert _frame_changed("Town, 16, 20XX", "Town, 3 March 2027") is None
    assert _frame_changed("Town, 16, 20XX", "Leeds, 3 March 2027") == "Town, "
    assert _frame_changed("NAME | 16 June 20XX", "Mia Stone, 3 March 2027") == " | "
    assert _frame_changed("Marketing Plan 20XX", "Marketing Plan 2027") is None
    assert _frame_changed("Marketing Plan 20XX", "Sales Plan 2027") == "Marketing Plan "
    assert _frame_changed("Date: 16 June 20XX", "3 March 2027") == "Date: "
    # A line translated into another script is not compared word for word.
    assert _frame_changed("Dear CLIENT NAME,", "שלום מיה סטון,") is None
    assert _frame_changed("Dear CLIENT NAME,", "Dear מיה,") is None


def test_the_fixed_text_around_short_double_delimited_and_separated_blanks():
    from artifact_runtime.common.hyper_word_review import _frame_changed, _placeholder

    # "XX" alone is a blank inside its line, not a sample date that the whole line gives way to.
    assert _frame_changed("Dear XX,", "Dear Mia,") is None
    assert _frame_changed("Dear XX,", "Mia") == "Dear "
    assert _frame_changed("NAME | XX", "Mia 4") == " | "
    assert _frame_changed("Dear {{Name}},", "Dear Mia Stone,") is None
    assert _frame_changed("Sender's NAME", "Mia Stone") is None
    # A separator between blanks is checked whatever script the values are in.
    assert _frame_changed("STREET ADDRESS | CITY NAME", "רחוב הדקל 7, חיפה") == " | "
    assert _frame_changed("STREET ADDRESS | CITY NAME", "רחוב הדקל 7 | חיפה") is None
    # A comma between blanks belongs to the values: a translated address without one is the
    # owner's own (W-design: "CITY, STATE AND ZIP CODE" became "חיפה 3432100").
    assert _frame_changed("CITY, STATE AND ZIP CODE", "חיפה 3432100") is None
    assert _frame_changed("CITY, STATE AND ZIP CODE", "חיפה, 3432100") is None
    # Untranslated, the comma is still part of the frame.
    assert _frame_changed("CITY, STATE AND ZIP CODE", "Haifa 3432100") == ", "
    assert _placeholder("Town, 16, 20xx") == "20xx"


def test_a_translated_label_may_change_but_its_separator_may_not():
    from artifact_runtime.common.hyper_word_review import _frame_changed

    line = "Address: STREET ADDRESS | CITY NAME"
    assert _frame_changed(line, "כתובת: רחוב דקל | חיפה") is None
    assert _frame_changed(line, "כתובת: רחוב דקל, חיפה") == " | "
    # A field name used as a label is not a blank, so the label stays fixed text.
    assert _frame_changed("Your Name: ____", "Your Name: Noa Levin") is None
    assert _frame_changed("Your Name: ____", "Noa Levin") == "Your Name: "
    # A field name before a colon with nothing after it is still a blank left.
    from artifact_runtime.common.hyper_word_review import _placeholder

    assert _placeholder("Dear RECIPIENT NAME:") == "RECIPIENT NAME"
    assert _placeholder("Your Name: Noa Levin") is None


def _framed(path: Path, paragraphs) -> Path:
    """A letter whose first paragraph sits in a Word frame (framePr)."""
    _letter(path, paragraphs)
    doc = Document(path)
    frame = OxmlElement("w:framePr")
    frame.set(qn("w:wrap"), "around")
    frame.set(qn("w:hAnchor"), "page")
    frame.set(qn("w:x"), "1440")
    doc.paragraphs[0]._p.get_or_add_pPr().insert(0, frame)
    doc.save(path)
    return path


def test_a_translated_line_in_a_frame_that_keeps_left_to_right_is_told_not_faulted(tmp_path):
    source = _framed(tmp_path / "source.docx", [_english("Haifa 3432100"), _english("Closing")])
    # The frame's line keeps left-to-right (Word places a frame by its direction); its runs are Hebrew.
    candidate = _framed(
        tmp_path / "candidate.docx",
        [([("חיפה 3432100", True, HE)], False), _hebrew("בברכה")],
    )
    receipt = hyper_word_review(candidate, [source], mode="keep")
    assert _codes(receipt) == [("note", "frame_direction")]
    assert receipt["counts"]["fault"] == 0
