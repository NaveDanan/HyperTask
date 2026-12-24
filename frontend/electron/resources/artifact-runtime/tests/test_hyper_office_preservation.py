"""Package fidelity regressions using synthetic Office content, never private user files."""

from zipfile import ZipFile

import pytest
from docx import Document
from docx.oxml import OxmlElement
from pptx import Presentation
from pptx.util import Inches

from artifact_runtime.documents.edit import replace_text as edit_docx
from artifact_runtime.documents.edit import set_core_properties
from artifact_runtime.errors import ArtifactError
from artifact_runtime.presentations.edit import replace_text as edit_pptx


def parts(path):
    with ZipFile(path) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


@pytest.fixture(params=["docx", "pptx"])
def office_file(request, tmp_path):
    source = tmp_path / ("original." + request.param)
    if request.param == "docx":
        doc = Document()
        p = doc.add_paragraph()
        p.add_run("Before Old").bold = True
        p.add_run(" name after").italic = True
        doc.save(source)
        edit = edit_docx
        content = "word/document.xml"
    else:
        doc = Presentation()
        slide = doc.slides.add_slide(doc.slide_layouts[6])
        p = slide.shapes.add_textbox(
            Inches(1), Inches(1), Inches(5), Inches(1)
        ).text_frame.paragraphs[0]
        p.add_run().text = "Before Old"
        p.runs[0].font.bold = True
        p.add_run().text = " name after"
        p.runs[1].font.italic = True
        doc.save(source)
        edit = edit_pptx
        content = "ppt/slides/slide1.xml"
    return source, edit, content


def test_unchanged_copy_is_byte_identical(office_file, tmp_path):
    source, edit, _ = office_file
    output = tmp_path / ("copy" + source.suffix)
    edit(source, {}, output)
    assert output.read_bytes() == source.read_bytes()


def test_replacement_preserves_every_other_part_and_suffix_style(office_file, tmp_path):
    source, edit, content = office_file
    original = parts(source)
    output = tmp_path / ("edited" + source.suffix)
    result = edit(source, {"Old name": "New name"}, output)
    updated = parts(output)
    assert original.keys() == updated.keys()
    assert [n for n in original if original[n] != updated[n]] == [content]
    # Both original run elements and their properties survive. Unmatched suffix stays italic.
    if source.suffix == ".docx":
        runs = Document(output).paragraphs[0].runs
        assert runs[0].text == "Before New" and runs[0].bold
        assert runs[1].text == " name after" and runs[1].italic
    else:
        runs = Presentation(output).slides[0].shapes[0].text_frame.paragraphs[0].runs
        assert runs[0].text == "Before New" and runs[0].font.bold
        assert runs[1].text == " name after" and runs[1].font.italic
    assert result["replacements"] == 1
    assert result["fidelity"]["changed_parts"] == [content]


def test_missing_replacement_is_atomic(office_file, tmp_path):
    source, edit, _ = office_file
    original = source.read_bytes()
    output = tmp_path / ("edited" + source.suffix)
    with pytest.raises(ArtifactError, match="not found"):
        edit(source, {"Old name": "New name", "does not exist": "new"}, output)
    assert not output.exists()
    assert source.read_bytes() == original


def test_docx_preserves_nontext_run_children_and_does_not_cross_breaks(tmp_path):
    source = tmp_path / "mixed.docx"
    doc = Document()
    p = doc.add_paragraph()
    r = p.add_run("Old name")
    drawing = OxmlElement("w:drawing")
    r._r.append(drawing)
    p.add_run("other").add_break()
    p.add_run("side")
    doc.save(source)
    edit_docx(source, {"Old name": "New name"})
    assert (
        len(
            Document(source).element.findall(
                ".//{http://schemas.openxmlformats.org/wordprocessingml/2006/main}drawing"
            )
        )
        == 1
    )
    with pytest.raises(ArtifactError, match="not found"):
        edit_docx(source, {"otherside": "collapsed"})


