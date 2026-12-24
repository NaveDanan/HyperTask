"""Hebrew written into Word and PowerPoint is right-to-left with Hebrew proofing.

Word proofs a run with w:lang/@w:bidi only when the run has w:rtl (or w:cs); otherwise it uses
w:lang/@w:val. These synthetic fixtures check the markup that Word reads.
"""

from zipfile import ZipFile

import pytest
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import parse_xml
from lxml import etree
from pptx import Presentation

from artifact_runtime.common.hyper_office import hyper_replace_office_text
from artifact_runtime.common.hyper_office_blocks import (
    hyper_apply_office_blocks,
    hyper_office_blocks,
)
from artifact_runtime.common.hyper_office_direction import hyper_resolve_classes
from artifact_runtime.common.hyper_office_validation import _structure, hyper_part_styles
from artifact_runtime.common.hyper_word_review import hyper_word_review
from artifact_runtime.documents.build import build_document
from artifact_runtime.documents.edit import replace_text
from artifact_runtime.presentations.build import build_deck
from artifact_runtime.presentations.edit import add_slides
from artifact_runtime.specs import DocumentSpec, PresentationSpec, SlideSpec

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
HE = "he-IL"


def _part(path, name="word/document.xml"):
    with ZipFile(path) as archive:
        return etree.fromstring(archive.read(name))


def _paragraphs(root):
    return [p for p in root.iter(W + "p") if "".join(t.text or "" for t in p.iter(W + "t"))]


def _runs(paragraph):
    """(text, rtl, lang val, lang bidi, rPr element) for each text run."""
    result = []
    for run in paragraph.iter(W + "r"):
        text = "".join(t.text or "" for t in run.iter(W + "t"))
        if not text:
            continue
        rpr = run.find(W + "rPr")
        rtl = None if rpr is None else rpr.find(W + "rtl")
        lang = None if rpr is None else rpr.find(W + "lang")
        result.append(
            (
                text,
                rtl is not None and rtl.get(W + "val") not in ("0", "false"),
                None if lang is None else lang.get(W + "val"),
                None if lang is None else lang.get(W + "bidi"),
                rpr,
            )
        )
    return result


def _bidi(paragraph):
    node = paragraph.find(f"{W}pPr/{W}bidi")
    return None if node is None else node.get(W + "val") not in ("0", "false")


def _letter(path):
    doc = Document()
    heading = doc.add_paragraph()
    heading.add_run("Dear RECIPIENT NAME,").bold = True
    body = doc.add_paragraph()
    body.add_run("Meeting notes for ")
    body.add_run("ACME").italic = True
    address = doc.add_paragraph()
    for text in ("CITY", " ", "ZIP"):
        address.add_run(text)
    doc.add_paragraph("Untouched closing line.")
    doc.save(path)
    return path


def test_hebrew_over_english_is_right_to_left_with_hebrew_proofing(tmp_path):
    source = _letter(tmp_path / "letter.docx")
    out = tmp_path / "out.docx"
    replace_text(source, {"Dear RECIPIENT NAME,": "שלום דוד,"}, out)
    paragraph = _paragraphs(_part(out))[0]
    ((text, rtl, val, bidi, rpr),) = _runs(paragraph)
    assert (text, rtl, val, bidi) == ("שלום דוד,", True, HE, HE)
    # A right-to-left run shows bCs and szCs: the visible bold carries across.
    assert rpr.find(W + "b") is not None and rpr.find(W + "bCs") is not None
    assert _bidi(paragraph) is True
    # Word reads rPr and pPr properties in schema order.
    assert [child.tag.split("}")[1] for child in rpr] == ["rFonts", "b", "bCs", "rtl", "lang"]
    # Hebrew keeps the theme body font it showed, not the empty complex-script theme slot.
    assert rpr.find(W + "rFonts").get(W + "cstheme") == "minorHAnsi"
    with ZipFile(source) as a, ZipFile(out) as b:
        assert [n for n in a.namelist() if a.read(n) != b.read(n)] == ["word/document.xml"]
    assert Document(out).paragraphs[-1].text == "Untouched closing line."


def test_mixed_hebrew_latin_and_numbers_split_into_proofed_runs(tmp_path):
    source = _letter(tmp_path / "letter.docx")
    out = tmp_path / "out.docx"
    original = _part(source)
    replace_text(source, {"Meeting notes for ": "פגישה עם David ב-14:00 עבור "}, out)
    paragraph = _paragraphs(_part(out))[1]
    runs = [(text, rtl, val) for text, rtl, val, _, _ in _runs(paragraph)]
    assert runs == [
        ("פגישה עם ", True, HE),
        ("David", False, None),
        (" ב-14:00 עבור ", True, HE),
        ("ACME", False, None),
    ]
    # The untouched italic run keeps its exact properties.
    before = etree.tostring(_paragraphs(original)[1].findall(W + "r")[1])
    after = etree.tostring(paragraph.findall(W + "r")[-1])
    assert before == after
    assert _bidi(paragraph) is True
    assert Document(out).paragraphs[1].text == "פגישה עם David ב-14:00 עבור ACME"


def test_untouched_spaces_and_digits_between_hebrew_join_it(tmp_path):
    source = _letter(tmp_path / "letter.docx")
    out = tmp_path / "out.docx"
    replace_text(source, {"CITY ZIP": "תל אביב 6100000"}, out)
    runs = _runs(_paragraphs(_part(out))[2])
    assert "".join(run[0] for run in runs) == "תל אביב 6100000"
    assert all(rtl and val == HE for _, rtl, val, _, _ in runs)


def test_mostly_english_paragraph_stays_left_to_right(tmp_path):
    source = _letter(tmp_path / "letter.docx")
    out = tmp_path / "out.docx"
    replace_text(source, {"Meeting notes for ": "Meeting notes, סיכום, for "}, out)
    paragraph = _paragraphs(_part(out))[1]
    assert _bidi(paragraph) is None
    runs = [(text, rtl) for text, rtl, _, _, _ in _runs(paragraph)]
    # Between Latin and Hebrew, spaces and punctuation follow the left-to-right paragraph.
    assert runs == [("Meeting notes, ", False), ("סיכום", True), (", for ", False), ("ACME", False)]


def _text_paragraphs(path):
    return {"".join(t.text or "" for t in p.iter(W + "t")): p for p in _paragraphs(_part(path))}


def test_greeting_with_a_hebrew_name_stays_left_to_right_in_an_english_letter(tmp_path):
    source = _letter(tmp_path / "letter.docx")
    out = tmp_path / "out.docx"
    # More Hebrew letters than Latin ones, but the line starts with an English word.
    replace_text(source, {"RECIPIENT NAME": "שרה כהן"}, out)
    greeting = _text_paragraphs(out)["Dear שרה כהן,"]
    assert _bidi(greeting) is None
    assert [(text, rtl, val) for text, rtl, val, _, _ in _runs(greeting)] == [
        ("Dear ", False, None),
        ("שרה כהן", True, HE),
        (",", False, None),
    ]


