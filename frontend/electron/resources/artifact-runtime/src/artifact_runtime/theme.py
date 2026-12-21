from __future__ import annotations

import zipfile
from pathlib import Path
from typing import Any

from PIL import Image

from artifact_runtime.common.colors import (
    contrast_text,
    darken,
    lighten,
    normalize_hex,
    palette,
)
from artifact_runtime.errors import ArtifactError

A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _xml(zf: zipfile.ZipFile, name: str):
    from lxml import etree

    try:
        return etree.fromstring(zf.read(name))
    except KeyError:
        return None


def _children(node, local_name: str):
    if node is None:
        return []
    return [child for child in node if _local(child.tag) == local_name]


def _descend(node, *names: str):
    current = node
    for name in names:
        matches = _children(current, name)
        if not matches:
            return None
        current = matches[0]
    return current


def _attr(node, name: str, default: str | None = None) -> str | None:
    if node is None:
        return default
    for key, value in node.attrib.items():
        if _local(key) == name:
            return value
    return default


def _scheme_colors(theme_root) -> dict[str, str]:
    scheme = _descend(theme_root, "themeElements", "clrScheme")
    colors: dict[str, str] = {}
    if scheme is None:
        return colors
    for child in scheme:
        name = _local(child.tag)
        srgb = _children(child, "srgbClr")
        sysclr = _children(child, "sysClr")
        if srgb:
            colors[name] = normalize_hex(_attr(srgb[0], "val"), "#000000")
        elif sysclr:
            value = _attr(sysclr[0], "lastClr") or _attr(sysclr[0], "val") or "#000000"
            colors[name] = normalize_hex(value, "#000000")
    return colors


def _scheme_fonts(theme_root) -> tuple[str | None, str | None]:
    scheme = _descend(theme_root, "themeElements", "fontScheme")
    major = _descend(scheme, "majorFont", "latin")
    minor = _descend(scheme, "minorFont", "latin")
    major_face = _attr(major, "typeface") or None
    minor_face = _attr(minor, "typeface") or None
    return major_face, minor_face


def _page_name(width_in: float, height_in: float) -> str:
    candidates = {
        "letter": (8.5, 11.0),
        "a4": (8.27, 11.69),
        "legal": (8.5, 14.0),
    }
    best = min(candidates, key=lambda name: abs(candidates[name][0] - width_in) + abs(candidates[name][1] - height_in))
    return best


