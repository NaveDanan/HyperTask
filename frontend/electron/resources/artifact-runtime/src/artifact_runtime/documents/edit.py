from __future__ import annotations

import os
import zipfile
from pathlib import Path

from docx import Document
from lxml import etree

from artifact_runtime.common.files import ensure_parent
from artifact_runtime.documents.xml import qn
from artifact_runtime.errors import ArtifactError

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
COMMENT_PARTS = {
    "word/comments.xml",
    "word/commentsExtended.xml",
    "word/commentsIds.xml",
    "word/people.xml",
}


def replace_text(path: Path, replacements: dict[str, str], out: Path | None = None) -> dict:
    from artifact_runtime.common.hyper_office import hyper_replace_office_text

    return hyper_replace_office_text(path, replacements, out, kind="docx")


def set_core_properties(path: Path, out: Path | None = None, **values) -> dict:
    from artifact_runtime.common.files import require_file
    from artifact_runtime.common.hyper_office import hyper_write_office_package

    source = require_file(path, label="document")
    namespaces = {
        "title": ("http://purl.org/dc/elements/1.1/", "title"),
        "author": ("http://purl.org/dc/elements/1.1/", "creator"),
        "subject": ("http://purl.org/dc/elements/1.1/", "subject"),
        "comments": ("http://purl.org/dc/elements/1.1/", "description"),
        **{key: ("http://schemas.openxmlformats.org/package/2006/metadata/core-properties", local)
           for key, local in {"keywords": "keywords", "category": "category",
                              "last_modified_by": "lastModifiedBy"}.items()},
    }
    applied = {key: value for key, value in values.items() if key in namespaces and value is not None}
    with zipfile.ZipFile(source) as archive:
        original = archive.read("docProps/core.xml")
    root = etree.fromstring(original, parser=etree.XMLParser(resolve_entities=False, no_network=True))
    changed = False
    for key, value in applied.items():
        ns, local = namespaces[key]
        tag = f"{{{ns}}}{local}"
        node = root.find(tag)
        if node is None:
            node = etree.SubElement(root, tag)
            changed = True
        if (node.text or "") != value:
            node.text = value
            changed = True
    changes = {"docProps/core.xml": etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)} if changed else {}
    target = (out or source).expanduser().resolve()
    fidelity = hyper_write_office_package(source, target, changes)
    return {"ok": True, "output": str(target), "properties": applied, "fidelity": fidelity}


def merge_documents(inputs: list[Path], output: Path) -> dict:
    from docx.oxml.ns import nsmap as docx_nsmap

    paths = [path.expanduser().resolve() for path in inputs]
    if not paths:
        raise ArtifactError("Provide at least one input document.", code="invalid_input")
    for path in paths:
        if not path.exists():
            raise ArtifactError(f"Document not found: {path}", code="file_not_found")
    original_nsmap = dict(docx_nsmap)
    try:
        from docxcompose.composer import Composer

        master = Document(str(paths[0]))
        composer = Composer(master)
        merged = 1
        for path in paths[1:]:
            master.add_page_break()
            composer.append(Document(str(path)))
            merged += 1
        output = output.expanduser().resolve()
        ensure_parent(output)
        temp = output.with_name(output.stem + ".merging" + output.suffix)
        try:
            composer.save(str(temp))
            os.replace(temp, output)
        finally:
            temp.unlink(missing_ok=True)
    finally:
        # docxcompose remaps the global "cp" prefix to custom properties on import.
        # Restore python-docx's namespace map so later core-property writes stay valid.
        docx_nsmap.clear()
        docx_nsmap.update(original_nsmap)
    return {"ok": True, "output": str(output), "documents": merged}


def _rewrite_zip(source: Path, output: Path, replacements: dict[str, bytes | None]) -> None:
    ensure_parent(output)
    temp = output.with_name(output.stem + ".rewriting" + output.suffix)
    try:
        with zipfile.ZipFile(source) as zin, zipfile.ZipFile(
            temp, "w", compression=zipfile.ZIP_DEFLATED
        ) as zout:
            for info in zin.infolist():
                name = info.filename
                if name in replacements:
                    data = replacements[name]
                    if data is None:
                        continue
                else:
                    data = zin.read(name)
                zout.writestr(info, data)
        os.replace(temp, output)
    finally:
        temp.unlink(missing_ok=True)


