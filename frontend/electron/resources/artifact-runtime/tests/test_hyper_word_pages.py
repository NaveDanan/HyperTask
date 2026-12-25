"""The page check, on made-up letters drawn straight to PDF (what a renderer would produce).

Each letter has a picture (a logo), a coloured band, green headings and a page border. A copy translated into
another language reflows, mirrors and changes its text: that is never a fault. A copy rebuilt without the design,
or with a blank page or text off the page, is.
"""

import json
from pathlib import Path

from PIL import Image
from reportlab.lib.colors import Color, black
from reportlab.lib.pagesizes import A4, letter
from reportlab.pdfgen.canvas import Canvas

from artifact_runtime.cli import main
from artifact_runtime.common import hyper_word_pages as pages
from artifact_runtime.common.hyper_word_pages import (
    hyper_word_compare_pages,
    hyper_word_pages,
    hyper_word_pdf_pages,
)
from artifact_runtime.errors import RenderError

GREEN = Color(0.1, 0.5, 0.2)
ENGLISH = [
    "Thank you for your letter of last week about the new office.",
    "We are glad to confirm the meeting on the first of the month.",
    "Please bring the signed papers and a copy of the floor plan.",
    "Our team will show you the rooms and answer your questions.",
]
# Another language: other words, shorter lines (Helvetica draws them; the shapes of the letters do not matter here).
TRANSLATED = [
    "Toda al hamichtav shelcha.",
    "Nashmach lifgosh bachodesh.",
    "Na lehavi et hamismachim.",
    "Hatzevet yaane al hasheelot.",
]


def _logo(folder: Path) -> Path:
    path = folder / "logo.png"
    if not path.exists():
        image = Image.new("RGB", (60, 60), (30, 130, 60))
        for x in range(10, 50):
            for y in range(25, 35):
                image.putpixel((x, y), (250, 200, 20))
        image.save(path)
    return path


def _letter(
    path: Path,
    *,
    lines=ENGLISH,
    pages_count: int = 1,
    design: bool = True,
    picture: bool = True,
    border: bool = True,
    mirrored: bool = False,
    size=letter,
    blank_after: tuple[int, ...] = (),
    off_page: bool = False,
) -> Path:
    width, height = size
    canvas = Canvas(str(path), pagesize=size)
    for number in range(1, pages_count + 1):
        if design:
            canvas.setFillColor(Color(0.55, 0.15, 0.45))
            canvas.rect(
                0, height - 40, width, 40, stroke=0, fill=1
            )  # a band across the top of the page
            if picture:
                canvas.drawImage(
                    str(_logo(path.parent)), width - 110 if mirrored else 50, height - 130, 60, 60
                )
            if border:
                canvas.setStrokeColor(GREEN)
                canvas.setLineWidth(1)
                canvas.rect(24, 24, width - 48, height - 88, stroke=1, fill=0)
        canvas.setFont("Helvetica-Bold", 12)
        canvas.setFillColor(GREEN if design else black)
        heading = "DEAR READER," if not mirrored else "SHALOM,"
        if mirrored:
            canvas.drawRightString(width - 60, height - 170, heading)
        else:
            canvas.drawString(60, height - 170, heading)
        canvas.setFont("Helvetica", 11)
        canvas.setFillColor(black)
        for index, line in enumerate(lines * 3):
            y = height - 200 - index * 16
            if mirrored:
                canvas.drawRightString(width - 60, y, line)
            else:
                canvas.drawString(60, y, line)
        if off_page and number == 1:
            canvas.drawString(60, -40, "This closing line sits below the bottom of the page.")
        canvas.showPage()
        if number in blank_after:
            canvas.showPage()
    canvas.save()
    return path


def _compare(source: Path, result: Path):
    (source_pages, source_total), (result_pages, result_total) = (
        hyper_word_pdf_pages(source),
        hyper_word_pdf_pages(result),
    )
    return hyper_word_compare_pages(
        source_pages, result_pages, source_total=source_total, result_total=result_total
    )


def _codes(findings):
    return [(finding["level"], finding["code"]) for finding in findings]


def test_the_page_measures_what_the_letter_shows(tmp_path):
    (page,), total = hyper_word_pdf_pages(_letter(tmp_path / "source.pdf"))
    assert total == 1
    assert page.pictures > 0.005 and page.colour > 0.002 and page.fills > 0.01
    assert page.border and page.text > 200 and page.text_off == 0 and not page.blank
    assert page.edges == {"top", "side"}  # the band runs to the top and both sides