def extract_docx_theme(path: Path, *, use_normal_style: bool = False) -> dict[str, Any]:
    result: dict[str, Any] = {
        "source": str(path),
        "font": "Calibri",
        "heading_font": "Calibri Light",
        "body_size_pt": 11.0,
        "accent": "#2563EB",
        "accent2": "#0F766E",
        "text": "#111827",
        "muted": "#6B7280",
        "background": "#FFFFFF",
        "page_size": "letter",
        "page_width_in": 8.5,
        "page_height_in": 11.0,
        "margins_in": [1.0, 1.0, 1.0, 1.0],
    }
    with zipfile.ZipFile(path) as zf:
        theme = _xml(zf, "word/theme/theme1.xml")
        if theme is not None:
            major, minor = _scheme_fonts(theme)
            result["heading_font"] = major or result["heading_font"]
            result["font"] = minor or result["font"]
            colors = _scheme_colors(theme)
            result["accent"] = colors.get("accent1", result["accent"])
            result["accent2"] = colors.get("accent2", result["accent2"])
            result["text"] = colors.get("dk1", result["text"])
            result["background"] = colors.get("lt1", result["background"])
            result["muted"] = colors.get("dk2", result["muted"])
            result["palette"] = palette(result["accent"])

        styles = _xml(zf, "word/styles.xml")
        defaults = _descend(styles, "docDefaults", "rPrDefault", "rPr")
        fonts = _descend(defaults, "rFonts")
        face = _attr(fonts, "ascii") or _attr(fonts, "hAnsi")
        if face:
            result["font"] = face
        size = _attr(defaults, "sz")
        if size:
            try:
                result["body_size_pt"] = float(size) / 2
            except ValueError:
                pass

        # A PDF has no Word style cascade. Resolve explicit Normal overrides
        # here, while native Word generation still uses its own style sheet.
        if use_normal_style:
            normal = next((
                style for style in _children(styles, "style")
                if _attr(style, "type") == "paragraph" and _attr(style, "styleId") == "Normal"
            ), None)
            props = _descend(normal, "rPr")
            faces = _descend(props, "rFonts")
            if not (_attr(faces, "asciiTheme") or _attr(faces, "hAnsiTheme")):
                names = {_attr(faces, "ascii"), _attr(faces, "hAnsi")} - {None, ""}
                if len(names) == 1:
                    name = names.pop().strip()
                    if name and not any(char in name for char in "/\\:"):
                        result["font"] = name
            half_points = _attr(_descend(props, "sz"), "val") or ""
            if half_points.isdecimal() and len(half_points) <= 3 and 12 <= int(half_points) <= 72:
                result["body_size_pt"] = int(half_points) / 2

        document = _xml(zf, "word/document.xml")
        sect = _descend(document, "body", "sectPr")
        pg_sz = _descend(sect, "pgSz")
        width_tw = _attr(pg_sz, "w")
        height_tw = _attr(pg_sz, "h")
        if width_tw and height_tw:
            width_in = float(width_tw) / 1440
            height_in = float(height_tw) / 1440
            result["page_width_in"] = round(width_in, 2)
            result["page_height_in"] = round(height_in, 2)
            result["page_size"] = _page_name(width_in, height_in)
        pg_mar = _descend(sect, "pgMar")
        if pg_mar is not None:
            margins = []
            for side in ("top", "right", "bottom", "left"):
                raw = _attr(pg_mar, side)
                margins.append(round(float(raw) / 1440, 2) if raw else 1.0)
            result["margins_in"] = margins
    result["text_on_accent"] = contrast_text(result["accent"])
    result["surface"] = lighten(result["accent"], 0.92)
    result["border"] = "#D9D9D9"
    result["muted_fill"] = "#F3F4F6"
    return result


def extract_pptx_theme(path: Path) -> dict[str, Any]:
    result: dict[str, Any] = {
        "source": str(path),
        "font": "Aptos",
        "heading_font": "Aptos Display",
        "body_size_pt": 16.0,
        "accent": "#C43E1C",
        "accent2": "#0F766E",
        "text": "#111827",
        "muted": "#6B7280",
        "background": "#FFFFFF",
        "slide_width_in": 13.333,
        "slide_height_in": 7.5,
        "page_size": "custom",
        "margins_in": [0.6, 0.75, 0.55, 0.75],
    }
    with zipfile.ZipFile(path) as zf:
        theme = _xml(zf, "ppt/theme/theme1.xml")
        if theme is not None:
            major, minor = _scheme_fonts(theme)
            result["heading_font"] = major or result["heading_font"]
            result["font"] = minor or result["font"]
            colors = _scheme_colors(theme)
            result["accent"] = colors.get("accent1", result["accent"])
            result["accent2"] = colors.get("accent2", result["accent2"])
            result["text"] = colors.get("dk1", result["text"])
            result["background"] = colors.get("lt1", result["background"])
            result["muted"] = colors.get("dk2", result["muted"])

        pres = _xml(zf, "ppt/presentation.xml")
        # Generated slides use explicit run styles. Their Office master can still
        # carry the stock palette, so prefer the theme saved by _remember_theme.
        if pres is not None:
            recorded = pres.find(
                f"{{{P_NS}}}extLst/{{{P_NS}}}ext"
                "[@uri='{CDDEFFB0-B10F-401D-A36A-46D3E1372B6D}']/{urn:artifact-runtime:presentation}theme"
            )
            if recorded is not None and recorded.text:
                from artifact_runtime.specs import DeckTheme

                try:
                    saved = DeckTheme.model_validate_json(recorded.text)
                except ValueError:
                    pass  # An unusable optional extension leaves the native Office theme intact.
                else:
                    result.update(saved.model_dump(
                        include={"font", "heading_font", "body_size_pt", "title_size_pt",
                                 "accent", "accent2", "text", "muted", "background"},
                        exclude_none=True, exclude_unset=True,
                    ))
        size = _descend(pres, "sldSz")
        cx = _attr(size, "cx")
        cy = _attr(size, "cy")
        if cx and cy:
            width = float(cx) / 914400
            height = float(cy) / 914400
            result["slide_width_in"] = round(width, 3)
            result["slide_height_in"] = round(height, 3)
    result["palette"] = palette(result["accent"])
    result["text_on_accent"] = contrast_text(result["accent"])
    result["surface"] = lighten(result["accent"], 0.92)
    result["border"] = "#E5E7EB"
    result["muted_fill"] = "#F3F4F6"
    return result


