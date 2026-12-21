from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import unicodedata
from collections.abc import Callable
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from textwrap import shorten
from types import TracebackType
from typing import Any

from PIL import Image

from artifact_runtime import theme
from artifact_runtime.common.files import (
    atomic_write_json,
    atomic_write_text,
    read_json,
    require_file,
    safe_slug,
)
from artifact_runtime.errors import ArtifactError
from artifact_runtime.templates.preview import _write_preview

_KINDS = {
    ".docx": "document",
    ".pptx": "presentation",
    ".xlsx": "spreadsheet",
    ".xlsm": "spreadsheet",
    ".pdf": "pdf",
    ".md": "writing",
    ".txt": "writing",
}
_COMMANDS = {
    "document": "docx",
    "presentation": "pptx",
    "spreadsheet": "xlsx",
    "pdf": "pdf",
    "writing": "writing",
}
_PREFIX = "artifact-template-"
_MANIFEST = "artifact-template.json"
_SKILL = "SKILL.md"
_AGENT = "agents/openai.yaml"
_PREVIEW = "assets/preview.png"
_NEUTRAL_THEME = {
    "font": "Calibri",
    "heading_font": "Calibri",
    "body_size_pt": 11.0,
    "accent": "#2563EB",
    "text": "#111827",
    "muted": "#6B7280",
    "background": "#FFFFFF",
}


def _reference_theme(reference: Path, kind: str, warnings: list[str]) -> dict[str, Any]:
    if kind != "writing":
        try:
            return theme.theme_fields(theme.extract_theme(reference, kind=kind))
        except Exception as exc:
            # Parsers for the supported formats raise different exception types.
            detail = str(exc).replace(str(reference), reference.name) or type(exc).__name__
            warnings.append(f"Could not extract the reference theme. {detail}")
    return dict(_NEUTRAL_THEME)


def _yaml_string(value: str) -> str:
    quoted = json.dumps(value, ensure_ascii=False)
    return re.sub(r"[\x7f-\x9f\u2028\u2029]", lambda match: f"\\u{ord(match[0]):04x}", quoted)


def _skill_text(
    skill_name: str, description: str, reference: str, example: str, kind: str
) -> str:
    format_note = {
        "pdf": "\n   Apply the theme from the manifest to the PDF spec.",
        "writing": (
            "\n   If the CLI has no writing builder, draft into the copied file. Use the"
            " reference's headings, structure, and tone."
        ),
    }.get(kind, "")
    return (
        f"---\nname: {skill_name}\ndescription: {_yaml_string(description)}\n---\n\n"
        "This skill wraps a reference template for making new files.\n\n"
        "## When to use\n\n"
        "Use this skill when a new file should follow the bundled reference.\n\n"
        "## Workflow\n\n"
        f"1. Read `{_MANIFEST}` for the reference path, theme, and example command.\n"
        f"2. Open `{reference}` and review its structure and formatting. Copy it when"
        " producing output. Never edit the bundled reference in place.\n"
        "3. Build a JSON spec for the requested content. Run the command below from the"
        " skill folder and replace the example paths with your spec and output paths."
        f"{format_note}\n\n"
        f"   ```text\n   {example}\n   ```\n\n"
        "4. Render and verify the output. Inspect every rendered page image and correct"
        " any issues before delivery. For a text file, read the complete output and"
        " check its formatting.\n"
        "5. Deliver only the final file.\n"
    )


def _agent_text(name: str, description: str, skill_name: str, reference: str) -> str:
    short_description = shorten(description, width=64, placeholder="...")
    prompt = f"Use ${skill_name} and its {reference} file to create the requested output."
    return (
        "interface:\n"
        f"  display_name: {_yaml_string(name)}\n"
        f"  short_description: {_yaml_string(short_description)}\n"
        f"  default_prompt: {_yaml_string(prompt)}\n"
    )