def test_hebrew_sentence_starting_with_a_latin_word_stays_right_to_left(tmp_path):
    doc = Document()
    for text in ("LINE ONE", "LINE TWO", "LINE THREE"):
        doc.add_paragraph(text)
    source = tmp_path / "hebrew.docx"
    doc.save(source)
    out = tmp_path / "out.docx"
    replace_text(
        source,
        {
            "LINE ONE": "לכבוד משפחת לוי,",
            "LINE TWO": "Microsoft הודיעה היום על גרסה חדשה.",
            "LINE THREE": "ההתקנה תתבצע ביום שלישי.",
        },
        out,
    )
    sentence = _text_paragraphs(out)["Microsoft הודיעה היום על גרסה חדשה."]
    assert _bidi(sentence) is True
    assert [(text, rtl) for text, rtl, _, _, _ in _runs(sentence)] == [
        ("Microsoft", False),
        (" הודיעה היום על גרסה חדשה.", True),
    ]


def test_new_documents_keep_an_english_greeting_left_to_right(tmp_path):
    for title, blocks, line, rtl in (
        ("Order update", ["Dear שרה כהן,", "Your order ships on Tuesday."], "Dear שרה כהן,", None),
        (
            "עדכון תוכנה",
            ["Microsoft הודיעה היום על גרסה חדשה.", "ההתקנה תתבצע ביום שלישי."],
            "Microsoft הודיעה היום על גרסה חדשה.",
            True,
        ),
    ):
        spec = DocumentSpec.model_validate(
            {"title": title, "blocks": [{"type": "paragraph", "text": text} for text in blocks]}
        )
        path = tmp_path / "new.docx"
        build_document(spec, path)
        assert _bidi(_text_paragraphs(path)[line]) is rtl


def _right_to_left(doc, text, style=None):
    paragraph = doc.add_paragraph(style=style)
    paragraph._p.get_or_add_pPr().append(parse_xml(f"<w:bidi {NS}/>"))
    run = paragraph.add_run(text)
    run._r.get_or_add_rPr().append(parse_xml(f"<w:rtl {NS}/>"))
    run._r.get_or_add_rPr().append(parse_xml(f'<w:lang {NS} w:val="he-IL" w:bidi="he-IL"/>'))


def _mixed_letter(path):
    """Right-to-left Hebrew lines and left-to-right English lines in one document."""
    doc = Document()
    _right_to_left(doc, "בברכה, נועה ברק")
    _right_to_left(doc, 'שם הספק: אורנים בע"מ.')
    _right_to_left(doc, "שליחת ההצעה", "List Bullet")
    doc.add_paragraph("Dear Paul,")
    doc.add_paragraph("We look forward to working with your team on the spring catalogue.")
    doc.save(path)
    return path


def test_editing_a_name_keeps_the_paragraph_direction(tmp_path):
    source = _mixed_letter(tmp_path / "mixed.docx")
    out = tmp_path / "out.docx"
    replace_text(
        source,
        {"נועה ברק": "Noa Barak", 'אורנים בע"מ': "Pinewood Supplies Ltd", "Paul": "אברהם"},
        out,
    )
    lines = _text_paragraphs(out)
    signoff = lines["בברכה, Noa Barak"]
    assert _bidi(signoff) is True
    assert [(text, rtl) for text, rtl, _, _, _ in _runs(signoff)] == [
        ("בברכה, ", True),
        ("Noa Barak", False),
    ]
    assert _bidi(lines["שם הספק: Pinewood Supplies Ltd."]) is True
    greeting = lines["Dear אברהם,"]
    assert _bidi(greeting) is None
    assert [(text, rtl, val) for text, rtl, val, _, _ in _runs(greeting)] == [
        ("Dear ", False, None),
        ("אברהם", True, HE),
        (",", False, None),
    ]


def test_a_hebrew_sentence_written_over_an_english_line_follows_the_hebrew_letter(tmp_path):
    doc = Document()
    _right_to_left(doc, "לכבוד משפחת לוי,")
    doc.add_paragraph("Insert summary here")
    doc.add_paragraph("Microsoft announced a new version today.")
    _right_to_left(doc, "ההתקנה תתבצע ביום שלישי בבוקר, ואין צורך בפעולה מצדכם.")
    source = tmp_path / "hebrew.docx"
    doc.save(source)
    out = tmp_path / "out.docx"
    replace_text(
        source,
        {
            # Letters the placeholder happens to share with "Microsoft" are no kept word.
            "Insert summary here": "Microsoft הודיעה היום על גרסה חדשה.",
            # A translation that keeps only a brand name really changed language.
            "Microsoft announced a new version today.": "Microsoft עדכנה את המערכת שלנו.",
        },
        out,
    )
    lines = _text_paragraphs(out)
    assert _bidi(lines["Microsoft הודיעה היום על גרסה חדשה."]) is True
    assert _bidi(lines["Microsoft עדכנה את המערכת שלנו."]) is True


def test_rewritten_blocks_judge_a_mixed_line_by_the_finished_part(tmp_path):
    doc = Document()
    doc.add_paragraph("Our spring catalogue is ready, with new garden chairs and tables for you.")
    doc.add_paragraph("Microsoft announced a new version today.")
    doc.add_paragraph("Thanks.")
    source = tmp_path / "english.docx"
    doc.save(source)
    blocks = hyper_office_blocks(source, kind="docx")
    translation = {
        "Our spring catalogue is ready, with new garden chairs and tables for you.": (
            "קטלוג האביב מוכן, עם כיסאות ושולחנות גן חדשים בשבילכם."
        ),
        "Microsoft announced a new version today.": "Microsoft הודיעה היום על גרסה חדשה.",
        "Thanks.": "תודה.",
    }
    out = tmp_path / "hebrew.docx"
    hyper_apply_office_blocks(
        source,
        {
            "source_sha256": blocks["source_sha256"],
            "edits": [{"id": b["id"], "text": translation[b["text"]]} for b in blocks["blocks"]],
        },
        out,
        kind="docx",
    )
    # Blocks are written last to first: the line is judged by the translated part, and the
    # "Microsoft" the translation kept does not hold its old direction.
    assert _bidi(_text_paragraphs(out)["Microsoft הודיעה היום על גרסה חדשה."]) is True


def test_rewritten_number_lines_follow_the_translated_part(tmp_path):
    # W-design: a letter translated line by line into Hebrew left its phone lines left to right,
    # on the other side of the page from the Hebrew text around them.
    doc = Document()
    doc.add_paragraph("Thank you for visiting our garden design studio last week.")
    doc.add_paragraph("PHONE NUMBER")
    doc.add_paragraph("03-5550100")
    doc.add_paragraph("Kind regards,")
    source = tmp_path / "english.docx"
    doc.save(source)
    blocks = hyper_office_blocks(source, kind="docx")
    translation = {
        "Thank you for visiting our garden design studio last week.": "תודה שביקרת בסטודיו שלנו בשבוע שעבר.",
        "PHONE NUMBER": "04-5550123",
        "03-5550100": "03 555 0145",
        "Kind regards,": "בברכה,",
    }
    out = tmp_path / "hebrew.docx"
    hyper_apply_office_blocks(
        source,
        {
            "source_sha256": blocks["source_sha256"],
            "edits": [{"id": b["id"], "text": translation[b["text"]]} for b in blocks["blocks"]],
        },
        out,
        kind="docx",
    )
    lines = _text_paragraphs(out)
    assert _bidi(lines["04-5550123"]) is True
    assert _bidi(lines["03 555 0145"]) is True
    # In an English letter the same number lines stay left to right.
    english = tmp_path / "english-out.docx"
    hyper_apply_office_blocks(
        source,
        {
            "source_sha256": blocks["source_sha256"],
            "edits": [
                {"id": b["id"], "text": "04-5550123"}
                for b in blocks["blocks"]
                if b["text"] == "PHONE NUMBER"
            ],
        },
        english,
        kind="docx",
    )
    assert not _bidi(_text_paragraphs(english)["04-5550123"])


