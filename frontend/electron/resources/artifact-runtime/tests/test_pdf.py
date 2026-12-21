from pathlib import Path

import pytest
from PIL import Image
from pypdf import PdfReader
from reportlab.pdfgen import canvas

from artifact_runtime.common.render import render_artifact
from artifact_runtime.pdf.build import build_pdf
from artifact_runtime.pdf.inspect import inspect_pdf, verify_pdf
from artifact_runtime.pdf.ops import extract_text, fill_form, merge_pdfs, rotate_pdf, split_pdf
from artifact_runtime.specs import PdfSpec
from artifact_runtime.theme import extract_pdf_theme


def test_pdf_template_uses_reference_typography_and_accent(tmp_path):
    source = tmp_path / "reference.pdf"
    pdf = canvas.Canvas(str(source))
    pdf.setFont("Times-Bold", 18)
    pdf.setFillColorRGB(124 / 255, 32 / 255, 86 / 255)
    pdf.drawString(72, 700, "Regional overview")
    pdf.setFont("Courier", 12)
    pdf.setFillColorRGB(0, 0, 0)
    pdf.drawString(72, 650, "Longer body copy for the local report.")
    pdf.save()

    theme = extract_pdf_theme(source)
    assert theme["font"] == "Courier"
    assert theme["heading_font"] == "Times"
    assert theme["body_size_pt"] == 12
    assert theme["accent"] == "#7C2056"
    output = tmp_path / "generated.pdf"
    spec = PdfSpec.model_validate({
        "title": "Revised",
        "cover": False,
        "theme": {"font": theme["font"], "heading_font": theme["heading_font"]},
        "blocks": [{"type": "heading", "level": 1, "text": "Revised"},
                   {"type": "paragraph", "text": "Different text"}],
    })
    build_pdf(spec, output)
    fonts = PdfReader(output).pages[0]["/Resources"]["/Font"]
    names = {font.get_object()["/BaseFont"] for font in fonts.values()}
    assert {"/Courier", "/Times-Bold"} <= names


@pytest.fixture
def stock_pdf(tmp_path):
    path = tmp_path / "inventory.pdf"
    spec = PdfSpec.model_validate(
        {
            "title": "Warehouse inventory report",
            "subtitle": "Packing bench audit",
            "author": "Robin Chen",
            "subject": "Stock check",
            "cover": True,
            "blocks": [
                {"type": "heading", "text": "Counts by shelf"},
                {"type": "table", "header": ["Item", "Count"], "rows": [["Steel pins", 12]]},
                {"type": "quote", "text": "Leave the aisle clear.", "attribution": "Shift lead"},
                {"type": "code", "text": "count = 12\nprint(count)", "language": "python"},
            ],
        }
    )

    result = build_pdf(spec, path)

    assert result["ok"]
    assert result["output"] == str(path)
    assert result["pages"] == 2
    return path


def test_build_and_inspect_pdf(stock_pdf):
    info = inspect_pdf(stock_pdf)

    assert info["ok"]
    assert info["file"] == str(stock_pdf)
    assert info["pages"] == info["text"]["pages_with_text"] == 2
    assert info["metadata"]["title"] == "Warehouse inventory report"
    assert info["metadata"]["author"] == "Robin Chen"
    assert info["metadata"]["subject"] == "Stock check"
    assert info["fonts"]
    assert info["forms"] == {"has_fields": False, "field_count": 0, "fields": []}
    reader = PdfReader(stock_pdf)
    cover, body = (page.extract_text() for page in reader.pages)
    assert "Warehouse inventory report" in cover
    assert "Packing bench audit" in cover
    assert "Counts by shelf" not in cover
    for text in [
        "Counts by shelf",
        "Item",
        "Steel pins",
        "Leave the aisle clear.",
        "Shift lead",
        "count = 12",
        "print(count)",
    ]:
        assert text in body


def test_merge_and_split_preserve_page_order_and_ranges(tmp_path, stock_pdf):
    appendix = tmp_path / "appendix.pdf"
    spec = PdfSpec.model_validate(
        {
            "title": "Stock appendix",
            "blocks": [{"type": "paragraph", "text": "Appendix of rack labels"}],
        }
    )
    build_pdf(spec, appendix)
    output = tmp_path / "merged.pdf"

    result = merge_pdfs([stock_pdf, appendix], output)

    assert result["ok"]
    assert result["output"] == str(output)
    assert result["pages"] == 3
    assert [source["pages"] for source in result["sources"]] == [2, 1]
    merged = PdfReader(output)
    assert "Warehouse inventory report" in merged.pages[0].extract_text()
    assert "Counts by shelf" in merged.pages[1].extract_text()
    assert "Appendix of rack labels" in merged.pages[2].extract_text()

    split = split_pdf(output, tmp_path / "split", pages="3,1-2")

    assert split["ok"]
    assert split["source_pages"] == 3
    assert [file["pages"] for file in split["files"]] == [[3], [1, 2]]
    first, second = [PdfReader(entry["path"]) for entry in split["files"]]
    assert len(first.pages) == 1
    assert "Appendix of rack labels" in first.pages[0].extract_text()
    assert len(second.pages) == 2
    assert "Counts by shelf" in second.pages[1].extract_text()


