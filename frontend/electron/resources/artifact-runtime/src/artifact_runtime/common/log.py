from __future__ import annotations

import json
import sys
from typing import Any


def emit(payload: Any, *, pretty: bool = True) -> None:
    """Write a machine-readable result to stdout."""
    if isinstance(payload, str):
        sys.stdout.write(payload)
        if not payload.endswith("\n"):
            sys.stdout.write("\n")
        return
    json.dump(payload, sys.stdout, indent=2 if pretty else None, ensure_ascii=False)
    sys.stdout.write("\n")


def warn(message: str) -> None:
    print(f"warning: {message}", file=sys.stderr)
