"""HyperTask's look at the pages of a Word file, against the file it was made from.

Both files are rendered by the same renderer (Microsoft Word when it is installed, else LibreOffice) and the pages are
compared for faults a reader would see: pictures, colours, filled areas or the page border gone, text off the page, a
blank page that was not there. Nothing here depends on where text sits on a page, so a translation, longer or shorter
text, or a layout mirrored for right-to-left reading compares as equal. Only what is certain is a fault; what may be a
fault (more pages, a different page size, content reaching the edge of the page) is "unsure".

It never fails the edit: with no renderer, a failed render or no time left, the answer says the pages were not looked
at, and why.
"""

from __future__ import annotations

import shutil
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image, ImageChops, ImageDraw, ImageFilter

from artifact_runtime.common.files import require_file
from artifact_runtime.common.render import (
    MAX_RENDER_PAGES,
    available_backends,
    convert_with_backend,
)
from artifact_runtime.errors import ArtifactError

VERSION = 1
# The whole check (both renders and the comparison) stops after this, by default.
TIMEOUT_SECONDS = 90
# A render is not started with less time left than this.
MIN_RENDER_SECONDS = 5
# Darker than this in any channel is ink; pdfium paints the page white.
INK = 235
# A colour differs from grey by at least this much between its strongest and weakest channel.
CHROMA = 48
# Filled areas: ink that is still there after an erosion of this many points (thicker than letter strokes).
FILL = 7
# A page border: lines along all four sides, each running along this share of the page, in the outer part of it.
LINE_SHARE = 0.75
OUTER_SHARE = 0.15
# A border is gone only when no side keeps a line this long (a shorter table or frame still has some).
NO_LINE = 0.3
# Lines are unbroken ink this many points long, counted in blocks of that length: letters and lines of text never are.
RUN = 16
# Less than this share of the original's picture, colour or fill area left is "unsure"; so is less than half of it.
GONE = 0.02
# Less than this (a share of one page, all pages together) is none at all: only that is a fault. Shorter coloured text
# (a long link shortened to one word) keeps some colour.
ABSENT = {"pictures": 1e-6, "colour": 1e-5, "fills": 5e-5}
# The outermost strip of the page, in points, and the ink in it that counts as content reaching the edge.
EDGE = 3
EDGE_PIXELS = 4
# Less ink than this share of the page is a blank page.
BLANK = 0.0003


@dataclass
class HyperWordPage:
    """What one rendered page shows. Areas are shares of the page."""

    size: tuple[float, float]
    text: int
    text_off: int
    pictures: float
    ink: float
    colour: float
    fills: float
    # The share of the page the shortest of the four side lines runs along (0 when a side has none).
    frame: float
    # The share of the page the longest of the four side lines runs along.
    reach: float
    edges: frozenset[str]

    @property
    def border(self) -> bool:
        return self.frame >= LINE_SHARE

    @property
    def blank(self) -> bool:
        return self.ink < BLANK and not self.text and not self.pictures


def _mask(channel: Image.Image, limit: int, *, above: bool = False) -> Image.Image:
    return channel.point(lambda value: 255 if (value >= limit if above else value < limit) else 0)


def _share(mask: Image.Image) -> float:
    width, height = mask.size
    return mask.histogram()[255] / max(1, width * height)