def test_unchanged_number_lines_and_a_digits_only_footer_follow_the_translation(tmp_path):
    # W-design review: a phone number sent back as it was, and a footer with only digits, stayed
    # left to right in a letter translated into Hebrew line by line.
    doc = Document()
    doc.add_paragraph("Thank you for visiting our garden design studio last week.")
    doc.add_paragraph("03-5550100")
    doc.add_paragraph("2025")
    doc.sections[0].footer.paragraphs[0].text = "07-1234567"
    source = tmp_path / "english.docx"
    doc.save(source)
    blocks = hyper_office_blocks(source, kind="docx")
    translation = {
        "Thank you for visiting our garden design studio last week.": "תודה שביקרת בסטודיו שלנו בשבוע שעבר.",
        "03-5550100": "03-5550100",
        "2025": "999",
        "07-1234567": "888",
    }
    out = tmp_path / "hebrew.docx"
    result = hyper_apply_office_blocks(
        source,
        {
            "source_sha256": blocks["source_sha256"],
            "edits": [{"id": b["id"], "text": translation[b["text"]]} for b in blocks["blocks"]],
        },
        out,
        kind="docx",
    )
    lines = _text_paragraphs(out)
    assert _bidi(lines["03-5550100"]) is True
    assert _bidi(lines["999"]) is True
    footer = _paragraphs(_part(out, "word/footer1.xml"))
    assert [_bidi(p) for p in footer] == [True]
    # The unchanged line is not reported as changed.
    unchanged = next(b["id"] for b in blocks["blocks"] if b["text"] == "03-5550100")
    assert unchanged not in result["changed_blocks"]


def test_a_number_sent_back_as_it_was_keeps_its_font_when_it_turns_left_to_right(tmp_path):
    # PR 117 review: an unchanged "+972-3-555-1234" in a right-to-left run shown in David (w:cs) was
    # made left to right and then showed in the run's Latin font, Arial.
    source = _hebrew_document(
        tmp_path / "hebrew.docx", '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="David"/><w:rtl/>'
    )
    with ZipFile(source) as archive:
        files = {name: archive.read(name) for name in archive.namelist()}
    files["word/document.xml"] = files["word/document.xml"].replace(
        "שלום עולם".encode(), b"+972-3-555-1234"
    )
    with ZipFile(source, "w") as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    blocks = hyper_office_blocks(source, kind="docx")
    out = tmp_path / "out.docx"
    hyper_apply_office_blocks(
        source,
        {
            "source_sha256": blocks["source_sha256"],
            "edits": [{"id": b["id"], "text": b["text"]} for b in blocks["blocks"]],
        },
        out,
        kind="docx",
    )
    w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    run = next(r for r in _part(out).iter(w + "r") if "".join(r.itertext()) == "+972-3-555-1234")
    props = run.find(w + "rPr")
    rtl = props.find(w + "rtl")
    if rtl is None or rtl.get(w + "val") in ("0", "false"):
        fonts = props.find(w + "rFonts")
        assert (fonts.get(w + "ascii"), fonts.get(w + "hAnsi")) == ("David", "David")


def _hebrew_document(path, run_properties, paragraph_properties="<w:bidi/>", styles=""):
    doc = Document()
    doc.add_paragraph("PLACEHOLDER")
    if styles:
        doc.styles.element.append(parse_xml(styles))
    doc.save(path)
    with ZipFile(path) as archive:
        files = {name: archive.read(name) for name in archive.namelist()}
    files["word/document.xml"] = files["word/document.xml"].replace(
        b"<w:p><w:r><w:t>PLACEHOLDER</w:t></w:r></w:p>",
        (
            f"<w:p><w:pPr>{paragraph_properties}</w:pPr><w:r><w:rPr>{run_properties}</w:rPr>"
            "<w:t>שלום עולם</w:t></w:r></w:p>"
        ).encode(),
    )
    with ZipFile(path, "w") as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    return path


def test_english_over_hebrew_is_proofed_as_english_again(tmp_path):
    source = _hebrew_document(
        tmp_path / "hebrew.docx",
        '<w:bCs/><w:szCs w:val="28"/><w:rtl/><w:lang w:val="he-IL" w:bidi="he-IL"/>',
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"שלום עולם": "Hello world"}, out)
    paragraph = _paragraphs(_part(out))[0]
    ((text, rtl, val, bidi, rpr),) = _runs(paragraph)
    assert (text, rtl, val) == ("Hello world", False, None)
    assert bidi == HE  # Harmless: Word reads it only for right-to-left runs.
    # The bold and size the Hebrew showed (bCs, szCs) carry over to the Latin run.
    assert rpr.find(W + "b") is not None
    assert rpr.find(W + "sz").get(W + "val") == "28"
    assert _bidi(paragraph) is None


def test_english_over_a_hebrew_style_overrides_it(tmp_path):
    style = (
        f'<w:style {NS} w:type="character" w:styleId="HebrewText"><w:name w:val="Hebrew Text"/>'
        '<w:rPr><w:rtl/><w:lang w:val="he-IL" w:bidi="he-IL"/></w:rPr></w:style>'
    )
    source = _hebrew_document(
        tmp_path / "styled.docx", '<w:rStyle w:val="HebrewText"/>', styles=style
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"שלום עולם": "Hello world"}, out)
    ((_, rtl, val, _, rpr),) = _runs(_paragraphs(_part(out))[0])
    assert rpr.find(W + "rtl").get(W + "val") == "0"
    assert (rtl, val) == (False, "en-US")


def test_framed_paragraph_keeps_its_direction(tmp_path):
    source = _hebrew_document(
        tmp_path / "framed.docx", "", paragraph_properties='<w:framePr w:wrap="around"/>'
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"שלום עולם": "ברוכים הבאים"}, out)
    paragraph = _paragraphs(_part(out))[0]
    assert _bidi(paragraph) is None
    assert all(rtl and val == HE for _, rtl, val, _, _ in _runs(paragraph))


def test_neutral_resolution_follows_the_paragraph_between_directions():
    written = [("Call ב-14:00, then David.", [True] * 25, True)]
    assert hyper_resolve_classes(written, rtl=False) == [
        [("lat", "Call "), ("he", "ב-14:00"), ("lat", ", then David.")]
    ]
    assert hyper_resolve_classes(written, rtl=True) == [
        [("lat", "Call"), ("he", " ב-14:00, "), ("lat", "then David"), ("he", ".")]
    ]


def test_template_rewrite_blocks_mark_hebrew_and_pass_the_structure_check(tmp_path):
    source = _letter(tmp_path / "letter.docx")
    out = tmp_path / "out.docx"
    blocks = hyper_office_blocks(source, kind="docx")
    target = next(b for b in blocks["blocks"] if b["text"] == "Dear RECIPIENT NAME,")
    hyper_apply_office_blocks(
        source,
        {
            "source_sha256": blocks["source_sha256"],
            "edits": [{"id": target["id"], "text": "שלום David,"}],
        },
        out,
        kind="docx",
    )
    runs = [(text, rtl, val) for text, rtl, val, _, _ in _runs(_paragraphs(_part(out))[0])]
    # Mostly Latin, so the space between the two follows the left-to-right paragraph.
    assert runs == [("שלום", True, HE), (" David,", False, None)]
    assert _structure(_part(source)) == _structure(_part(out))


