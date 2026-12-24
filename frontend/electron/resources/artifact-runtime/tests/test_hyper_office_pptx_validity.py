"""PowerPoint files written with Hebrew still open in PowerPoint, and the checks refuse ones that
would not.

PowerPoint refuses a deck (0x80070570, "corrupted and unreadable") when a text run (a:r) holds
more than one a:t, or when a slide holds a control character. Right-to-left direction and
alignment are inherited like any other paragraph property. These made-up decks replay the
release findings without a model or an Office render.
"""

import json
import sys
import types
from pathlib import Path
from zipfile import ZipFile

import pytest
from lxml import etree
from pptx import Presentation
from pptx.util import Inches

from artifact_runtime.common import office_bridge
from artifact_runtime.common.hyper_office import (
    hyper_replace_office_text,
    hyper_write_office_package,
)
from artifact_runtime.common.hyper_office_blocks import (
    hyper_apply_office_blocks,
    hyper_office_blocks,
)
from artifact_runtime.common.hyper_office_layout import hyper_check_office_layout
from artifact_runtime.common.hyper_office_validation import (
    hyper_drawing_markup_errors,
    hyper_validate_office_rewrite,
)
from artifact_runtime.errors import ArtifactError
from artifact_runtime.presentations.build import build_deck
from artifact_runtime.presentations.edit import add_slides
from artifact_runtime.specs import PresentationSpec, SlideSpec

A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
SLIDE = "ppt/slides/slide1.xml"


def _xml(path, name=SLIDE):
    with ZipFile(path) as archive:
        return etree.fromstring(archive.read(name))


def _assert_opens(path):
    """Every text run in every slide part is one optional a:rPr and one a:t."""
    with ZipFile(path) as archive:
        for name in archive.namelist():
            assert hyper_drawing_markup_errors(name, archive.read(name)) == [], name


def _texts(path, name=SLIDE):
    return ["".join(t.text or "" for t in p.iter(A + "t")) for p in _xml(path, name).iter(A + "p")]


def _text_box(path, text, *, lang="en-US", notes=None):
    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[6])
    box = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(8), Inches(1))
    box.text_frame.text = text
    box.text_frame.paragraphs[0].runs[0]._r.get_or_add_rPr().set("lang", lang)
    if notes:
        slide.notes_slide.notes_text_frame.text = notes
    deck.save(path)
    return path


def _edit_part(path, name, edit):
    with ZipFile(path) as archive:
        files = {item: archive.read(item) for item in archive.namelist()}
    files[name] = edit(files[name])
    with ZipFile(path, "w") as archive:
        for item, data in files.items():
            archive.writestr(item, data)
    return path


# H1 -------------------------------------------------------------------------------------------


def test_exact_replace_writes_one_text_per_run_in_slides_and_notes(tmp_path):
    source = _text_box(
        tmp_path / "deck.pptx",
        "Launch \U0001f680 day with the team",
        notes="Remember to thank Sam Carter",
    )
    out = tmp_path / "out.pptx"
    hyper_replace_office_text(
        source,
        {"with the team": "with the team (הצוות)", "Sam Carter": "Dana Levi (דנה לוי)"},
        out,
        kind="pptx",
    )
    _assert_opens(out)
    assert _texts(out) == ["Launch \U0001f680 day with the team (הצוות)"]
    notes = [t for t in _texts(out, "ppt/notesSlides/notesSlide1.xml") if t]
    assert notes == ["Remember to thank Dana Levi (דנה לוי)"]
    runs = [(r.find(A + "rPr").get("lang"), r.find(A + "t").text) for r in _xml(out).iter(A + "r")]
    assert runs == [
        ("en-US", "Launch \U0001f680 day with the team ("),
        ("he-IL", "הצוות"),
        ("en-US", ")"),
    ]


@pytest.mark.parametrize(
    ("text", "lang", "old", "new"),
    [
        (
            "Launch \U0001f680 day with the team",
            "en-US",
            "Launch \U0001f680 day with the team",
            "Launch \U0001f680 day with the crew (צוות)",
        ),
        ("עם הצוות", "he-IL", "עם הצוות", "עם כל צוות ה-DevOps"),
    ],
)
def test_whole_line_replace_writes_one_text_per_run(tmp_path, text, lang, old, new):
    source = _text_box(tmp_path / "deck.pptx", text, lang=lang)
    out = tmp_path / "out.pptx"
    hyper_replace_office_text(source, {old: new}, out, kind="pptx")
    _assert_opens(out)
    assert _texts(out) == [new]