def test_metadata_only_changes_core_properties(office_file, tmp_path):
    source, _, _ = office_file
    if source.suffix != ".docx":
        return
    original = parts(source)
    output = tmp_path / "metadata.docx"
    set_core_properties(source, output, title="Reviewed")
    updated = parts(output)
    assert original.keys() == updated.keys()
    assert [n for n in original if original[n] != updated[n]] == ["docProps/core.xml"]


@pytest.mark.timeout(3)
def test_replacements_are_simultaneous_and_can_contain_source(office_file):
    source, edit, _ = office_file
    result = edit(source, {"Old": "OldNew", "name": "Old"})
    assert result["replacements"] == 2
    if source.suffix == ".docx":
        text = Document(source).paragraphs[0].text
    else:
        text = Presentation(source).slides[0].shapes[0].text
    assert text == "Before OldNew Old after"


def test_literal_xml_and_newlines_keep_styles(office_file):
    source, edit, _ = office_file
    edit(source, {"Old name": "New & <value>\nNext\tline"})
    if source.suffix == ".docx":
        p = Document(source).paragraphs[0]
        assert p.text == "Before New & <value>\nNext\tline after"
        assert p.runs[0].bold and p.runs[-1].italic
    else:
        p = Presentation(source).slides[0].shapes[0].text_frame.paragraphs[0]
        assert p.text == "Before New & <value>\vNext\tline after"
        assert p.runs[0].font.bold and p.runs[-1].font.italic


def test_docx_replaces_hyperlink_textbox_and_footnote_without_normalizing_xml(tmp_path):
    source = tmp_path / "stories.docx"
    doc = Document()
    p = doc.add_paragraph("Body ")
    hyperlink = OxmlElement("w:hyperlink")
    r = OxmlElement("w:r")
    t = OxmlElement("w:t")
    t.text = "Old name"
    r.append(t)
    hyperlink.append(r)
    p._p.append(hyperlink)
    doc.sections[0].header.paragraphs[0].text = "Old name"
    doc.sections[0].even_page_footer.paragraphs[0].text = "Old name"
    doc.save(source)
    with ZipFile(source, "a") as archive:
        archive.writestr(
            "word/footnotes.xml",
            b'<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="1"><w:p><w:r><w:t>Old name</w:t></w:r></w:p></w:footnote></w:footnotes>',
        )
        archive.writestr(
            "customXml/untouched.xml",
            b'<?xml version="1.0"?><custom attr="a &amp; b">keep</custom>',
        )
    original = parts(source)
    # Latin text keeps its runs byte for byte; Hebrew direction is covered in test_hyper_office_direction.
    result = edit_docx(source, {"Old name": "Nouveau n\u00e9om"})
    assert result["replacements"] == 4
    updated = parts(source)
    for name in original:
        if b"Old name" in original[name] and name.startswith("word/"):
            assert updated[name] == original[name].replace(
                b"Old name", "Nouveau n\u00e9om".encode()
            )
        else:
            assert updated[name] == original[name]


def test_invalid_control_is_refused_without_writing(office_file):
    source, edit, _ = office_file
    original = source.read_bytes()
    with pytest.raises(ArtifactError, match="invalid XML"):
        edit(source, {"Old name": "bad\x00text"})
    assert source.read_bytes() == original


def test_cli_json_replacements_preserve_equals_and_metadata_output(tmp_path, capsys):
    import json

    from artifact_runtime.cli import main

    source = tmp_path / "equations.docx"
    doc = Document()
    doc.add_paragraph("x=1")
    doc.save(source)
    replacements = tmp_path / "replacements.json"
    replacements.write_text(json.dumps({"x=1": "x=2"}))
    output = tmp_path / "equations-edited.docx"
    assert (
        main(
            [
                "docx",
                "edit",
                "--input",
                str(source),
                "--out",
                str(output),
                "--replacements-json",
                str(replacements),
                "--json",
            ]
        )
        == 0
    )
    assert json.loads(capsys.readouterr().out)["replacements"] == 1
    assert Document(output).paragraphs[0].text == "x=2"
    assert Document(source).paragraphs[0].text == "x=1"
    metadata = tmp_path / "metadata.docx"
    assert (
        main(
            [
                "docx",
                "edit",
                "--input",
                str(source),
                "--out",
                str(metadata),
                "--title",
                "Reviewed",
                "--json",
            ]
        )
        == 0
    )
    assert json.loads(capsys.readouterr().out)["ok"]
    assert Document(metadata).core_properties.title == "Reviewed"