def test_new_documents_mark_hebrew(tmp_path):
    spec = DocumentSpec.model_validate(
        {
            "title": "דוח רבעוני",
            "blocks": [
                {"type": "heading", "text": "סיכום Q3"},
                {"type": "paragraph", "text": "הכנסות של 1,200 ש״ח מ-ACME."},
                {"type": "paragraph", "text": "English stays as it is."},
            ],
        }
    )
    path = tmp_path / "new.docx"
    build_document(spec, path)
    paragraphs = {
        "".join(t.text or "" for t in p.iter(W + "t")): p for p in _paragraphs(_part(path))
    }
    heading = paragraphs["סיכום Q3"]
    assert _bidi(heading) is True
    assert [(text, rtl) for text, rtl, _, _, _ in _runs(heading)] == [
        ("סיכום ", True),
        ("Q3", False),
    ]
    body = paragraphs["הכנסות של 1,200 ש״ח מ-ACME."]
    assert [(text, rtl) for text, rtl, _, _, _ in _runs(body)] == [
        ("הכנסות של 1,200 ש״ח מ-", True),
        ("ACME", False),
        (".", True),
    ]
    english = paragraphs["English stays as it is."]
    assert _bidi(english) is None and not any(run[1] for run in _runs(english))


def _deck(path):
    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[1])
    slide.shapes.title.text = "Quarterly Review"
    body = slide.placeholders[1].text_frame
    body.text = "Meeting with the team"
    body.add_paragraph().text = "Budget approved"
    deck.save(path)
    return path


def _slide_paragraphs(path, name="ppt/slides/slide1.xml"):
    root = _part(path, name)
    return [p for p in root.iter(A + "p") if "".join(t.text or "" for t in p.iter(A + "t"))]


def _drawing_runs(paragraph):
    return [
        (
            "".join(t.text or "" for t in run.iter(A + "t")),
            None if run.find(A + "rPr") is None else run.find(A + "rPr").get("lang"),
        )
        for run in paragraph.iter(A + "r")
    ]


def test_powerpoint_hebrew_gets_hebrew_proofing_and_right_to_left(tmp_path):
    source = _deck(tmp_path / "deck.pptx")
    out = tmp_path / "out.pptx"
    hyper_replace_office_text(
        source,
        {"Quarterly Review": "סקירה רבעונית", "Meeting with the team": "פגישה עם David ב-14:00"},
        out,
        kind="pptx",
    )
    title, bullet, untouched = _slide_paragraphs(out)
    assert _drawing_runs(title) == [("סקירה רבעונית", HE)]
    # The title is centred by the master; centred text stays centred.
    assert title.find(A + "pPr").get("rtl") == "1" and title.find(A + "pPr").get("algn") is None
    assert _drawing_runs(bullet) == [("פגישה עם ", HE), ("David", None), (" ב-14:00", HE)]
    # PowerPoint alignment is physical: the inherited left alignment mirrors to the right.
    assert (bullet.find(A + "pPr").get("rtl"), bullet.find(A + "pPr").get("algn")) == ("1", "r")
    assert untouched.find(A + "pPr") is None


def test_powerpoint_english_over_hebrew(tmp_path):
    source = _deck(tmp_path / "deck.pptx")
    hebrew = tmp_path / "hebrew.pptx"
    out = tmp_path / "out.pptx"
    hyper_replace_office_text(
        source, {"Meeting with the team": "פגישה עם הצוות"}, hebrew, kind="pptx"
    )
    hyper_replace_office_text(hebrew, {"פגישה עם הצוות": "Team meeting"}, out, kind="pptx")
    bullet = _slide_paragraphs(out)[1]
    assert _drawing_runs(bullet) == [("Team meeting", "en-US")]
    assert (bullet.find(A + "pPr").get("rtl"), bullet.find(A + "pPr").get("algn")) == ("0", "l")


def test_new_and_added_slides_mark_hebrew(tmp_path):
    spec = PresentationSpec.model_validate(
        {
            "title": "Review",
            "slides": [
                {
                    "layout": "bullets",
                    "title": "סיכום",
                    "bullets": [{"text": "Owner per exception"}],
                }
            ],
        }
    )
    path = tmp_path / "deck.pptx"
    build_deck(spec, path)
    langs = {text: lang for p in _slide_paragraphs(path) for text, lang in _drawing_runs(p)}
    assert langs["סיכום"] == HE and langs["Owner per exception"] != HE
    with ZipFile(path) as archive:
        before = archive.read("ppt/slides/slide1.xml")
    add_slides(
        path,
        [
            SlideSpec.model_validate(
                {"layout": "quote", "quote": "פחות תיקים חסרים", "attribution": "Shift lead"}
            )
        ],
    )
    with ZipFile(path) as archive:
        names = [n for n in archive.namelist() if n.startswith("ppt/slides/slide")]
    added = [n for n in names if n != "ppt/slides/slide1.xml"]
    langs = {
        text: lang for p in _slide_paragraphs(path, added[0]) for text, lang in _drawing_runs(p)
    }
    assert langs["פחות תיקים חסרים"] == HE
    with ZipFile(path) as archive:
        assert archive.read("ppt/slides/slide1.xml") == before  # Only the new slide is marked.


def test_centred_english_paragraph_keeps_its_alignment(tmp_path):
    path = tmp_path / "centred.docx"
    doc = Document()
    doc.add_paragraph("Centred title").alignment = WD_ALIGN_PARAGRAPH.CENTER
    doc.save(path)
    out = tmp_path / "out.docx"
    replace_text(path, {"Centred title": "כותרת ממורכזת"}, out)
    paragraph = _paragraphs(_part(out))[0]
    assert _bidi(paragraph) is True
    assert paragraph.find(f"{W}pPr/{W}jc").get(W + "val") == "center"


def _english_paragraph(path, xml):
    doc = Document()
    doc.add_paragraph("PLACEHOLDER")
    doc.save(path)
    with ZipFile(path) as archive:
        files = {name: archive.read(name) for name in archive.namelist()}
    files["word/document.xml"] = files["word/document.xml"].replace(
        b"<w:p><w:r><w:t>PLACEHOLDER</w:t></w:r></w:p>", xml.encode()
    )
    with ZipFile(path, "w") as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    return path


def test_untouched_hebrew_in_an_edited_run_keeps_its_formatting(tmp_path):
    source = _english_paragraph(
        tmp_path / "mixed.docx", "<w:p><w:r><w:t>English שלום עולם וכל</w:t></w:r></w:p>"
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"English": "Hello"}, out)
    paragraph = _paragraphs(_part(out))[0]
    assert [(text, rtl) for text, rtl, _, _, _ in _runs(paragraph)] == [
        ("Hello שלום עולם וכל", False)
    ]
    assert _bidi(paragraph) is None


