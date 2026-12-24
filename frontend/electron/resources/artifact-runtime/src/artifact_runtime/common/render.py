from __future__ import annotations

import importlib.metadata
import importlib.util
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

from artifact_runtime.common.files import ensure_dir
from artifact_runtime.common.image import image_stats, is_blank
from artifact_runtime.errors import DependencyError, RenderError

OFFICE_APPS = {"docx": "word", "pptx": "powerpoint", "xlsx": "excel", "xlsm": "excel"}
APP_EXE = {"word": "WINWORD.EXE", "powerpoint": "POWERPNT.EXE", "excel": "EXCEL.EXE"}
PREFIXES = {"docx": "page", "pdf": "page", "pptx": "slide", "xlsx": "sheet", "xlsm": "sheet"}
CREATE_NO_WINDOW = 0x08000000
BRIDGE_TIMEOUT_SECONDS = 180
LO_TIMEOUT_SECONDS = 180
# HyperTask change: rendering stops after this many pages so a long PDF cannot exhaust time or disk.
MAX_RENDER_PAGES = 40


def has_pywin32() -> bool:
    return importlib.util.find_spec("win32com") is not None


def office_exe(app: str) -> Path | None:
    if sys.platform != "win32":
        return None
    exe_name = APP_EXE[app]
    try:
        import winreg

        for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
            for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
                try:
                    key = winreg.OpenKey(
                        hive,
                        rf"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{exe_name}",
                        0,
                        winreg.KEY_READ | view,
                    )
                    value, _ = winreg.QueryValueEx(key, "")
                    winreg.CloseKey(key)
                    candidate = Path(str(value).strip('"'))
                    if candidate.exists():
                        return candidate
                except OSError:
                    continue
    except Exception:  # noqa: BLE001 - registry access is best effort
        pass

    found = shutil.which(exe_name)
    if found:
        return Path(found)

    program_files = [
        os.environ.get("ProgramFiles", r"C:\Program Files"),
        os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"),
    ]
    patterns = []
    for root in program_files:
        for version in ("Office16", "Office15", "Office14"):
            patterns.append(Path(root) / "Microsoft Office" / "root" / version / exe_name)
            patterns.append(Path(root) / "Microsoft Office" / version / exe_name)
    for candidate in patterns:
        if candidate.exists():
            return candidate
    return None


def find_libreoffice() -> Path | None:
    # Resolve relative to the packaged interpreter, independently of PATH and the user's profile.
    if sys.platform == "win32":
        bundled = Path(sys.executable).parent.parent / "libreoffice" / "program" / "soffice.com"
        if bundled.is_file():
            return bundled
    for name in ("soffice", "soffice.exe", "soffice.com"):
        found = shutil.which(name)
        if found:
            return Path(found)
    candidates = [
        Path(r"C:\Program Files\LibreOffice\program\soffice.exe"),
        Path(r"C:\Program Files (x86)\LibreOffice\program\soffice.exe"),
        Path("/Applications/LibreOffice.app/Contents/MacOS/soffice"),
        Path("/usr/bin/soffice"),
        Path("/usr/local/bin/soffice"),
    ]
    for candidate in candidates:
        if candidate.exists():
            return candidate
    return None


def office_available(kind: str) -> bool:
    app = OFFICE_APPS.get(kind)
    if not app:
        return False
    return sys.platform == "win32" and has_pywin32() and office_exe(app) is not None


def pdfium_available() -> bool:
    return importlib.util.find_spec("pypdfium2") is not None


def available_backends(kind: str) -> list[str]:
    backends = []
    if kind == "pdf":
        return ["pdfium"] if pdfium_available() else []
    if office_available(kind):
        backends.append("microsoft-office")
    if find_libreoffice():
        backends.append("libreoffice")
    return backends


def _kill_process_tree(pid: int) -> None:
    if sys.platform == "win32":
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(pid)],
            capture_output=True,
            check=False,
        )
    else:
        try:
            os.kill(pid, 9)
        except OSError:
            pass