def test_block_fill_writes_one_text_per_run(tmp_path):
    source = _text_box(tmp_path / "deck.pptx", "ההכנסות עלו ב-15% ברבעון Q3", lang="he-IL")
    blocks = hyper_office_blocks(source, kind="pptx")
    (block,) = [b for b in blocks["blocks"] if "ההכנסות" in b["text"]]
    plan = {
        "source_sha256": blocks["source_sha256"],
        "edits": [{"id": block["id"], "text": "ההכנסות ירדו ב-3% ברבעון Q4"}],
    }
    out = tmp_path / "out.pptx"
    hyper_apply_office_blocks(source, plan, out, kind="pptx")
    _assert_opens(out)
    assert _texts(out) == ["ההכנסות ירדו ב-3% ברבעון Q4"]


def test_new_deck_with_mixed_scripts_writes_one_text_per_run(tmp_path):
    spec = PresentationSpec.model_validate(
        {
            "title": "Deck",
            "slides": [
                {
                    "layout": "bullets",
                    "title": "Greetings",
                    "bullets": [{"text": "مرحبا Hello שלום"}],
                }
            ],
        }
    )
    out = build_deck(spec, tmp_path / "new.pptx")["output"]
    _assert_opens(out)
    assert "مرحبا Hello שלום" in _texts(out)


# Output folders -------------------------------------------------------------------------------


def test_create_and_add_write_into_a_folder_that_does_not_exist_yet(tmp_path):
    spec = PresentationSpec.model_validate(
        {
            "title": "Deck",
            "slides": [{"layout": "bullets", "title": "שלום", "bullets": [{"text": "Hello"}]}],
        }
    )
    created = Path(build_deck(spec, tmp_path / "new" / "deck.pptx")["output"])
    assert created.exists()
    added = tmp_path / "other" / "nested" / "added.pptx"
    slides = [
        SlideSpec.model_validate(
            {"layout": "bullets", "title": "Next", "bullets": [{"text": "שלום"}]}
        )
    ]
    assert add_slides(created, slides, added)["slides"] == 2
    assert added.exists()
    assert not list((tmp_path / "other" / "nested").glob("*.building*"))


# H2 -------------------------------------------------------------------------------------------


def _two_texts_in_one_run(path):
    """The broken copy the merged writer produced: two a:t in one a:r."""
    return _edit_part(
        path,
        SLIDE,
        lambda data: data.replace(
            b"<a:t>Launch day with the team</a:t>",
            "<a:t>Launch day with the </a:t><a:t>crew (צוות)</a:t>".encode(),
        ),
    )


def _plan(tmp_path, source, old, new):
    blocks = hyper_office_blocks(source, kind="pptx")
    (block,) = [b for b in blocks["blocks"] if old in b["text"]]
    plan = {
        "source_sha256": blocks["source_sha256"],
        "edits": [{"id": block["id"], "text": block["text"].replace(old, new)}],
    }
    path = tmp_path / "plan.json"
    path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
    return path


def test_layout_check_refuses_a_run_with_two_texts_before_any_render(tmp_path, monkeypatch):
    source = _text_box(tmp_path / "deck.pptx", "Launch day with the team")
    candidate = tmp_path / "candidate.pptx"
    candidate.write_bytes(source.read_bytes())
    _two_texts_in_one_run(candidate)
    plan = _plan(tmp_path, source, "with the team", "with the crew (צוות)")

    def render(*_args, **_kwargs):
        raise AssertionError("A renderer that tolerates the markup must not decide the check.")

    monkeypatch.setattr("artifact_runtime.common.hyper_office_layout.convert_to_pdf", render)
    result = hyper_check_office_layout(source, candidate, plan, tmp_path / "check", kind="pptx")
    assert not result["ok"]
    assert [issue["type"] for issue in result["issues"]] == ["structure"]
    assert "Invalid slide markup" in result["issues"][0]["error"]


def test_layout_check_refuses_a_copy_only_another_program_could_render(tmp_path, monkeypatch):
    source = _text_box(tmp_path / "deck.pptx", "Launch day with the team")
    candidate = tmp_path / "candidate.pptx"
    plan = _plan(tmp_path, source, "with the team", "with the crew")
    hyper_apply_office_blocks(
        source, json.loads(plan.read_text(encoding="utf-8")), candidate, kind="pptx"
    )

    def render(path, outdir, **_kwargs):
        outdir.mkdir(parents=True, exist_ok=True)
        target = outdir / (Path(path).stem + ".pdf")
        target.write_bytes(b"%PDF-1.4\n")
        return target, "microsoft-office" if Path(path) == source else "libreoffice"

    monkeypatch.setattr("artifact_runtime.common.hyper_office_layout.convert_to_pdf", render)
    monkeypatch.setattr("artifact_runtime.common.hyper_office_layout._pdf_data", lambda _: [])
    result = hyper_check_office_layout(source, candidate, plan, tmp_path / "check", kind="pptx")
    assert not result["ok"]
    assert [issue["type"] for issue in result["issues"]] == ["render"]