def _destination_exists(destination: Path, force: bool) -> bool:
    if destination.is_symlink() or destination.resolve() != destination:
        raise ArtifactError(f"Template destination is a link: {destination}", code="invalid_path")
    if not destination.exists():
        return False
    if not destination.is_dir():
        raise ArtifactError(f"Template destination is not a directory: {destination}", code="invalid_path")
    if not force and next(destination.iterdir(), None) is not None:
        raise ArtifactError(f"Template folder already exists: {destination}", code="already_exists")
    return True


def _remove_read_only(
    remove: Callable[[str], None],
    path: str,
    error: tuple[type[BaseException], BaseException, TracebackType | None],
) -> None:
    _, exc, _ = error
    if os.name != "nt" or not isinstance(exc, PermissionError):
        raise exc
    entry = os.lstat(path)
    if (
        entry.st_mode & stat.S_IWRITE
        or entry.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
        or entry.st_nlink > 1
    ):
        raise exc
    os.chmod(path, entry.st_mode | stat.S_IWRITE)
    remove(path)


def _publish(staged: Path, destination: Path, force: bool) -> None:
    # Serialize the check and renames for writers targeting the same skill folder.
    lock = destination.with_name(f".{destination.name}.publishing")
    try:
        lock.mkdir()
    except FileExistsError as exc:
        raise ArtifactError(
            f"Template folder is locked for publishing: {lock}", code="template_busy"
        ) from exc

    previous = lock / "previous"
    try:
        if _destination_exists(destination, force):
            # Windows cannot replace an existing directory with os.replace.
            os.replace(destination, previous)
        os.replace(staged, destination)
    except BaseException:
        if previous.exists():
            try:
                os.replace(previous, destination)
            except OSError as exc:
                raise ArtifactError(
                    f"Could not restore the previous template folder. It is saved at {previous}.",
                    code="template_restore_failed",
                ) from exc
        raise
    else:
        if previous.exists():
            try:
                shutil.rmtree(previous, onerror=_remove_read_only)
            except OSError as exc:
                raise ArtifactError(
                    f"Published the template but could not remove previous files at {previous}.",
                    code="template_cleanup_failed",
                ) from exc
    finally:
        if not previous.exists():
            lock.rmdir()


def create_template(
    reference: Path,
    outdir: Path,
    *,
    name: str | None = None,
    description: str | None = None,
    skill_name: str | None = None,
    force: bool = False,
) -> dict:
    """Package a reference file and return an inspection of the new skill folder."""
    extension = reference.suffix
    kind = _KINDS.get(extension.lower())
    if kind is None:
        raise ArtifactError(
            f"Unsupported template reference: {reference.name}. Supported extensions: {', '.join(_KINDS)}.",
            code="unsupported_template",
        )
    source = require_file(reference, label="reference")
    display_name = (name or "").strip() or reference.stem.replace("_", " ").replace("-", " ").strip()
    display_name = display_name or "Artifact template"
    slug = safe_slug(display_name)[: 64 - len(_PREFIX)].rstrip("-")
    # Match hyperBotArtifactTemplateIdFor even when the ASCII slug drops the entire name.
    if not display_name.isascii():
        key = unicodedata.normalize("NFC", display_name).lower().encode("utf-8")
        slug = "u-" + hashlib.sha256(key).hexdigest()[:16]
    folder = f"{_PREFIX}{slug}"
    skill = safe_slug(skill_name, fallback=folder).rstrip("-") if skill_name else folder
    summary = (description or "").strip() or f"Create a new {kind} using the structure and style of the reference."
    root = outdir.expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    destination = root / folder
    _destination_exists(destination, force)
    relative_reference = f"assets/reference{extension}"
    command = _COMMANDS[kind]
    example = (
        f"artifacts {command} create --spec <spec.json> --out <output> "
        f"--template {relative_reference} --json"
    )
    warnings: list[str] = []
    with TemporaryDirectory(prefix=f".{folder}-", dir=root) as temp:
        staged = Path(temp)
        copied_reference = staged / relative_reference
        copied_reference.parent.mkdir()
        shutil.copyfile(source, copied_reference)
        fields = _reference_theme(copied_reference, kind, warnings)
        _write_preview(copied_reference, staged / _PREVIEW, name=display_name, kind=kind, warnings=warnings)
        manifest = {
            "schema_version": 1,
            "name": display_name,
            "description": summary,
            "kind": kind,
            "extension": extension,
            "created": date.today().isoformat(),
            "reference": relative_reference,
            "preview": _PREVIEW,
            "skill_name": skill,
            "theme": fields,
            "cli": {"command": command, "example": example},
            "files": [_SKILL, _MANIFEST, _AGENT, relative_reference, _PREVIEW],
            "warnings": warnings,
        }
        atomic_write_json(staged / _MANIFEST, manifest)
        atomic_write_text(staged / _SKILL, _skill_text(skill, summary, relative_reference, example, kind))
        atomic_write_text(staged / _AGENT, _agent_text(display_name, summary, skill, relative_reference))
        report = inspect_template(staged)
        if not report["ok"]:
            raise ArtifactError(
                "The template package failed inspection.",
                code="invalid_template",
                details=report["issues"],
            )
        _publish(staged, destination, force)
    report["path"] = str(destination)
    return report


