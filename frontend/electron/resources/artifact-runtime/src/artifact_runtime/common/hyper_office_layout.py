"""A publication gate for copy/edit jobs: source structure, text coverage and rendered geometry."""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections import Counter, defaultdict
from functools import lru_cache
from itertools import groupby, product
from math import ceil, floor
from pathlib import Path
from zipfile import ZipFile

import pdfplumber
from lxml import etree

from artifact_runtime.common.hyper_office_blocks import hyper_office_blocks
from artifact_runtime.common.hyper_office_validation import (
    _structure,
    hyper_drawing_markup_errors,
    hyper_part_styles,
)
from artifact_runtime.common.render import convert_to_pdf
from artifact_runtime.errors import ArtifactError


def _norm(text):
    return "".join(c.casefold() for c in unicodedata.normalize("NFKC", text) if c.isalnum())


def _pdf_words(page, flow=False):
    words = page.extract_words(x_tolerance=2, y_tolerance=2, use_text_flow=flow, return_chars=True)
    indices = {id(char): i for i, char in enumerate(page.chars)}
    result = []
    for word in words:
        if not _norm(word["text"]):
            continue
        chars = word.pop("chars")
        word["char_indices"] = [indices[id(char)] for char in chars]
        char = max(chars, key=lambda c: c["size"], default=None)
        word["norm"] = _norm(word["text"])
        word["baseline"] = (
            page.height - char["matrix"][5] if char and "matrix" in char else word["bottom"]
        )
        result.append(word)
    return result


def _pdf_data(path):
    pages = []
    with pdfplumber.open(path) as pdf:
        for number, page in enumerate(pdf.pages, 1):
            words, flow_words = _pdf_words(page), _pdf_words(page, True)
            # Word can emit an overlapping space which splits a closing period
            # from its word only in geometric order. Reconcile the two pools
            # by identical alphanumeric glyph IDs, never by text or proximity.
            word_glyphs = defaultdict(set)
            for word in words + flow_words:
                core = tuple(sorted(i for i in word["char_indices"] if _norm(page.chars[i]["text"])))
                word["glyph_core"] = core
                word_glyphs[core].update(word["char_indices"])
            for word in words + flow_words:
                word["char_indices"] = sorted(word_glyphs[word.pop("glyph_core")])
            images = [
                {
                    "digest": hashlib.sha256(i["stream"].get_data()).hexdigest(),
                    "box": [i[k] for k in ("x0", "top", "x1", "bottom")],
                }
                for i in page.images
            ]
            visible_chars = [
                c["text"]
                for c in page.chars
                if c["x0"] >= -0.5
                and c["x1"] <= page.width + 0.5
                and c["top"] >= -0.5
                and c["bottom"] <= page.height + 0.5
            ]
            text = _norm(
                "".join(visible_chars)
                + (page.within_bbox((0, 0, page.width, page.height)).extract_text() or "")
            )
            pages.append(
                {
                    "page": number,
                    "size": [page.width, page.height],
                    "words": words,
                    "flow_words": flow_words,
                    "images": images,
                    "text": text,
                    "characters": [
                        [
                            c["text"],
                            c["x0"],
                            c["top"],
                            c["x1"],
                            c["bottom"],
                            re.sub(r"^[A-Z]{6}\+", "", c["fontname"]),
                            c["size"],
                        ]
                        for c in page.chars
                    ],
                }
            )
    return pages


@lru_cache(maxsize=4096)
def _bidi_variants(text):
    # PDF words can place an attached Hebrew prefix after a Latin identifier,
    # while retaining the Latin letters' internal order ("SNDV-ו").
    runs = [
        "".join(chars)
        for _, chars in groupby(text, key=lambda c: unicodedata.bidirectional(c) in ("R", "AL"))
    ]
    variants = {text, text[::-1]}
    if len(runs) <= 6:
        for parts in product(*[(run, run[::-1]) for run in runs]):
            variants.add("".join(parts))
            variants.add("".join(reversed(parts)))
    return variants