def test_layout_check_renders_again_when_one_side_fell_back_once(tmp_path, monkeypatch):
    """Office can fail once (PowerPoint busy in another session): that side is rendered again
    before the copy is refused, whichever side it was."""
    source = _text_box(tmp_path / "deck.pptx", "Launch day with the team")
    candidate = tmp_path / "candidate.pptx"
    plan = _plan(tmp_path, source, "with the team", "with the crew")
    hyper_apply_office_blocks(
        source, json.loads(plan.read_text(encoding="utf-8")), candidate, kind="pptx"
    )
    monkeypatch.setattr("artifact_runtime.common.hyper_office_layout._pdf_data", lambda _: [])
    for fails in (source, candidate):
        failed = []

        def render(path, outdir, fails=fails, failed=failed, **_kwargs):
            outdir.mkdir(parents=True, exist_ok=True)
            target = outdir / (Path(path).stem + ".pdf")
            target.write_bytes(b"%PDF-1.4\n")
            if Path(path) == fails and not failed:
                failed.append(path)
                return target, "libreoffice"
            return target, "microsoft-office"

        monkeypatch.setattr("artifact_runtime.common.hyper_office_layout.convert_to_pdf", render)
        result = hyper_check_office_layout(
            source, candidate, plan, tmp_path / ("check-" + fails.stem), kind="pptx"
        )
        assert failed and "render" not in [issue["type"] for issue in result["issues"]], fails


def test_rewrite_validation_refuses_a_run_with_two_texts(tmp_path):
    source = _text_box(tmp_path / "deck.pptx", "Launch day with the team")
    candidate = tmp_path / "candidate.pptx"
    candidate.write_bytes(source.read_bytes())
    _two_texts_in_one_run(candidate)
    result = hyper_validate_office_rewrite(
        source,
        candidate,
        allowed_parts=[SLIDE],
        required_text=[],
        minimum_changed_paragraphs=0,
        minimum_changed_letters=0,
    )
    assert not result["ok"]
    assert any("a:rPr and one a:t" in violation for violation in result["violations"])


def test_package_writer_never_publishes_slide_markup_powerpoint_refuses(tmp_path):
    source = _text_box(tmp_path / "deck.pptx", "Launch day with the team")
    with ZipFile(source) as archive:
        data = archive.read(SLIDE)
    target = tmp_path / "out.pptx"
    for broken in (
        data.replace(b"<a:t>Launch day with the team</a:t>", b"<a:t>Launch</a:t><a:t> day</a:t>"),
        data.replace(b"Launch day", b"Launch &#1; day"),
    ):
        with pytest.raises(ArtifactError) as error:
            hyper_write_office_package(source, target, {SLIDE: broken})
        assert error.value.code == "invalid_office_xml"
        assert not target.exists()


def test_powerpoint_bridge_turns_alerts_off_and_leaves_a_shared_powerpoint_running(
    tmp_path, monkeypatch
):
    """ppAlertsNone is 1: a damaged deck then fails to open instead of leaving a repair prompt
    that blocks later renders. PowerPoint is one shared instance, so it only quits when idle."""
    calls = []

    class Presentation:
        def SaveAs(self, *_args):
            calls.append("save")

        def Close(self):
            calls.append("close")

    class Presentations:
        Count = 1  # Another program still has a presentation open.

        def Open(self, *_args, **_kwargs):
            calls.append("open")
            return Presentation()

    collection = Presentations()

    class App:
        DisplayAlerts = 2  # ppAlertsAll, PowerPoint's own setting

        @property
        def Presentations(self):
            return collection

        def __setattr__(self, name, value):
            calls.append((name, value))

        def Quit(self):
            calls.append("quit")

    client = types.ModuleType("win32com.client")
    client.DispatchEx = lambda _name: App()
    package = types.ModuleType("win32com")
    package.client = client
    monkeypatch.setitem(sys.modules, "win32com", package)
    monkeypatch.setitem(sys.modules, "win32com.client", client)
    office_bridge._powerpoint(tmp_path / "deck.pptx", tmp_path / "deck.pdf")
    assert ("DisplayAlerts", 1) in calls
    assert "quit" not in calls
    # Left running for others, PowerPoint gets its own alert level back.
    assert calls[-1] == ("DisplayAlerts", 2)
    collection.Count = 0
    calls.clear()
    office_bridge._powerpoint(tmp_path / "deck.pptx", tmp_path / "deck.pdf")
    assert calls[-1] == "quit"


# H7 and H8 ------------------------------------------------------------------------------------


