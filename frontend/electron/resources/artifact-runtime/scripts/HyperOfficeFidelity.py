"""Exercise the real Office edit CLI against private local fixtures without checking them in.

Usage: uv run python scripts/HyperOfficeFidelity.py --input reference.docx --input deck.pptx --outdir /path/to/results
Each fixture gets an identical copy and a copy with one digit changed for testing.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile

from lxml import etree

_TEXT = {
    "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t",
    "{http://schemas.openxmlformats.org/drawingml/2006/main}t",
}


def package(path):
    with ZipFile(path) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def tree(data):
    return etree.fromstring(data, parser=etree.XMLParser(resolve_entities=False, no_network=True))


def select_text(parts, kind):
    primary = "word/document.xml" if kind == "docx" else "ppt/slides/slide"
    for name, data in parts.items():
        if not name.startswith(primary) or not name.endswith(".xml"):
            continue
        for node in tree(data).iter():
            value = node.text or ""
            if (
                node.tag in _TEXT
                and len(value) >= 3
                and re.search(r"[0-9]", value)
                and not re.search(r"[\r\n\t]", value)
            ):
                match = re.search(r"[0-9]", value)
                digit = str((int(match[0]) + 1) % 10)
                return value, value[: match.start()] + digit + value[match.end() :]
    raise AssertionError("No editable text containing a digit found in fixture.")


def nontext_xml(data):
    root = tree(data)
    for node in root.iter():
        if node.tag in _TEXT:
            node.text = "__OFFICE_TEXT__"
    return etree.tostring(root, method="c14n")


def edit(source, output, old, new, mapping):
    mapping.write_text(json.dumps({old: new}, ensure_ascii=False), encoding="utf-8")
    process = subprocess.run(
        [
            sys.executable,
            "-m",
            "artifact_runtime.cli",
            source.suffix[1:],
            "edit",
            "--input",
            str(source),
            "--out",
            str(output),
            "--replacements-json",
            str(mapping),
            "--json",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
    )
    payload = json.loads(process.stdout)
    assert process.returncode == 0 and payload.get("ok"), payload
    return payload


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, action="append", required=True)
    parser.add_argument("--outdir", type=Path, required=True)
    args = parser.parse_args()
    args.outdir.mkdir(parents=True, exist_ok=True)
    results = []
    for index, source in enumerate(args.input, 1):
        source = source.expanduser().resolve()
        original = package(source)
        old, new = select_text(original, source.suffix[1:])
        same = args.outdir / f"fixture-{index}-unchanged{source.suffix}"
        changed = args.outdir / f"fixture-{index}-edited{source.suffix}"
        mapping = args.outdir / f".fixture-{index}-replacements.json"
        try:
            edit(source, same, old, old, mapping)
            result = edit(source, changed, old, new, mapping)
        finally:
            mapping.unlink(missing_ok=True)
        updated = package(changed)
        assert source.read_bytes() == same.read_bytes(), "Unchanged copy differs"
        assert list(original) == list(updated), "Package parts changed"
        changed_parts = [name for name in original if original[name] != updated[name]]
        assert changed_parts, "No actual edit was made"
        for name in changed_parts:
            assert name.endswith(".xml"), f"Binary asset changed: {name}"
            assert nontext_xml(original[name]) == nontext_xml(updated[name]), (
                f"Nontext XML changed: {name}"
            )
        # Every changed character must be part of the one requested digit substitution.
        for name in changed_parts:
            before = "".join(n.text or "" for n in tree(original[name]).iter() if n.tag in _TEXT)
            after = "".join(n.text or "" for n in tree(updated[name]).iter() if n.tag in _TEXT)
            assert before.replace(old, new) == after, f"Unexpected text change: {name}"
        report = {
            "fixture": index,
            "input": str(source),
            "format": source.suffix[1:],
            "unchanged_copy": str(same),
            "edited_copy": str(changed),
            "unchanged_copy_byte_identical": True,
            "nontext_xml_identical": True,
            "all_binary_parts_identical": True,
            "part_count": len(original),
            "unchanged_parts": len(original) - len(changed_parts),
            "changed_parts": changed_parts,
            "replacement_count": result["replacements"],
            "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
            "unchanged_copy_sha256": hashlib.sha256(same.read_bytes()).hexdigest(),
        }
        results.append(report)
        print(
            f"PASS fixture {index} ({source.suffix[1:]}): identical copy; {len(changed_parts)} text parts changed; {report['unchanged_parts']} parts untouched"
        )
    report_path = args.outdir / "report.json"
    report_path.write_text(
        json.dumps(
            {
                "ok": True,
                "fixtures": results,
                "render_checked": False,
                "test_edit": "One existing digit changed; original files never modified.",
            },
            indent=2,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    print(f"Report: {report_path}")


if __name__ == "__main__":
    main()
