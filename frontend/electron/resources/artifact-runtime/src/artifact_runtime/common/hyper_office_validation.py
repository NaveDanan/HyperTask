"""Validate substantive reference-based rewrites without prescribing the model's new prose."""

from __future__ import annotations

from difflib import SequenceMatcher
from pathlib import Path
from zipfile import ZipFile

from lxml import etree

_TEXT = {
    "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t",
    "{http://schemas.openxmlformats.org/drawingml/2006/main}t",
}
_PARAGRAPH = {tag[:-1] + "p" for tag in _TEXT}
_SPACE = "{http://www.w3.org/XML/1998/namespace}space"


def _parse(data: bytes):
    return etree.fromstring(data, parser=etree.XMLParser(resolve_entities=False, no_network=True))


def _paragraphs(root):
    paragraphs = []
    for node in root.iter():
        if node.tag not in _PARAGRAPH:
            continue
        text = []
        for child in node.iter():
            if child.tag not in _TEXT:
                continue
            nearest = next(
                (parent for parent in child.iterancestors() if parent.tag in _PARAGRAPH), None
            )
            if nearest is node:
                text.append(child.text or "")
        paragraphs.append("".join(text))
    return paragraphs


def _structure(root):
    for node in root.iter():
        if node.tag in _TEXT:
            node.text = "__EDITABLE_TEXT__"
            node.attrib.pop(_SPACE, None)
    return etree.tostring(root, method="c14n")


def hyper_validate_office_rewrite(
    original: Path,
    generated: Path,
    *,
    allowed_parts: list[str],
    required_text: list[str],
    minimum_changed_paragraphs: int,
    minimum_changed_letters: int,
    target_paragraphs: dict[str, list[str]] | None = None,
) -> dict:
    """Require substantial new letter content and preserve every nontext package property."""
    changes, violations, changed_parts = [], [], []
    generated_text = []
    targets_changed = []
    with ZipFile(original) as before, ZipFile(generated) as after:
        names_match = before.namelist() == after.namelist()
        if not names_match:
            violations.append("Package part names or ordering changed.")
        for name in before.namelist():
            if name not in after.namelist():
                continue
            old_data, new_data = before.read(name), after.read(name)
            if name.endswith(".xml") and name.startswith(("word/", "ppt/")):
                root = _parse(new_data)
                generated_text.extend(node.text or "" for node in root.iter() if node.tag in _TEXT)
            if old_data == new_data:
                continue
            changed_parts.append(name)
            if name not in allowed_parts:
                violations.append(f"Unselected part changed: {name}")
                continue
            a, b = _parse(old_data), _parse(new_data)
            old_paragraphs, new_paragraphs = _paragraphs(a), _paragraphs(b)
            if _structure(a) != _structure(b):
                violations.append(f"Formatting or nontext structure changed: {name}")
            if len(old_paragraphs) != len(new_paragraphs):
                violations.append(f"Paragraph count changed: {name}")
            for index, (old, new) in enumerate(zip(old_paragraphs, new_paragraphs, strict=False)):
                if old == new:
                    continue
                edits = SequenceMatcher(None, old, new, autojunk=False).get_opcodes()
                letters = sum(
                    sum(c.isalpha() for c in old[i:j] + new[x:y])
                    for tag, i, j, x, y in edits
                    if tag != "equal"
                )
                changes.append(
                    {
                        "part": name,
                        "paragraph": index,
                        "original": old,
                        "generated": new,
                        "changed_letters": letters,
                    }
                )
            for text in (target_paragraphs or {}).get(name, []):
                positions = [
                    index for index, value in enumerate(old_paragraphs)
                    if value == text or value.strip() == text.strip()
                ]
                if not positions:
                    positions = [index for index, value in enumerate(old_paragraphs) if text in value]
                targets_changed.append(
                    {
                        "part": name,
                        "source_text": text,
                        "ok": bool(positions)
                        and all(
                            index < len(new_paragraphs)
                            and new_paragraphs[index] != old_paragraphs[index]
                            for index in positions
                        ),
                    }
                )
        # Unchanged parts containing selected text are still failures of the requested rewrite.
        for name, texts in (target_paragraphs or {}).items():
            if name in changed_parts:
                continue
            targets_changed.extend(
                {"part": name, "source_text": text, "ok": False} for text in texts
            )
    changed_letters = sum(change["changed_letters"] for change in changes)
    substantive_paragraphs = sum(change["changed_letters"] >= 4 for change in changes)
    fulltext = "\n".join(generated_text)
    missing = [
        text
        for text in required_text
        if text not in fulltext and text not in "".join(generated_text)
    ]
    all_targets = all(target["ok"] for target in targets_changed)
    return {
        "ok": not violations
        and not missing
        and all_targets
        and substantive_paragraphs >= minimum_changed_paragraphs
        and changed_letters >= minimum_changed_letters,
        "original": str(original),
        "generated": str(generated),
        "package_parts_match": names_match,
        "nontext_structure_preserved": not violations,
        "changed_parts": changed_parts,
        "violations": violations,
        "changed_paragraphs": substantive_paragraphs,
        "minimum_changed_paragraphs": minimum_changed_paragraphs,
        "changed_letters": changed_letters,
        "minimum_changed_letters": minimum_changed_letters,
        "required_text_missing": missing,
        "all_targets_rewritten": all_targets,
        "targets": targets_changed,
        "changes": changes,
    }
