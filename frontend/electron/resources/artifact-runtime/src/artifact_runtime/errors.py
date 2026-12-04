from __future__ import annotations

from typing import Any


class ArtifactError(Exception):
    """A user-facing failure with a stable machine-readable code."""

    def __init__(self, message: str, *, code: str = "error", details: Any = None) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.details = details

    def as_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"ok": False, "code": self.code, "error": self.message}
        if self.details is not None:
            payload["details"] = self.details
        return payload


class RenderError(ArtifactError):
    def __init__(self, message: str, *, details: Any = None) -> None:
        super().__init__(message, code="render_failed", details=details)


class SpecError(ArtifactError):
    def __init__(self, message: str, *, details: Any = None) -> None:
        super().__init__(message, code="invalid_spec", details=details)


class DependencyError(ArtifactError):
    def __init__(self, message: str, *, details: Any = None) -> None:
        super().__init__(message, code="missing_dependency", details=details)
