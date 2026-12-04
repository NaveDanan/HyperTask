from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any

from artifact_runtime.errors import ArtifactError


def ensure_parent(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def ensure_dir(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    return path


def atomic_write_bytes(path: Path, data: bytes) -> Path:
    ensure_parent(path)
    fd, tmp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)
    return path


def atomic_write_text(path: Path, text: str) -> Path:
    return atomic_write_bytes(path, text.encode("utf-8"))


def atomic_write_json(path: Path, payload: Any) -> Path:
    return atomic_write_text(path, json.dumps(payload, indent=2, ensure_ascii=False) + "\n")


def read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError as exc:
        raise ArtifactError(f"File not found: {path}", code="file_not_found") from exc
    except json.JSONDecodeError as exc:
        raise ArtifactError(
            f"Invalid JSON in {path}: {exc.msg} at line {exc.lineno}, column {exc.colno}",
            code="invalid_json",
        ) from exc


def require_file(path: Path, *, label: str = "input") -> Path:
    resolved = path.expanduser().resolve()
    if not resolved.exists():
        raise ArtifactError(f"{label.capitalize()} not found: {resolved}", code="file_not_found")
    if not resolved.is_file():
        raise ArtifactError(f"{label.capitalize()} is not a file: {resolved}", code="invalid_path")
    return resolved


def safe_slug(value: str, *, fallback: str = "artifact") -> str:
    slug = value.strip().lower()
    slug = re.sub(r"[^a-z0-9]+", "-", slug)
    slug = re.sub(r"-{2,}", "-", slug).strip("-")
    return slug[:64] or fallback


def human_size(num_bytes: int) -> str:
    size = float(num_bytes)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.1f} {unit}"
        size /= 1024
    return f"{num_bytes} B"
