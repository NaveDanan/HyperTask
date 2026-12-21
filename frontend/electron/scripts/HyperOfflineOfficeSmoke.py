"""Exercise the installed tools without a user profile, system Python, uv, or Microsoft Office."""
import json
import socket
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import openpyxl
import pypdfium2
import win32com.client
from cryptography.hazmat.primitives import hashes
from docx import Document
from pptx import Presentation

from artifact_runtime.common import render
from artifact_runtime.common.hyper_office_blocks import hyper_apply_office_blocks, hyper_office_blocks
from artifact_runtime.common.hyper_office_layout import hyper_check_office_layout
from artifact_runtime.templates.creator import create_template


def main():
    root = Path(sys.executable).parent.parent
    assert sys.flags.isolated and sys.flags.dont_write_bytecode
    assert all(Path(p).resolve().is_relative_to(root) for p in sys.path), sys.path
    assert render.find_libreoffice() == root / "libreoffice" / "program" / "soffice.com"
    assert hashes.SHA256() and win32com.client and pypdfium2 and openpyxl
    subprocess.run(
        [sys.executable, "-I", "-B", "-X", "utf8", "-m", "artifact_runtime.cli",
         "schemas", "--out", "schemas", "--json"], check=True,
    )
    for kind in ("docx", "pptx"):
        source = Path(f"טיוטה מקורית.{kind}").resolve()
        output = Path(f"טיוטה חדשה.{kind}").resolve()
        if kind == "docx":
            doc = Document()
            doc.add_paragraph().add_run("Review draft").bold = True
            doc.add_paragraph("תוכן שמור")
        else:
            doc = Presentation()
            slide = doc.slides.add_slide(doc.slide_layouts[0])
            slide.shapes.title.text = "Review draft"
        doc.save(source)
        original = hyper_office_blocks(source, kind=kind)
        assert original["render_backends"] == ["libreoffice"]
        block = next(b for b in original["blocks"] if b["text"] == "Review draft")
        plan = {"source_sha256": original["source_sha256"],
                "edits": [{"id": block["id"], "text": "Review final"}]}
        plan_path = Path("plan.json")
        plan_path.write_text(json.dumps(plan), encoding="utf-8")
        hyper_apply_office_blocks(source, plan, output, kind=kind)
        result = hyper_check_office_layout(source, output, plan_path, Path(kind), kind=kind)
        assert result["ok"], result["issues"]
        if kind == "docx":
            package = create_template(output, Path("Templates"), name="מכירות")
            assert package["ok"] and package["manifest"]["name"] == "מכירות"
            folder = Path(package["path"])
            assert folder.name == "artifact-template-u-12084e7c30dd30d5"
            assert (folder / "assets/reference.docx").read_bytes() == output.read_bytes()
            assert (folder / "assets/preview.png").read_bytes().startswith(b"\x89PNG")
            print("Verified offline template saving and reference integrity.")
        print(f"Verified offline {kind} editing and layout.")


if __name__ == "__main__":
    with patch.object(render, "office_available", return_value=False), \
         patch.object(socket, "getaddrinfo", side_effect=AssertionError("Unexpected DNS lookup")):
        main()
