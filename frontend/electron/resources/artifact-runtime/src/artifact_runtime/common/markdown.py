from __future__ import annotations

import re
from typing import Any

HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")
BULLET_RE = re.compile(r"^(\s*)[-*+]\s+(.*)$")
NUMBER_RE = re.compile(r"^(\s*)\d+[.)]\s+(.*)$")
IMAGE_RE = re.compile(r"^!\[([^\]]*)\]\(([^)]+)\)\s*$")
TABLE_SEPARATOR_RE = re.compile(r"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$")


def _split_table_row(line: str) -> list[str]:
    line = line.strip()
    if line.startswith("|"):
        line = line[1:]
    if line.endswith("|"):
        line = line[:-1]
    return [cell.strip() for cell in line.split("|")]


def markdown_to_blocks(text: str) -> list[dict[str, Any]]:
    """Convert a practical Markdown subset into artifact block dictionaries.

    Supported: headings, paragraphs, bullet and numbered lists, fenced code,
    pipe tables, standalone images, and block quotes. Inline emphasis is kept
    as Markdown for the individual builders to render.
    """
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    blocks: list[dict[str, Any]] = []
    index = 0
    paragraph: list[str] = []

    def flush_paragraph() -> None:
        if paragraph:
            blocks.append({"type": "paragraph", "text": " ".join(part.strip() for part in paragraph)})
            paragraph.clear()

    while index < len(lines):
        line = lines[index]
        stripped = line.strip()

        if stripped.startswith("```"):
            flush_paragraph()
            language = stripped[3:].strip() or None
            code_lines: list[str] = []
            index += 1
            while index < len(lines) and not lines[index].strip().startswith("```"):
                code_lines.append(lines[index])
                index += 1
            blocks.append({"type": "code", "text": "\n".join(code_lines), "language": language})
            index += 1
            continue

        if not stripped:
            flush_paragraph()
            index += 1
            continue

        heading = HEADING_RE.match(stripped)
        if heading:
            flush_paragraph()
            blocks.append(
                {"type": "heading", "text": heading.group(2).strip(), "level": len(heading.group(1))}
            )
            index += 1
            continue

        image = IMAGE_RE.match(stripped)
        if image:
            flush_paragraph()
            blocks.append(
                {
                    "type": "image",
                    "path": image.group(2).strip(),
                    "alt": image.group(1).strip() or None,
                }
            )
            index += 1
            continue

        if stripped.startswith("|") and index + 1 < len(lines) and TABLE_SEPARATOR_RE.match(lines[index + 1]):
            flush_paragraph()
            header = _split_table_row(stripped)
            index += 2
            rows: list[list[str]] = []
            while index < len(lines) and lines[index].strip().startswith("|"):
                rows.append(_split_table_row(lines[index]))
                index += 1
            width = len(header)
            rows = [(row + [""] * width)[:width] for row in rows]
            blocks.append({"type": "table", "header": header, "rows": rows})
            continue

        if stripped.startswith(">"):
            flush_paragraph()
            quote_lines = []
            while index < len(lines) and lines[index].strip().startswith(">"):
                quote_lines.append(lines[index].strip()[1:].strip())
                index += 1
            blocks.append({"type": "quote", "text": " ".join(quote_lines)})
            continue

        bullet = BULLET_RE.match(line)
        if bullet:
            flush_paragraph()
            level = min(4, len(bullet.group(1).replace("\t", "    ")) // 2)
            items = []
            while index < len(lines):
                current = BULLET_RE.match(lines[index])
                if not current:
                    break
                current_level = min(4, len(current.group(1).replace("\t", "    ")) // 2)
                if current_level != level:
                    break
                items.append(current.group(2).strip())
                index += 1
            blocks.append({"type": "bullets", "items": items, "level": level})
            continue

        numbered = NUMBER_RE.match(line)
        if numbered:
            flush_paragraph()
            level = min(4, len(numbered.group(1).replace("\t", "    ")) // 2)
            items = []
            while index < len(lines):
                current = NUMBER_RE.match(lines[index])
                if not current:
                    break
                current_level = min(4, len(current.group(1).replace("\t", "    ")) // 2)
                if current_level != level:
                    break
                items.append(current.group(2).strip())
                index += 1
            blocks.append({"type": "numbered", "items": items, "level": level})
            continue

        if stripped in {"---", "***", "___"}:
            flush_paragraph()
            blocks.append({"type": "spacer", "height_pt": 8})
            index += 1
            continue

        paragraph.append(line)
        index += 1

    flush_paragraph()
    return blocks