def _run_bridge(
    app: str, source: Path, pdf_path: Path, *, mode: str = "render", timeout: float | None = None
) -> None:
    limit = BRIDGE_TIMEOUT_SECONDS if timeout is None else min(timeout, BRIDGE_TIMEOUT_SECONDS)
    command = [
        sys.executable,
        "-B",
        "-P",
        "-X",
        "utf8",
        "-m",
        "artifact_runtime.common.office_bridge",
        "--app",
        app,
        "--input",
        str(source),
        "--output",
        str(pdf_path),
        "--mode",
        mode,
    ]
    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    creationflags = CREATE_NO_WINDOW if sys.platform == "win32" else 0
    process = subprocess.Popen(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        creationflags=creationflags,
        cwd=str(pdf_path.parent),
    )
    try:
        stdout, stderr = process.communicate(timeout=limit)
    except subprocess.TimeoutExpired:
        _kill_process_tree(process.pid)
        raise RenderError(
            f"{app.title()} did not finish within {limit:.0f} seconds. "
            "Close any open Office dialog, then retry.",
            details={"backend": "microsoft-office", "app": app},
        ) from None

    payload: dict[str, Any] = {}
    for line in reversed((stdout or "").splitlines()):
        line = line.strip()
        if line.startswith("{"):
            try:
                payload = json.loads(line)
                break
            except json.JSONDecodeError:
                continue
    if process.returncode != 0 or not payload.get("ok"):
        detail = payload.get("error") or stderr.strip() or stdout.strip() or "unknown COM error"
        raise RenderError(
            f"{app.title()} could not export the file: {detail}",
            details={"backend": "microsoft-office", "app": app},
        )
    if not pdf_path.exists() or pdf_path.stat().st_size == 0:
        raise RenderError(
            f"{app.title()} produced no PDF output.",
            details={"backend": "microsoft-office", "app": app},
        )


def _libreoffice_convert(
    soffice: Path, source: Path, output: Path, target: str, *, timeout: float | None = None
) -> Path:
    limit = LO_TIMEOUT_SECONDS if timeout is None else min(timeout, LO_TIMEOUT_SECONDS)
    # A deep staging path can exceed Windows' path limit when LibreOffice creates user extensions.
    # Use a short-lived independent profile so concurrent renders cannot share state or lock each other.
    base = tempfile.gettempdir()
    if sys.platform == "win32" and len(base) > 80:
        from ctypes import create_unicode_buffer, windll

        short = create_unicode_buffer(261)
        if 0 < windll.kernel32.GetShortPathNameW(base, short, len(short)) < len(short):
            base = short.value
    # Extension indexes can still exceed MAX_PATH. Python needs the extended path for cleanup,
    # whereas LibreOffice's profile URL must use the ordinary drive name.
    extended = "\\\\?\\"
    if sys.platform == "win32" and len(base) > 2 and base[1:3] == ":\\":
        base = extended + base
    with tempfile.TemporaryDirectory(prefix="ht-", dir=base) as directory:
        root = Path(directory.removeprefix(extended))
        profile = root / "p"
        command = [
            str(soffice), "--headless", "--norestore", "--nolockcheck", "--nodefault",
            f"-env:UserInstallation={profile.as_uri()}", "--convert-to", target, "--outdir", str(root), str(source),
        ]
        env = {**os.environ, "HOME": str(root), "TMPDIR": str(root), "TMP": str(root), "TEMP": str(root), "PYTHONUTF8": "1"}
        try:
            result = subprocess.run(
                command, capture_output=True, text=True, encoding="utf-8", errors="replace",
                timeout=limit, creationflags=CREATE_NO_WINDOW if sys.platform == "win32" else 0,
                env=env, check=False,
            )
        except subprocess.TimeoutExpired:
            raise RenderError(
                f"LibreOffice did not finish within {limit:.0f} seconds.",
                details={"backend": "libreoffice"},
            ) from None
        generated = root / f"{source.stem}.{target.split(':', 1)[0]}"
        if result.returncode != 0 or not generated.is_file() or not generated.stat().st_size:
            detail = (result.stderr or result.stdout or "").strip()
            raise RenderError(
                f"LibreOffice could not convert {source.name}. {detail[:500]}",
                details={"backend": "libreoffice", "returncode": result.returncode},
            )
        shutil.copyfile(generated, output)
        return output


def _run_libreoffice(source: Path, outdir: Path, *, timeout: float | None = None) -> Path:
    outdir = outdir.expanduser().resolve()
    soffice = find_libreoffice()
    if not soffice:
        raise DependencyError(
            "LibreOffice is not installed. Install Microsoft Office or LibreOffice to render artifacts."
        )
    target = ('pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}'
              if source.suffix.lower() == ".pptx" else "pdf")
    return _libreoffice_convert(soffice, source, outdir / f"{source.stem}.pdf", target, timeout=timeout)


