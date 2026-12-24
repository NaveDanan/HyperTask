"""PDF inspection and verification."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from pypdf import PdfReader

from artifact_runtime.common.verify import Report
from artifact_runtime.errors import ArtifactError

TEXT_MIN_CHARS = 20


def _json_value(value: Any) -> Any:
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    if isinstance(value, (list, tuple)):
        return [_json_value(item) for item in value]
    if isinstance(value, dict):
        return {str(key): _json_value(item) for key, item in value.items()}
    return str(value)


def _field_type(field: dict[str, Any]) -> str:
    kind = str(field.get("/FT", "") or "")
    flags = int(field.get("/Ff", 0) or 0)
    if kind == "/Tx":
        return "text"
    if kind == "/Ch":
        return "choice"
    if kind == "/Sig":
        return "signature"
    if kind == "/Btn":
        if flags & 0x8000:
            return "radio"
        if flags & 0x4000:
            return "pushbutton"
        return "checkbox"
    return "unknown"


def form_fields(path: Path) -> list[dict[str, Any]]:
    source = path.expanduser().resolve()
    try:
        reader = PdfReader(str(source))
    except Exception as exc:  # noqa: BLE001 - pypdf raises several types
        raise ArtifactError(f"Cannot open PDF: {source}", code="invalid_pdf") from exc
    if reader.is_encrypted:
        try:
            reader.decrypt("")
        except Exception:  # noqa: BLE001
            raise ArtifactError(
                "The PDF is encrypted and needs a password before forms can be read.",
                code="encrypted_pdf",
            ) from None
    raw = reader.get_fields() or {}
    fields: list[dict[str, Any]] = []
    for name, field in raw.items():
        payload = field.get_object() if hasattr(field, "get_object") else field
        payload = dict(payload)
        options = payload.get("/Opt")
        if options is None:
            options = payload.get("/_States_")
        if options is not None:
            options = [_json_value(item) for item in options]
        fields.append(
            {
                "name": str(name),
                "type": _field_type(payload),
                "value": _json_value(payload.get("/V")),
                "default": _json_value(payload.get("/DV")),
                "required": bool(int(payload.get("/Ff", 0) or 0) & 0x02),
                "read_only": bool(int(payload.get("/Ff", 0) or 0) & 0x01),
                "options": options,
                "tooltip": _json_value(payload.get("/TU")),
            }
        )
    return fields


def _collect_fonts(resources: Any, seen: set[str], depth: int = 0) -> None:
    if resources is None or depth > 4:
        return
    try:
        resources = resources.get_object()
    except Exception:  # noqa: BLE001
        return
    fonts = resources.get("/Font")
    if fonts:
        try:
            fonts = fonts.get_object()
        except Exception:  # noqa: BLE001
            fonts = None
        if isinstance(fonts, dict):
            for font in fonts.values():
                try:
                    font = font.get_object()
                    base = str(font.get("/BaseFont", "") or "")
                except Exception:  # noqa: BLE001
                    continue
                if base:
                    seen.add(base.lstrip("/"))
    xobjects = resources.get("/XObject")
    if xobjects:
        try:
            xobjects = xobjects.get_object()
        except Exception:  # noqa: BLE001
            xobjects = None
        if isinstance(xobjects, dict):
            for obj in xobjects.values():
                try:
                    obj = obj.get_object()
                except Exception:  # noqa: BLE001
                    continue
                if str(obj.get("/Subtype", "")) == "/Form":
                    _collect_fonts(obj.get("/Resources"), seen, depth + 1)


def _count_images(resources: Any, depth: int = 0) -> int:
    if resources is None or depth > 4:
        return 0
    try:
        resources = resources.get_object()
    except Exception:  # noqa: BLE001
        return 0
    count = 0
    xobjects = resources.get("/XObject")
    if xobjects:
        try:
            xobjects = xobjects.get_object()
        except Exception:  # noqa: BLE001
            xobjects = None
        if isinstance(xobjects, dict):
            for obj in xobjects.values():
                try:
                    obj = obj.get_object()
                except Exception:  # noqa: BLE001
                    continue
                subtype = str(obj.get("/Subtype", ""))
                if subtype == "/Image":
                    count += 1
                elif subtype == "/Form":
                    count += _count_images(obj.get("/Resources"), depth + 1)
    return count


def inspect_pdf(path: Path, *, max_text_pages: int = 60) -> dict[str, Any]:
    source = path.expanduser().resolve()
    if not source.exists():
        raise ArtifactError(f"PDF not found: {source}", code="file_not_found")
    try:
        reader = PdfReader(str(source))
    except Exception as exc:  # noqa: BLE001
        raise ArtifactError(f"Cannot open PDF: {source}", code="invalid_pdf") from exc

    encrypted = bool(reader.is_encrypted)
    if encrypted:
        try:
            reader.decrypt("")
        except Exception:  # noqa: BLE001
            return {
                "ok": True,
                "file": str(source),
                "bytes": source.stat().st_size,
                "encrypted": True,
                "pages": 0,
                "page_sizes": [],
                "metadata": {},
                "text": {"characters": 0, "words": 0, "pages_with_text": 0},
                "fonts": [],
                "images": 0,
                "forms": {"has_fields": False, "field_count": 0, "fields": []},
                "issues": [
                    {
                        "severity": "error",
                        "message": "The PDF is encrypted and could not be opened with an empty password.",
                    }
                ],
            }

    pages = list(reader.pages)
    metadata = reader.metadata or {}
    sizes = []
    fonts: set[str] = set()
    images = 0
    characters = 0
    words = 0
    pages_with_text = 0
    page_text: list[dict[str, Any]] = []

    for index, page in enumerate(pages, start=1):
        width = round(float(page.mediabox.width) / 72, 2)
        height = round(float(page.mediabox.height) / 72, 2)
        sizes.append(
            {
                "page": index,
                "width_in": width,
                "height_in": height,
                "orientation": "landscape" if width > height else "portrait",
            }
        )
        _collect_fonts(page.get("/Resources"), fonts)
        images += _count_images(page.get("/Resources"))
        if index <= max_text_pages:
            try:
                text = page.extract_text() or ""
            except Exception:  # noqa: BLE001
                text = ""
            char_count = len(text.strip())
            word_count = len(re.findall(r"\b\w+\b", text))
            characters += char_count
            words += word_count
            if char_count >= TEXT_MIN_CHARS:
                pages_with_text += 1
            if char_count < TEXT_MIN_CHARS:
                page_text.append(
                    {
                        "page": index,
                        "characters": char_count,
                        "preview": re.sub(r"\s+", " ", text)[:120],
                    }
                )

    fields = form_fields(source)
    issues: list[dict[str, Any]] = []
    if not pages:
        issues.append({"severity": "error", "message": "The PDF has no pages."})
    unique_sizes = {(item["width_in"], item["height_in"]) for item in sizes}
    if len(unique_sizes) > 1:
        issues.append(
            {
                "severity": "warning",
                "message": f"Page sizes vary across the document ({len(unique_sizes)} distinct sizes).",
            }
        )
    if pages and characters == 0:
        issues.append(
            {
                "severity": "warning",
                "message": "No extractable text was found. The PDF may be a scan or entirely image-based.",
            }
        )
    sparse = [item for item in page_text if pages and len(page_text) < len(pages)]
    if sparse:
        issues.append(
            {
                "severity": "warning",
                "message": f"{len(sparse)} page(s) contain little or no extractable text.",
            }
        )

    return {
        "ok": True,
        "file": str(source),
        "bytes": source.stat().st_size,
        "encrypted": encrypted,
        "pages": len(pages),
        "page_sizes": sizes,
        "metadata": {
            "title": str(metadata.get("/Title", "") or ""),
            "author": str(metadata.get("/Author", "") or ""),
            "subject": str(metadata.get("/Subject", "") or ""),
            "creator": str(metadata.get("/Creator", "") or ""),
            "producer": str(metadata.get("/Producer", "") or ""),
            "creation_date": str(metadata.get("/CreationDate", "") or ""),
        },
        "text": {
            "characters": characters,
            "words": words,
            "pages_with_text": pages_with_text,
        },
        "sparse_pages": page_text,
        "fonts": sorted(fonts),
        "images": images,
        "forms": {
            "has_fields": bool(fields),
            "field_count": len(fields),
            "fields": fields,
        },
        "issues": issues,
    }


def verify_pdf(path: Path, *, outdir: Path | None = None, dpi: int = 144) -> dict[str, Any]:
    source = path.expanduser().resolve()
    report = Report(str(source))
    try:
        info = inspect_pdf(source)
    except Exception as exc:  # noqa: BLE001
        report.error("pdf_opens", str(exc))
        return report.as_dict()

    report.check("pdf_opens", True, "pypdf opened the file")
    report.check("has_pages", info["pages"] > 0, f"{info['pages']} page(s)")
    report.check(
        "has_text_or_images",
        info["text"]["characters"] > 0 or info["images"] > 0,
        f"{info['text']['words']} words, {info['images']} image(s)",
    )
    for issue in info["issues"]:
        if issue["severity"] == "error":
            report.error("structure", issue["message"])
        else:
            report.warn("structure", issue["message"])
    report.extra["inspection"] = info

    try:
        from artifact_runtime.common.render import render_artifact, verify_pages

        target = outdir or source.parent / ".render" / source.stem
        rendered = render_artifact(source, target, kind="pdf", dpi=dpi, keep_pdf=True)
        page_report = verify_pages(rendered["pages"])
        report.add_page_checks(rendered["pages"], page_report["warnings"])
        report.extra["render"] = {
            "ok": True,
            "backend": rendered["backend"],
            "page_count": rendered["page_count"],
            "outdir": rendered["outdir"],
        }
    except Exception as exc:  # noqa: BLE001
        report.error("render", f"{exc}. Visual verification did not run.")
    return report.as_dict()