def _inspect_file(root: Path, relative: str, issues: list[str]) -> dict[str, Any]:
    candidate = root / relative
    record: dict[str, Any] = {"path": relative, "exists": False}
    try:
        if not candidate.resolve().is_relative_to(root):
            issues.append(f"Required file points outside the template folder: {relative}")
            return record
        if not candidate.is_file():
            issues.append(f"Required file is missing: {relative}")
            return record
        record.update(exists=True, bytes=candidate.stat().st_size)
        if relative == _PREVIEW:
            with Image.open(candidate) as image:
                if image.format != "PNG":
                    issues.append(f"Preview is not a PNG image: {relative}")
                record.update(width=image.width, height=image.height)
                image.verify()
    except (OSError, RuntimeError, SyntaxError, ValueError, Image.DecompressionBombError) as exc:
        issues.append(f"Could not inspect {relative}: {exc}")
    return record


def inspect_template(path: Path) -> dict:
    """Check a skill folder or its manifest and report the packaged files."""
    path = path.expanduser().resolve()
    if path.name == _MANIFEST and not path.is_dir():
        path = path.parent
    manifest: dict[str, Any] = {}
    issues: list[str] = []
    required = [_SKILL, _MANIFEST, _AGENT, _PREVIEW]
    try:
        candidate = path / _MANIFEST
        if not candidate.resolve().is_relative_to(path):
            raise ArtifactError("The template manifest points outside the template folder.")
        payload = read_json(candidate)
        if not isinstance(payload, dict):
            raise ArtifactError("The template manifest must contain a JSON object.")
        manifest = payload
        if manifest.get("schema_version") != 1:
            issues.append("The template manifest must use schema version 1.")
        extension = manifest.get("extension")
        if isinstance(extension, str) and extension.lower() in _KINDS:
            reference = f"assets/reference{extension}"
            required.insert(-1, reference)
            if manifest.get("kind") != _KINDS[extension.lower()]:
                issues.append("The template kind does not match its reference extension.")
            if manifest.get("reference") != reference:
                issues.append(f"The template manifest must point to {reference}.")
        else:
            issues.append("The template manifest has an unsupported reference extension.")
        if manifest.get("preview") != _PREVIEW:
            issues.append(f"The template manifest must point to {_PREVIEW}.")
        if not isinstance(manifest.get("theme"), dict):
            issues.append("The template manifest must contain a theme object.")
        listed = manifest.get("files")
        if not isinstance(listed, list) or any(relative not in listed for relative in required):
            issues.append("The template manifest does not list all required files.")
    except (ArtifactError, OSError, RuntimeError, ValueError) as exc:
        issues.append(str(exc))
    files = [_inspect_file(path, relative, issues) for relative in required]
    return {"ok": not issues, "path": str(path), "manifest": manifest, "files": files, "issues": issues}
