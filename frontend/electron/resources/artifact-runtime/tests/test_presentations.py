import pytest

from artifact_runtime.presentations.build import build_deck
from artifact_runtime.presentations.edit import add_slides, delete_slides, replace_text, set_notes
from artifact_runtime.presentations.inspect import inspect_deck
from artifact_runtime.specs import PresentationSpec, SlideSpec


@pytest.fixture
def deck(tmp_path):
    spec = PresentationSpec.model_validate(
        {
            "title": "Pilot review",
            "author": "Operations",
            "theme": {"font": "Calibri", "heading_font": "Calibri"},
            "slides": [
                {
                    "layout": "title",
                    "title": "Pilot review",
                    "subtitle": "Two-week trial",
                    "notes": "Open with the decision.",
                },
                {
                    "layout": "bullets",
                    "title": "What changed",
                    "bullets": [
                        {"text": "One owner per exception"},
                        {"text": "Review at 16:30"},
                    ],
                    "notes": "Keep this short.",
                },
                {
                    "layout": "table",
                    "title": "Weekly counts",
                    "table": {
                        "header": ["Week", "Orders"],
                        "rows": [["2 Nov", 640], ["9 Nov", 690]],
                    },
                },
            ],
        }
    )
    path = tmp_path / "deck.pptx"
    result = build_deck(spec, path)
    assert result["ok"]
    return path


def test_build_and_inspect_deck(deck):
    info = inspect_deck(deck)

    assert info["ok"]
    assert info["slide_count"] == 3
    assert [slide["layout"] for slide in info["slides"]] == ["title", "bullets", "table"]
    assert info["slides"][0]["notes"] == "Open with the decision."
    assert info["slides"][2]["table_count"] == 1
    assert info["slides"][2]["overflow_risk"] is False
    assert info["issues"] == []


def test_edit_deck_text_notes_and_slides(deck, tmp_path):
    edited = tmp_path / "edited.pptx"

    replaced = replace_text(deck, {"Pilot": "Trial"}, edited)
    assert replaced["replacements"] >= 1
    assert replace_text(edited, {}, edited)["replacements"] == 0

    notes = set_notes(edited, 2, "Moved review to 16:00.")
    assert notes["ok"]

    added = add_slides(
        edited,
        [
            SlideSpec.model_validate(
                {
                    "layout": "quote",
                    "quote": "Fewer missed bags.",
                    "attribution": "Shift lead",
                }
            )
        ],
    )
    assert added["slides"] == 4

    deleted = delete_slides(edited, [1])
    assert deleted["slides"] == 3

    info = inspect_deck(edited)
    assert info["slide_count"] == 3
    assert info["slides"][0]["title"] == "What changed"
    assert info["slides"][0]["notes"] == "Moved review to 16:00."
    assert info["slides"][-1]["title"] == ""