def accept_tracked_changes(path: Path, out: Path | None = None) -> dict:
    source = path.expanduser().resolve()
    if not source.exists():
        raise ArtifactError(f"Document not found: {source}", code="file_not_found")
    with zipfile.ZipFile(source) as zf:
        xml = zf.read("word/document.xml")
    root = etree.fromstring(xml)
    removed = 0
    for tag in ("del", "moveFrom"):
        for node in root.findall(f".//{{{W_NS}}}{tag}"):
            parent = node.getparent()
            if parent is not None:
                parent.remove(node)
                removed += 1
    for tag in ("ins", "moveTo"):
        for node in root.findall(f".//{{{W_NS}}}{tag}"):
            parent = node.getparent()
            if parent is None:
                continue
            index = parent.index(node)
            for child in list(node):
                parent.insert(index, child)
                index += 1
            parent.remove(node)
    for tag in ("rPrChange", "pPrChange", "tblPrChange", "trPrChange", "tcPrChange", "sectPrChange"):
        for node in root.findall(f".//{{{W_NS}}}{tag}"):
            parent = node.getparent()
            if parent is not None:
                parent.remove(node)
    target = (out or source).expanduser().resolve()
    _rewrite_zip(source, target, {"word/document.xml": etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)})
    return {"ok": True, "output": str(target), "deleted_revisions_removed": removed}


def strip_comments(path: Path, out: Path | None = None) -> dict:
    from lxml import etree as _etree

    source = path.expanduser().resolve()
    if not source.exists():
        raise ArtifactError(f"Document not found: {source}", code="file_not_found")
    replacements: dict[str, bytes | None] = {}
    with zipfile.ZipFile(source) as zf:
        names = set(zf.namelist())
        document = _etree.fromstring(zf.read("word/document.xml"))
        for name in COMMENT_PARTS:
            if name in names:
                replacements[name] = None

        for tag in ("commentRangeStart", "commentRangeEnd"):
            for node in document.findall(f".//{{{W_NS}}}{tag}"):
                parent = node.getparent()
                if parent is not None:
                    parent.remove(node)
        for ref in document.findall(f".//{{{W_NS}}}commentReference"):
            run = ref.getparent()
            if run is not None and run.tag == qn("w:r"):
                parent = run.getparent()
                if parent is not None:
                    parent.remove(run)
        replacements["word/document.xml"] = _etree.tostring(
            document, xml_declaration=True, encoding="UTF-8", standalone=True
        )

        rels_name = "word/_rels/document.xml.rels"
        if rels_name in names:
            rels = _etree.fromstring(zf.read(rels_name))
            for rel in list(rels):
                rel_type = rel.get("Type", "")
                if rel_type.rsplit("/", 1)[-1] in {"comments", "commentsExtended", "commentsIds", "people"}:
                    rels.remove(rel)
            replacements[rels_name] = _etree.tostring(
                rels, xml_declaration=True, encoding="UTF-8", standalone=True
            )

        content_types_name = "[Content_Types].xml"
        if content_types_name in names:
            content_types = _etree.fromstring(zf.read(content_types_name))
            for override in list(content_types):
                part_name = override.get("PartName", "")
                if part_name.lstrip("/") in COMMENT_PARTS:
                    content_types.remove(override)
            replacements[content_types_name] = _etree.tostring(
                content_types, xml_declaration=True, encoding="UTF-8", standalone=True
            )

    target = (out or source).expanduser().resolve()
    _rewrite_zip(source, target, replacements)
    Document(str(target))
    return {"ok": True, "output": str(target), "parts_removed": len(COMMENT_PARTS)}


def extract_comments(path: Path) -> list[dict]:
    source = path.expanduser().resolve()
    with zipfile.ZipFile(source) as zf:
        if "word/comments.xml" not in zf.namelist():
            return []
        root = etree.fromstring(zf.read("word/comments.xml"))
    comments = []
    for node in root.findall(f".//{{{W_NS}}}comment"):
        text = "".join(node.itertext()).strip()
        comments.append(
            {
                "id": node.get(f"{{{W_NS}}}id"),
                "author": node.get(f"{{{W_NS}}}author"),
                "date": node.get(f"{{{W_NS}}}date"),
                "text": text,
            }
        )
    return comments


def tracked_change_counts(path: Path) -> dict[str, int]:
    with zipfile.ZipFile(path) as zf:
        root = etree.fromstring(zf.read("word/document.xml"))
    return {
        "insertions": len(root.findall(f".//{{{W_NS}}}ins")),
        "deletions": len(root.findall(f".//{{{W_NS}}}del")),
    }