def test_signed_and_percent_numbers_and_brackets_display_in_order(tmp_path):
    source = _letter(tmp_path / "letter.docx")
    out = tmp_path / "out.docx"
    replace_text(
        source,
        {"Dear RECIPIENT NAME,": "טלפון +972-3-555-1234 מכירות (Q3) עלו 12.5% השנה"},
        out,
    )
    paragraph = _paragraphs(_part(out))[0]
    assert _bidi(paragraph) is True
    # In a right-to-left run Word moves a sign to the other end of the number, but keeps 12.5%
    # in order (checked in Word), as when typed.
    assert [(text, rtl) for text, rtl, _, _, _ in _runs(paragraph)] == [
        ("טלפון ", True),
        ("+972-3-555-1234", False),
        (" מכירות (", True),
        ("Q3", False),
        (") עלו 12.5% השנה", True),
    ]


def test_written_hebrew_is_proofed_in_a_no_proofing_placeholder(tmp_path):
    source = _english_paragraph(
        tmp_path / "placeholder.docx",
        "<w:p><w:r><w:rPr><w:noProof/></w:rPr><w:t>[Name]</w:t></w:r></w:p>",
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"[Name]": "דוד כהן"}, out)
    ((_, rtl, val, _, rpr),) = _runs(_paragraphs(_part(out))[0])
    assert (rtl, val) == (True, HE) and rpr.find(W + "noProof") is None


def test_english_written_into_an_arabic_paragraph_keeps_it_right_to_left(tmp_path):
    source = _english_paragraph(
        tmp_path / "arabic.docx",
        "<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr><w:t>العربية TITLE</w:t></w:r></w:p>",
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"TITLE": "Test"}, out)
    assert _bidi(_paragraphs(_part(out))[0]) is True


def test_language_written_with_a_closing_tag(tmp_path):
    source = _english_paragraph(
        tmp_path / "closed.docx",
        '<w:p><w:r><w:rPr><w:lang w:val="en-US"></w:lang></w:rPr><w:t>Name</w:t></w:r></w:p>',
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"Name": "שם"}, out)
    ((_, rtl, val, bidi, _),) = _runs(_paragraphs(_part(out))[0])
    assert (rtl, val, bidi) == (True, HE, HE)


def test_structure_check_still_sees_bold_and_size_changes():
    before = parse_xml(
        f'<w:p {NS}><w:r><w:rPr><w:b/><w:sz w:val="22"/></w:rPr><w:t>x</w:t></w:r></w:p>'
    )
    after = parse_xml(f'<w:p {NS}><w:r><w:rPr><w:sz w:val="60"/></w:rPr><w:t>x</w:t></w:r></w:p>')
    marked = parse_xml(
        f'<w:p {NS}><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:b/><w:bCs/><w:sz w:val="22"/>'
        '<w:szCs w:val="22"/><w:rtl/><w:lang w:val="he-IL" w:bidi="he-IL"/></w:rPr><w:t>x</w:t></w:r></w:p>'
    )
    reference = _structure(before)
    assert _structure(after) != reference
    assert _structure(marked) == _structure(
        parse_xml(f'<w:p {NS}><w:r><w:rPr><w:b/><w:sz w:val="22"/></w:rPr><w:t>x</w:t></w:r></w:p>')
    )


def test_powerpoint_mirrored_alignment_passes_the_structure_check(tmp_path):
    source = _deck(tmp_path / "deck.pptx")
    out = tmp_path / "out.pptx"
    hyper_replace_office_text(
        source,
        {"Quarterly Review": "סקירה רבעונית", "Meeting with the team": "שלום עולם"},
        out,
        kind="pptx",
    )
    name = "ppt/slides/slide1.xml"
    with ZipFile(source) as archive:
        styles = hyper_part_styles(archive, name)
    assert _structure(_part(source, name), styles) == _structure(_part(out, name), styles)


def test_powerpoint_line_break_keeps_hebrew_proofing(tmp_path):
    source = _deck(tmp_path / "deck.pptx")
    out = tmp_path / "out.pptx"
    hyper_replace_office_text(source, {"Meeting with the team": "שלום\nעולם"}, out, kind="pptx")
    bullet = _slide_paragraphs(out)[1]
    assert _drawing_runs(bullet) == [("שלום", HE), ("עולם", HE)]


def test_untouched_signed_number_beside_written_hebrew_stays_left_to_right(tmp_path):
    source = _english_paragraph(
        tmp_path / "phone.docx",
        "<w:p><w:r><w:t>Call +972-3-555-1234</w:t></w:r>"
        '<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve"> or +1-555-0100</w:t></w:r></w:p>',
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"Call": "התקשרו"}, out)
    assert [(text, rtl) for text, rtl, _, _, _ in _runs(_paragraphs(_part(out))[0])] == [
        ("התקשרו ", True),
        ("+972-3-555-1234", False),
        (" or +1-555-0100", False),
    ]


def test_signed_number_written_into_a_right_to_left_run_is_left_to_right(tmp_path):
    source = _english_paragraph(
        tmp_path / "rtl.docx",
        "<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/>"
        '<w:lang w:val="he-IL" w:bidi="he-IL"/></w:rPr><w:t>[טלפון]</w:t></w:r></w:p>',
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"[טלפון]": "+972-3-555-1234"}, out)
    paragraph = _paragraphs(_part(out))[0]
    assert [(text, rtl) for text, rtl, _, _, _ in _runs(paragraph)] == [("+972-3-555-1234", False)]
    assert _bidi(paragraph) is True


def test_written_english_beside_hebrew_is_proofed_in_a_no_proofing_placeholder(tmp_path):
    source = _english_paragraph(
        tmp_path / "placeholder.docx",
        "<w:p><w:r><w:rPr><w:noProof/></w:rPr><w:t>[Name]</w:t></w:r></w:p>"
        "<w:p><w:r><w:rPr><w:noProof/></w:rPr><w:t>[Code]</w:t></w:r></w:p>",
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"[Name]": "דוד DAVID כהן", "[Code]": "print"}, out)
    hebrew, english = _paragraphs(_part(out))
    assert all(rpr is None or rpr.find(W + "noProof") is None for *_, rpr in _runs(hebrew))
    # English-only text keeps the template's proofing setting.
    assert _runs(english)[0][4].find(W + "noProof") is not None


def test_structure_check_compares_the_formatting_a_run_shows():
    def structure(properties):
        return _structure(
            parse_xml(f"<w:p {NS}><w:r><w:rPr>{properties}</w:rPr><w:t>x</w:t></w:r></w:p>")
        )

    hebrew = structure('<w:bCs/><w:szCs w:val="28"/><w:rtl/><w:lang w:bidi="he-IL"/>')
    # Losing bold or size on right-to-left text is a change.
    assert structure('<w:szCs w:val="28"/><w:rtl/>') != hebrew
    assert structure('<w:bCs/><w:szCs w:val="60"/><w:rtl/>') != hebrew
    # The same bold and size moved to Latin text is not.
    assert structure('<w:b/><w:bCs/><w:sz w:val="28"/><w:szCs w:val="28"/>') == hebrew


def test_digits_written_next_to_digits_in_another_run_share_its_direction(tmp_path):
    source = _english_paragraph(
        tmp_path / "year.docx",
        '<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/><w:lang w:val="he-IL" w:bidi="he-IL"/>'
        "</w:rPr><w:t>16 בספטמבר 20</w:t></w:r><w:r><w:t>XX</w:t></w:r></w:p>"
        "<w:p><w:r><w:t>Date: 20</w:t></w:r><w:r><w:t>XX</w:t></w:r></w:p>",
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"XX": "26"}, out)
    hebrew, english = _paragraphs(_part(out))
    # Word orders the digits of a left-to-right and a right-to-left run as two numbers.
    assert [(text, rtl) for text, rtl, _, _, _ in _runs(hebrew)] == [
        ("16 בספטמבר 20", True),
        ("26", True),
    ]
    assert [(text, rtl, rpr) for text, rtl, _, _, rpr in _runs(english)] == [
        ("Date: 20", False, None),
        ("26", False, None),
    ]