def extract_xlsx_theme(path: Path) -> dict[str, Any]:
    result: dict[str, Any] = {
        "source": str(path),
        "font": "Calibri",
        "heading_font": "Calibri",
        "body_size_pt": 11.0,
        "accent": "#107C41",
        "accent2": "#0F766E",
        "text": "#111827",
        "muted": "#6B7280",
        "background": "#FFFFFF",
        "page_size": "a4",
        "margins_in": [0.4, 0.4, 0.4, 0.4],
    }
    with zipfile.ZipFile(path) as zf:
        theme = _xml(zf, "xl/theme/theme1.xml")
        major, minor = _scheme_fonts(theme)
        if theme is not None:
            result["heading_font"] = major or result["heading_font"]
            result["font"] = minor or result["font"]
            colors = _scheme_colors(theme)
            result["accent"] = colors.get("accent1", result["accent"])
            result["accent2"] = colors.get("accent2", result["accent2"])
            result["text"] = colors.get("dk1", result["text"])
            result["background"] = colors.get("lt1", result["background"])
            result["muted"] = colors.get("dk2", result["muted"])

        styles = _xml(zf, "xl/styles.xml")
        fonts = _children(_descend(styles, "fonts"), "font")
        if fonts:
            # A scheme-bound font can carry a stale cached name (e.g. Calibri).
            # Explicit font names still win when there is no scheme binding.
            scheme = _attr(_descend(fonts[0], "scheme"), "val")
            bound_face = {"major": major, "minor": minor}.get(scheme)
            result["font"] = bound_face or _attr(_descend(fonts[0], "name"), "val") or result["font"]
            size = _descend(fonts[0], "sz")
            if size is not None:
                try:
                    result["body_size_pt"] = float(_attr(size, "val") or 11)
                except ValueError:
                    pass
    result["palette"] = palette(result["accent"])
    result["text_on_accent"] = contrast_text(result["accent"])
    result["surface"] = lighten(result["accent"], 0.9)
    result["border"] = "#D9D9D9"
    result["muted_fill"] = "#F3F4F6"
    return result


def _pdf_text_styles(path: Path) -> dict[str, Any]:
    """Sample the cover and first body page. Never use a PDF font name as a path."""
    import re
    from collections import Counter

    import pdfplumber

    from artifact_runtime.common.colors import rgb_to_hex
    from artifact_runtime.common.textfit import FONT_MAP

    families = {name.replace(" ", ""): name.title() for name in FONT_MAP}
    families.update({"helvetica": "Helvetica", "times": "Times", "courier": "Courier",
                     "segoeui": "Segoe UI", "dejavusans": "DejaVu Sans"})
    body, headings, accents = Counter(), Counter(), Counter()
    with pdfplumber.open(path, pages=[1, 2]) as pdf:
        for page in pdf.pages:
            for char in page.chars:
                if not char["text"].strip() or not char["upright"]:
                    continue
                # Embedded subsets use names such as AAAAAA+Arial-BoldMT.
                name = char["fontname"].split("+")[-1].lower().replace(" ", "")
                size = round(char["size"], 1)
                family = families.get(re.sub(r"[-,]?(regular|roman|bold|italic|oblique)?(mt)?$", "", name))
                if family and 7 <= size <= 16 and "bold" not in name:
                    body[family, size] += 1
                if size >= 14 or "bold" in name:
                    if family:
                        headings[family] += 1
                    rgb = char.get("non_stroking_color")
                    if isinstance(rgb, (tuple, list)) and len(rgb) == 3 and max(rgb) - min(rgb) >= 0.2:
                        accents[rgb_to_hex(tuple(v * 255 for v in rgb))] += 1

    styles: dict[str, Any] = {}
    if body:
        styles["font"], styles["body_size_pt"] = body.most_common(1)[0][0]
    if headings or body:
        styles["heading_font"] = headings.most_common(1)[0][0] if headings else styles["font"]
    if accents:
        styles["accent"] = accents.most_common(1)[0][0]
        styles["palette"] = palette(styles["accent"])
    return styles