def _span(pattern, words):
    """Semiglobal word alignment, tolerant of mixed RTL/LTR runs but not approximate edits."""
    m, n = len(pattern), len(words)
    if not m or not n:
        return None
    joins = [{} for _ in range(n + 1)]
    for j in range(1, n + 1):
        for count in range(2, min(32, j) + 1):
            segment = words[j - count : j]
            if sum(len(w["norm"]) for w in segment) > max(map(len, pattern)):
                break
            for combined in (
                "".join(w["norm"] for w in segment),
                "".join(w["norm"][::-1] for w in segment),
            ):
                # A Latin identifier within an RTL line can itself be spaced
                # into individual PDF words with the opposite reading order.
                for variant in _bidi_variants(combined):
                    joins[j].setdefault(variant, set()).add(count)
    previous = [0] * (n + 1)
    starts = list(range(n + 1))
    for i, token in enumerate(pattern, 1):
        current = [-2 * i] + [0] * n
        new_starts = [0] * (n + 1)
        for j, word in enumerate(words, 1):
            norm = word["norm"]
            score = 3 if token in _bidi_variants(norm) else -2
            options = [
                (previous[j - 1] + score, starts[j - 1]),
                (previous[j] - 2, starts[j]),
                (current[j - 1] - 2, new_starts[j - 1]),
            ]
            for count in joins[j].get(token, ()):
                options.append((previous[j - count] + 3, starts[j - count]))
            current[j], new_starts[j] = max(options, key=lambda a: a[0])
        previous, starts = current, new_starts
    end = max(range(1, n + 1), key=lambda j: previous[j])
    start = starts[end]
    if previous[end] < m * 1.65 or end <= start or end - start > sum(map(len, pattern)) + m * 3:
        return None
    return previous[end] / (3 * m), words[start:end]


def _word_lines(words):
    lines = []
    for word in sorted(words, key=lambda w: w.get("baseline", w["top"])):
        found = None
        for line in lines:
            first = line[0]
            if "baseline" in word and "baseline" in first:
                same = abs(word["baseline"] - first["baseline"]) < 0.4
            else:
                overlap = min(word["bottom"], first["bottom"]) - max(word["top"], first["top"])
                same = overlap > 0.25 * min(
                    word["bottom"] - word["top"], first["bottom"] - first["top"]
                )
            if same:
                found = line
                break
        if found is None:
            lines.append([word])
        else:
            found.append(word)
    return lines


