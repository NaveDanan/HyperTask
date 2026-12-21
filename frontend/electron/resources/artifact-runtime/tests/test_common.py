import subprocess
from pathlib import Path

import pytest
from PIL import Image

from artifact_runtime.common import render
from artifact_runtime.common.colors import contrast_text, mix, normalize_hex
from artifact_runtime.common.files import (
    atomic_write_bytes,
    atomic_write_json,
    atomic_write_text,
    ensure_dir,
    ensure_parent,
    human_size,
    read_json,
    require_file,
    safe_slug,
)
from artifact_runtime.common.image import image_stats, is_blank
from artifact_runtime.common.markdown import markdown_to_blocks
from artifact_runtime.common.textfit import wrap_lines
from artifact_runtime.errors import ArtifactError, RenderError


def test_offline_converter_isolates_its_profile_and_rejects_stale_output(tmp_path, monkeypatch):
    source = tmp_path / "עבודה.docx"
    destination = tmp_path / ("long-path-" * 7)
    destination.mkdir()
    old = destination / "עבודה.pdf"
    old.write_bytes(b"previous")
    sessions = []

    def run(command, **options):
        root = Path(command[command.index("--outdir") + 1])
        assert root != destination and root.is_dir()
        assert f"-env:UserInstallation={(root / 'p').as_uri()}" in command
        assert options["env"]["TEMP"] == str(root)
        if sessions:
            (root / old.name).write_bytes(b"fresh")
        sessions.append(root)
        return subprocess.CompletedProcess(command, 0, "", "")

    monkeypatch.setattr(render, "find_libreoffice", lambda: Path("soffice.com"))
    monkeypatch.setattr(render.subprocess, "run", run)
    with pytest.raises(RenderError):
        render._run_libreoffice(source, destination)
    assert old.read_bytes() == b"previous"
    assert render._run_libreoffice(source, destination).read_bytes() == b"fresh"
    assert len(set(sessions)) == 2 and not any(path.exists() for path in sessions)


@pytest.mark.parametrize(
    ("value", "expected"),
    [("  aBc ", "#AABBCC"), ("#01aB9f", "#01AB9F"), ("invalid", "#123456"), (None, "#123456")],
)
def test_normalize_hex(value, expected):
    assert normalize_hex(value, default="#123456") == expected


def test_mix_interpolates_each_rgb_channel():
    assert mix("#103050", "#907070", 0) == "#103050"
    assert mix("#103050", "#907070", 0.25) == "#304058"
    assert mix("#103050", "#907070", 1) == "#907070"


@pytest.mark.parametrize(
    ("background", "expected"),
    [("#111827", "#FFFFFF"), ("#F8FAFC", "#111827")],
)
def test_contrast_text_picks_light_or_dark_foreground(background, expected):
    assert contrast_text(background) == expected


def test_markdown_to_blocks_preserves_content_and_order():
    markdown = (
        "## Packing list\r\n"
        "Fits in one **small** crate.\r\n"
        "Keep it dry.\r\n"
        "\r\n"
        "- Bolts\r\n"
        "* Washers\r\n"
        "  - Flat washers\r\n"
        "\r\n"
        "1. Count\r\n"
        "2) Seal\r\n"
        "\r\n"
        "```python\r\n"
        "if count:\r\n"
        "    print(count)\r\n"
        "```\r\n"
        "\r\n"
        "| Item | Count |\r\n"
        "| :--- | ---: |\r\n"
        "| Bolts | 12 |\r\n"
        "| Washers |\r\n"
        "\r\n"
        "![Packed crate](assets/crate.png)\r\n"
        "\r\n"
        "> Stack with care.\r\n"
        "> Keep upright.\r\n"
        "---\r\n"
    )

    assert markdown_to_blocks(markdown) == [
        {"type": "heading", "text": "Packing list", "level": 2},
        {"type": "paragraph", "text": "Fits in one **small** crate. Keep it dry."},
        {"type": "bullets", "items": ["Bolts", "Washers"], "level": 0},
        {"type": "bullets", "items": ["Flat washers"], "level": 1},
        {"type": "numbered", "items": ["Count", "Seal"], "level": 0},
        {"type": "code", "text": "if count:\n    print(count)", "language": "python"},
        {"type": "table", "header": ["Item", "Count"], "rows": [["Bolts", "12"], ["Washers", ""]]},
        {"type": "image", "path": "assets/crate.png", "alt": "Packed crate"},
        {"type": "quote", "text": "Stack with care. Keep upright."},
        {"type": "spacer", "height_pt": 8},
    ]


def test_file_helpers_create_directories_and_replace_content(tmp_path):
    directory = tmp_path / "reports"
    path = directory / "nested" / "stock.json"
    assert ensure_dir(directory) == directory
    assert ensure_parent(path) == path
    assert path.parent.is_dir()

    assert atomic_write_bytes(path, b"\x00") == path
    assert path.read_bytes() == b"\x00"
    assert atomic_write_text(path, "Café") == path
    assert path.read_text(encoding="utf-8") == "Café"
    payload = {"item": "Café", "stock": [3, None]}
    assert atomic_write_json(path, payload) == path
    assert read_json(path) == payload
    assert require_file(path) == path.resolve()
    assert sorted(path.parent.iterdir()) == [path]


def test_file_helpers_report_missing_and_invalid_inputs(tmp_path):
    missing = tmp_path / "missing.json"
    with pytest.raises(ArtifactError, match="File not found") as exc:
        read_json(missing)
    assert exc.value.code == "file_not_found"

    with pytest.raises(ArtifactError, match="Reference not found") as exc:
        require_file(missing, label="reference")
    assert exc.value.code == "file_not_found"

    with pytest.raises(ArtifactError, match="Input is not a file") as exc:
        require_file(tmp_path)
    assert exc.value.code == "invalid_path"

    invalid = tmp_path / "bad.json"
    invalid.write_text("{", encoding="utf-8")
    with pytest.raises(ArtifactError, match=r"Invalid JSON .* line 1, column 2") as exc:
        read_json(invalid)
    assert exc.value.code == "invalid_json"


def test_safe_slug_and_human_size():
    assert safe_slug("  Shelf #2 / Steel  Pins! ") == "shelf-2-steel-pins"
    assert safe_slug("!!!", fallback="stock") == "stock"
    assert len(safe_slug("a" * 80)) == 64
    assert human_size(0) == "0.0 B"
    assert human_size(1536) == "1.5 KB"


@pytest.mark.parametrize(
    ("text", "width", "expected"),
    [("", 42, 1), ("red blue green", 100, 1), ("red blue green", 42, 2), ("red\n\nblue", 42, 3)],
)
def test_wrap_lines_counts_wrapped_and_explicit_blank_lines(text, width, expected):
    assert wrap_lines(text, None, 10, width) == expected


def test_image_stats_and_blank_detection(tmp_path):
    white = tmp_path / "white.png"
    half_black = tmp_path / "half-black.png"
    with Image.new("L", (20, 10), 255) as image:
        image.save(white)
        image.paste(0, (0, 0, 10, 10))
        image.save(half_black)

    white_stats = image_stats(white)
    assert (white_stats["width"], white_stats["height"]) == (20, 10)
    assert (white_stats["mean"], white_stats["stddev"], white_stats["range"]) == (255, 0, 0)
    assert is_blank(white)

    ink_stats = image_stats(half_black)
    assert ink_stats["path"] == str(half_black)
    assert ink_stats["bytes"] == half_black.stat().st_size > 0
    assert (ink_stats["mean"], ink_stats["stddev"], ink_stats["range"]) == (127.5, 127.5, 255)
    assert not is_blank(half_black)