def test_new_hebrew_paragraphs_keep_the_page_side_they_were_aligned_to(tmp_path):
    spec = DocumentSpec.model_validate(
        {
            "title": "Letter",
            "blocks": [
                {"type": "paragraph", "text": "לכבוד דנה ברק,", "align": "right"},
                {"type": "paragraph", "text": "שלום רב,", "align": "center"},
                {"type": "paragraph", "text": "Dear Dana,", "align": "right"},
            ],
        }
    )
    path = tmp_path / "new.docx"
    build_document(spec, path)
    alignments = {
        "".join(t.text or "" for t in p.iter(W + "t")): (
            _bidi(p),
            p.find(f"{W}pPr/{W}jc").get(W + "val"),
        )
        for p in _paragraphs(_part(path))
    }
    # In a right-to-left paragraph Word reads left and right as start and end.
    assert alignments["לכבוד דנה ברק,"] == (True, "left")
    assert alignments["שלום רב,"] == (True, "center")
    assert alignments["Dear Dana,"] == (None, "right")


def test_english_over_a_no_proofing_hebrew_run_is_proofed(tmp_path):
    source = _english_paragraph(
        tmp_path / "hebrew.docx",
        '<w:p><w:r><w:rPr><w:noProof/><w:rtl/><w:lang w:val="he-IL" w:bidi="he-IL"/></w:rPr>'
        "<w:t>שלום</w:t></w:r></w:p>",
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"שלום": "Hello"}, out)
    ((_, rtl, _, _, rpr),) = _runs(_paragraphs(_part(out))[0])
    assert not rtl and rpr.find(W + "noProof") is None


def test_direction_changes_keep_the_shown_formatting_for_the_structure_check(tmp_path):
    cases = [
        ('<w:sz w:val="22"/>', "Name", "שם"),
        ('<w:szCs w:val="22"/><w:rtl/>', "שם", "Name"),
        ('<w:bCs w:val="1"/><w:rtl/>', "שם", "Name"),
    ]
    for index, (properties, old, new) in enumerate(cases):
        source = _english_paragraph(
            tmp_path / f"{index}.docx",
            f"<w:p><w:r><w:rPr>{properties}</w:rPr><w:t>{old}</w:t></w:r></w:p>",
        )
        out = tmp_path / f"{index}-out.docx"
        replace_text(source, {old: new}, out)
        assert _structure(_part(source)) == _structure(_part(out)), properties


def _edit_part(path, name, edit):
    with ZipFile(path) as archive:
        files = {item: archive.read(item) for item in archive.namelist()}
    files[name] = edit(files[name])
    with ZipFile(path, "w") as archive:
        for item, data in files.items():
            archive.writestr(item, data)
    return path


def _text_box_deck(path, list_style):
    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[6])
    slide.shapes.add_textbox(0, 0, 3000000, 500000).text_frame.text = "Name"
    deck.save(path)
    return _edit_part(
        path,
        "ppt/slides/slide1.xml",
        lambda data: data.replace(b"<a:lstStyle/>", list_style.encode()),
    )


def test_powerpoint_text_box_list_style_alignment_is_kept(tmp_path):
    name = "ppt/slides/slide1.xml"
    for algn, expected in (("ctr", None), ("r", "l")):
        source = _text_box_deck(
            tmp_path / f"{algn}.pptx", f'<a:lstStyle><a:lvl1pPr algn="{algn}"/></a:lstStyle>'
        )
        out = tmp_path / f"{algn}-out.pptx"
        hyper_replace_office_text(source, {"Name": "שלום"}, out, kind="pptx")
        (paragraph,) = _slide_paragraphs(out)
        assert (paragraph.find(A + "pPr").get("rtl"), paragraph.find(A + "pPr").get("algn")) == (
            "1",
            expected,
        )
        with ZipFile(source) as archive:
            styles = hyper_part_styles(archive, name)
        assert _structure(_part(source, name), styles) == _structure(_part(out, name), styles)


def test_split_runs_keep_their_own_prefix(tmp_path):
    main = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    source = _english_paragraph(
        tmp_path / "prefix.docx", f'<w:p><x:r xmlns:x="{main}"><x:t>Name</x:t></x:r></w:p>'
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"Name": "שלום David"}, out)
    assert [(text, rtl) for text, rtl, _, _, _ in _runs(_paragraphs(_part(out))[0])] == [
        ("שלום", True),
        (" David", False),
    ]


def test_split_drawing_runs_follow_an_ascii_part_encoding(tmp_path):
    source = _edit_part(
        _deck(tmp_path / "deck.pptx"),
        "ppt/slides/slide1.xml",
        lambda data: data.replace(b'encoding="UTF-8"', b'encoding="us-ascii"', 1),
    )
    out = tmp_path / "out.pptx"
    hyper_replace_office_text(source, {"Meeting with the team": "שלום David"}, out, kind="pptx")
    assert _drawing_runs(_slide_paragraphs(out)[1]) == [("שלום", HE), (" David", None)]


def _hebrew_runs(*paragraphs):
    """Right-to-left Hebrew paragraphs, each split into the given runs as Word types them."""
    run = '<w:r><w:rPr><w:rtl/><w:lang w:val="he-IL" w:bidi="he-IL"/></w:rPr><w:t xml:space="preserve">{}</w:t></w:r>'
    return "".join(
        "<w:p><w:pPr><w:bidi/></w:pPr>" + "".join(run.format(text) for text in runs) + "</w:p>"
        for runs in paragraphs
    )


def test_hyphen_after_a_hebrew_prefix_is_not_a_minus_sign(tmp_path):
    """H3: Word types "ב-15%" as "ב" and "-15%"; a changed number keeps its hyphen in place."""
    source = _english_paragraph(
        tmp_path / "typed.docx",
        _hebrew_runs(
            ("הריבית עלתה ב", "-15% השנה."),
            ("הפגישה נקבעה ל", "-24 בדצמבר."),
            ("טווח ההנחה הוא 10", "-15% בלבד."),
        ),
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"15%": "18%", "-24": "-26", "10-15%": "10-20%"}, out)
    # Every run stays right to left, as Word typed it; a left-to-right "-18%" reads as minus 18.
    assert [[(text, rtl) for text, rtl, *_ in _runs(p)] for p in _paragraphs(_part(out))] == [
        [("הריבית עלתה ב", True), ("-18% השנה.", True)],
        [("הפגישה נקבעה ל", True), ("-26 בדצמבר.", True)],
        [("טווח ההנחה הוא 10", True), ("-20% בלבד.", True)],
    ]
    # A real minus sign still stays left to right.
    signed = _english_paragraph(tmp_path / "signed.docx", _hebrew_runs(("השינוי הוא [X] השנה",)))
    replace_text(signed, {"[X]": "-5"}, out)
    assert [(text, rtl) for text, rtl, *_ in _runs(_paragraphs(_part(out))[0])] == [
        ("השינוי הוא ", True),
        ("-5", False),
        (" השנה", True),
    ]


