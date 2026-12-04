from __future__ import annotations

from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont, ImageStat

from artifact_runtime.errors import ArtifactError

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\segoeui.ttf",
    r"C:\Windows\Fonts\calibri.ttf",
    r"C:\Windows\Fonts\arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
]
BOLD_FONT_CANDIDATES = [
    r"C:\Windows\Fonts\segoeuib.ttf",
    r"C:\Windows\Fonts\calibrib.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
]


def find_font(bold: bool = False) -> str | None:
    for candidate in BOLD_FONT_CANDIDATES if bold else FONT_CANDIDATES:
        if Path(candidate).exists():
            return candidate
    return None


def load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    path = find_font(bold=bold)
    if path:
        return ImageFont.truetype(path, size=size)
    return ImageFont.load_default()


def image_stats(path: Path) -> dict[str, Any]:
    with Image.open(path) as image:
        width, height = image.size
        gray = image.convert("L")
        stat = ImageStat.Stat(gray)
        extrema = gray.getextrema()
    return {
        "path": str(path),
        "width": width,
        "height": height,
        "bytes": path.stat().st_size if path.exists() else 0,
        "stddev": round(float(stat.stddev[0]), 2),
        "mean": round(float(stat.mean[0]), 2),
        "range": int(extrema[1]) - int(extrema[0]),
    }


def is_blank(path: Path) -> bool:
    stats = image_stats(path)
    return stats["stddev"] < 1.5 and stats["range"] < 12


def page_record(path: Path, index: int) -> dict[str, Any]:
    stats = image_stats(path)
    return {
        "page": index,
        "path": str(path),
        "width": stats["width"],
        "height": stats["height"],
        "bytes": stats["bytes"],
        "blank": is_blank(path),
    }


def resize_preview(source: Path, target: Path, max_width: int = 1400) -> Path:
    with Image.open(source) as image:
        image = image.convert("RGB")
        if image.width > max_width:
            ratio = max_width / image.width
            image = image.resize((max_width, int(image.height * ratio)), Image.LANCZOS)
        target.parent.mkdir(parents=True, exist_ok=True)
        image.save(target, "PNG", optimize=True)
    return target


def render_text_preview(
    text: str,
    target: Path,
    *,
    title: str = "",
    width: int = 1200,
    height: int = 800,
    background: str = "#F8FAFC",
    foreground: str = "#111827",
    accent: str = "#2563EB",
) -> Path:
    """Render a readable card for text templates and fallback previews."""
    canvas = Image.new("RGB", (width, height), background)
    draw = ImageDraw.Draw(canvas)
    draw.rectangle([0, 0, 10, height], fill=accent)
    margin = 72
    y = margin
    title_font = load_font(44, bold=True)
    body_font = load_font(24)
    small_font = load_font(18)

    if title:
        draw.text((margin, y), title, font=title_font, fill=foreground)
        y += 70
    draw.text((margin, y), "REFERENCE EXCERPT", font=small_font, fill=accent)
    y += 44

    max_width = width - margin * 2
    line_height = 36
    for raw_line in text.replace("\r\n", "\n").split("\n"):
        line = raw_line.rstrip()
        if not line:
            y += line_height // 2
            if y > height - margin:
                break
            continue
        words = line.split(" ")
        current = ""
        for word in words:
            candidate = f"{current} {word}".strip()
            if draw.textlength(candidate, font=body_font) <= max_width:
                current = candidate
            else:
                draw.text((margin, y), current, font=body_font, fill=foreground)
                y += line_height
                current = word
                if y > height - margin:
                    break
        if current and y <= height - margin:
            draw.text((margin, y), current, font=body_font, fill=foreground)
            y += line_height
        if y > height - margin:
            break
    target.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(target, "PNG", optimize=True)
    return target


def require_image(path: Path) -> Path:
    path = path.expanduser().resolve()
    if not path.exists():
        raise ArtifactError(f"Image not found: {path}", code="file_not_found")
    try:
        with Image.open(path) as image:
            image.verify()
    except Exception as exc:  # noqa: BLE001 - PIL raises several exception types
        raise ArtifactError(f"Invalid image: {path}", code="invalid_image") from exc
    return path
