from __future__ import annotations

from pathlib import Path

from PIL import ImageFont

FONT_MAP = {
    "calibri": [r"C:\Windows\Fonts\calibri.ttf"],
    "calibri light": [r"C:\Windows\Fonts\calibril.ttf"],
    "aptos": [r"C:\Windows\Fonts\aptos.ttf", r"C:\Program Files\Microsoft Office\root\Office16\Fonts\Aptos.ttf"],
    "aptos display": [
        r"C:\Windows\Fonts\aptos-display.ttf",
        r"C:\Program Files\Microsoft Office\root\Office16\Fonts\AptosDisplay.ttf",
    ],
    "arial": [r"C:\Windows\Fonts\arial.ttf"],
    "segoe ui": [r"C:\Windows\Fonts\segoeui.ttf"],
    "georgia": [r"C:\Windows\Fonts\georgia.ttf"],
    "times new roman": [r"C:\Windows\Fonts\times.ttf"],
    "helvetica": ["/System/Library/Fonts/Helvetica.ttc", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"],
    "dejavu sans": ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"],
}

_font_cache: dict[tuple[str, int], ImageFont.FreeTypeFont | None] = {}


def font_path(name: str | None) -> str | None:
    if not name:
        return None
    key = name.strip().lower()
    for candidate in FONT_MAP.get(key, []):
        if Path(candidate).exists():
            return candidate
    for candidate in [
        rf"C:\Windows\Fonts\{key.replace(' ', '')}.ttf",
        rf"C:\Windows\Fonts\{key.replace(' ', '')}bd.ttf",
    ]:
        if Path(candidate).exists():
            return candidate
    return None


def _font(name: str | None, size: int):
    key = ((name or "").lower(), size)
    if key not in _font_cache:
        path = font_path(name)
        try:
            _font_cache[key] = ImageFont.truetype(path, size) if path else None
        except OSError:
            _font_cache[key] = None
    return _font_cache[key]


def _text_width(text: str, name: str | None, size_pt: float) -> float:
    font = _font(name, max(8, int(round(size_pt))))
    if font is not None:
        return float(font.getlength(text))
    # Conservative fallback: wide characters count as a full em, others as 0.52 em.
    width = 0.0
    for char in text:
        width += size_pt if ord(char) > 0x2E80 else size_pt * 0.52
    return width


def wrap_lines(text: str, name: str | None, size_pt: float, max_width_pt: float) -> int:
    if max_width_pt <= 1:
        return 1
    lines = 0
    for raw in text.split("\n"):
        if not raw.strip():
            lines += 1
            continue
        current = ""
        for word in raw.split(" "):
            candidate = f"{current} {word}".strip()
            if not current or _text_width(candidate, name, size_pt) <= max_width_pt:
                current = candidate
            else:
                lines += 1
                current = word
        lines += 1
    return max(1, lines)


def estimate_paragraph_height(
    text: str,
    *,
    font_name: str | None,
    size_pt: float,
    max_width_pt: float,
    space_after_pt: float = 0,
    line_spacing: float = 1.18,
) -> float:
    lines = wrap_lines(text, font_name, size_pt, max_width_pt)
    return lines * size_pt * line_spacing + space_after_pt


def emu_to_pt(value: int) -> float:
    return value / 12700.0


def pt_to_emu(value: float) -> int:
    return int(round(value * 12700))