def convert_to_pdf(source: Path, outdir: Path, *, kind: str | None = None) -> tuple[Path, str]:
    source = source.expanduser().resolve()
    if not source.exists():
        raise RenderError(f"Input not found: {source}")
    suffix = source.suffix.lower().lstrip(".")
    kind = kind or {"xlsm": "xlsx"}.get(suffix, suffix)
    if kind == "pdf" or suffix == "pdf":
        return source, "pdf"
    if kind not in OFFICE_APPS:
        raise RenderError(f"Unsupported file type for rendering: .{suffix}")

    outdir = ensure_dir(outdir).resolve()
    pdf_path = outdir / f"{source.stem}.pdf"
    errors: list[dict[str, Any]] = []

    if office_available(kind):
        try:
            _run_bridge(OFFICE_APPS[kind], source, pdf_path)
            return pdf_path, "microsoft-office"
        except RenderError as exc:
            errors.append({"backend": "microsoft-office", "error": exc.message})

    if find_libreoffice():
        try:
            pdf = _run_libreoffice(source, outdir)
            return pdf, "libreoffice"
        except RenderError as exc:
            errors.append({"backend": "libreoffice", "error": exc.message})

    if not errors:
        raise DependencyError(
            f"No render backend is available for .{suffix}. Install Microsoft Office "
            "(Windows) or LibreOffice, then run `artifacts doctor`.",
            details={"backends": available_backends(kind)},
        )
    raise RenderError(
        f"Every available render backend failed for {source.name}.",
        details={"attempts": errors},
    )


def pdf_page_count(pdf_path: Path) -> int:
    import pypdfium2 as pdfium

    document = pdfium.PdfDocument(str(pdf_path))
    try:
        return len(document)
    finally:
        document.close()


def render_pdf(
    pdf_path: Path,
    outdir: Path,
    *,
    prefix: str = "page",
    dpi: int = 144,
    max_pages: int | None = None,
) -> list[dict[str, Any]]:
    if not pdfium_available():
        raise DependencyError(
            "pypdfium2 is not installed. Run `uv sync` or `uv pip install pypdfium2`."
        )
    import pypdfium2 as pdfium

    outdir = ensure_dir(outdir).resolve()
    pages: list[dict[str, Any]] = []
    document = pdfium.PdfDocument(str(pdf_path))
    try:
        if len(document) == 0:
            raise RenderError(f"PDF has no pages: {pdf_path}")
        scale = max(0.5, min(6.0, dpi / 72))
        limit = MAX_RENDER_PAGES if max_pages is None else max_pages
        for index in range(min(len(document), max(1, limit))):
            page = document[index]
            try:
                bitmap = page.render(scale=scale)
                image = bitmap.to_pil()
                image_path = outdir / f"{prefix}-{index + 1}.png"
                image.save(image_path, "PNG", optimize=True)
                stats = image_stats(image_path)
                pages.append(
                    {
                        "page": index + 1,
                        "path": str(image_path),
                        "width": stats["width"],
                        "height": stats["height"],
                        "bytes": stats["bytes"],
                        "blank": is_blank(image_path),
                    }
                )
            finally:
                try:
                    page.close()
                except Exception:  # noqa: BLE001
                    pass
    finally:
        try:
            document.close()
        except Exception:  # noqa: BLE001
            pass
    return pages


def render_artifact(
    source: Path,
    outdir: Path,
    *,
    kind: str | None = None,
    dpi: int = 144,
    keep_pdf: bool = True,
    prefix: str | None = None,
) -> dict[str, Any]:
    source = source.expanduser().resolve()
    if not source.exists():
        raise RenderError(f"Input not found: {source}")
    suffix = source.suffix.lower().lstrip(".")
    kind = kind or {"xlsm": "xlsx"}.get(suffix, suffix)
    if kind not in PREFIXES:
        raise RenderError(f"Unsupported file type for rendering: .{suffix}")
    outdir = ensure_dir(outdir).resolve()
    started = time.time()
    pdf_path, backend = convert_to_pdf(source, outdir, kind=kind)
    pages = render_pdf(
        pdf_path,
        outdir,
        prefix=prefix or PREFIXES[kind],
        dpi=dpi,
    )
    total_pages = pdf_page_count(pdf_path)
    if not keep_pdf and backend != "pdf":
        pdf_path.unlink(missing_ok=True)
        pdf_value: str | None = None
    else:
        pdf_value = str(pdf_path)
    return {
        "ok": True,
        "input": str(source),
        "kind": kind,
        "backend": backend,
        "pdf": pdf_value,
        "outdir": str(outdir),
        "page_count": len(pages),
        "total_pages": total_pages,
        "truncated": total_pages > len(pages),
        "pages": pages,
        "duration_seconds": round(time.time() - started, 2),
    }


def render_first_page(source: Path, outdir: Path, *, kind: str | None = None, dpi: int = 120) -> Path:
    result = render_artifact(source, outdir, kind=kind, dpi=dpi, keep_pdf=False)
    if not result["pages"]:
        raise RenderError(f"No pages rendered from {source}")
    return Path(result["pages"][0]["path"])