def test_block_fill_judges_direction_on_the_whole_new_paragraph(tmp_path):
    """H9: blocks around a footnote mark are written in one pass, like an exact replace."""
    source = _english_paragraph(
        tmp_path / "footnote.docx",
        "<w:p><w:r><w:t>Revenue grew by 15% in Q3</w:t></w:r>"
        '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/>'
        '</w:r><w:r><w:t xml:space="preserve"> and held steady.</w:t></w:r></w:p>',
    )
    new = {
        "Revenue grew by 15% in Q3": "ההכנסות צמחו ב-15% ברבעון Q3",
        " and held steady.": " ונותרו יציבות.",
    }
    blocks = hyper_office_blocks(source, kind="docx")
    plan = {
        "source_sha256": blocks["source_sha256"],
        "edits": [{"id": b["id"], "text": new[b["text"]]} for b in blocks["blocks"]],
    }
    filled, replaced = tmp_path / "filled.docx", tmp_path / "replaced.docx"
    hyper_apply_office_blocks(source, plan, filled, kind="docx")
    replace_text(source, new, replaced)
    runs = [(text, rtl) for text, rtl, *_ in _runs(_paragraphs(_part(filled))[0])]
    assert runs == [(text, rtl) for text, rtl, *_ in _runs(_paragraphs(_part(replaced))[0])]
    # The space after the footnote mark is right to left with the Hebrew it leads into; left
    # to right it would sit beside "Q3" and leave no space after the mark.
    assert runs[-1] == (" ונותרו יציבות.", True)


def test_hebrew_keeps_the_sans_font_it_showed(tmp_path):
    """Right-to-left runs use the complex-script font: point it at the font Hebrew showed."""
    source = _english_paragraph(
        tmp_path / "font.docx",
        '<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr>'
        "<w:t>COMPANY NAME</w:t></w:r></w:p>"
        '<w:p><w:r><w:rPr><w:rFonts w:ascii="Segoe UI" w:hAnsi="Segoe UI" w:cs="Segoe UI"/>'
        "</w:rPr><w:t>CITY</w:t></w:r></w:p>",
    )
    out = tmp_path / "out.docx"
    replace_text(source, {"COMPANY NAME": "חברת הדוגמה", "CITY": "חיפה"}, out)
    named, same = (_runs(p)[0][4].find(W + "rFonts") for p in _paragraphs(_part(out)))
    assert (named.get(W + "cs"), named.get(W + "cstheme")) == ("Arial", None)
    # A complex-script font that already matches is left alone.
    assert same.get(W + "cs") == "Segoe UI" and same.get(W + "cstheme") is None
    name = "word/document.xml"
    with ZipFile(source) as archive:
        styles = hyper_part_styles(archive, name)
    assert _structure(_part(source), styles) == _structure(_part(out), styles)


_HEBREW_RUN = '<w:rPr>%s<w:rtl/><w:lang w:val="he-IL" w:bidi="he-IL"/></w:rPr>'


def _complex_fonts(run_properties):
    fonts = None if run_properties is None else run_properties.find(W + "rFonts")
    if fonts is None:
        return None, None
    return fonts.get(W + "cs"), fonts.get(W + "cstheme")


@pytest.mark.parametrize("font", ["", "David"])
@pytest.mark.parametrize(
    "replacements",
    [{"16 בספטמבר 20XX": "24 בדצמבר 2026"}, {"XX": "26"}],
    ids=["line-rewritten", "placeholder-only"],
)
def test_year_split_over_runs_shows_in_one_font(tmp_path, font, replacements):
    """A Hebrew date "20" + "XX", only the first run right to left: the filled digits take the
    complex-script font the rest of the number shows, not the placeholder's Latin font."""
    fonts = f'<w:rFonts w:cs="{font}"/>' if font else ""
    source = _english_paragraph(
        tmp_path / "date.docx",
        "<w:p><w:pPr><w:bidi/></w:pPr><w:r>"
        + _HEBREW_RUN % fonts
        + '<w:t xml:space="preserve">16 בספטמבר 20</w:t></w:r><w:r><w:t>XX</w:t></w:r></w:p>',
    )
    out = tmp_path / "out.docx"
    replace_text(source, replacements, out)
    runs = _runs(_paragraphs(_part(out))[0])
    assert "".join(text for text, *_ in runs).endswith("2026")
    assert all(rtl for _, rtl, *_ in runs)
    assert {_complex_fonts(run[4]) for run in runs} == {(font or None, None)}


_ARIAL = '<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr>%s</w:r>'


def _text(value):
    return f'<w:t xml:space="preserve">{value}</w:t>'


def _rtl_run(value, fonts='<w:rFonts w:cs="David"/>'):
    return "<w:r>" + _HEBREW_RUN % fonts + _text(value) + "</w:r>"


def _filled(tmp_path, runs, replacements):
    xml = "<w:p><w:pPr><w:bidi/></w:pPr>" + runs + "</w:p>"
    out = tmp_path / "out.docx"
    replace_text(_english_paragraph(tmp_path / "in.docx", xml), replacements, out)
    return _runs(_paragraphs(_part(out))[0])


@pytest.mark.parametrize(
    ("runs", "replacements", "filled"),
    [
        # A separate word, not part of the Hebrew one before it.
        (_rtl_run("שלום ") + _ARIAL % _text("NAME"), {"NAME": "דנה"}, ["דנה"]),
        # A manual line break ends the word.
        (
            _rtl_run("שלום") + "<w:r><w:br/></w:r>" + _ARIAL % _text("NAME"),
            {"NAME": "דנה"},
            ["דנה"],
        ),
        # One value over two runs, between Hebrew runs in different fonts.
        (
            _rtl_run("שם: ")
            + _ARIAL % _text("CLIENT")
            + _ARIAL % _text(" NAME")
            + _rtl_run(" מתחייב", ""),
            {"CLIENT NAME": "דנה כהן"},
            ["דנה", " כהן"],
        ),
        # Digits typed right to left in a translated line say nothing about its Hebrew font.
        (
            _ARIAL % _text("Total: ") + _rtl_run("1,250") + _ARIAL % _text(" due"),
            {"Total:": "סכום:", "due": "לתשלום"},
            ["סכום:", "לתשלום"],
        ),
    ],
    ids=["separate-word", "line-break", "split-value", "digits-between"],
)
def test_text_apart_from_the_hebrew_keeps_the_font_it_showed(tmp_path, runs, replacements, filled):
    result = _filled(tmp_path, runs, replacements)
    fonts = {
        _complex_fonts(run[4])
        for run in result
        if any(part.strip() in run[0] for part in filled)
    }
    assert fonts == {("Arial", None)}


@pytest.mark.parametrize(
    ("runs", "replacements", "number", "word"),
    [
        (_rtl_run("20") + _ARIAL % _text("XX NAME"), {"XX NAME": "26 דנה"}, "26", "דנה"),
        (
            _ARIAL % _text("NAME 20") + _rtl_run("XX שקלים"),
            {"NAME 20XX": "דנה 2026"},
            "20",
            "דנה",
        ),
        # One run holding two lines: the second is not part of the number.
        (
            _rtl_run("20") + _ARIAL % (_text("XX") + "<w:br/>" + _text("NAME")),
            {"XX": "26", "NAME": "דנה"},
            "26",
            "דנה",
        ),
    ],
    ids=["number-before", "number-after", "line-break-inside-run"],
)
def test_only_the_joined_word_of_a_run_takes_the_font(tmp_path, runs, replacements, number, word):
    result = _filled(tmp_path, runs, replacements)
    fonts = {text.strip(): _complex_fonts(rpr) for text, *_, rpr in result}
    assert fonts[number] == ("David", None)
    assert fonts[word] == ("Arial", None)


