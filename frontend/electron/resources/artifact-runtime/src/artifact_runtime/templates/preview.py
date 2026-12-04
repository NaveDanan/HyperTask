from __future__ import annotations

import codecs
from pathlib import Path
from tempfile import TemporaryDirectory
from textwrap import shorten

from artifact_runtime.common.image import render_text_preview, resize_preview
from artifact_runtime.common.render import render_first_page
from artifact_runtime.errors import RenderError


def _text_excerpt(reference: Path) -> str:
    with reference.open("rb") as stream:
        prefix = stream.peek(4)[:4]
    if prefix.startswith((codecs.BOM_UTF32_LE, codecs.BOM_UTF32_BE)):
        encoding = "utf-32"
    elif prefix.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        encoding = "utf-16"
    else:
        encoding = "utf-8-sig"
    limit = 1200
    with reference.open(encoding=encoding, errors="replace") as stream:
        excerpt = stream.read(limit + 1)
    if len(excerpt) > limit:
        return excerpt[:limit].rstrip() + "..."
    return excerpt.strip() or "The reference file contains no text."


def _write_preview(
    reference: Path,
    target: Path,
    *,
    name: str,
    kind: str,
    warnings: list[str],
) -> None:
    title = shorten(name, width=52, placeholder="...")
    if kind == "writing":
        render_text_preview(_text_excerpt(reference), target, title=title)
        return

    try:
        with TemporaryDirectory(prefix="artifact-template-render-") as workdir:
            rendered = render_first_page(reference, Path(workdir), dpi=120)
            resize_preview(rendered, target)
    except Exception as exc:
        # Rendering is optional even when a backend is installed.
        detail = str(exc) or type(exc).__name__
        if isinstance(exc, RenderError) and isinstance(exc.details, dict):
            attempts = exc.details.get("attempts")
            if attempts:
                detail += " " + " ".join(attempt["error"] for attempt in attempts)
        detail = detail.replace(str(reference), reference.name)
        warnings.append(f"Used a text preview because the reference could not be rendered. {detail}")
        render_text_preview(
            f"Source file: {reference.name}\nFormat: {kind}\n\n"
            "Open the bundled reference to see the original layout.",
            target,
            title=title,
        )