def verify_pages(pages: list[dict[str, Any]]) -> dict[str, Any]:
    checks: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    checks.append(
        {
            "name": "pages_rendered",
            "ok": bool(pages),
            "detail": f"{len(pages)} page image(s)",
        }
    )
    for page in pages:
        path = Path(page["path"])
        checks.append(
            {
                "name": f"page_{page['page']}_exists",
                "ok": path.exists() and path.stat().st_size > 0,
                "detail": str(path),
            }
        )
        checks.append(
            {
                "name": f"page_{page['page']}_size",
                "ok": page["width"] >= 200 and page["height"] >= 200,
                "detail": f"{page['width']}x{page['height']}",
            }
        )
        if page.get("blank"):
            warnings.append(
                {
                    "name": f"page_{page['page']}_blank",
                    "detail": "The rendered page is nearly blank. Confirm this is intentional.",
                }
            )
    return {"ok": all(check["ok"] for check in checks), "checks": checks, "warnings": warnings}


def doctor() -> dict[str, Any]:
    def version(package: str) -> str | None:
        try:
            return importlib.metadata.version(package)
        except importlib.metadata.PackageNotFoundError:
            return None

    packages = {
        name: version(name)
        for name in (
            "artifact-runtime",
            "python-docx",
            "python-pptx",
            "openpyxl",
            "reportlab",
            "pypdf",
            "pdfplumber",
            "pypdfium2",
            "pillow",
            "pydantic",
            "lxml",
            "pywin32",
            "docxcompose",
        )
    }
    office = {}
    for app in ("word", "powerpoint", "excel"):
        exe = office_exe(app)
        office[app] = {
            "executable": str(exe) if exe else None,
            "pywin32": has_pywin32(),
            "usable": bool(exe and has_pywin32() and sys.platform == "win32"),
        }
    libreoffice = find_libreoffice()
    backends = {
        "docx": available_backends("docx"),
        "pdf": available_backends("pdf"),
        "pptx": available_backends("pptx"),
        "xlsx": available_backends("xlsx"),
    }
    ok = all(bool(backends[key]) for key in ("docx", "pdf", "pptx", "xlsx"))
    hints = []
    if not all(backends[key] for key in ("docx", "pptx", "xlsx")):
        hints.append("Install Microsoft Office or LibreOffice to render DOCX, PPTX, and XLSX.")
    if not backends["pdf"]:
        hints.append("Install pypdfium2 to render PDF previews.")
    if sys.platform == "win32" and not has_pywin32():
        hints.append("Run `uv sync` so pywin32 is installed for COM automation.")
    if sys.platform != "win32" and libreoffice is None:
        hints.append("Install LibreOffice for DOCX, PPTX, and XLSX rendering.")
    return {
        "ok": ok,
        "python": sys.version.split()[0],
        "executable": sys.executable,
        "platform": platform.platform(),
        "packages": packages,
        "office": office,
        "libreoffice": str(libreoffice) if libreoffice else None,
        "backends": backends,
        "hints": hints,
    }


def convert_with_backend(
    source: Path, outdir: Path, kind: str, backend: str, *, timeout: float | None = None
) -> Path:
    """Force one backend, within `timeout` seconds when given. Used by the page check, tests and diagnostics."""
    outdir = ensure_dir(outdir).resolve()
    if backend == "microsoft-office":
        if not office_available(kind):
            raise DependencyError("Microsoft Office COM automation is not available.")
        pdf = outdir / f"{source.stem}.pdf"
        _run_bridge(OFFICE_APPS[kind], source, pdf, timeout=timeout)
        return pdf
    if backend == "libreoffice":
        return _run_libreoffice(source, outdir, timeout=timeout)
    raise DependencyError(f"Unknown render backend: {backend}")


def recalculate_workbook(source: Path, outdir: Path, *, output: Path | None = None) -> dict[str, Any]:
    """Recalculate formulas with Excel, falling back to a LibreOffice round trip.

    Returns the path to the recalculated workbook and the backend used.
    """
    source = source.expanduser().resolve()
    if not source.exists():
        raise RenderError(f"Input not found: {source}")
    if source.suffix.lower() not in {".xlsx", ".xlsm"}:
        raise RenderError("Only .xlsx and .xlsm workbooks can be recalculated.")
    outdir = ensure_dir(outdir).resolve()
    target = (output or outdir / f"{source.stem}.recalculated{source.suffix}").resolve()
    ensure_dir(target.parent)

    if office_available("xlsx"):
        temp = target.with_name(target.stem + ".tmp" + target.suffix)
        try:
            _run_bridge("excel", source, temp, mode="recalc")
            os.replace(temp, target)
            return {"ok": True, "output": str(target), "backend": "microsoft-office"}
        finally:
            temp.unlink(missing_ok=True)

    soffice = find_libreoffice()
    if soffice:
        _libreoffice_convert(soffice, source, target, "xlsx")
        return {"ok": True, "output": str(target), "backend": "libreoffice"}

    raise DependencyError(
        "No workbook recalculation backend is available. Install Microsoft Excel or LibreOffice."
    )


def temp_render_dir(prefix: str = "artifact-render-") -> Path:
    return Path(tempfile.mkdtemp(prefix=prefix))
