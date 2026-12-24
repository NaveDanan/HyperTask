from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from artifact_runtime.errors import ArtifactError
from artifact_runtime.version import __version__


def _json_default(value: Any) -> Any:
    if isinstance(value, Path):
        return str(value)
    if hasattr(value, "model_dump"):
        return value.model_dump()
    return str(value)


def _emit(payload: dict[str, Any], *, as_json: bool) -> None:
    if as_json:
        print(json.dumps(payload, indent=2, ensure_ascii=False, default=_json_default))
        return
    if payload.get("ok") is False:
        message = payload.get("error") or "Command failed"
        print(f"error: {message}", file=sys.stderr)
        for item in (
            payload.get("warnings", []) if isinstance(payload.get("warnings"), list) else []
        ):
            print(f"  warning: {item.get('detail') or item}", file=sys.stderr)
        return
    interesting = (
        "output",
        "file",
        "input",
        "outdir",
        "pdf",
        "backend",
        "pages",
        "page_count",
        "slides",
        "sheets",
        "documents",
        "replacements",
        "fields_filled",
        "bytes",
    )
    for key in interesting:
        if key in payload and payload[key] is not None:
            value = payload[key]
            if isinstance(value, list):
                print(f"{key}: {len(value)}")
            elif isinstance(value, dict):
                continue
            else:
                print(f"{key}: {value}")
    checks = payload.get("checks")
    if isinstance(checks, list):
        failed = [check for check in checks if not check.get("ok")]
        print(f"checks: {len(checks) - len(failed)} passed, {len(failed)} failed")
        for check in failed:
            print(f"  failed: {check.get('name')}: {check.get('detail', '')}")
    warnings = payload.get("warnings")
    if isinstance(warnings, list):
        for warning in warnings[:12]:
            print(f"  warning: {warning.get('detail', warning)}")
    issues = payload.get("issues")
    if isinstance(issues, list):
        for issue in issues[:12]:
            print(f"  {issue.get('severity', 'info')}: {issue.get('message', '')}")


def _replacements(values: list[str], json_path: Path | None = None) -> dict[str, str]:
    result: dict[str, str] = {}
    if json_path:
        from artifact_runtime.common.files import read_json

        raw = read_json(json_path)
        if not isinstance(raw, dict) or any(
            not isinstance(key, str) or not key or not isinstance(value, str)
            for key, value in raw.items()
        ):
            raise ArtifactError(
                "Replacement JSON must map nonempty text to text.", code="invalid_replacement"
            )
        result.update(raw)
    for value in values:
        if "=" not in value:
            raise ArtifactError(
                f"Invalid replacement '{value}'. Use --replace \"old=new\".",
                code="invalid_replacement",
            )
        old, new = value.split("=", 1)
        if not old:
            raise ArtifactError("Replacement keys cannot be empty.", code="invalid_replacement")
        result[old] = new
    return result


def _render_into(
    payload: dict[str, Any],
    source: Path,
    args: argparse.Namespace,
    *,
    kind: str,
) -> None:
    from artifact_runtime.common.render import render_artifact

    outdir = args.render_dir or source.parent / f"{source.stem}-render"
    try:
        payload["render"] = render_artifact(
            source,
            outdir,
            kind=kind,
            dpi=args.dpi,
            keep_pdf=True,
        )
    except Exception as exc:  # noqa: BLE001
        payload["render"] = {"ok": False, "error": str(exc)}
        payload.setdefault("warnings", []).append(
            {"name": "render", "detail": f"Artifact was created but rendering failed: {exc}"}
        )


def _render_command(args: argparse.Namespace, *, kind: str) -> dict[str, Any]:
    from artifact_runtime.common.render import render_artifact

    outdir = args.outdir or args.input.parent / f"{args.input.stem}-render"
    return render_artifact(args.input, outdir, kind=kind, dpi=args.dpi, keep_pdf=True)


def _verify_command(
    args: argparse.Namespace, verify: Callable[..., dict[str, Any]]
) -> dict[str, Any]:
    return verify(args.input, outdir=args.outdir, dpi=args.dpi)