def extract_pdf_theme(path: Path) -> dict[str, Any]:
    from pypdf import PdfReader

    reader = PdfReader(str(path))
    first = reader.pages[0]
    width = float(first.mediabox.width) / 72
    height = float(first.mediabox.height) / 72
    result: dict[str, Any] = {
        "source": str(path),
        "font": "Helvetica",
        "heading_font": "Helvetica-Bold",
        "body_size_pt": 10.5,
        "accent": "#2563EB",
        "accent2": "#0F766E",
        "text": "#111827",
        "muted": "#6B7280",
        "background": "#FFFFFF",
        "page_size": _page_name(width, height),
        "page_width_in": round(width, 2),
        "page_height_in": round(height, 2),
        "margins_in": [0.9, 0.9, 0.9, 0.9],
        "pages": len(reader.pages),
        "palette": palette("#2563EB"),
    }
    meta = reader.metadata or {}
    result["title"] = str(meta.get("/Title", "") or "")
    result["author"] = str(meta.get("/Author", "") or "")
    try:
        result.update(_pdf_text_styles(path))
    except (ValueError, TypeError, KeyError, IndexError, OSError):
        # Metadata and page size are still usable for a PDF without readable text.
        pass
    return result


def extract_image_theme(path: Path) -> dict[str, Any]:
    with Image.open(path) as image:
        image = image.convert("RGB")
        image.thumbnail((160, 160))
        quantized = image.quantize(colors=8, method=Image.Quantize.MEDIANCUT)
        raw_palette = quantized.getpalette() or []
        counts = sorted(quantized.getcolors() or [], reverse=True)
        colors: list[str] = []
        for _count, index in counts:
            r, g, b = raw_palette[index * 3 : index * 3 + 3]
            colors.append(f"#{r:02X}{g:02X}{b:02X}")
        width, height = image.size
    colors = [color for color in colors if color not in {"#FFFFFF", "#000000"}]
    accent = colors[0] if colors else "#2563EB"
    return {
        "source": str(path),
        "palette": colors[:6] or palette(accent),
        "accent": accent,
        "accent2": colors[1] if len(colors) > 1 else darken(accent, 0.2),
        "background": "#FFFFFF",
        "text": "#111827",
        "muted": "#6B7280",
        "sample_width": width,
        "sample_height": height,
    }


def extract_theme(path: Path, kind: str | None = None) -> dict[str, Any]:
    path = path.expanduser().resolve()
    if not path.exists():
        raise ArtifactError(f"File not found: {path}", code="file_not_found")
    suffix = path.suffix.lower()
    if kind == "document" or suffix == ".docx":
        return extract_docx_theme(path, use_normal_style=True)
    if kind == "presentation" or suffix == ".pptx":
        return extract_pptx_theme(path)
    if kind == "spreadsheet" or suffix in {".xlsx", ".xlsm"}:
        return extract_xlsx_theme(path)
    if kind == "pdf" or suffix == ".pdf":
        return extract_pdf_theme(path)
    if suffix in {".png", ".jpg", ".jpeg", ".webp", ".bmp"}:
        return extract_image_theme(path)
    raise ArtifactError(
        f"Cannot extract a theme from {path.name}. Supported: docx, pptx, xlsx, pdf, images.",
        code="unsupported_theme_source",
    )


def theme_fields(extracted: dict[str, Any]) -> dict[str, Any]:
    """Keep only keys accepted by the pydantic Theme model."""
    allowed = {
        "font",
        "heading_font",
        "body_size_pt",
        "accent",
        "accent2",
        "text",
        "muted",
        "background",
        "page_size",
        "margins_in",
        "slide_width_in",
        "slide_height_in",
        "title_size_pt",
    }
    payload = {key: value for key, value in extracted.items() if key in allowed}
    if payload.get("page_size") == "custom":
        payload.pop("page_size", None)
    return payload
