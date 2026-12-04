"""PDF page operations and form filling."""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any

from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, NameObject

from artifact_runtime.common.files import ensure_parent
from artifact_runtime.errors import ArtifactError
from artifact_runtime.pdf.inspect import form_fields

RANGE_RE = re.compile(r"^\s*(\d+)\s*(?:-\s*(\d+))?\s*$")


def _atomic_write(writer: PdfWriter, output: Path) -> None:
    output = output.expanduser().resolve()
    ensure_parent(output)
    temp = output.with_name(output.stem + ".building" + output.suffix)
    try:
        with open(temp, "wb") as handle:
            writer.write(handle)
        os.replace(temp, output)
    finally:
        temp.unlink(missing_ok=True)


def _load(path: Path) -> PdfReader:
    source = path.expanduser().resolve()
    if not source.exists():
        raise ArtifactError(f"PDF not found: {source}", code="file_not_found")
    try:
        reader = PdfReader(str(source))
    except Exception as exc:  # noqa: BLE001
        raise ArtifactError(f"Cannot open PDF: {source}", code="invalid_pdf") from exc
    if reader.is_encrypted:
        try:
            reader.decrypt("")
        except Exception:  # noqa: BLE001
            raise ArtifactError(
                f"{source.name} is encrypted. Decrypt it before editing pages.",
                code="encrypted_pdf",
            ) from None
    return reader


def parse_page_groups(spec: str | None, total: int) -> list[list[int]]:
    """Parse '1-3,5' into groups of zero-based page indices."""
    if not spec or not spec.strip() or spec.strip().lower() == "all":
        return [[index] for index in range(total)]
    groups: list[list[int]] = []
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        match = RANGE_RE.match(part)
        if not match:
            raise ArtifactError(
                f"Invalid page range '{part}'. Use 1-based pages such as 1-3,5.",
                code="invalid_page_range",
            )
        start = int(match.group(1))
        end = int(match.group(2) or start)
        if start < 1 or end < start or end > total:
            raise ArtifactError(
                f"Page range '{part}' is outside 1-{total}.",
                code="invalid_page_range",
            )
        groups.append(list(range(start - 1, end)))
    if not groups:
        raise ArtifactError("No valid page ranges were provided.", code="invalid_page_range")
    return groups


def merge_pdfs(inputs: list[Path], output: Path) -> dict[str, Any]:
    paths = [path.expanduser().resolve() for path in inputs]
    if len(paths) < 2:
        raise ArtifactError("Provide at least two PDFs to merge.", code="invalid_input")
    writer = PdfWriter()
    sources = []
    for path in paths:
        reader = _load(path)
        writer.append(reader)
        sources.append({"path": str(path), "pages": len(reader.pages)})
    _atomic_write(writer, output)
    output = output.expanduser().resolve()
    return {
        "ok": True,
        "output": str(output),
        "bytes": output.stat().st_size,
        "pages": len(writer.pages),
        "sources": sources,
    }


def split_pdf(path: Path, outdir: Path, pages: str | None = None) -> dict[str, Any]:
    reader = _load(path)
    total = len(reader.pages)
    if total == 0:
        raise ArtifactError("The PDF has no pages.", code="invalid_pdf")
    groups = parse_page_groups(pages, total)
    outdir = outdir.expanduser().resolve()
    outdir.mkdir(parents=True, exist_ok=True)
    stem = path.expanduser().resolve().stem
    files = []
    used_names: set[str] = set()
    for group in groups:
        writer = PdfWriter()
        for index in group:
            writer.add_page(reader.pages[index])
        if len(group) == 1:
            name = f"{stem}-page-{group[0] + 1:04d}.pdf"
        else:
            name = f"{stem}-pages-{group[0] + 1:04d}-{group[-1] + 1:04d}.pdf"
        candidate = outdir / name
        counter = 2
        while candidate.name in used_names or candidate.exists():
            candidate = outdir / f"{Path(name).stem}-{counter}.pdf"
            counter += 1
        used_names.add(candidate.name)
        _atomic_write(writer, candidate)
        files.append(
            {
                "path": str(candidate),
                "pages": [index + 1 for index in group],
                "bytes": candidate.stat().st_size,
            }
        )
    return {
        "ok": True,
        "input": str(path.expanduser().resolve()),
        "outdir": str(outdir),
        "source_pages": total,
        "files": files,
    }