def _locate(text, pages, page_index=None, occurrence=0, frame=None, claimed=None):
    pattern = [_norm(w) for w in text.split() if _norm(w)]
    if not pattern:
        return None
    candidates = [p for p in pages if page_index is None or p["page"] == page_index]
    tokens = set(pattern)
    scores = []
    for page in candidates:
        # Consumed occurrences must not crowd later pages out of the shortlist.
        used = (claimed or {}).get(page["page"], set())
        visible = {
            v
            for pool in ("words", "flow_words")
            for w in page.get(pool, [])
            if not used.intersection(w.get("char_indices", []))
            for v in (w["norm"], w["norm"][::-1])
        }
        if not visible:
            continue
        scores.append((len(tokens & visible) / max(1, len(tokens)), page))
    maximum = max((score for score, _ in scores), default=0)
    candidates = [
        page
        for score, page in sorted(scores, key=lambda pair: pair[0], reverse=True)
        if score >= maximum * 0.85
    ][:3]
    best = None
    best_order = None
    for p in candidates:
        if page_index is not None and p["page"] != page_index:
            continue
        for pool_name in ("words", "flow_words"):
            pool = p.get(pool_name, [])
            if claimed:
                used = claimed.get(p["page"], set())
                pool = [w for w in pool if not used.intersection(w.get("char_indices", []))]
            if frame is not None:
                left, top, right, bottom = frame
                # PowerPoint can render an overflowing paragraph below its original
                # text frame. Keep the shape's horizontal identity while allowing
                # a bounded vertical overflow search, including invisible text.
                lower = max(bottom + 12, top + (bottom - top) * 3)
                pool = [
                    w
                    for w in pool
                    if left - 3 <= (w["x0"] + w["x1"]) / 2 <= right + 3
                    and top - 8 <= w.get("baseline", w["bottom"]) <= lower
                ]
            if pool_name == "flow_words":
                # Preserve contiguous PDF text rows before choosing each row's
                # reading direction. Sorting all rows physically would insert
                # an overlapping heading into the middle of a paragraph.
                lines = []
                for word in pool:
                    baseline = word.get("baseline", word["bottom"])
                    previous = lines[-1][0] if lines else None
                    if (
                        previous is not None
                        and abs(baseline - previous.get("baseline", previous["bottom"])) < 0.4
                    ):
                        lines[-1].append(word)
                    else:
                        lines.append([word])
            else:
                lines = _word_lines(pool)
            orders = []
            for rtl in (False, True):
                rows = [sorted(line, key=lambda v: v["x0"], reverse=rtl) for line in lines]
                orders.append([w for row in rows for w in row])
                if rtl:
                    # RTL paragraphs retain the internal LTR order of Latin
                    # phrases and chemical lists. Reversing the entire row
                    # incorrectly turns "Gas Box" into "Box Gas".
                    mixed = []
                    for row in rows:
                        for latin, run in groupby(
                            row, key=lambda w: bool(re.fullmatch(r"[a-z0-9]+", w["norm"]))
                        ):
                            group = list(run)
                            mixed.extend(reversed(group) if latin else group)
                    orders.append(mixed)
            if pool_name == "flow_words":
                # PDF stream order separates even source text boxes which
                # overlap at the same physical position.
                orders.extend((pool, list(reversed(pool))))
            for words in orders:
                found = _span(pattern, words)
                if not found:
                    continue
                score, selected = found
                rows = _word_lines(selected)
                height = max(w["bottom"] for w in selected) - min(w["top"] for w in selected)
                indices = sorted({i for w in selected for i in w.get("char_indices", [])})
                # Resolve separate occurrences in PDF stream/document order
                # before preferring a more compact alignment of that occurrence.
                order = (p["page"], min(indices)) if claimed is not None and indices else None
                if best is None or score > best["score"] or (
                    score == best["score"]
                    and (
                        (order is not None and best_order is not None and order < best_order)
                        or (
                            order == best_order
                            and (len(rows), height) < (best["lines"], best["bottom"] - best["top"])
                        )
                    )
                ):
                    best_order = order
                    best = {
                        "page": p["page"],
                        "top": min(w["top"] for w in selected),
                        "bottom": max(w["bottom"] for w in selected),
                        "lines": len(rows),
                        "score": score,
                        "left": min(w["x0"] for w in selected),
                        "right": max(w["x1"] for w in selected),
                        "baseline": min(w.get("baseline", w["bottom"]) for w in selected),
                        "char_indices": indices,
                    }
                    if score == 1 and len(rows) == 1 and claimed is None:
                        return best
    if best is None and frame is not None:
        return _locate(text, pages, page_index, occurrence, claimed=claimed)
    return best


def _symbol(char):
    return bool(char.strip()) and not any(c.isalnum() for c in char)


def _same_line(a, b):
    # Glyphs of different sizes share a line when their boxes mostly overlap.
    overlap = min(a[4], b[4]) - max(a[2], b[2])
    return overlap > 0.5 * min(a[4] - a[2], b[4] - b[2])


def _locate_symbols(text, pages, page_index, claimed, frame=None):
    # A paragraph of only separators ("________") has no word to align. Match
    # its literal glyphs as one unclaimed run on one line, in document order.
    target = [c for c in text if not c.isspace()]
    if not target or not all(map(_symbol, target)):
        return None
    inside = None
    if frame is not None:
        # Like _locate: prefer the occurrence within this shape's frame.
        left, top, right, bottom = frame
        lower = max(bottom + 12, top + (bottom - top) * 3)

        def inside(c):
            return left - 3 <= (c[1] + c[3]) / 2 <= right + 3 and top - 8 <= c[4] <= lower

    for page in pages:
        if page_index is not None and page["page"] != page_index:
            continue
        chars, used = page.get("characters", []), claimed[page["page"]]
        for start in range(len(chars)):
            if inside is not None and not inside(chars[start]):
                continue
            run, i = [], start
            while i < len(chars) and len(run) < len(target):
                if chars[i][0].strip():
                    if (
                        i in used
                        or chars[i][0] != target[len(run)]
                        or not _same_line(chars[i], chars[start])
                    ):
                        break
                    run.append(i)
                elif not run:
                    break
                i += 1
            if len(run) == len(target):
                glyphs = [chars[i] for i in run]
                return {
                    "page": page["page"],
                    "top": min(c[2] for c in glyphs),
                    "bottom": max(c[4] for c in glyphs),
                    "lines": 1,
                    "score": 1,
                    "left": min(c[1] for c in glyphs),
                    "right": max(c[3] for c in glyphs),
                    "baseline": max(c[4] for c in glyphs),
                    "char_indices": run,
                }
    if frame is not None:
        return _locate_symbols(text, pages, page_index, claimed)
    return None