def test_extract_text_respects_requested_order_and_writes_selected_pages(tmp_path, stock_pdf):
    result = extract_text(stock_pdf, pages="2,1,2")

    assert result["ok"]
    assert result["output"] is None
    assert [page["page"] for page in result["pages"]] == [2, 1]
    assert result["text"].startswith("===== Page 2 =====")
    assert "Counts by shelf" in result["pages"][0]["text"]
    assert "Warehouse inventory report" in result["pages"][1]["text"]

    output = tmp_path / "text" / "body.txt"
    written = extract_text(stock_pdf, pages="2", out=output)

    assert written["ok"]
    assert written["output"] == str(output)
    text = output.read_text(encoding="utf-8")
    assert text.startswith("===== Page 2 =====")
    assert "Steel pins" in text
    assert "===== Page 1 =====" not in text


def test_rotate_pdf_changes_only_selected_pages(tmp_path, stock_pdf):
    output = tmp_path / "rotated.pdf"

    result = rotate_pdf(stock_pdf, 90, pages="2", out=output)

    assert result["ok"]
    assert result["degrees"] == 90
    assert result["pages"] == [2]
    reader = PdfReader(output)
    assert [page.rotation for page in reader.pages] == [0, 90]
    assert "Counts by shelf" in reader.pages[1].extract_text()
    assert [page.rotation for page in PdfReader(stock_pdf).pages] == [0, 0]


@pytest.fixture
def form_pdf(tmp_path):
    path = tmp_path / "dispatch-form.pdf"
    pdf = canvas.Canvas(str(path), invariant=True)
    pdf.drawString(72, 730, "Dispatch form")
    form = pdf.acroForm
    form.textfield(name="operator", value="", x=72, y=670, width=180, height=20)
    form.checkbox(name="checked", checked=False, x=72, y=620)
    form.radio(name="shift", value="Day", selected=True, x=72, y=570)
    form.radio(name="shift", value="Night", selected=False, x=110, y=570)
    form.choice(name="route", options=["North", "South"], value="North", x=72, y=520)
    pdf.showPage()
    pdf.save()
    return path


def test_inspect_pdf_form_fields(form_pdf):
    form = inspect_pdf(form_pdf)["forms"]

    assert form["has_fields"]
    assert form["field_count"] == 4
    fields = {field["name"]: field for field in form["fields"]}
    assert {name: field["type"] for name, field in fields.items()} == {
        "operator": "text",
        "checked": "checkbox",
        "shift": "radio",
        "route": "choice",
    }
    assert fields["checked"]["value"] == "/Off"
    assert fields["shift"]["value"] == "/Day"
    assert fields["route"]["value"] == "North"


def test_fill_and_flatten_pdf_form(tmp_path, form_pdf):
    data = {"operator": "Morgan Reed", "checked": True, "shift": "Night", "route": "South"}
    filled = tmp_path / "filled.pdf"

    result = fill_form(form_pdf, data, filled)

    assert result["ok"]
    assert result["fields_filled"] == sorted(data)
    fields = {field["name"]: field["value"] for field in inspect_pdf(filled)["forms"]["fields"]}
    assert fields == {
        "operator": "Morgan Reed",
        "checked": "/Yes",
        "shift": "/Night",
        "route": "South",
    }

    flattened = tmp_path / "flattened.pdf"
    result = fill_form(form_pdf, data, flattened, flatten=True)

    assert result["ok"]
    assert result["flattened"]
    assert result["fields_filled"] == sorted(data)
    assert result["fields_missing"] == []
    assert inspect_pdf(flattened)["forms"] == {"has_fields": False, "field_count": 0, "fields": []}
    reader = PdfReader(flattened)
    assert all(
        annot.get_object()["/Subtype"] != "/Widget"
        for page in reader.pages
        for annot in page.get("/Annots", [])
    )
    text = reader.pages[0].extract_text()
    assert "Dispatch form" in text
    assert "Morgan Reed" in text
    assert "South" in text
    assert "North" not in text


@pytest.mark.render
def test_flatten_pdf_preserves_selected_radio_appearance(tmp_path, form_pdf):
    flattened = tmp_path / "radio.pdf"
    fill_form(form_pdf, {"shift": "Night"}, flattened, flatten=True)
    rendered = render_artifact(flattened, tmp_path / "radio", dpi=144)

    with Image.open(rendered["pages"][0]["path"]) as image:
        # The fixture centers Day at (82, 580) and Night at (120, 580) PDF points.
        luminance = image.convert("L")
        y = image.height - 2 * 580
        assert luminance.getpixel((2 * 120, y)) < luminance.getpixel((2 * 82, y))


@pytest.mark.render
def test_verify_pdf_rasterizes_each_page(tmp_path, stock_pdf):
    outdir = tmp_path / "rendered"

    report = verify_pdf(stock_pdf, outdir=outdir, dpi=72)

    assert report["ok"], report.get("errors", report["checks"])
    pages = list(Path(report["render"]["outdir"]).glob("*.png"))
    assert len(pages) == report["render"]["page_count"] == 2
    assert all(page.stat().st_size > 0 for page in pages)


def test_render_artifact_caps_rendered_pages(tmp_path, stock_pdf, monkeypatch):
    # HyperTask change: rendering stops after MAX_RENDER_PAGES pages and reports the total.
    import artifact_runtime.common.render as render

    monkeypatch.setattr(render, "MAX_RENDER_PAGES", 1)
    outdir = tmp_path / "capped"

    report = render.render_artifact(stock_pdf, outdir, dpi=72)

    assert report["page_count"] == 1
    assert report["total_pages"] == 2
    assert report["truncated"] is True
    assert len(list(outdir.glob("*.png"))) == 1