def _sides(mask: Image.Image) -> tuple[float, ...]:
    """How far the longest line along each side of the page (left, right, top, bottom) runs, as a share of the page."""
    width, height = mask.size

    def solid(image: Image.Image) -> Image.Image:
        return image.point(lambda value: 255 if value >= 250 else 0)

    # Blocks of RUN points along the line's direction that are wholly ink, then their share of each column or row.
    down = solid(mask.resize((width, max(1, height // RUN)), Image.Resampling.BOX))
    across = solid(mask.resize((max(1, width // RUN), height), Image.Resampling.BOX))
    columns = list(down.resize((width, 1), Image.Resampling.BOX).tobytes())
    rows = list(across.resize((1, height), Image.Resampling.BOX).tobytes())
    outer_x = max(1, int(width * OUTER_SHARE))
    outer_y = max(1, int(height * OUTER_SHARE))
    sides = (
        columns[:outer_x],
        columns[width - outer_x :],
        rows[:outer_y],
        rows[height - outer_y :],
    )
    return tuple(max(side) / 255 for side in sides)


def _edges(mask: Image.Image) -> frozenset[str]:
    width, height = mask.size
    # Left and right are one side: a layout mirrored for right-to-left reading swaps them.
    strips = (
        ("top", (0, 0, width, EDGE)),
        ("bottom", (0, height - EDGE, width, height)),
        ("side", (0, 0, EDGE, height)),
        ("side", (width - EDGE, 0, width, height)),
    )
    return frozenset(name for name, box in strips if mask.crop(box).histogram()[255] >= EDGE_PIXELS)


def hyper_word_page(page) -> HyperWordPage:
    """Measure one pdfium page, rendered at 72 dpi (one pixel per point)."""
    import pypdfium2.raw as raw

    left, bottom, right, top = page.get_bbox()
    width, height = right - left, top - bottom
    image = page.render(scale=1).to_pil().convert("RGB")
    pixels_x, pixels_y = image.size
    scale_x, scale_y = pixels_x / max(width, 1), pixels_y / max(height, 1)

    # Pictures: their area on the page, and their boxes kept out of the colour and fill measures, so a lost picture
    # is reported once.
    boxes = []
    area = 0.0
    for item in page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE]):
        x0, y0, x1, y1 = item.get_bounds()
        x0, x1 = max(x0, left), min(x1, right)
        y0, y1 = max(y0, bottom), min(y1, top)
        if x1 <= x0 or y1 <= y0:
            continue
        area += (x1 - x0) * (y1 - y0)
        boxes.append(
            (
                (x0 - left) * scale_x,
                (top - y1) * scale_y,
                (x1 - left) * scale_x,
                (top - y0) * scale_y,
            )
        )

    red, green, blue = image.split()
    darkest = ImageChops.darker(ImageChops.darker(red, green), blue)
    brightest = ImageChops.lighter(ImageChops.lighter(red, green), blue)
    ink = _mask(darkest, INK)
    colour = ImageChops.multiply(
        _mask(ImageChops.subtract(brightest, darkest), CHROMA, above=True), ink
    )
    drawn = ink.copy()
    if boxes:
        for mask in (drawn, colour):
            draw = ImageDraw.Draw(mask)
            for box in boxes:
                draw.rectangle(box, fill=0)
    fills = drawn.filter(ImageFilter.MinFilter(FILL))

    textpage = page.get_textpage()
    try:
        count = textpage.count_chars()
        text = (
            sum(1 for char in textpage.get_text_range(0, count) if not char.isspace())
            if count
            else 0
        )
        off = 0
        for index in range(count):
            x0, y0, x1, y1 = textpage.get_charbox(index)
            if x1 <= x0 and y1 <= y0:
                continue
            middle_x, middle_y = (x0 + x1) / 2, (y0 + y1) / 2
            if not (left <= middle_x <= right and bottom <= middle_y <= top):
                off += 1
    finally:
        textpage.close()

    # Lines are measured without the filled areas: a band across the page is not a border.
    sides = _sides(ImageChops.subtract(drawn, fills.filter(ImageFilter.MaxFilter(FILL + 2))))
    return HyperWordPage(
        size=(round(width, 1), round(height, 1)),
        text=text,
        text_off=off,
        pictures=min(1.0, area / max(width * height, 1)),
        ink=_share(ink),
        colour=_share(colour),
        fills=_share(fills),
        frame=min(sides),
        reach=max(sides),
        edges=_edges(ink),
    )


class _OutOfTime(Exception):
    pass


def hyper_word_pdf_pages(
    pdf: Path, *, max_pages: int = MAX_RENDER_PAGES, deadline: float | None = None
) -> tuple[list[HyperWordPage], int]:
    """Each page of `pdf` (at most `max_pages`) and how many pages it has, measured before `deadline` (monotonic)."""
    import pypdfium2 as pdfium

    document = pdfium.PdfDocument(str(pdf))
    try:
        total = len(document)
        pages = []
        for index in range(min(total, max_pages)):
            page = document[index]
            try:
                pages.append(hyper_word_page(page))
            finally:
                page.close()
            if deadline is not None and time.monotonic() > deadline:
                raise _OutOfTime
        return pages, total
    finally:
        document.close()


def _finding(
    level: str, code: str, message: str, page: int | None = None, value: str | None = None
) -> dict:
    return {
        "level": level,
        "code": code,
        "page": page,
        "message": message,
        **({"value": value} if value is not None else {}),
    }


def hyper_word_compare_pages(
    source: list[HyperWordPage],
    result: list[HyperWordPage],
    *,
    source_total: int | None = None,
    result_total: int | None = None,
) -> list[dict]:
    """Faults (sure) and unsure items of the `result` pages against the `source` pages, faults first."""
    if not source or not result:
        return []
    source_total = source_total or len(source)
    result_total = result_total or len(result)
    found: list[dict] = []

    # Pages past the measured ones may hold what seems lost: then a loss is only unsure.
    truncated = source_total > len(source) or result_total > len(result)

    def total(pages: list[HyperWordPage], name: str) -> float:
        return sum(getattr(page, name) for page in pages)

    # The original's pages the result has too: a design only on pages a shorter text no longer reaches may have gone
    # with them.
    early = source[: len(result)]

    def loss(name: str, minimum: float, lost: str, fewer: str | None) -> None:
        # Summed over pages, so a design repeated on every page weighs more than once. Only what is gone altogether,
        # and was on a page the result still has, is a fault.
        had, kept = total(source, name), total(result, name)
        if had < minimum:
            return
        if kept < had * GONE or kept < ABSENT[name]:
            sure = kept < ABSENT[name] and total(early, name) >= minimum and not truncated
            # A doubt is worded as one: some may be left, or be on pages not compared.
            message = (
                lost if sure else f"Possibly lost: {lost[0].lower()}{lost[1:]} Check the pages."
            )
            found.append(
                _finding("fault" if sure else "unsure", f"page_{name}_lost", message, value=name)
            )
        elif fewer and kept < had * 0.5:
            found.append(_finding("unsure", f"page_{name}_fewer", fewer, value=name))

    loss(
        "pictures",
        0.003,
        "The pictures of the original (such as a logo) are not on any page.",
        "Less than half of the original's picture area is on the pages.",
    )
    # Coloured text shrinks with shorter text, so only colour that is gone counts.
    loss(
        "colour",
        0.002,
        "The colours of the original are gone: the pages show almost no colour.",
        None,
    )
    loss(
        "fills",
        0.01,
        "The filled or coloured areas of the original (such as bands or shading) are gone.",
        "Less than half of the original's filled or coloured areas are on the pages.",
    )
    if any(page.border for page in source) and not any(page.border for page in result):
        # A table or frame that grew shorter is not a lost border: some long lines along the sides are left.
        gone = (
            max(page.reach for page in result) < NO_LINE
            and any(page.border for page in early)
            and not truncated
        )
        found.append(
            _finding(
                "fault" if gone else "unsure",
                "page_border_lost" if gone else "page_border_changed",
                "The page border of the original is gone."
                if gone
                else "The lines along the sides of the pages are shorter than the original's page border.",
                value="border",
            )
        )

    source_blank = sum(page.blank for page in source)
    blank = [index + 1 for index, page in enumerate(result) if page.blank]
    if len(blank) > source_blank:
        # A blank page is named only when the original has none: else which one is new is not known. Past the pages
        # measured, the original may have one more.
        if source_blank or truncated:
            found.append(
                _finding(
                    "unsure",
                    "page_blank_more",
                    f"It has {len(blank)} blank pages; the original has {source_blank}.",
                    value=f"{len(blank)}/{source_blank}",
                )
            )
        else:
            found.append(
                _finding("fault", "page_blank", f"Page {blank[0]} is blank.", page=blank[0])
            )
    off = [index + 1 for index, page in enumerate(result) if page.text_off]
    if off:
        # Text off the page of the file it was made from is not this edit's fault, but is still there to be seen (a
        # draft's fault then carries on, HyperWordPages).
        new = not any(page.text_off for page in source)
        found.append(
            _finding(
                "fault" if new else "unsure",
                "page_text_off" if new else "page_text_off_still",
                f"Text on page {off[0]} is placed off the page, where nobody can read it.",
                page=off[0],
            )
        )

    if result_total >= source_total + 2 and result_total > source_total * 1.5:
        found.append(
            _finding(
                "unsure",
                "page_more_pages",
                f"It has {result_total} pages; the original has {source_total}.",
                value=f"{result_total}/{source_total}",
            )
        )
    width, height = source[0].size
    new_width, new_height = result[0].size
    if abs(new_width - width) > width * 0.02 or abs(new_height - height) > height * 0.02:
        found.append(
            _finding(
                "unsure",
                "page_size_changed",
                "Its page size differs from the original's.",
                value=f"{new_width:.0f}x{new_height:.0f}/{width:.0f}x{height:.0f}",
            )
        )
    if all(page.text for page in source):
        textless = [
            index + 1 for index, page in enumerate(result) if page.text == 0 and not page.blank
        ]
        if textless:
            found.append(
                _finding(
                    "unsure", "page_no_text", f"Page {textless[0]} has no text.", page=textless[0]
                )
            )
    edges = frozenset().union(*(page.edges for page in source))
    for index, page in enumerate(result):
        new = sorted(page.edges - edges)
        if new:
            found.append(
                _finding(
                    "unsure",
                    "page_edge",
                    f"Content on page {index + 1} reaches the {new[0]} edge of the page and may be cut off.",
                    page=index + 1,
                    value=new[0],
                )
            )
            break

    return sorted(found, key=lambda item: item["level"] != "fault")


def _render(document: Path, folder: Path, backend: str, timeout: float) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    # The renderers name their output after the input: a copy under a fixed name keeps both renders apart and short.
    copy = folder / f"document{document.suffix.lower()}"
    shutil.copyfile(document, copy)
    return convert_with_backend(copy, folder, "docx", backend, timeout=timeout)


def _not_checked(reason: str, message: str, **extra: Any) -> dict:
    return {
        "ok": True,
        "version": VERSION,
        "checked": False,
        "reason": reason,
        "message": message,
        **extra,
    }


def hyper_word_pages(candidate: Path, source: Path, *, timeout: float = TIMEOUT_SECONDS) -> dict:
    """Render `candidate` and `source` with the same renderer and compare their pages."""
    candidate = require_file(candidate)
    source = require_file(source)
    started = time.monotonic()
    backends = available_backends("docx")
    if not backends:
        return _not_checked(
            "no_renderer",
            "Neither Microsoft Word nor LibreOffice is available, so the pages were not looked at.",
        )
    attempts: list[dict] = []
    for backend in backends:
        try:
            with tempfile.TemporaryDirectory(prefix="ht-pages-") as directory:
                root = Path(directory)
                pdfs = []
                for name, document in (("source", source), ("result", candidate)):
                    left = timeout - (time.monotonic() - started)
                    if left < MIN_RENDER_SECONDS:
                        return _not_checked(
                            "timeout",
                            "There was no time left to render the pages, so they were not looked at.",
                            attempts=attempts,
                        )
                    pdfs.append(_render(document, root / name, backend, left))
                deadline = started + timeout
                (source_pages, source_total), (result_pages, result_total) = (
                    hyper_word_pdf_pages(pdf, deadline=deadline) for pdf in pdfs
                )
        except _OutOfTime:
            return _not_checked(
                "timeout",
                "There was no time left to look at the pages, so they were not looked at.",
                attempts=attempts,
            )
        except Exception as error:  # noqa: BLE001 - a renderer that fails hands over to the next one
            message = (
                error.message
                if isinstance(error, ArtifactError)
                else f"{type(error).__name__}: {error}"
            )
            attempts.append({"backend": backend, "error": message[:300]})
            continue
        findings = hyper_word_compare_pages(
            source_pages, result_pages, source_total=source_total, result_total=result_total
        )
        counts = {
            level: sum(item["level"] == level for item in findings) for level in ("fault", "unsure")
        }
        return {
            "ok": True,
            "version": VERSION,
            "checked": True,
            "renderer": backend,
            "pages": {"source": source_total, "result": result_total},
            "counts": counts,
            "findings": findings,
            "seconds": round(time.monotonic() - started, 1),
        }
    return _not_checked(
        "render_failed",
        "The pages could not be rendered, so they were not looked at.",
        attempts=attempts,
    )