def _add_render_options(parser: argparse.ArgumentParser, *, with_render: bool = True) -> None:
    if with_render:
        parser.add_argument(
            "--render", action="store_true", help="Render preview images after creating"
        )
        parser.add_argument("--render-dir", type=Path, help="Directory for preview PNGs")
        parser.add_argument("--dpi", type=int, default=144, help="Preview resolution (default 144)")
    else:
        parser.add_argument("--outdir", type=Path, help="Directory for preview PNGs")
        parser.add_argument("--dpi", type=int, default=144, help="Preview resolution (default 144)")


def _add_json(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--json", action="store_true", help="Emit machine-readable JSON")


def _add_create(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--spec", type=Path, required=True, help="JSON spec file")
    parser.add_argument("--out", type=Path, required=True, help="Output file")
    parser.add_argument("--template", type=Path, help="Optional template file")
    _add_render_options(parser)
    _add_json(parser)


def _add_file(parser: argparse.ArgumentParser, *, label: str = "input") -> None:
    parser.add_argument("--input", type=Path, required=True, help=f"{label.capitalize()} file")
    _add_json(parser)


# ---------------------------------------------------------------------------
# docx
# ---------------------------------------------------------------------------


def _docx(args: argparse.Namespace) -> dict[str, Any]:
    if args.docx_command == "create":
        from artifact_runtime.documents.build import build_document
        from artifact_runtime.specs import load_spec

        spec = load_spec(args.spec, "document")
        result = build_document(
            spec,
            args.out,
            template=args.template,
            base_dir=args.spec.resolve().parent,
        )
        if args.render:
            _render_into(result, args.out.resolve(), args, kind="docx")
        return result
    if args.docx_command == "edit":
        from artifact_runtime.common.hyper_office import hyper_edit_office

        replacements = _replacements(args.replace, args.replacements_json)
        metadata = {
            key: value
            for key, value in {
                "title": args.title,
                "author": args.author,
                "subject": args.subject,
            }.items()
            if value
        }
        if not replacements and not metadata:
            raise ArtifactError("Provide --replace or a metadata flag.", code="invalid_input")
        return hyper_edit_office(
            args.input,
            replacements,
            args.out or args.input,
            kind="docx",
            metadata=metadata,
            parts=args.part,
        )
    if args.docx_command == "blocks":
        from artifact_runtime.common.hyper_office_blocks import hyper_office_blocks

        return hyper_office_blocks(args.input, kind="docx")
    if args.docx_command == "apply-blocks":
        from artifact_runtime.common.hyper_office_blocks import hyper_apply_office_blocks

        return hyper_apply_office_blocks(
            args.input, json.loads(args.plan.read_text(encoding="utf-8")), args.out, kind="docx"
        )
    if args.docx_command == "check-layout":
        from artifact_runtime.common.hyper_office_layout import hyper_check_office_layout

        return hyper_check_office_layout(
            args.input, args.candidate, args.plan, args.outdir, kind="docx"
        )
    if args.docx_command == "extract":
        from artifact_runtime.common.hyper_office import hyper_extract_office_text

        return hyper_extract_office_text(args.input, kind="docx")
    if args.docx_command == "review":
        from artifact_runtime.common.hyper_word_review import hyper_word_review

        return hyper_word_review(args.input, args.source, mode=args.mode)
    if args.docx_command == "pages":
        from artifact_runtime.common.hyper_word_pages import hyper_word_pages

        return hyper_word_pages(args.input, args.source, timeout=args.timeout)
    if args.docx_command == "inspect":
        from artifact_runtime.documents.inspect import inspect_document

        return inspect_document(args.input)
    if args.docx_command == "render":
        return _render_command(args, kind="docx")
    if args.docx_command == "verify":
        from artifact_runtime.documents.inspect import verify_document

        return _verify_command(args, verify_document)
    if args.docx_command == "merge":
        from artifact_runtime.documents.edit import merge_documents

        return merge_documents(args.input, args.out)
    if args.docx_command == "comments":
        from artifact_runtime.documents.edit import extract_comments, strip_comments

        if args.strip:
            return strip_comments(args.input, args.out)
        comments = extract_comments(args.input)
        return {
            "ok": True,
            "file": str(args.input.resolve()),
            "comments": comments,
            "count": len(comments),
        }
    if args.docx_command == "accept-changes":
        from artifact_runtime.documents.edit import accept_tracked_changes

        return accept_tracked_changes(args.input, args.out)
    if args.docx_command == "theme":
        from artifact_runtime.theme import extract_theme

        return {"ok": True, "file": str(args.input.resolve()), "theme": extract_theme(args.input)}
    raise ArtifactError(f"Unknown docx command: {args.docx_command}")


# ---------------------------------------------------------------------------
# pdf
# ---------------------------------------------------------------------------


def _pdf(args: argparse.Namespace) -> dict[str, Any]:
    if args.pdf_command == "create":
        from artifact_runtime.pdf.build import build_pdf
        from artifact_runtime.specs import Theme, load_spec

        spec = load_spec(args.spec, "pdf")
        if args.template:
            from artifact_runtime.theme import extract_theme, theme_fields

            template = args.template.expanduser().resolve()
            if not template.exists():
                raise ArtifactError(f"Template not found: {template}", code="file_not_found")
            # A presentation can supply typography and colors, but slide dimensions
            # belong to DeckTheme and cannot be applied to a PDF page.
            extracted = theme_fields(extract_theme(template))
            inherited = {key: value for key, value in extracted.items() if key in Theme.model_fields}
            inherited.update(spec.theme.model_dump(exclude_unset=True, exclude_none=True))
            spec.theme = Theme.model_validate(inherited)
        result = build_pdf(spec, args.out, base_dir=args.spec.resolve().parent)
        if args.render:
            _render_into(result, args.out.resolve(), args, kind="pdf")
        return result
    if args.pdf_command == "inspect":
        from artifact_runtime.pdf.inspect import inspect_pdf

        return inspect_pdf(args.input)
    if args.pdf_command == "render":
        return _render_command(args, kind="pdf")
    if args.pdf_command == "verify":
        from artifact_runtime.pdf.inspect import verify_pdf

        return _verify_command(args, verify_pdf)
    if args.pdf_command == "fill":
        from artifact_runtime.common.files import read_json
        from artifact_runtime.pdf.ops import fill_form

        data = read_json(args.data)
        if not isinstance(data, dict):
            raise ArtifactError(
                "Form data must be a JSON object keyed by field name.", code="invalid_input"
            )
        return fill_form(args.input, data, args.out, flatten=args.flatten)
    if args.pdf_command == "merge":
        from artifact_runtime.pdf.ops import merge_pdfs

        return merge_pdfs(args.input, args.out)
    if args.pdf_command == "split":
        from artifact_runtime.pdf.ops import split_pdf

        return split_pdf(args.input, args.outdir, pages=args.pages)
    if args.pdf_command == "extract":
        from artifact_runtime.pdf.ops import extract_text

        return extract_text(args.input, pages=args.pages, out=args.out)
    if args.pdf_command == "rotate":
        from artifact_runtime.pdf.ops import rotate_pdf

        return rotate_pdf(args.input, args.degrees, pages=args.pages, out=args.out)
    if args.pdf_command == "theme":
        from artifact_runtime.theme import extract_theme

        return {"ok": True, "file": str(args.input.resolve()), "theme": extract_theme(args.input)}
    raise ArtifactError(f"Unknown pdf command: {args.pdf_command}")


# ---------------------------------------------------------------------------
# pptx
# ---------------------------------------------------------------------------


def _load_slides(path: Path):
    from artifact_runtime.common.files import read_json
    from artifact_runtime.specs import SlideSpec

    payload = read_json(path)
    if isinstance(payload, dict):
        payload = payload.get("slides")
    if not isinstance(payload, list) or not payload:
        raise ArtifactError(
            "Slide spec must be a non-empty array of slides or an object with a 'slides' array.",
            code="invalid_spec",
        )
    return [SlideSpec.model_validate(item) for item in payload]


def _pptx(args: argparse.Namespace) -> dict[str, Any]:
    if args.pptx_command == "create":
        from artifact_runtime.presentations.build import build_deck
        from artifact_runtime.specs import load_spec

        spec = load_spec(args.spec, "presentation")
        result = build_deck(
            spec,
            args.out,
            template=args.template,
            base_dir=args.spec.resolve().parent,
        )
        if args.render:
            _render_into(result, args.out.resolve(), args, kind="pptx")
        return result
    if args.pptx_command == "edit":
        from artifact_runtime.common.hyper_office import hyper_edit_office

        replacements = _replacements(args.replace, args.replacements_json)
        notes = []
        for value in args.notes:
            if "=" not in value:
                raise ArtifactError(
                    f"Invalid notes value '{value}'. Use --notes \"2=text\".",
                    code="invalid_input",
                )
            index, text = value.split("=", 1)
            notes.append((int(index), text))
        if not replacements and not notes:
            raise ArtifactError("Provide --replace or --notes.", code="invalid_input")
        return hyper_edit_office(
            args.input,
            replacements,
            args.out or args.input,
            kind="pptx",
            notes=notes,
            parts=args.part,
        )
    if args.pptx_command == "blocks":
        from artifact_runtime.common.hyper_office_blocks import hyper_office_blocks

        return hyper_office_blocks(args.input, kind="pptx")
    if args.pptx_command == "apply-blocks":
        from artifact_runtime.common.hyper_office_blocks import hyper_apply_office_blocks

        return hyper_apply_office_blocks(
            args.input, json.loads(args.plan.read_text(encoding="utf-8")), args.out, kind="pptx"
        )
    if args.pptx_command == "check-layout":
        from artifact_runtime.common.hyper_office_layout import hyper_check_office_layout

        return hyper_check_office_layout(
            args.input, args.candidate, args.plan, args.outdir, kind="pptx"
        )
    if args.pptx_command == "extract":
        from artifact_runtime.common.hyper_office import hyper_extract_office_text

        return hyper_extract_office_text(args.input, kind="pptx")
    if args.pptx_command == "inspect":
        from artifact_runtime.presentations.inspect import inspect_deck

        return inspect_deck(args.input)
    if args.pptx_command == "render":
        return _render_command(args, kind="pptx")
    if args.pptx_command == "verify":
        from artifact_runtime.presentations.inspect import verify_deck

        return _verify_command(args, verify_deck)
    if args.pptx_command == "add":
        from artifact_runtime.presentations.edit import add_slides

        slides = _load_slides(args.spec)
        return add_slides(args.input, slides, args.out or args.input, before=args.before)
    if args.pptx_command == "delete":
        from artifact_runtime.presentations.edit import delete_slides

        try:
            indices = [int(item.strip()) for item in args.slides.split(",") if item.strip()]
        except ValueError as exc:
            raise ArtifactError(
                "--slides must be 1-based numbers such as 2,4.", code="invalid_input"
            ) from exc
        return delete_slides(args.input, indices, args.out or args.input)
    if args.pptx_command == "theme":
        from artifact_runtime.theme import extract_theme

        return {"ok": True, "file": str(args.input.resolve()), "theme": extract_theme(args.input)}
    raise ArtifactError(f"Unknown pptx command: {args.pptx_command}")


# ---------------------------------------------------------------------------
# xlsx / csv
# ---------------------------------------------------------------------------


def _xlsx(args: argparse.Namespace) -> dict[str, Any]:
    if args.xlsx_command == "create":
        from artifact_runtime.specs import load_spec
        from artifact_runtime.spreadsheets.build import build_workbook

        spec = load_spec(args.spec, "spreadsheet")
        result = build_workbook(spec, args.out, template=args.template)
        if args.render:
            _render_into(result, args.out.resolve(), args, kind="xlsx")
        return result
    if args.xlsx_command == "edit":
        from artifact_runtime.common.files import read_json
        from artifact_runtime.spreadsheets.edit import apply_operations

        operations = read_json(args.ops)
        if not isinstance(operations, list):
            raise ArtifactError(
                "Ops file must contain a JSON array of operations.", code="invalid_input"
            )
        return apply_operations(args.input, operations, args.out or args.input)
    if args.xlsx_command == "inspect":
        from artifact_runtime.spreadsheets.inspect import inspect_workbook

        return inspect_workbook(args.input)
    if args.xlsx_command == "render":
        return _render_command(args, kind="xlsx")
    if args.xlsx_command == "verify":
        from artifact_runtime.spreadsheets.inspect import verify_workbook

        return _verify_command(args, verify_workbook)
    if args.xlsx_command == "recalc":
        from artifact_runtime.spreadsheets.edit import recalc_workbook

        return recalc_workbook(args.input, args.out)
    if args.xlsx_command == "to-csv":
        from artifact_runtime.spreadsheets.csvtools import sheet_to_csv

        return sheet_to_csv(args.input, args.sheet, args.out)
    if args.xlsx_command == "theme":
        from artifact_runtime.theme import extract_theme

        return {"ok": True, "file": str(args.input.resolve()), "theme": extract_theme(args.input)}
    raise ArtifactError(f"Unknown xlsx command: {args.xlsx_command}")


def _csv(args: argparse.Namespace) -> dict[str, Any]:
    if args.csv_command == "summarize":
        from artifact_runtime.spreadsheets.csvtools import summarize_csv

        return summarize_csv(args.input, max_rows=args.rows)
    if args.csv_command == "to-xlsx":
        from artifact_runtime.spreadsheets.csvtools import csv_to_xlsx

        return csv_to_xlsx(args.input, args.out, sheet=args.sheet)
    raise ArtifactError(f"Unknown csv command: {args.csv_command}")


def _excel(args: argparse.Namespace) -> dict[str, Any]:
    from artifact_runtime.spreadsheets import live

    if args.excel_command == "list":
        return {"ok": True, "workbooks": live.list_workbooks()}
    if args.excel_command in ("write", "save"):
        # Changes name the workbook by exact name and full path ("" for a workbook never saved); no index or fallback.
        exact = {"workbook": args.workbook, "path": args.path or None}
        if args.excel_command == "save":
            return live.live_save(**exact, expect_saved=args.expect_saved)
        from artifact_runtime.common.files import read_json

        values = read_json(args.values)
        if not isinstance(values, list):
            raise ArtifactError("values.json must contain a 2D array.", code="invalid_input")
        return live.write_range(args.sheet, args.range, values, **exact)
    kwargs = {"workbook": args.workbook, "index": args.index}
    if args.excel_command == "read":
        return live.read_range(args.sheet, args.range, headers=not args.no_headers, **kwargs)
    if args.excel_command == "recalc":
        return live.live_recalculate(**kwargs)
    raise ArtifactError(f"Unknown excel command: {args.excel_command}")


# ---------------------------------------------------------------------------
# template / doctor / schemas
# ---------------------------------------------------------------------------


def _template(args: argparse.Namespace) -> dict[str, Any]:
    if args.template_command == "create":
        from artifact_runtime.templates.creator import create_template

        return create_template(
            args.reference,
            args.out,
            name=args.name,
            description=args.description,
            skill_name=args.skill_name,
            force=args.force,
        )
    if args.template_command == "inspect":
        from artifact_runtime.templates.creator import inspect_template

        return inspect_template(args.input)
    raise ArtifactError(f"Unknown template command: {args.template_command}")


# ---------------------------------------------------------------------------
# parser
# ---------------------------------------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="artifacts",
        description="Create, edit, render, and verify DOCX, PDF, PPTX, and XLSX artifacts.",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    subparsers = parser.add_subparsers(dest="command", required=True)

    doctor = subparsers.add_parser("doctor", help="Check dependencies and render backends")
    _add_json(doctor)

    schemas = subparsers.add_parser("schemas", help="Write JSON schemas for every spec type")
    schemas.add_argument("--out", type=Path, default=Path("schemas"))
    _add_json(schemas)

    # docx
    docx = subparsers.add_parser("docx", help="Word document tools")
    docx_sub = docx.add_subparsers(dest="docx_command", required=True)
    _add_create(docx_sub.add_parser("create", help="Build a document from a JSON spec"))
    edit = docx_sub.add_parser("edit", help="Replace text and metadata in a document")
    _add_file(edit)
    edit.add_argument("--replace", action="append", default=[], help='Text replacement "old=new"')
    edit.add_argument(
        "--replacements-json", type=Path, help="JSON mapping of exact source text to new text"
    )
    edit.add_argument(
        "--part",
        action="append",
        help="Limit replacements to this exact Office XML part; repeat as needed",
    )
    edit.add_argument("--out", type=Path)
    edit.add_argument("--title")
    edit.add_argument("--author")
    edit.add_argument("--subject")
    _add_file(docx_sub.add_parser("blocks", help="Read immutable text block IDs"))
    apply_blocks = docx_sub.add_parser(
        "apply-blocks", help="Apply text edits addressed by stable block ID"
    )
    _add_file(apply_blocks)
    apply_blocks.add_argument("--plan", type=Path, required=True)
    apply_blocks.add_argument("--out", type=Path, required=True)
    layout = docx_sub.add_parser("check-layout", help="Validate a copy against the source layout")
    _add_file(layout)
    layout.add_argument("--candidate", type=Path, required=True)
    layout.add_argument("--plan", type=Path, required=True)
    layout.add_argument("--outdir", type=Path, required=True)
    _add_file(
        docx_sub.add_parser("extract", help="Extract exact editable text from all document parts")
    )
    review = docx_sub.add_parser(
        "review", help="Read a Word file for faults before it is saved, against its sources"
    )
    _add_file(review)
    review.add_argument(
        "--source", type=Path, action="append", default=[], help="Source file; repeat as needed"
    )
    review.add_argument("--mode", choices=("fill", "keep"), required=True)
    pages = docx_sub.add_parser(
        "pages", help="Render a Word file and its source with one renderer and compare the pages"
    )
    _add_file(pages)
    pages.add_argument("--source", type=Path, required=True, help="The file it was made from")
    pages.add_argument("--timeout", type=float, default=90, help="Seconds for the whole check")
    inspect_docx = docx_sub.add_parser(
        "inspect", help="Inspect structure, styles, comments, and changes"
    )
    _add_file(inspect_docx)
    render_docx = docx_sub.add_parser("render", help="Export every page to PNG")
    _add_file(render_docx)
    _add_render_options(render_docx, with_render=False)
    verify_docx = docx_sub.add_parser("verify", help="Structural checks plus rendered pages")
    _add_file(verify_docx)
    _add_render_options(verify_docx, with_render=False)
    merge_docx = docx_sub.add_parser("merge", help="Merge documents with page breaks")
    merge_docx.add_argument("--input", type=Path, action="append", required=True)
    merge_docx.add_argument("--out", type=Path, required=True)
    _add_json(merge_docx)
    comments = docx_sub.add_parser("comments", help="List or strip comments")
    _add_file(comments)
    comments.add_argument("--strip", action="store_true")
    comments.add_argument("--out", type=Path)
    accept = docx_sub.add_parser("accept-changes", help="Accept tracked changes")
    _add_file(accept)
    accept.add_argument("--out", type=Path)
    theme_docx = docx_sub.add_parser("theme", help="Extract fonts, colors, and page setup")
    _add_file(theme_docx)

    # pdf
    pdf = subparsers.add_parser("pdf", help="PDF tools")
    pdf_sub = pdf.add_subparsers(dest="pdf_command", required=True)
    _add_create(pdf_sub.add_parser("create", help="Build a PDF from a JSON spec"))
    inspect_pdf = pdf_sub.add_parser(
        "inspect", help="Inspect pages, text, fonts, images, and forms"
    )
    _add_file(inspect_pdf)
    render_pdf = pdf_sub.add_parser("render", help="Rasterize every page to PNG")
    _add_file(render_pdf)
    _add_render_options(render_pdf, with_render=False)
    verify_pdf = pdf_sub.add_parser("verify", help="Structural checks plus rendered pages")
    _add_file(verify_pdf)
    _add_render_options(verify_pdf, with_render=False)
    fill = pdf_sub.add_parser("fill", help="Fill AcroForm fields from JSON")
    _add_file(fill)
    fill.add_argument("--data", type=Path, required=True)
    fill.add_argument("--out", type=Path, required=True)
    fill.add_argument("--flatten", action="store_true")
    merge_pdf = pdf_sub.add_parser("merge", help="Merge PDFs")
    merge_pdf.add_argument("--input", type=Path, action="append", required=True)
    merge_pdf.add_argument("--out", type=Path, required=True)
    _add_json(merge_pdf)
    split = pdf_sub.add_parser("split", help="Split pages into separate PDFs")
    _add_file(split)
    split.add_argument("--outdir", type=Path, required=True)
    split.add_argument("--pages", help='1-based ranges such as "1-3,5"')
    extract = pdf_sub.add_parser("extract", help="Extract text")
    _add_file(extract)
    extract.add_argument("--pages")
    extract.add_argument("--out", type=Path)
    rotate = pdf_sub.add_parser("rotate", help="Rotate pages clockwise")
    _add_file(rotate)
    rotate.add_argument("--degrees", type=int, required=True)
    rotate.add_argument("--pages")
    rotate.add_argument("--out", type=Path)
    theme_pdf = pdf_sub.add_parser("theme", help="Extract page setup from the first page")
    _add_file(theme_pdf)

    # pptx
    pptx = subparsers.add_parser("pptx", help="Presentation tools")
    pptx_sub = pptx.add_subparsers(dest="pptx_command", required=True)
    _add_create(pptx_sub.add_parser("create", help="Build a deck from a JSON spec"))
    edit_pptx = pptx_sub.add_parser("edit", help="Replace text and set speaker notes")
    _add_file(edit_pptx)
    edit_pptx.add_argument("--replace", action="append", default=[])
    edit_pptx.add_argument(
        "--replacements-json", type=Path, help="JSON mapping of exact source text to new text"
    )
    edit_pptx.add_argument(
        "--part",
        action="append",
        help="Limit replacements to this exact Office XML part; repeat as needed",
    )
    edit_pptx.add_argument("--notes", action="append", default=[], help='1-based "2=text"')
    edit_pptx.add_argument("--out", type=Path)
    _add_file(pptx_sub.add_parser("blocks", help="Read immutable text block IDs"))
    apply_blocks = pptx_sub.add_parser(
        "apply-blocks", help="Apply text edits addressed by stable block ID"
    )
    _add_file(apply_blocks)
    apply_blocks.add_argument("--plan", type=Path, required=True)
    apply_blocks.add_argument("--out", type=Path, required=True)
    layout = pptx_sub.add_parser("check-layout", help="Validate a copy against the source layout")
    _add_file(layout)
    layout.add_argument("--candidate", type=Path, required=True)
    layout.add_argument("--plan", type=Path, required=True)
    layout.add_argument("--outdir", type=Path, required=True)
    _add_file(
        pptx_sub.add_parser(
            "extract", help="Extract exact editable text from all presentation parts"
        )
    )
    inspect_pptx = pptx_sub.add_parser(
        "inspect", help="Inspect slides, shapes, notes, and overflow risk"
    )
    _add_file(inspect_pptx)
    render_pptx = pptx_sub.add_parser("render", help="Export every slide to PNG")
    _add_file(render_pptx)
    _add_render_options(render_pptx, with_render=False)
    verify_pptx = pptx_sub.add_parser("verify", help="Structural checks plus rendered slides")
    _add_file(verify_pptx)
    _add_render_options(verify_pptx, with_render=False)
    add_slides = pptx_sub.add_parser("add", help="Append or insert slides from JSON")
    _add_file(add_slides)
    add_slides.add_argument("--spec", type=Path, required=True)
    add_slides.add_argument("--before", type=int)
    add_slides.add_argument("--out", type=Path)
    delete_slides = pptx_sub.add_parser("delete", help="Delete slides by 1-based index")
    _add_file(delete_slides)
    delete_slides.add_argument("--slides", required=True)
    delete_slides.add_argument("--out", type=Path)
    theme_pptx = pptx_sub.add_parser("theme", help="Extract deck theme")
    _add_file(theme_pptx)

    # xlsx
    xlsx = subparsers.add_parser("xlsx", help="Excel workbook tools")
    xlsx_sub = xlsx.add_subparsers(dest="xlsx_command", required=True)
    _add_create(xlsx_sub.add_parser("create", help="Build a workbook from a JSON spec"))
    edit_xlsx = xlsx_sub.add_parser("edit", help="Apply JSON cell and sheet operations")
    _add_file(edit_xlsx)
    edit_xlsx.add_argument("--ops", type=Path, required=True)
    edit_xlsx.add_argument("--out", type=Path)
    inspect_xlsx = xlsx_sub.add_parser(
        "inspect", help="Inspect sheets, formulas, charts, and issues"
    )
    _add_file(inspect_xlsx)
    render_xlsx = xlsx_sub.add_parser("render", help="Export every sheet to PNG")
    _add_file(render_xlsx)
    _add_render_options(render_xlsx, with_render=False)
    verify_xlsx = xlsx_sub.add_parser("verify", help="Structural checks plus rendered sheets")
    _add_file(verify_xlsx)
    _add_render_options(verify_xlsx, with_render=False)
    recalc = xlsx_sub.add_parser("recalc", help="Recalculate formulas with Excel or LibreOffice")
    _add_file(recalc)
    recalc.add_argument("--out", type=Path)
    to_csv = xlsx_sub.add_parser("to-csv", help="Export one sheet to CSV")
    _add_file(to_csv)
    to_csv.add_argument("--sheet", required=True)
    to_csv.add_argument("--out", type=Path)
    theme_xlsx = xlsx_sub.add_parser("theme", help="Extract workbook theme")
    _add_file(theme_xlsx)

    # csv
    csv_parser = subparsers.add_parser("csv", help="CSV analysis and conversion")
    csv_sub = csv_parser.add_subparsers(dest="csv_command", required=True)
    summarize = csv_sub.add_parser("summarize", help="Profile a CSV")
    _add_file(summarize)
    summarize.add_argument("--rows", type=int, default=20)
    to_xlsx = csv_sub.add_parser("to-xlsx", help="Convert a CSV to a styled workbook")
    _add_file(to_xlsx)
    to_xlsx.add_argument("--out", type=Path, required=True)
    to_xlsx.add_argument("--sheet", default="Sheet1")

    # excel live
    excel = subparsers.add_parser("excel", help="Control the workbook open in Excel (Windows)")
    excel_sub = excel.add_subparsers(dest="excel_command", required=True)
    list_excel = excel_sub.add_parser("list", help="List open workbooks")
    _add_json(list_excel)
    read_excel = excel_sub.add_parser("read", help="Read a range")
    read_excel.add_argument("--sheet", required=True)
    read_excel.add_argument("--range", required=True)
    read_excel.add_argument("--workbook")
    read_excel.add_argument("--index", type=int)
    read_excel.add_argument("--no-headers", action="store_true")
    _add_json(read_excel)
    write_excel = excel_sub.add_parser("write", help="Write a range (never saves)")
    write_excel.add_argument("--sheet", required=True)
    write_excel.add_argument("--range", required=True)
    write_excel.add_argument("--values", type=Path, required=True)
    write_excel.add_argument("--workbook", required=True, help="Exact workbook name")
    write_excel.add_argument(
        "--path", required=True, help="Exact full path; empty for a workbook never saved"
    )
    _add_json(write_excel)
    recalc_excel = excel_sub.add_parser("recalc", help="Recalculate the open workbook")
    recalc_excel.add_argument("--workbook")
    recalc_excel.add_argument("--index", type=int)
    _add_json(recalc_excel)
    save_excel = excel_sub.add_parser("save", help="Save the open workbook")
    save_excel.add_argument("--workbook", required=True, help="Exact workbook name")
    save_excel.add_argument("--path", required=True, help="Exact full path of the saved workbook")
    save_excel.add_argument(
        "--expect-saved", action="store_true", help="Refuse when it has unsaved changes"
    )
    _add_json(save_excel)

    # template
    template = subparsers.add_parser("template", help="Package reference files as template skills")
    template_sub = template.add_subparsers(dest="template_command", required=True)
    create_template = template_sub.add_parser(
        "create", help="Create an artifact-template skill folder"
    )
    create_template.add_argument("--reference", type=Path, required=True)
    create_template.add_argument("--out", type=Path, required=True)
    create_template.add_argument("--name")
    create_template.add_argument("--description")
    create_template.add_argument("--skill-name")
    create_template.add_argument("--force", action="store_true")
    _add_json(create_template)
    inspect_template = template_sub.add_parser(
        "inspect", help="Validate a generated template folder"
    )
    _add_file(inspect_template, label="template folder")

    return parser


def run(args: argparse.Namespace) -> dict[str, Any]:
    if args.command == "doctor":
        from artifact_runtime.common.render import doctor

        return doctor()
    if args.command == "schemas":
        from artifact_runtime.specs import write_schemas

        files = write_schemas(args.out)
        return {"ok": True, "out": str(args.out.resolve()), "files": [str(path) for path in files]}
    if args.command == "docx":
        return _docx(args)
    if args.command == "pdf":
        return _pdf(args)
    if args.command == "pptx":
        return _pptx(args)
    if args.command == "xlsx":
        return _xlsx(args)
    if args.command == "csv":
        return _csv(args)
    if args.command == "excel":
        return _excel(args)
    if args.command == "template":
        return _template(args)
    raise ArtifactError(f"Unknown command: {args.command}")


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        payload = run(args)
    except ArtifactError as exc:
        _emit(exc.as_dict(), as_json=getattr(args, "json", False))
        return 1
    except Exception as exc:  # noqa: BLE001 - turn any crash into a clean agent-facing error
        payload = {
            "ok": False,
            "code": "unexpected_error",
            "error": str(exc),
            "type": type(exc).__name__,
        }
        _emit(payload, as_json=getattr(args, "json", False))
        return 1
    _emit(payload, as_json=getattr(args, "json", False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