def _claim_own_symbols(text, chars, indices, claimed):
    # Glyphs with no letter or digit ("|", "&", "-", "____") belong to no PDF
    # word, so word alignment never assigns them. Claim the block's own missing
    # literal symbols by their place in its text: leading and trailing ones
    # just outside its glyphs in PDF stream order, inner ones only between its
    # own glyphs. A neighbouring cell's mark on the same line is never taken.
    owned = sorted(indices)
    letters = [i for i, c in enumerate(text) if c.isalnum()]
    if not owned or not letters:
        return
    missing = Counter(c for c in text if _symbol(c)) - Counter(chars[i][0] for i in owned)
    lead, inner, trail = (
        Counter(c for c in part if _symbol(c))
        for part in (
            text[: letters[0]],
            text[letters[0] : letters[-1] + 1],
            text[letters[-1] + 1 :],
        )
    )

    def claim(i, wanted, anchors):
        char = chars[i]
        if (
            i in claimed
            or i in own
            or not missing[char[0]]
            or not wanted[char[0]]
            or not any(_same_line(char, chars[a]) for a in anchors)
        ):
            return False
        indices.append(i)
        own.add(i)
        missing[char[0]] -= 1
        wanted[char[0]] -= 1
        return True

    # An inner mark can wrap to either neighbouring glyph's line.
    own = set(owned)
    previous = owned[0]
    for i in range(owned[0] + 1, owned[-1]):
        if i in own:
            previous = i
        elif chars[i][0].strip():
            following = next(j for j in range(i + 1, owned[-1] + 1) if j in own)
            claim(i, inner, (previous, following))
    # Right-to-left text can reach the PDF in visual order, so a leading or
    # trailing mark may sit on either side of the block in stream order. Take
    # it from the side whose next glyph is horizontally nearest, never from
    # beyond a space-sized gap, where a neighbouring cell's mark would be.
    # Walks pass over marks already claimed (Word can put a trailing blank
    # between the words and a leading dash), so repeat until nothing changes.
    progress = True
    while progress:
        progress = False
        for wanted in (lead, trail):
            sides = []
            for anchor, step in ((owned[0], -1), (owned[-1], 1)):
                i, spaces = anchor + step, 0
                while 0 <= i < len(chars) and (not chars[i][0].strip() or i in own):
                    if not chars[i][0].strip():
                        spaces += chars[i][3] - chars[i][1]
                    i += step
                if 0 <= i < len(chars) and wanted[chars[i][0]]:
                    c = chars[i]
                    gap = min(
                        (max(c[1] - o[3], o[1] - c[3], 0) for o in map(chars.__getitem__, own)
                         if _same_line(o, c)),
                        default=float("inf"),
                    )
                    # Rendered spaces are the text's own; only an unexplained
                    # gap (a cell boundary) keeps a neighbour's mark out.
                    if gap - spaces <= 0.75 * chars[anchor][6]:
                        sides.append((gap - spaces, step, anchor))
            for _, step, anchor in sorted(sides):
                i = anchor + step
                while 0 <= i < len(chars) and +wanted:
                    if chars[i][0].strip() and i not in own:
                        if not claim(i, wanted, (anchor,)):
                            break
                        progress = True
                    i += step


def _block_locations(blocks, pages, page_map, edits):
    # A table label can also occur inside an earlier subtitle or paragraph.
    # Attribute PDF glyphs in package block order, including unedited blocks,
    # so a later label cannot reuse an earlier block's matching substring.
    # Word's geometric and stream word lists partition bidi/font runs
    # differently; page character indices identify the same glyph in both.
    claimed = defaultdict(set)
    locations = {}
    page_characters = {p["page"]: p.get("characters", []) for p in pages}
    symbol_only = []
    for block in blocks:
        text = edits.get(block["id"], block["text"])
        if not _norm(text):
            # Match separator-only paragraphs after every worded block has
            # claimed its own separators.
            symbol_only.append((block, text))
            continue
        box = _locate(
            text, pages, page_map.get(block["part"]),
            frame=block.get("frame"), claimed=claimed,
        )
        if box:
            chars = page_characters[box["page"]]
            if chars:
                _claim_own_symbols(text, chars, box["char_indices"], claimed[box["page"]])
            claimed[box["page"]].update(box["char_indices"])
        locations[block["id"]] = box
    for block, text in symbol_only:
        box = _locate_symbols(
            text, pages, page_map.get(block["part"]), claimed, block.get("frame")
        )
        if box:
            claimed[box["page"]].update(box["char_indices"])
        locations[block["id"]] = box
    return locations