def test_notes_edit_preserves_other_parts_and_combined_failure_is_atomic(tmp_path, capsys):
    import json

    from artifact_runtime.cli import main
    from artifact_runtime.presentations.edit import set_notes

    source = tmp_path / "notes.pptx"
    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[6])
    slide.notes_slide.notes_text_frame.text = "Original notes"
    deck.save(source)
    original = parts(source)
    result = set_notes(source, 1, "Updated notes")
    updated = parts(source)
    assert [n for n in original if original[n] != updated[n]] == ["ppt/notesSlides/notesSlide1.xml"]
    assert result["fidelity"]["changed_parts"] == ["ppt/notesSlides/notesSlide1.xml"]
    before_failure = source.read_bytes()
    assert (
        main(
            [
                "pptx",
                "edit",
                "--input",
                str(source),
                "--notes",
                "1=Should not persist",
                "--replace",
                "absent=new",
                "--json",
            ]
        )
        == 1
    )
    assert json.loads(capsys.readouterr().out)["code"] == "replacement_not_found"
    assert source.read_bytes() == before_failure


def test_adding_notes_retains_original_slide_bytes(tmp_path):
    from artifact_runtime.presentations.edit import set_notes

    source = tmp_path / "notes.pptx"
    deck = Presentation()
    deck.slides.add_slide(deck.slide_layouts[6])
    deck.save(source)
    original = parts(source)
    set_notes(source, 1, "New notes")
    assert parts(source)["ppt/slides/slide1.xml"] == original["ppt/slides/slide1.xml"]
    assert Presentation(source).slides[0].notes_slide.notes_text_frame.text == "New notes"


def test_exact_text_extraction_is_read_only_and_returns_cross_run_text(office_file, capsys):
    import json

    from artifact_runtime.cli import main

    source, _, content = office_file
    original = source.read_bytes()
    assert main([source.suffix[1:], "extract", "--input", str(source), "--json"]) == 0
    result = json.loads(capsys.readouterr().out)
    assert f"===== {content} =====" in result["text"]
    assert "Before Old name after" in result["text"]
    assert source.read_bytes() == original


def test_identity_replacement_across_runs_keeps_every_byte(office_file):
    source, edit, _ = office_file
    original = source.read_bytes()
    result = edit(source, {"Old name": "Old name"})
    assert result["replacements"] == 1
    assert source.read_bytes() == original


def test_existing_literal_xml_whitespace_does_not_turn_into_breaks(tmp_path):
    source = tmp_path / "literal.docx"
    ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    xml = f'<w:document xmlns:w="{ns}"><w:body><w:p><w:r><w:t>before\nOld</w:t></w:r></w:p></w:body></w:document>'.encode()
    with ZipFile(source, "w") as archive:
        archive.writestr("word/document.xml", xml)
    edit_docx(source, {"Old": "New\nline"})
    assert parts(source)["word/document.xml"] == xml.replace(
        b"Old", b'New</w:t><w:br/><w:t xml:space="preserve">line'
    )


def test_unchanged_words_inside_a_replacement_keep_their_own_styles(office_file):
    source, edit, _ = office_file
    edit(source, {"Before Old name after": "Before New name afterwards"})
    if source.suffix == ".docx":
        runs = Document(source).paragraphs[0].runs
        assert runs[0].text == "Before New" and runs[0].bold
        assert runs[1].text == " name afterwards" and runs[1].italic
    else:
        runs = Presentation(source).slides[0].shapes[0].text_frame.paragraphs[0].runs
        assert runs[0].text == "Before New" and runs[0].font.bold
        assert runs[1].text == " name afterwards" and runs[1].font.italic


