import json
from zipfile import ZipFile

from docx import Document
from docx.oxml.ns import qn
from docx.shared import Pt
from lxml import etree
from openpyxl import load_workbook
from pptx import Presentation

from artifact_runtime import cli
from artifact_runtime.presentations.build import build_deck
from artifact_runtime.specs import PresentationSpec, WorkbookSpec
from artifact_runtime.spreadsheets.build import build_workbook
from artifact_runtime.theme import (
    extract_docx_theme,
    extract_pptx_theme,
    extract_theme,
    extract_xlsx_theme,
)


def _change_xml(source, output, part, change):
    with ZipFile(source) as original, ZipFile(output, "w") as result:
        for entry in original.infolist():
            data = original.read(entry)
            if entry.filename == part:
                root = etree.fromstring(data)
                change(root)
                data = etree.tostring(root)
            result.writestr(entry, data)


def test_pdf_inherits_explicit_word_normal_style_without_changing_native_word_theme(tmp_path):
    doc = Document()
    doc.add_paragraph("Original")
    source = tmp_path / "source.docx"
    doc.save(source)
    native = extract_docx_theme(source)
    normal = doc.styles["Normal"]
    normal.font.name = "Arial"
    normal.font.size = Pt(13.5)
    doc.save(source)

    spec = tmp_path / "spec.json"
    spec.write_text(
        json.dumps(
            {
                "title": "New report",
                "cover": False,
                "blocks": [{"type": "paragraph", "text": "Fresh text"}],
            }
        ),
        encoding="utf-8",
    )
    args = cli.build_parser().parse_args(
        [
            "pdf",
            "create",
            "--spec",
            str(spec),
            "--template",
            str(source),
            "--out",
            str(tmp_path / "new.pdf"),
        ]
    )
    theme = cli.run(args)["theme"]
    assert theme["font"] == "Arial"
    assert theme["body_size_pt"] == 13.5
    assert extract_docx_theme(source) == native

    normal.element.rPr.rFonts.set(qn("w:asciiTheme"), "minorHAnsi")
    normal.font.size = Pt(48)
    doc.save(source)
    inherited = extract_theme(source)
    assert inherited["font"] == native["font"]
    assert inherited["body_size_pt"] == native["body_size_pt"]


def test_saved_deck_reuses_rendered_theme_and_canvas_with_explicit_overrides(tmp_path):
    source = tmp_path / "source.pptx"
    theme = {
        "font": "Arial",
        "heading_font": "Georgia",
        "accent": "#7C2056",
        "title_size_pt": 28,
        "body_size_pt": 18,
        "slide_width_in": 12,
        "slide_height_in": 7,
    }
    slides = [{"layout": "title", "title": "Original", "subtitle": "First month"}]
    build_deck(PresentationSpec(title="Original", theme=theme, slides=slides), source)
    extracted = extract_pptx_theme(source)
    assert {key: extracted[key] for key in theme} == theme

    out = tmp_path / "new.pptx"
    spec = PresentationSpec(
        title="New",
        theme={"accent": "#123456"},
        slides=[{"layout": "title", "title": "New", "subtitle": "Second month"}],
    )
    report = build_deck(spec, out, template=source)
    assert report["theme"]["accent"] == "#123456"
    assert report["theme"]["font"] == "Arial"
    assert report["theme"]["title_size_pt"] == 28
    assert extract_pptx_theme(out)["accent"] == "#123456"
    deck = Presentation(out)
    assert len(deck.slides) == 1
    assert deck.slide_width.inches == 12 and deck.slide_height.inches == 7
    fonts = {
        paragraph.text: paragraph.font.name
        for shape in deck.slides[0].shapes
        if shape.has_text_frame
        for paragraph in shape.text_frame.paragraphs
    }
    assert fonts == {"New": "Georgia", "Second month": "Arial"}

    def corrupt_extension(root):
        root.find(".//{urn:artifact-runtime:presentation}theme").text = '{"accent":"not-a-color"}'

    damaged = tmp_path / "invalid-metadata.pptx"
    _change_xml(source, damaged, "ppt/presentation.xml", corrupt_extension)
    assert extract_pptx_theme(damaged)["accent"] == "#4F81BD"


def test_workbook_theme_font_beats_cached_name_only_for_scheme_bound_styles(tmp_path):
    source = tmp_path / "source.xlsx"
    sheets = [{"name": "Inventory", "columns": [{"header": "Stock"}], "rows": [[10]]}]
    spec = WorkbookSpec(title="Old", sheets=sheets, theme={"font": "Arial", "accent": "#7C2056"})
    build_workbook(spec, source)
    assert extract_xlsx_theme(source)["font"] == "Arial"

    out = tmp_path / "new.xlsx"
    sheets[0]["rows"] = [[42]]
    build_workbook(WorkbookSpec(title="New", sheets=sheets), out, template=source)
    book = load_workbook(out)
    try:
        assert book.active["A2"].value == 42
        assert book.active["A1"].font.name == book.active["A2"].font.name == "Arial"
        assert extract_xlsx_theme(out)["accent"] == "#7C2056"
    finally:
        book.close()

    def set_explicit_face(root):
        default = root.find("{*}fonts/{*}font")
        default.remove(default.find("{*}scheme"))
        default.find("{*}name").set("val", "Courier New")

    custom = tmp_path / "explicit.xlsx"
    _change_xml(source, custom, "xl/styles.xml", set_explicit_face)
    assert extract_xlsx_theme(custom)["font"] == "Courier New"