def test_a_translation_mirrored_and_reflowed_is_not_a_fault(tmp_path):
    source = _letter(tmp_path / "source.pdf", pages_count=2)
    # Shorter lines, laid out right to left, on one page fewer.
    result = _letter(tmp_path / "result.pdf", lines=TRANSLATED, mirrored=True)
    assert _compare(source, result) == []


def test_longer_text_on_one_more_page_is_not_a_fault(tmp_path):
    source = _letter(tmp_path / "source.pdf")
    longer = [line + " And a few more words." for line in ENGLISH]
    assert _compare(source, _letter(tmp_path / "result.pdf", lines=longer, pages_count=2)) == []


def test_the_same_letter_is_not_a_fault(tmp_path):
    assert _compare(_letter(tmp_path / "source.pdf"), _letter(tmp_path / "result.pdf")) == []


def test_a_rebuild_without_the_design_is_a_fault(tmp_path):
    source = _letter(tmp_path / "source.pdf")
    result = _letter(tmp_path / "result.pdf", lines=TRANSLATED, design=False, size=A4)
    assert _codes(_compare(source, result)) == [
        ("fault", "page_pictures_lost"),
        ("fault", "page_colour_lost"),
        ("fault", "page_fills_lost"),
        ("fault", "page_border_lost"),
        ("unsure", "page_size_changed"),
    ]


def test_a_lost_picture_is_reported_once(tmp_path):
    source = _letter(tmp_path / "source.pdf")
    assert _codes(_compare(source, _letter(tmp_path / "result.pdf", picture=False))) == [
        ("fault", "page_pictures_lost")
    ]


def test_a_lost_border_alone_is_a_fault(tmp_path):
    source = _letter(tmp_path / "source.pdf")
    assert _codes(_compare(source, _letter(tmp_path / "result.pdf", border=False))) == [
        ("fault", "page_border_lost")
    ]


def test_a_blank_page_is_a_fault(tmp_path):
    source = _letter(tmp_path / "source.pdf", pages_count=2)
    findings = _compare(source, _letter(tmp_path / "result.pdf", pages_count=2, blank_after=(1,)))
    assert _codes(findings) == [("fault", "page_blank")]
    assert findings[0]["page"] == 2


def test_text_off_the_page_is_a_fault(tmp_path):
    source = _letter(tmp_path / "source.pdf")
    findings = _compare(source, _letter(tmp_path / "result.pdf", off_page=True))
    assert _codes(findings) == [("fault", "page_text_off")]
    assert findings[0]["page"] == 1


def test_many_more_pages_are_unsure_not_a_fault(tmp_path):
    source = _letter(tmp_path / "source.pdf")
    findings = _compare(source, _letter(tmp_path / "result.pdf", pages_count=4))
    assert _codes(findings) == [("unsure", "page_more_pages")]
    assert findings[0]["value"] == "4/1"


def _renders(tmp_path, monkeypatch, backends, works):
    """The renderers this machine has; `works` names the ones that render (with made-up PDFs)."""
    made = {
        "source": _letter(tmp_path / "source.pdf"),
        "result": _letter(tmp_path / "result.pdf", design=False),
    }
    calls = []

    def convert(document, folder, kind, backend, *, timeout=None):
        calls.append((backend, folder.name, timeout))
        if backend not in works:
            raise RenderError(f"{backend} could not export the file")
        return made[folder.name]

    monkeypatch.setattr(pages, "available_backends", lambda kind: list(backends))
    monkeypatch.setattr(pages, "convert_with_backend", convert)
    docx = tmp_path / "result.docx"
    docx.write_bytes(b"made-up")
    original = tmp_path / "source.docx"
    original.write_bytes(b"made-up")
    return docx, original, calls


def test_word_renders_both_files(tmp_path, monkeypatch):
    docx, original, calls = _renders(
        tmp_path, monkeypatch, ["microsoft-office", "libreoffice"], {"microsoft-office"}
    )
    report = hyper_word_pages(docx, original)
    assert report["checked"] and report["renderer"] == "microsoft-office"
    assert [call[:2] for call in calls] == [
        ("microsoft-office", "source"),
        ("microsoft-office", "result"),
    ]
    assert report["counts"]["fault"] == 4 and report["pages"] == {"source": 1, "result": 1}