@pytest.mark.parametrize(
    "runs",
    [
        _rtl_run("שלום") + _ARIAL % _text(", NAME"),
        _rtl_run("שלום ") + _ARIAL % _text("NAME") + _rtl_run(", תודה"),
        _rtl_run("(") + _ARIAL % _text("NAME") + _rtl_run(")"),
        _rtl_run("20") + "<w:r><w:footnoteReference w:id=\"1\"/></w:r>" + _ARIAL % _text("NAME"),
    ],
    ids=["comma-before", "comma-after", "brackets", "footnote-between"],
)
def test_punctuation_and_marks_do_not_join_words(tmp_path, runs):
    result = _filled(tmp_path, runs, {"NAME": "דנה"})
    assert {_complex_fonts(rpr) for text, *_, rpr in result if "דנה" in text} == {("Arial", None)}


@pytest.mark.parametrize(
    ("first", "placeholder", "found", "value"),
    [
        # The whole line is rewritten, so its digits are new Hebrew text on both runs.
        ("סך 1,", "XXX", "סך 1,XXX", "יתרה 2,250"),
        ("טווח 20", "-XX", "טווח 20-XX", "מספרים 21-26"),
        ("עד 5", "X%", "עד 5X%", "הנחה 60%"),
    ],
    ids=["thousands", "range", "percent"],
)
def test_number_punctuation_stays_with_its_number(tmp_path, first, placeholder, found, value):
    result = _filled(tmp_path, _rtl_run(first) + _ARIAL % _text(placeholder), {found: value})
    assert {_complex_fonts(run[4]) for run in result} == {("David", None)}


@pytest.mark.parametrize(
    ("runs", "found", "value", "number", "word"),
    [
        (_rtl_run("20") + _ARIAL % _text("XX,NAME"), "XX,NAME", "26,דנה", "26", "דנה"),
        (_rtl_run("20") + _ARIAL % _text("XX(NAME)"), "XX(NAME)", "26(דנה)", "26", "דנה"),
        (
            _ARIAL % _text("NAME,20") + _rtl_run("XX שקלים"),
            "NAME,20XX",
            "דנה,2026",
            "20",
            "דנה",
        ),
    ],
    ids=["comma", "bracket", "comma-before-number"],
)
def test_punctuation_inside_a_run_ends_the_word(tmp_path, runs, found, value, number, word):
    result = _filled(tmp_path, runs, {found: value})
    fonts = [(text, _complex_fonts(rpr)) for text, *_, rpr in result]
    assert {font for text, font in fonts if number in text} == {("David", None)}
    assert {font for text, font in fonts if word in text} == {("Arial", None)}


def test_rest_of_a_number_over_several_runs_takes_its_font(tmp_path):
    runs = _rtl_run("20") + _ARIAL % _text("X") + _ARIAL % _text("X")
    result = _filled(tmp_path, runs, {"XX": "26"})
    assert "".join(text for text, *_ in result) == "2026"
    assert {_complex_fonts(run[4]) for run in result} == {("David", None)}


def test_rest_of_a_number_without_a_named_font_names_none(tmp_path):
    runs = _rtl_run("20", "") + (
        '<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/></w:rPr>'
        "<w:t>XX</w:t></w:r>"
    )
    source = _english_paragraph(tmp_path / "in.docx", "<w:p>" + runs + "</w:p>")
    with ZipFile(source) as archive:
        files = {name: archive.read(name) for name in archive.namelist()}
    styles = etree.fromstring(files["word/styles.xml"])
    for fonts in styles.iter(W + "rFonts"):
        fonts.getparent().remove(fonts)
    files["word/styles.xml"] = etree.tostring(styles)
    with ZipFile(source, "w") as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    out = tmp_path / "out.docx"
    replace_text(source, {"XX": "26"}, out)
    assert {_complex_fonts(run[4]) for run in _runs(_paragraphs(_part(out))[0])} == {(None, None)}


def test_new_code_block_with_hebrew_comment_reads_left_to_right(tmp_path):
    """H5: a code block stays left to right; its Hebrew is still marked."""
    out = tmp_path / "code.docx"
    spec = DocumentSpec.model_validate(
        {
            "title": "קוד",
            "blocks": [{"type": "code", "text": "# הערה בעברית\nprint('שלום')\n\tif x:"}],
        }
    )
    build_document(spec, out)
    (code,) = [
        p for p in _paragraphs(_part(out)) if "print" in "".join(t.text for t in p.iter(W + "t"))
    ]
    assert _bidi(code) is False
    assert ("הערה בעברית", True) in [(text, rtl) for text, rtl, *_ in _runs(code)]
    assert any(text.startswith("print('") and not rtl for text, rtl, *_ in _runs(code))


def test_hebrew_footer_page_number_reads_in_order(tmp_path):
    """H6: a right-to-left footer says "עמוד 3 מתוך 4"; "3 of 4" would show as "4 of 3"."""
    for text, expected in (
        ("עמוד", " מתוך "),
        ("Page", " of "),
        # Mostly English stays left to right, where "of" reads in order.
        ("Acme Corporation Ltd - סודי", " of "),
    ):
        out = tmp_path / f"footer-{len(text)}.docx"
        spec = DocumentSpec.model_validate(
            {
                "title": "דוח",
                "footer": {"text": text, "page_number": True},
                "blocks": [{"type": "paragraph", "text": "זהו משפט לבדיקה."}],
            }
        )
        build_document(spec, out)
        with ZipFile(out) as archive:
            footer = next(n for n in archive.namelist() if n.startswith("word/footer"))
        texts = [t.text for t in _part(out, footer).iter(W + "t")]
        assert expected in texts and texts.count(" of ") == (expected == " of ")


def test_editing_a_code_comment_later_keeps_the_block_left_to_right(tmp_path):
    source, out = tmp_path / "code.docx", tmp_path / "edited.docx"
    spec = DocumentSpec.model_validate(
        {"title": "Code", "blocks": [{"type": "code", "text": "# NOTE\nprint('x')"}]}
    )
    build_document(spec, source)
    replace_text(source, {"NOTE": "הערה ארוכה מאוד בעברית על הקוד שלהלן"}, out)
    (code,) = [
        p for p in _paragraphs(_part(out)) if "print" in "".join(t.text for t in p.iter(W + "t"))
    ]
    assert _bidi(code) is False
    assert hyper_word_review(out, [source], mode="fill")["findings"] == []


@pytest.mark.parametrize("placeholder", ["...", "2025", "________", "[    ]"])
def test_a_line_without_letters_takes_the_direction_of_the_letter(tmp_path, placeholder):
    doc = Document()
    _right_to_left(doc, "לכבוד משפחת לוי,")
    doc.add_paragraph(placeholder)
    _right_to_left(doc, "ההתקנה תתבצע ביום שלישי בבוקר.")
    source = tmp_path / "source.docx"
    doc.save(source)
    out = tmp_path / "out.docx"
    sentence = "Microsoft הודיעה היום על גרסה חדשה."
    replace_text(source, {placeholder: sentence}, out)
    assert _bidi(_text_paragraphs(out)[sentence]) is True
