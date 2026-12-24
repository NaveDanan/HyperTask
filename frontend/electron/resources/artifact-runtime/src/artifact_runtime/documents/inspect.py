from __future__ import annotations

import re
import zipfile
from collections import Counter
from pathlib import Path

from docx import Document

from artifact_runtime.common.verify import Report
from artifact_runtime.documents.edit import extract_comments, tracked_change_counts
from artifact_runtime.errors import ArtifactError

PLACEHOLDER_RE = re.compile(r"\{\{|TBD|TODO|Lorem ipsum", re.IGNORECASE)


def _section_info(section) -> dict:
    def inches(value):
        return round(value.inches, 2) if value is not None else None

    return {
        "page_width_in": inches(section.page_width),
        "page_height_in": inches(section.page_height),
        "margins_in": {
            "top": inches(section.top_margin),
            "right": inches(section.right_margin),
            "bottom": inches(section.bottom_margin),
            "left": inches(section.left_margin),
        },
        "header": " ".join(p.text for p in section.header.paragraphs).strip(),
        "footer": " ".join(p.text for p in section.footer.paragraphs).strip(),
    }


def inspect_document(path: Path) -> dict:
    source = path.expanduser().resolve()
    if not source.exists():
        raise ArtifactError(f"Document not found: {source}", code="file_not_found")
    doc = Document(str(source))
    core = doc.core_properties

    styles: Counter[str] = Counter()
    headings = []
    words = 0
    for paragraph in doc.paragraphs:
        style_name = paragraph.style.name if paragraph.style is not None else ""
        styles[style_name] += 1
        text = paragraph.text.strip()
        words += len(re.findall(r"\b\w+\b", text))
        match = re.fullmatch(r"Heading (\d)", style_name)
        if match:
            headings.append({"level": int(match.group(1)), "text": text})
        elif style_name == "Title" and text:
            headings.append({"level": 0, "text": text})

    tables = []
    for table in doc.tables:
        header = [cell.text.strip() for cell in table.rows[0].cells] if table.rows else []
        for row in table.rows:
            for cell in row.cells:
                words += len(re.findall(r"\b\w+\b", cell.text))
        tables.append(
            {
                "rows": len(table.rows),
                "columns": len(table.columns),
                "header": header,
            }
        )

    images = []
    for shape in doc.inline_shapes:
        doc_pr = shape._inline.docPr
        images.append(
            {
                "width_in": round(shape.width.inches, 2) if shape.width else None,
                "height_in": round(shape.height.inches, 2) if shape.height else None,
                "alt": doc_pr.get("descr") or "",
                "title": doc_pr.get("title") or "",
            }
        )

    fields = 0
    with zipfile.ZipFile(source) as zf:
        if "word/document.xml" in zf.namelist():
            xml = zf.read("word/document.xml").decode("utf-8", errors="ignore")
            fields = xml.count("w:instrText")

    issues = []
    text_for_scan = "\n".join(paragraph.text for paragraph in doc.paragraphs)
    if not core.title and not any(item["level"] == 0 for item in headings):
        issues.append({"severity": "warning", "message": "No document title is set."})
    if not doc.paragraphs and not doc.tables:
        issues.append({"severity": "error", "message": "Document has no body content."})
    previous = None
    for heading in headings:
        if not heading["text"]:
            issues.append({"severity": "warning", "message": f"Empty heading at level {heading['level']}."})
        if heading["level"] and previous and heading["level"] - previous > 1:
            issues.append(
                {
                    "severity": "warning",
                    "message": f"Heading level jumps from {previous} to {heading['level']}.",
                }
            )
        if heading["level"]:
            previous = heading["level"]
    for index, image in enumerate(images, start=1):
        if not image["alt"]:
            issues.append({"severity": "warning", "message": f"Image {index} has no alt text."})
    if PLACEHOLDER_RE.search(text_for_scan):
        issues.append({"severity": "warning", "message": "Placeholder text such as TODO or {{...}} is present."})

    comments = extract_comments(source)
    tracked = tracked_change_counts(source)
    if comments:
        issues.append({"severity": "warning", "message": f"{len(comments)} comment(s) remain in the file."})
    if tracked["insertions"] or tracked["deletions"]:
        issues.append(
            {
                "severity": "warning",
                "message": f"Tracked changes remain: {tracked['insertions']} insertion(s), {tracked['deletions']} deletion(s).",
            }
        )

    return {
        "ok": True,
        "file": str(source),
        "bytes": source.stat().st_size,
        "metadata": {
            "title": core.title or "",
            "author": core.author or "",
            "subject": core.subject or "",
            "keywords": core.keywords or "",
            "created": str(core.created) if core.created else None,
            "modified": str(core.modified) if core.modified else None,
        },
        "sections": [_section_info(section) for section in doc.sections],
        "headings": headings,
        "styles": dict(styles),
        "tables": tables,
        "images": images,
        "comments": comments,
        "tracked_changes": tracked,
        "fields": fields,
        "word_count": words,
        "issues": issues,
    }


def verify_document(path: Path, *, outdir: Path | None = None, dpi: int = 144) -> dict:
    source = path.expanduser().resolve()
    report = Report(str(source))
    try:
        info = inspect_document(source)
    except Exception as exc:  # noqa: BLE001
        report.error("document_opens", str(exc))
        return report.as_dict()

    report.check("document_opens", True, "python-docx opened the file")
    report.check("has_title", bool(info["metadata"]["title"]), info["metadata"]["title"] or "no title")
    report.check(
        "has_content",
        bool(info["headings"] or info["tables"] or info["word_count"]),
        f"{info['word_count']} words, {len(info['tables'])} table(s)",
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
        rendered = render_artifact(source, target, kind="docx", dpi=dpi, keep_pdf=False)
        page_report = verify_pages(rendered["pages"])
        report.add_page_checks(rendered["pages"], page_report["warnings"])
        report.check("render_backend", True, rendered["backend"])
        report.extra["render"] = {
            "ok": True,
            "backend": rendered["backend"],
            "page_count": rendered["page_count"],
            "outdir": rendered["outdir"],
        }
    except Exception as exc:  # noqa: BLE001
        report.error("render", f"{exc}. Visual verification did not run.")
    return report.as_dict()