def test_when_word_fails_both_files_are_rendered_by_libreoffice(tmp_path, monkeypatch):
    docx, original, calls = _renders(
        tmp_path, monkeypatch, ["microsoft-office", "libreoffice"], {"libreoffice"}
    )
    report = hyper_word_pages(docx, original)
    assert report["checked"] and report["renderer"] == "libreoffice"
    # Never one file by Word and the other by LibreOffice.
    assert [call[:2] for call in calls] == [
        ("microsoft-office", "source"),
        ("libreoffice", "source"),
        ("libreoffice", "result"),
    ]


def test_with_no_renderer_the_pages_are_not_looked_at(tmp_path, monkeypatch):
    docx, original, calls = _renders(tmp_path, monkeypatch, [], set())
    report = hyper_word_pages(docx, original)
    assert report == {
        "ok": True,
        "version": 1,
        "checked": False,
        "reason": "no_renderer",
        "message": report["message"],
    }
    assert calls == []


def test_a_failed_render_says_the_pages_were_not_looked_at(tmp_path, monkeypatch):
    docx, original, _ = _renders(tmp_path, monkeypatch, ["microsoft-office", "libreoffice"], set())
    report = hyper_word_pages(docx, original)
    assert not report["checked"] and report["reason"] == "render_failed"
    assert [attempt["backend"] for attempt in report["attempts"]] == [
        "microsoft-office",
        "libreoffice",
    ]


def test_the_check_keeps_to_its_time(tmp_path, monkeypatch):
    docx, original, calls = _renders(
        tmp_path, monkeypatch, ["microsoft-office"], {"microsoft-office"}
    )
    report = hyper_word_pages(docx, original, timeout=60)
    assert report["checked"] and all(0 < call[2] <= 60 for call in calls)
    calls.clear()
    report = hyper_word_pages(docx, original, timeout=1)
    assert not report["checked"] and report["reason"] == "timeout" and calls == []


def test_the_command_answers_in_json(tmp_path, monkeypatch, capsys):
    docx, original, _ = _renders(tmp_path, monkeypatch, [], set())
    code = main(
        [
            "docx",
            "pages",
            "--input",
            str(docx),
            "--source",
            str(original),
            "--timeout",
            "30",
            "--json",
        ]
    )
    assert code == 0
    assert json.loads(capsys.readouterr().out)["reason"] == "no_renderer"


def _plain(path: Path, pages_text: list[list[str]], *, table_height: float | None = None) -> Path:
    """A letter without design: each page its lines; `table_height` draws a table frame that tall on page 1."""
    width, height = letter
    canvas = Canvas(str(path), pagesize=letter)
    for number, lines in enumerate(pages_text, 1):
        if table_height and number == 1:
            canvas.setLineWidth(1)
            canvas.rect(60, height - 60 - table_height, width - 120, table_height, stroke=1, fill=0)
            for row in range(1, 6):
                canvas.line(
                    60,
                    height - 60 - row * table_height / 6,
                    width - 60,
                    height - 60 - row * table_height / 6,
                )
        canvas.setFont("Helvetica", 11)
        for index, line in enumerate(lines):
            canvas.drawString(80, height - 100 - index * 16, line)
        canvas.showPage()
    canvas.save()
    return path


def test_a_short_closing_carried_onto_its_own_page_is_not_blank(tmp_path):
    source = _plain(tmp_path / "source.pdf", [ENGLISH * 3])
    result = _plain(tmp_path / "result.pdf", [ENGLISH * 3, ["Best,"]])
    assert _compare(source, result) == []


def test_a_table_that_grew_shorter_is_not_a_lost_page_border(tmp_path):
    source = _plain(tmp_path / "source.pdf", [ENGLISH], table_height=640)
    result = _plain(tmp_path / "result.pdf", [ENGLISH], table_height=560)
    assert hyper_word_pdf_pages(source)[0][0].border
    assert [finding["level"] for finding in _compare(source, result)] == ["unsure"]


def test_fewer_pages_with_the_same_design_are_not_a_fault(tmp_path):
    source = _letter(tmp_path / "source.pdf", pages_count=11)
    result = _letter(tmp_path / "result.pdf", lines=TRANSLATED)
    assert {finding["level"] for finding in _compare(source, result)} <= {"unsure"}


