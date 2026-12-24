"""Address Office text by immutable block IDs instead of asking a model to retype source text."""

from __future__ import annotations

import hashlib
import re
from collections import defaultdict
from difflib import SequenceMatcher
from pathlib import Path
from zipfile import ZipFile

from lxml import etree

from artifact_runtime.common.files import require_file
from artifact_runtime.common.hyper_office import (
    _replace_xml,
    _xml_text_groups,
    hyper_write_office_package,
)
from artifact_runtime.common.hyper_office_direction import (
    HyperWordStyles,
    hyper_direction_styles,
    hyper_text_letters,
)
from artifact_runtime.common.render import available_backends
from artifact_runtime.errors import ArtifactError

# A letter of any script (not a digit, sign or space).
_LETTER = re.compile(r"[^\W\d_]")


def _ppt_frames(data, groups):
    """Use source text-frame geometry to distinguish duplicate placeholders on the same slide."""
    ns = {
        "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
        "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    }
    root = etree.fromstring(data, parser=etree.XMLParser(resolve_entities=False, no_network=True))
    text_nodes = [n for n in root.iter() if n.tag == "{" + ns["a"] + "}t" and n.text]
    parsed = [n for group in groups for n in group]
    if len(text_nodes) != len(parsed) or any(
        a.text != b.text for a, b in zip(text_nodes, parsed, strict=True)
    ):
        return {}
    result = {}
    for node, source_node in zip(text_nodes, parsed, strict=True):
        shape = next(
            (
                p
                for p in node.iterancestors()
                if p.tag in ("{" + ns["p"] + "}sp", "{" + ns["p"] + "}graphicFrame")
            ),
            None,
        )
        if shape is None:
            continue
        transform = shape.find("p:spPr/a:xfrm", ns)
        if transform is None:
            transform = shape.find("p:xfrm", ns)
        if transform is None or int(transform.get("rot", "0")):
            continue
        off, ext = transform.find("a:off", ns), transform.find("a:ext", ns)
        if off is None or ext is None:
            continue
        x, y, cx, cy = [int(v) for v in (off.get("x"), off.get("y"), ext.get("cx"), ext.get("cy"))]
        # Grouped/rotated frames require their full transform; leave them to text alignment rather than guess.
        if any(p.tag == "{" + ns["p"] + "}grpSp" for p in shape.iterancestors()):
            continue
        result[source_node.start] = [x / 12700, y / 12700, (x + cx) / 12700, (y + cy) / 12700]
    return result


_MC = "http://schemas.openxmlformats.org/markup-compatibility/2006"


def _hyper_backup_copies(groups) -> tuple[set[int], dict[int, int]]:
    """Word keeps each text box twice: shown in mc:Choice, a backup for older readers in mc:Fallback.

    Returns the indexes of groups inside a backup, and each shown group's backup twin. Twins are
    paired by order inside one mc:AlternateContent, only when both sides hold the same texts.
    """
    backups: set[int] = set()
    sides: dict[int, dict[str, list[int]]] = {}
    for index, group in enumerate(groups):
        branch = None
        node = group[0].parent
        while node is not None:
            if node.tag == _MC + "}Fallback":
                backups.add(index)
            if branch is None and node.tag in (_MC + "}Choice", _MC + "}Fallback"):
                branch = node
            node = node.parent
        if branch is not None and branch.parent is not None:
            side = "backup" if branch.tag.endswith("}Fallback") else "shown"
            sides.setdefault(id(branch.parent), {"shown": [], "backup": []})[side].append(index)
    twins: dict[int, int] = {}
    text = lambda index: "".join(node.text for node in groups[index])  # noqa: E731
    for pair in sides.values():
        shown, backup = pair["shown"], pair["backup"]
        if shown and len(shown) == len(backup) and all(text(a) == text(b) for a, b in zip(shown, backup)):
            twins.update(zip(shown, backup))
    return backups, twins


def hyper_office_blocks(path: Path, *, kind: str) -> dict:
    source = require_file(path)
    prefix = "word/" if kind == "docx" else "ppt/"
    blocks = []
    with ZipFile(source) as archive:
        names = archive.namelist()
        if len(set(names)) != len(names):
            raise ArtifactError("Duplicate Office package parts.", code="invalid_office_package")
        main = "word/document.xml" if kind == "docx" else "ppt/presentation.xml"
        if main not in names:
            raise ArtifactError("Missing main Office part.", code="invalid_office_package")
        for part in names:
            if not part.startswith(prefix) or not part.endswith(".xml"):
                continue
            data = archive.read(part)
            groups = _xml_text_groups(data)
            frames = _ppt_frames(data, groups) if kind == "pptx" else {}
            backups, twins = _hyper_backup_copies(groups)
            base = len(blocks)
            for index, group in enumerate(groups):
                text = "".join(node.text for node in group)
                blocks.append(
                    {
                        "id": f"b{len(blocks) + 1}",
                        "part": part,
                        "index": index,
                        "text": text,
                        "characters": len(text),
                        **({"frame": frames[group[0].start]} if group[0].start in frames else {}),
                        # A hidden backup copy, and the backup a shown line's text must also go to.
                        **({"backup": True} if index in backups else {}),
                        **({"backup_id": f"b{base + twins[index] + 1}"} if index in twins else {}),
                        "body": part == "word/document.xml"
                        if kind == "docx"
                        else bool(re.fullmatch(r"ppt/slides/slide\d+\.xml", part)),
                    }
                )
    return {
        "ok": True,
        "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
        "render_backends": available_backends(kind),
        "blocks": blocks,
    }


def hyper_apply_office_blocks(path: Path, plan: dict, out: Path, *, kind: str) -> dict:
    source = require_file(path)
    extracted = hyper_office_blocks(source, kind=kind)
    if plan.get("source_sha256") != extracted["source_sha256"]:
        raise ArtifactError(
            "The source changed after its blocks were read.", code="stale_office_blocks"
        )
    by_id = {block["id"]: block for block in extracted["blocks"]}
    edits = plan.get("edits")
    if not isinstance(edits, list) or not edits or len(edits) > 500:
        raise ArtifactError("Provide 1–500 block edits.", code="invalid_block_edits")
    seen = set()
    grouped = defaultdict(list)
    for edit in edits:
        if not isinstance(edit, dict) or set(edit) != {"id", "text"}:
            raise ArtifactError(
                "Each block edit needs id and text only.", code="invalid_block_edits"
            )
        block_id, text = edit["id"], edit["text"]
        if not isinstance(block_id, str) or block_id not in by_id or block_id in seen:
            raise ArtifactError(
                "Unknown, duplicate or stale text block ID.", code="invalid_block_edits"
            )
        if (
            not isinstance(text, str)
            or not text.strip()
            or len(text) > 10000
            or re.search(r"[\x00-\x1f\ud800-\udfff\ufffe\uffff]", text)
        ):
            raise ArtifactError(
                "Rewritten blocks require nonempty text without new breaks or control characters.",
                code="invalid_block_edits",
            )
        seen.add(block_id)
        grouped[by_id[block_id]["part"]].append((by_id[block_id], text))
    changes = {}
    changed = []
    # The document's letters with every edit in place: a part with none of its own (a footer holding only a
    # page number or a phone line) follows them.
    final_by_id = {edit["id"]: edit["text"] for edit in edits}
    document_letters = hyper_text_letters(
        final_by_id.get(block["id"], block["text"])
        for block in extracted["blocks"]
        if not block.get("backup")
    )
    with ZipFile(source) as archive:
        styles = HyperWordStyles.from_package(archive) if kind == "docx" else None
        for part, selected in grouped.items():
            original = data = archive.read(part)
            # A line's direction is judged against the part as it will be once every block is
            # written.
            final = {block["index"]: text for block, text in selected}
            letters = hyper_text_letters(
                final.get(index, "".join(node.text for node in group))
                for index, group in enumerate(_xml_text_groups(original))
            )
            if not any(letters):
                letters = document_letters
            group_edits = {}
            same_text = set()
            for block, text in selected:
                old = block["text"]
                if old == text:
                    if _LETTER.search(text):
                        continue
                    # A line without letters sent as it was (a phone number, a date) still takes the
                    # direction of the text around it: its first character is written again in place.
                    deltas = {old: [(0, 1, text[0])]}
                    same_text.add(block["index"])
                else:
                    deltas = {
                        old: [
                            (i, j, text[a:b])
                            for tag, i, j, a, b in SequenceMatcher(
                                None, old, text, autojunk=False
                            ).get_opcodes()
                            if tag != "equal"
                        ]
                    }
                group_edits[block["index"]] = (re.compile(re.escape(old)), deltas)
            if group_edits:
                # One pass per part: a paragraph's direction is judged on all of its new text.
                data, counts, _ = _replace_xml(
                    data,
                    None,
                    None,
                    group_edits=group_edits,
                    styles=styles or hyper_direction_styles(archive, part, kind),
                    rewrite_letters=letters,
                    same_text_groups=frozenset(same_text),
                )
                if any(counts[index] != 1 for index in group_edits):
                    raise ArtifactError(
                        "Text block could not be addressed exactly.", code="stale_office_blocks"
                    )
                changed.extend(
                    block["id"]
                    for block, text in selected
                    if block["index"] in group_edits and block["text"] != text
                )
            if data != original:
                changes[part] = data
    fidelity = hyper_write_office_package(source, out, changes)
    return {"ok": True, "output": str(out), "changed_blocks": sorted(changed), "fidelity": fidelity}