def _right_to_left_master(path):
    """Title and body styles are right-to-left and right-aligned, as in a Hebrew template."""
    deck = Presentation()
    master = deck.slide_master._element
    for style in ("titleStyle", "bodyStyle"):
        node = master.find(
            "{http://schemas.openxmlformats.org/presentationml/2006/main}txStyles/"
            "{http://schemas.openxmlformats.org/presentationml/2006/main}" + style
        )
        for level in node:
            if level.tag.startswith(A + "lvl"):
                level.set("algn", "r")
                level.set("rtl", "1")
    slide = deck.slides.add_slide(deck.slide_layouts[1])
    slide.shapes.title.text = "סיכום הרבעון"
    slide.placeholders[1].text = "ההכנסות עלו השנה."
    for shape in (slide.shapes.title, slide.placeholders[1]):
        shape.text_frame.paragraphs[0].runs[0]._r.get_or_add_rPr().set("lang", "he-IL")
    deck.save(path)
    return path


def test_text_box_with_a_right_to_left_list_style_keeps_its_alignment(tmp_path):
    source = _text_box(tmp_path / "box.pptx", "ההכנסות עלו השנה.", lang="he-IL")
    _edit_part(
        source,
        SLIDE,
        lambda data: data.replace(
            b"<a:lstStyle/>", b'<a:lstStyle><a:lvl1pPr algn="r" rtl="1"/></a:lstStyle>'
        ),
    )
    out = tmp_path / "out.pptx"
    hyper_replace_office_text(source, {"ההכנסות עלו השנה.": "ההוצאות ירדו השנה."}, out, kind="pptx")
    (paragraph,) = [p for p in _xml(out).iter(A + "p") if p.find(A + "r") is not None]
    properties = paragraph.find(A + "pPr")
    assert properties is None or (properties.get("rtl"), properties.get("algn")) == (None, None)


def test_inherited_right_to_left_title_keeps_its_alignment_and_the_check_sees_a_flip(
    tmp_path, monkeypatch
):
    source = _right_to_left_master(tmp_path / "master.pptx")
    plan = _plan(tmp_path, source, "סיכום הרבעון", "סיכום השנה")
    out = tmp_path / "out.pptx"
    hyper_apply_office_blocks(
        source, json.loads(plan.read_text(encoding="utf-8")), out, kind="pptx"
    )
    title = next(p for p in _xml(out).iter(A + "p") if "סיכום" in "".join(p.itertext()))
    properties = title.find(A + "pPr")
    assert properties is None or (properties.get("rtl"), properties.get("algn")) == (None, None)

    def no_render(*_args, **_kwargs):
        raise AssertionError("The flip must be refused before any render.")

    monkeypatch.setattr("artifact_runtime.common.hyper_office_layout.convert_to_pdf", no_render)
    # The merged writer's output: rtl="1" algn="l" shows the Hebrew title on the left.
    flipped = tmp_path / "flipped.pptx"
    flipped.write_bytes(out.read_bytes())
    _edit_part(
        flipped,
        SLIDE,
        lambda data: data.replace(
            '<a:p><a:r><a:rPr lang="he-IL"/><a:t>סיכום השנה'.encode(),
            '<a:p><a:pPr rtl="1" algn="l"/><a:r><a:rPr lang="he-IL"/><a:t>סיכום השנה'.encode(),
            1,
        ),
    )
    assert b'algn="l"' in ZipFile(flipped).read(SLIDE)
    result = hyper_check_office_layout(source, flipped, plan, tmp_path / "check", kind="pptx")
    assert not result["ok"]
    assert [issue["type"] for issue in result["issues"]] == ["structure"]


def test_english_written_over_english_in_a_right_to_left_deck_keeps_its_place(tmp_path):
    """Only Hebrew reads the inherited direction: an English paragraph in a deck whose master
    is right-to-left (as in Hebrew-edition PowerPoint) is not flipped to the left."""
    deck = Presentation()
    master = deck.slide_master._element
    styles = master.find("{http://schemas.openxmlformats.org/presentationml/2006/main}txStyles")
    for style in styles:
        for level in style:
            if level.tag.startswith(A + "lvl"):
                level.set("algn", "r")
                level.set("rtl", "1")
    slide = deck.slides.add_slide(deck.slide_layouts[1])
    slide.shapes.title.text = "Q3 Results"
    slide.placeholders[1].text = "Revenue grew in Q3"
    source = tmp_path / "deck.pptx"
    deck.save(source)
    out = tmp_path / "out.pptx"
    hyper_replace_office_text(
        source,
        {"Q3 Results": "Final Results", "Revenue grew in Q3": "Revenue fell sharply"},
        out,
        kind="pptx",
    )
    assert _texts(out)[:2] == ["Final Results", "Revenue fell sharply"]
    assert [p.find(A + "pPr") for p in _xml(out).iter(A + "p")][:2] == [None, None]
