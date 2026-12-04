from __future__ import annotations

import re

HEX_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")


def normalize_hex(value: str | None, default: str = "#000000") -> str:
    if not value:
        return default
    value = value.strip()
    if not value.startswith("#"):
        value = "#" + value
    if re.fullmatch(r"#[0-9A-Fa-f]{3}", value):
        value = "#" + "".join(ch * 2 for ch in value[1:])
    if not HEX_RE.match(value):
        return default
    return value.upper()


def hex_to_rgb(value: str) -> tuple[int, int, int]:
    value = normalize_hex(value)
    return int(value[1:3], 16), int(value[3:5], 16), int(value[5:7], 16)


def rgb_to_hex(rgb: tuple[int, int, int]) -> str:
    r, g, b = (max(0, min(255, int(round(channel)))) for channel in rgb)
    return f"#{r:02X}{g:02X}{b:02X}"


def mix(a: str, b: str, weight_b: float) -> str:
    """Mix color a with color b. weight_b=0 returns a, 1 returns b."""
    ar, ag, ab = hex_to_rgb(a)
    br, bg, bb = hex_to_rgb(b)
    return rgb_to_hex(
        (
            ar + (br - ar) * weight_b,
            ag + (bg - ag) * weight_b,
            ab + (bb - ab) * weight_b,
        )
    )


def lighten(value: str, amount: float = 0.9) -> str:
    return mix(value, "#FFFFFF", amount)


def darken(value: str, amount: float = 0.25) -> str:
    return mix(value, "#000000", amount)


def luminance(value: str) -> float:
    r, g, b = hex_to_rgb(value)
    channels = []
    for channel in (r, g, b):
        c = channel / 255
        channels.append(c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]


def contrast_text(background: str) -> str:
    return "#111827" if luminance(background) > 0.55 else "#FFFFFF"


def palette(accent: str) -> list[str]:
    """A small, coherent chart palette derived from one accent color."""
    return [
        normalize_hex(accent),
        mix(accent, "#0F172A", 0.45),
        mix(accent, "#FFFFFF", 0.55),
        mix(accent, "#F59E0B", 0.45),
        mix(accent, "#10B981", 0.35),
        mix(accent, "#EF4444", 0.30),
    ]