def test_a_loss_on_pages_past_those_measured_is_only_unsure(tmp_path):
    (source,), _ = hyper_word_pdf_pages(_letter(tmp_path / "source.pdf"))
    (result,), _ = hyper_word_pdf_pages(_letter(tmp_path / "result.pdf", design=False))
    findings = hyper_word_compare_pages([source], [result], source_total=1, result_total=41)
    assert {finding["level"] for finding in findings} == {"unsure"}
    assert {finding["code"] for finding in findings} >= {"page_pictures_lost", "page_colour_lost"}


def test_measuring_keeps_to_the_time_too(tmp_path, monkeypatch):
    docx, original, _ = _renders(tmp_path, monkeypatch, ["microsoft-office"], {"microsoft-office"})
    clock = iter(range(0, 1000, 40))  # each look at the clock is 40 seconds later

    class Time:
        @staticmethod
        def monotonic():
            return next(clock)

    monkeypatch.setattr(pages, "time", Time)
    report = hyper_word_pages(docx, original, timeout=90)
    assert not report["checked"] and report["reason"] == "timeout"


def test_a_long_link_shortened_to_one_word_is_not_lost_colour(tmp_path):
    width, height = letter
    for name, link in (
        ("source", "https://www.example.org/garden-design/offices/new-building/plans"),
        ("result", "Link"),
    ):
        canvas = Canvas(str(tmp_path / f"{name}.pdf"), pagesize=letter)
        canvas.setFont("Helvetica", 11)
        for index, line in enumerate(ENGLISH * 3):
            canvas.drawString(60, height - 100 - index * 16, line)
        canvas.setFillColor(Color(0.1, 0.2, 0.9))
        # Four long links, or one short word: under 2% of the colour is left, but some is.
        for index in range(4 if name == "source" else 1):
            canvas.drawString(60, height - 400 - index * 16, link)
        canvas.save()
    assert {
        finding["level"] for finding in _compare(tmp_path / "source.pdf", tmp_path / "result.pdf")
    } <= {"unsure"}


def test_a_design_only_on_a_page_the_shorter_text_no_longer_reaches_is_only_unsure(tmp_path):
    width, height = letter
    canvas = Canvas(str(tmp_path / "source.pdf"), pagesize=letter)
    canvas.setFont("Helvetica", 11)
    for index, line in enumerate(ENGLISH * 3):
        canvas.drawString(60, height - 100 - index * 16, line)
    canvas.showPage()
    canvas.setFillColor(Color(0.55, 0.15, 0.45))
    canvas.rect(0, height - 40, width, 40, stroke=0, fill=1)
    canvas.setStrokeColor(GREEN)
    canvas.rect(24, 24, width - 48, height - 88, stroke=1, fill=0)
    canvas.setFillColor(black)
    canvas.drawString(60, height - 100, "Kind regards,")
    canvas.save()
    result = _plain(tmp_path / "result.pdf", [[*ENGLISH * 3, "Kind regards,"]])
    findings = _compare(tmp_path / "source.pdf", result)
    assert findings and {finding["level"] for finding in findings} == {"unsure"}


def test_with_a_blank_page_in_the_original_a_new_one_is_counted_not_named(tmp_path):
    source = _letter(tmp_path / "source.pdf", pages_count=3, blank_after=(1,))
    result = _letter(tmp_path / "result.pdf", pages_count=3, blank_after=(1, 2))
    findings = _compare(source, result)
    assert _codes(findings) == [("unsure", "page_blank_more")]
    assert findings[0]["value"] == "2/1"


def test_a_blank_page_when_pages_were_left_unmeasured_is_only_unsure(tmp_path):
    source, _ = hyper_word_pdf_pages(_letter(tmp_path / "source.pdf", pages_count=2))
    result, _ = hyper_word_pdf_pages(
        _letter(tmp_path / "result.pdf", pages_count=2, blank_after=(1,))
    )
    findings = hyper_word_compare_pages(source, result, source_total=41, result_total=3)
    assert ("unsure", "page_blank_more") in _codes(findings)
    assert "fault" not in {finding["level"] for finding in findings}


def test_text_still_off_the_page_of_its_draft_is_said_so(tmp_path):
    source = _letter(tmp_path / "source.pdf", off_page=True)
    findings = _compare(source, _letter(tmp_path / "result.pdf", off_page=True))
    assert _codes(findings) == [("unsure", "page_text_off_still")]
