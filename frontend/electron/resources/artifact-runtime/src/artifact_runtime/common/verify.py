from __future__ import annotations

from typing import Any


class Report:
    """Small structured verification report shared by all artifact types."""

    def __init__(self, file: str) -> None:
        self.file = file
        self.checks: list[dict[str, Any]] = []
        self.warnings: list[dict[str, Any]] = []
        self.errors: list[dict[str, Any]] = []
        self.extra: dict[str, Any] = {}

    def check(self, name: str, ok: bool, detail: str = "") -> None:
        self.checks.append({"name": name, "ok": bool(ok), "detail": detail})

    def warn(self, name: str, detail: str) -> None:
        self.warnings.append({"name": name, "detail": detail})

    def error(self, name: str, detail: str) -> None:
        self.errors.append({"name": name, "detail": detail})
        self.checks.append({"name": name, "ok": False, "detail": detail})

    def add_page_checks(self, pages: list[dict[str, Any]], warnings: list[dict[str, Any]]) -> None:
        self.check("pages_rendered", bool(pages), f"{len(pages)} page image(s)")
        for page in pages:
            self.check(
                f"page_{page['page']}_size",
                page["width"] >= 200 and page["height"] >= 200,
                f"{page['width']}x{page['height']}",
            )
        self.warnings.extend(warnings)

    def as_dict(self) -> dict[str, Any]:
        ok = not self.errors and all(check["ok"] for check in self.checks)
        payload = {
            "ok": ok,
            "file": self.file,
            "checks": self.checks,
            "warnings": self.warnings,
        }
        if self.errors:
            payload["errors"] = self.errors
        payload.update(self.extra)
        return payload