def extract_text(path: Path, *, pages: str | None = None, out: Path | None = None) -> dict[str, Any]:
    reader = _load(path)
    total = len(reader.pages)
    groups = parse_page_groups(pages, total)
    selected = [index for group in groups for index in group]
    seen: set[int] = set()
    ordered = []
    for index in selected:
        if index not in seen:
            seen.add(index)
            ordered.append(index)
    results = []
    chunks = []
    for index in ordered:
        try:
            text = reader.pages[index].extract_text() or ""
        except Exception:  # noqa: BLE001
            text = ""
        results.append({"page": index + 1, "characters": len(text), "text": text})
        chunks.append(f"===== Page {index + 1} =====\n\n{text.strip()}")
    combined = "\n\n".join(chunks).strip() + "\n"
    output = None
    if out:
        out = out.expanduser().resolve()
        ensure_parent(out)
        out.write_text(combined, encoding="utf-8")
        output = str(out)
    return {
        "ok": True,
        "input": str(path.expanduser().resolve()),
        "output": output,
        "pages": results,
        "characters": sum(item["characters"] for item in results),
        "text": combined if out is None else None,
    }


def rotate_pdf(path: Path, degrees: int, *, pages: str | None = None, out: Path | None = None) -> dict[str, Any]:
    reader = _load(path)
    total = len(reader.pages)
    normalized = degrees % 360
    if normalized == 0:
        raise ArtifactError("Rotation must not be a multiple of 360 degrees.", code="invalid_rotation")
    groups = parse_page_groups(pages, total)
    selected = {index for group in groups for index in group}
    writer = PdfWriter(clone_from=reader)
    for index, page in enumerate(writer.pages):
        if index in selected:
            page.rotate(normalized)
    target = out or path.expanduser().resolve()
    _atomic_write(writer, target)
    target = target.expanduser().resolve()
    return {
        "ok": True,
        "input": str(path.expanduser().resolve()),
        "output": str(target),
        "bytes": target.stat().st_size,
        "degrees": normalized,
        "pages": [index + 1 for index in sorted(selected)],
    }


def _normalize_value(field: dict[str, Any], value: Any) -> Any:
    if value is None:
        return None
    if field["type"] in {"checkbox", "radio"}:
        if isinstance(value, bool):
            return "/Yes" if value else "/Off"
        text = str(value)
        return text if text.startswith("/") else f"/{text}"
    if field["type"] == "choice" and isinstance(value, list):
        return [str(item) for item in value]
    if isinstance(value, bool):
        return "Yes" if value else "No"
    return str(value)


def fill_form(
    path: Path,
    data: dict[str, Any],
    out: Path,
    *,
    flatten: bool = False,
) -> dict[str, Any]:
    source = path.expanduser().resolve()
    reader = _load(source)
    fields = {field["name"]: field for field in form_fields(source)}
    if not fields:
        raise ArtifactError(
            f"{source.name} has no fillable form fields. Run `artifacts pdf inspect` to confirm.",
            code="no_form_fields",
        )
    unknown = sorted(set(data) - set(fields))
    normalized: dict[str, Any] = {}
    for name, value in data.items():
        field = fields.get(name)
        if field is None:
            continue
        clean = _normalize_value(field, value)
        if clean is None:
            continue
        normalized[name] = clean
    if not normalized:
        raise ArtifactError(
            "No supplied keys matched a form field. Check the field names from `pdf inspect`.",
            code="no_matching_fields",
            details={"available": sorted(fields), "unknown": unknown},
        )

    writer = PdfWriter(clone_from=reader)
    if flatten:
        # pypdf names flattened appearance XObjects from the field name, so a radio group
        # with several widgets reuses one name and draws the first widget's state twice.
        # Give every appearance stream a unique resource name.
        import itertools

        original_add_apstream = writer._add_apstream_object
        counter = itertools.count(1)

        def add_unique_apstream(page, stream, name, x_offset, y_offset):
            original_add_apstream(
                page, stream, f"{name}__flatten_{next(counter)}", x_offset, y_offset
            )

        writer._add_apstream_object = add_unique_apstream  # type: ignore[method-assign]
    writer.update_page_form_field_values(
        None,
        normalized,
        auto_regenerate=True,
        flatten=flatten,
    )
    if flatten:
        for page in writer.pages:
            if "/Annots" not in page:
                continue
            remaining = []
            for annot in page["/Annots"]:
                try:
                    obj = annot.get_object()
                except Exception:  # noqa: BLE001
                    continue
                if str(obj.get("/Subtype", "")) != "/Widget":
                    remaining.append(annot)
            if remaining:
                page[NameObject("/Annots")] = ArrayObject(remaining)
            else:
                del page["/Annots"]
        if "/AcroForm" in writer._root_object:
            del writer._root_object["/AcroForm"]

    target = out.expanduser().resolve()
    _atomic_write(writer, target)
    return {
        "ok": True,
        "input": str(source),
        "output": str(target),
        "bytes": target.stat().st_size,
        "flattened": flatten,
        "fields_filled": sorted(normalized),
        "fields_missing": unknown,
        "field_count": len(fields),
    }