@lru_cache(maxsize=12)
def _page_pixels(path, number):
    import pypdfium2 as pdfium

    document = pdfium.PdfDocument(path)
    page = document[number - 1]
    bitmap = page.render(scale=1)
    image = bitmap.to_pil().convert("RGB")
    bitmap.close()
    page.close()
    document.close()
    return image


def _uniform_region(path, number, box):
    image = _page_pixels(str(path), number)
    rect = (
        max(0, floor(box["left"] - 1)),
        max(0, floor(box["top"] - 1)),
        min(image.width, ceil(box["right"] + 1)),
        min(image.height, ceil(box["bottom"] + 1)),
    )
    if rect[2] <= rect[0] or rect[3] <= rect[1]:
        return "offscreen"
    extrema = image.crop(rect).getextrema()
    return tuple(a for a, b in extrema) if all(a == b for a, b in extrema) else None


def _nonvisual_text(original_pdf, generated_pdf, old_box, new_box):
    regions = []
    for box in (old_box, new_box):
        for path in (original_pdf, generated_pdf):
            regions.append(_uniform_region(path, box["page"], box))
    return regions[0] is not None and all(color == regions[0] for color in regions)


def _slide_pages(source):
    ns = {
        "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
        "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    }
    with ZipFile(source) as z:
        rels = etree.fromstring(z.read("ppt/_rels/presentation.xml.rels"))
        targets = {n.get("Id"): n.get("Target").lstrip("/") for n in rels}
        presentation = etree.fromstring(z.read("ppt/presentation.xml"))
        out = {}
        for i, n in enumerate(presentation.findall("p:sldIdLst/p:sldId", ns), 1):
            target = targets[n.get("{" + ns["r"] + "}id")]
            out[target if target.startswith("ppt/") else "ppt/" + target] = i
        return out


def hyper_check_office_layout(
    source: Path, candidate: Path, plan_path: Path, outdir: Path, *, kind: str
) -> dict:
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    original = hyper_office_blocks(source, kind=kind)
    if original["source_sha256"] != plan.get("source_sha256"):
        raise ArtifactError("Source contract changed.", code="stale_office_blocks")
    blocks = {b["id"]: b for b in original["blocks"]}
    edits = {e["id"]: e["text"] for e in plan["edits"]}
    if len(edits) != len(plan["edits"]) or not edits or any(i not in blocks for i in edits):
        raise ArtifactError("Invalid block contract.", code="invalid_block_edits")
    actual = hyper_office_blocks(candidate, kind=kind)
    indexed = {(b["part"], b["index"]): b["text"] for b in actual["blocks"]}
    issues = []
    for b in original["blocks"]:
        expected = edits.get(b["id"], b["text"])
        if indexed.get((b["part"], b["index"])) != expected:
            issues.append(
                {
                    "type": "content",
                    "id": b["id"],
                    "error": "Requested text differs or an unselected block changed.",
                }
            )
    allowed = {blocks[i]["part"] for i in edits}
    with ZipFile(source) as a, ZipFile(candidate) as b:
        if a.namelist() != b.namelist():
            issues.append({"type": "structure", "error": "Package part set changed."})
        for name in a.namelist():
            if name not in b.namelist():
                continue
            old, new = a.read(name), b.read(name)
            if old == new:
                continue
            # PowerPoint refuses such a file whichever program renders the check.
            markup = hyper_drawing_markup_errors(name, new)
            if markup:
                issues.extend(
                    {"type": "structure", "part": name, "error": "Invalid slide markup: " + error}
                    for error in markup
                )
                continue
            styles = hyper_part_styles(a, name)
            if name not in allowed or _structure(etree.fromstring(old), styles) != _structure(
                etree.fromstring(new), styles
            ):
                issues.append(
                    {
                        "type": "structure",
                        "part": name,
                        "error": "Nontext or unselected content changed.",
                    }
                )
    if issues:
        return {"ok": False, "issues": issues}
    outdir.mkdir(parents=True, exist_ok=True)
    # The source hash names the baseline cache; candidates always get their own export folder.
    baseline = outdir / ("baseline-" + original["source_sha256"][:16])
    baseline.mkdir(exist_ok=True)
    original_pdf = baseline / (source.stem + ".pdf")
    cache = baseline / "layout-v5.json"
    backend_file = baseline / "backend.txt"
    if not original_pdf.exists() or not backend_file.exists():
        _, original_backend = convert_to_pdf(source, baseline)
        backend_file.write_text(original_backend)
        cache.unlink(missing_ok=True)
    original_backend = backend_file.read_text()
    if cache.exists():
        before = json.loads(cache.read_text())
    else:
        before = _pdf_data(original_pdf)
        cache.write_text(json.dumps(before))
    destination = outdir / ("candidate-" + hashlib.sha256(candidate.read_bytes()).hexdigest()[:16])
    destination.mkdir(exist_ok=True)
    generated_pdf, generated_backend = convert_to_pdf(candidate, destination)
    if generated_backend != original_backend:
        # One program may fail once (Office busy in another session): render that side again.
        if generated_backend == "microsoft-office":
            _, original_backend = convert_to_pdf(source, baseline)
            backend_file.write_text(original_backend)
            before = _pdf_data(original_pdf)
            cache.write_text(json.dumps(before))
        else:
            generated_pdf, generated_backend = convert_to_pdf(candidate, destination)
    if generated_backend != original_backend:
        # The original opened in one program and the copy only in another: the copy is likely
        # damaged for the owner's Office, and two renderers' layouts cannot be compared.
        return {
            "ok": False,
            "issues": [
                {
                    "type": "render",
                    "error": f"The original rendered with {original_backend} but the copy only "
                    f"with {generated_backend}; the copy may not open in the original's program.",
                }
            ],
        }
    after = _pdf_data(generated_pdf)
    if len(before) != len(after):
        issues.append({"type": "page_count", "original": len(before), "generated": len(after)})
    page_map = _slide_pages(source) if kind == "pptx" else {}
    original_locations = _block_locations(original["blocks"], before, page_map, {})
    generated_locations = _block_locations(original["blocks"], after, page_map, edits)
    metrics = []
    for block_id, new in edits.items():
        block = blocks[block_id]
        page = page_map.get(block["part"])
        old_box = original_locations[block_id]
        new_box = generated_locations[block_id]
        metric = {
            "id": block_id,
            "source_characters": len(block["text"]),
            "characters": len(new),
            "original": old_box,
            "generated": new_box,
        }
        metrics.append(metric)
        # Preserve hidden/white-on-white source placeholders as hidden. They have no visible line count to fit.
        if (
            kind == "pptx"
            and old_box
            and new_box
            and old_box["lines"] != new_box["lines"]
            and _nonvisual_text(original_pdf, generated_pdf, old_box, new_box)
        ):
            metric["nonvisual_source_placeholder"] = True
            continue
        if old_box and new_box and old_box["lines"] != new_box["lines"]:
            target = round(len(new) * old_box["lines"] / new_box["lines"])
            issues.append(
                {
                    "type": "text_fit",
                    "id": block_id,
                    "source_lines": old_box["lines"],
                    "generated_lines": new_box["lines"],
                    "characters": len(new),
                    "suggested_characters": target,
                }
            )
        novel = {_norm(w) for w in re.findall(r"[^\W\d_]+", new)} - {
            _norm(w) for w in re.findall(r"[^\W\d_]+", block["text"])
        }
        visible = "".join(p["text"] for p in after if page is None or p["page"] == page)
        missing = [
            w
            for w in novel
            if len(w) >= 3 and not any(variant in visible for variant in _bidi_variants(w))
        ]
        if missing:
            issues.append({"type": "visibility", "id": block_id, "missing_words": missing})
    for old_page, new_page in zip(before, after, strict=False):
        if old_page["size"] != new_page["size"]:
            issues.append({"type": "page_geometry", "page": old_page["page"]})
        old_images = old_page["images"]
        new_images = list(new_page["images"])
        for image in old_images:
            candidates = [
                (i, x) for i, x in enumerate(new_images) if x["digest"] == image["digest"]
            ]
            if not candidates:
                issues.append({"type": "image_missing", "page": old_page["page"]})
                continue
            i, match = min(
                candidates,
                key=lambda pair: sum(
                    abs(a - b) for a, b in zip(pair[1]["box"], image["box"], strict=True)
                ),
            )
            new_images.pop(i)
            if max(abs(a - b) for a, b in zip(match["box"], image["box"], strict=True)) > 0.3:
                # Image bullets follow text; their flow is checked by paragraph fitting too.
                width = image["box"][2] - image["box"][0]
                height = image["box"][3] - image["box"][1]
                if kind == "pptx" and width < 15 and height < 15:
                    continue
                preceding = [
                    m
                    for m in metrics
                    if m["original"]
                    and (
                        m["original"]["page"] < old_page["page"]
                        or (
                            m["original"]["page"] == old_page["page"]
                            and m["original"]["bottom"] <= image["box"][1] + 2
                        )
                    )
                ]
                preceding.sort(
                    key=lambda m: (m["original"]["page"], m["original"]["bottom"]), reverse=True
                )
                issues.append(
                    {
                        "type": "image_position",
                        "page": old_page["page"],
                        "delta_y": round(match["box"][1] - image["box"][1], 2),
                        "nearby_blocks": [m["id"] for m in preceding[:3]],
                    }
                )
        if new_images:
            issues.append({"type": "image_added", "page": old_page["page"]})
    unchanged_characters_match = True
    # A rectangle from either render could hide unedited text in the other.
    # Exclude only the edited block's attributed glyphs in its own render.
    edited_characters = {label: defaultdict(set) for label in ("original", "generated")}
    for metric in metrics:
        for label in ("original", "generated"):
            box = metric[label]
            if box:
                edited_characters[label][box["page"]].update(box.pop("char_indices", []))
    for old_page, new_page in zip(before, after, strict=False):

        def unedited(page, edited):
            signatures = []
            for i, char in enumerate(page.get("characters", [])):
                if i in edited or not str(char[0]).strip():
                    continue
                signatures.append(
                    (i, (char[0], *(round(v, 1) for v in char[1:5]), char[5], round(char[6], 2)))
                )
            return signatures

        def only(glyphs, extra):
            # Name the moved glyphs in page order, a space between separate runs.
            extra, text, previous = Counter(extra), "", None
            for i, signature in glyphs:
                if extra[signature]:
                    extra[signature] -= 1
                    joined = previous is None or (
                        i == previous[0] + 1 and signature[2] == previous[1]
                    )
                    text += ("" if joined else " ") + signature[0]
                    previous = i, signature[2]
            return text[:80]

        a_glyphs = unedited(old_page, edited_characters["original"][old_page["page"]])
        b_glyphs = unedited(new_page, edited_characters["generated"][new_page["page"]])
        a = Counter(signature for _, signature in a_glyphs)
        b = Counter(signature for _, signature in b_glyphs)
        if a != b:
            unchanged_characters_match = False
            moved = list((a - b) + (b - a))
            first_top = min(s[2] for s in moved)
            # Edited blocks at or above the first moved glyph are the likely cause.
            nearby = sorted(
                (
                    m
                    for m in metrics
                    if m["original"]
                    and (
                        m["original"]["page"] < old_page["page"]
                        or (
                            m["original"]["page"] == old_page["page"]
                            and m["original"]["top"] <= first_top + 2
                        )
                    )
                ),
                key=lambda m: (m["original"]["page"], m["original"]["top"]),
                reverse=True,
            )
            issues.append(
                {
                    "type": "unchanged_text_position",
                    "page": old_page["page"],
                    "source_only": sum((a - b).values()),
                    "generated_only": sum((b - a).values()),
                    "source_only_text": only(a_glyphs, a - b),
                    "generated_only_text": only(b_glyphs, b - a),
                    "nearby_blocks": [m["id"] for m in nearby[:3]],
                }
            )
    result = {
        "ok": not issues,
        "unchanged_characters_match": unchanged_characters_match,
        "issues": issues,
        "metrics": metrics,
        "source_pages": len(before),
        "generated_pages": len(after),
        "original_pdf": str(original_pdf),
        "generated_pdf": str(generated_pdf),
        "source_sha256": original["source_sha256"],
    }
    (outdir / "latest.json").write_text(json.dumps(result, indent=2, ensure_ascii=False))
    return result