def test_multiple_edits_across_random_run_boundaries_are_simultaneous(tmp_path):
    import random
    import re

    from lxml import etree

    rng = random.Random(7731)
    replacements = {"abc": "abXXc", "xyz": "q", "b": "bb", " ": "_"}
    pattern = re.compile(
        "|".join(re.escape(key) for key in sorted(replacements, key=len, reverse=True))
    )
    ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    for case in range(60):
        text = "abc xyz b " + "".join(rng.choice(["abc", "xyz", " ", "b"]) for _ in range(10))
        root = etree.Element(f"{{{ns}}}document", nsmap={"w": ns})
        paragraph = etree.SubElement(root, f"{{{ns}}}p")
        start = 0
        while start < len(text):
            end = min(len(text), start + rng.randrange(1, 8))
            run = etree.SubElement(paragraph, f"{{{ns}}}r")
            etree.SubElement(run, f"{{{ns}}}t").text = text[start:end]
            start = end
        source = tmp_path / f"runs-{case}.docx"
        with ZipFile(source, "w") as archive:
            archive.writestr("word/document.xml", etree.tostring(root))
        edit_docx(source, replacements)
        changed = etree.fromstring(parts(source)["word/document.xml"])
        actual = "".join(node.text or "" for node in changed.iter(f"{{{ns}}}t"))
        assert actual == pattern.sub(lambda match: replacements[match[0]], text), case
        assert len(list(changed.iter(f"{{{ns}}}r"))) == len(list(root.iter(f"{{{ns}}}r")))


def test_inserted_word_suffix_inherits_that_words_formatting(office_file):
    source, edit, _ = office_file
    edit(source, {"Old name": "Older name"})
    if source.suffix == ".docx":
        runs = Document(source).paragraphs[0].runs
        assert runs[0].text == "Before Older" and runs[0].bold
        assert runs[1].text == " name after" and runs[1].italic
    else:
        runs = Presentation(source).slides[0].shapes[0].text_frame.paragraphs[0].runs
        assert runs[0].text == "Before Older" and runs[0].font.bold
        assert runs[1].text == " name after" and runs[1].font.italic


def test_scoped_rewrite_preserves_identical_text_in_headers(tmp_path):
    from artifact_runtime.common.hyper_office import hyper_replace_office_text

    source = tmp_path / "shared-label.docx"
    doc = Document()
    doc.add_paragraph("Shared source title")
    doc.sections[0].header.paragraphs[0].text = "Shared source title"
    doc.save(source)
    original = parts(source)
    output = tmp_path / "rewritten.docx"
    hyper_replace_office_text(
        source,
        {"Shared source title": "A new quality review"},
        output,
        kind="docx",
        parts=["word/document.xml"],
    )
    changed = parts(output)
    assert Document(output).paragraphs[0].text == "A new quality review"
    assert changed["word/header1.xml"] == original["word/header1.xml"]
    assert set(name for name in original if changed[name] != original[name]) == {
        "word/document.xml"
    }
    missing = tmp_path / "missing.docx"
    with pytest.raises(ArtifactError, match="selected text part"):
        hyper_replace_office_text(
            source, {"Shared source title": "new"}, missing, kind="docx", parts=["word/absent.xml"]
        )
    assert not missing.exists()


def test_refused_edit_offers_exact_source_text_without_applying_it(office_file, tmp_path):
    source, edit, content = office_file
    original = source.read_bytes()
    output = tmp_path / ("suggested" + source.suffix)
    with pytest.raises(ArtifactError) as failure:
        edit(source, {"Before old name after": "New prose"}, output)
    assert failure.value.code == "replacement_not_found"
    assert failure.value.details["suggestions"] == [
        {
            "requested": "Before old name after",
            "candidates": [{"part": content, "text": "Before Old name after"}],
        }
    ]
    assert source.read_bytes() == original
    assert not output.exists()
