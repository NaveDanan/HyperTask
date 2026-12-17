"""Render Original/Generated snapshots and validate them against an independently rendered copy.

Run after HyperOfficeFidelity.py. With --container, mount --outdir at /work in a container
with LibreOffice and the required fonts; otherwise use the local Office render backend.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
from difflib import SequenceMatcher
from pathlib import Path
from uuid import uuid4
from zipfile import ZipFile

from lxml import etree

from artifact_runtime.common.hyper_office_snapshots import (
    hyper_compare_office_rewrite_snapshots,
    hyper_compare_office_snapshots,
)
from artifact_runtime.common.render import convert_to_pdf

_TEXT = {
    "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t",
    "{http://schemas.openxmlformats.org/drawingml/2006/main}t",
}


def expected_changes(original: Path, generated: Path) -> list[tuple[str, str]]:
    changes = []
    with ZipFile(original) as a, ZipFile(generated) as b:
        for name in a.namelist():
            if not name.endswith(".xml") or a.read(name) == b.read(name):
                continue
            old_root = etree.fromstring(
                a.read(name), parser=etree.XMLParser(resolve_entities=False, no_network=True)
            )
            new_root = etree.fromstring(
                b.read(name), parser=etree.XMLParser(resolve_entities=False, no_network=True)
            )
            old = "".join(n.text or "" for n in old_root.iter() if n.tag in _TEXT)
            new = "".join(n.text or "" for n in new_root.iter() if n.tag in _TEXT)
            changes.extend(
                (old[i:j], new[x:y])
                for tag, i, j, x, y in SequenceMatcher(None, old, new, autojunk=False).get_opcodes()
                if tag != "equal"
            )
    return changes


def export_pdf(source: Path, root: Path, container: str | None) -> tuple[Path, str]:
    if not container:
        return convert_to_pdf(source, source.parent)
    inside = Path("/work") / source.relative_to(root)
    conversion = (
        'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}'
        if source.suffix == ".pptx"
        else "pdf"
    )
    source.with_suffix(".pdf").unlink(missing_ok=True)
    command = [
        "docker",
        "exec",
        "-e",
        "SAL_USE_VCLPLUGIN=svp",
        "-e",
        "TZ=UTC",
        container,
        "soffice",
        "--headless",
        "--norestore",
        "--nolockcheck",
        "--nodefault",
        f"-env:UserInstallation=file:///tmp/hyper-profile-{uuid4()}",
        "--convert-to",
        conversion,
        "--outdir",
        str(inside.parent),
        str(inside),
    ]
    result = subprocess.run(command, capture_output=True, text=True, timeout=180)
    pdf = source.with_suffix(".pdf")
    if result.returncode or not pdf.is_file():
        raise RuntimeError(f"LibreOffice render failed: {(result.stderr or result.stdout)[-1500:]}")
    return pdf, "libreoffice"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--outdir", type=Path, required=True)
    parser.add_argument("--container")
    parser.add_argument("--dpi", type=int, default=144)
    parser.add_argument(
        "--rewrite-validation",
        type=Path,
        help="Independent substantial-text and template-structure validation JSON",
    )
    args = parser.parse_args()
    root = args.outdir.expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    report = json.loads(args.report.read_text())
    rewrites = (
        {
            item["fixture"]: item
            for item in json.loads(args.rewrite_validation.read_text())["fixtures"]
        }
        if args.rewrite_validation
        else {}
    )
    fixtures = []
    for fixture in report["fixtures"]:
        index, kind = fixture["fixture"], fixture["format"]
        folder = root / f"fixture-{index}"
        pdfs, sources = {}, {}
        for label, source in [
            ("original", fixture["input"]),
            ("generated", fixture["edited_copy"]),
            ("control", fixture["unchanged_copy"]),
        ]:
            target = folder / label / f"document.{kind}"
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
            sources[label] = target
            print(f"Fixture {index}: rendering {label}", flush=True)
            pdfs[label], backend = export_pdf(target, root, args.container)
        edits = expected_changes(sources["original"], sources["generated"])
        expected_pages = None
        if kind == "pptx":
            with ZipFile(sources["original"]) as archive:
                presentation = etree.fromstring(archive.read("ppt/presentation.xml"))
                expected_pages = len(
                    presentation.findall(
                        ".//{http://schemas.openxmlformats.org/presentationml/2006/main}sldId"
                    )
                )
        if args.rewrite_validation:
            comparison = hyper_compare_office_rewrite_snapshots(
                pdfs["original"],
                pdfs["generated"],
                pdfs["control"],
                folder,
                content_validation=rewrites[index],
                dpi=args.dpi,
                expected_page_count=expected_pages,
            )
        else:
            comparison = hyper_compare_office_snapshots(
                pdfs["original"],
                pdfs["generated"],
                pdfs["control"],
                folder,
                expected_changes=edits,
                dpi=args.dpi,
                expected_page_count=expected_pages,
            )
        comparison.update(
            fixture=index,
            format=kind,
            backend=backend,
            original_pdf=str(pdfs["original"]),
            generated_pdf=str(pdfs["generated"]),
            original_file=str(sources["original"]),
            generated_file=str(sources["generated"]),
        )
        preview = fixture.get("preview_page") or (
            comparison["changed_pages"][0] if comparison["changed_pages"] else 1
        )
        comparison["preview_page"] = preview
        for label in ("original", "generated"):
            shutil.copyfile(comparison["pages"][preview - 1][label], folder / f"{label}.png")
        fixtures.append(comparison)
        print(
            f"Fixture {index}: {'PASS' if comparison['ok'] else 'FAIL'}; {comparison['original_pages']} pages; "
            f"{comparison['identical_pages']} identical; changed pages {comparison['changed_pages']}; "
            + (
                f"new prose visibility checked; {comparison['control_changed_pixels']} control pixels"
                if args.rewrite_validation
                else f"{comparison['unexpected_pixels']} unexpected pixels; {comparison['control_changed_pixels']} control pixels"
            ),
            flush=True,
        )
    result = {
        "ok": all(f["ok"] for f in fixtures),
        "backend": backend,
        "dpi": args.dpi,
        "total_pages": sum(f["original_pages"] for f in fixtures),
        "fixtures": fixtures,
        "validation_mode": "substantive-rewrite"
        if args.rewrite_validation
        else "exact-text-replacement",
        "edit_description": "Generated files contain substantially new titles, paragraphs, requirements and slide text. Template structure and binary assets are preserved; rewritten text wraps naturally."
        if args.rewrite_validation
        else None,
        "microsoft_office_validated": False,
        "notes": [
            "Original and generated rendered with the same LibreOffice/font environment.",
            "Each control is an independent render of a byte-identical Office copy.",
            "Microsoft font families may use metric-compatible substitutions; native Office appearance is not certified.",
        ],
    }
    path = root / "report.json"
    path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
    print(f"Snapshot report: {path}", flush=True)
    if not result["ok"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
