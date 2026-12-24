"""COM bridge used in a child process so a hung Office app can be killed.

This module intentionally uses late-bound COM and numeric constants so it does
not depend on generated type libraries.
"""

from __future__ import annotations

import argparse
import json
import sys
import traceback
from pathlib import Path

PDF_FORMAT = 17  # Word: wdExportFormatPDF
PP_SAVE_AS_PDF = 32  # PowerPoint: ppSaveAsPDF
PP_ALERTS_NONE = 1  # PowerPoint: ppAlertsNone
XL_TYPE_PDF = 0  # Excel: xlTypePDF
XL_OPENXML_WORKBOOK = 51


def _json(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def _word(input_path: Path, output_path: Path) -> None:
    import win32com.client

    app = win32com.client.DispatchEx("Word.Application")
    doc = None
    try:
        for attr, value in (
            ("Visible", False),
            ("DisplayAlerts", 0),
            ("AutomationSecurity", 3),
        ):
            try:
                setattr(app, attr, value)
            except Exception:  # noqa: BLE001 - optional hardening
                pass
        try:
            app.Options.UpdateLinksAtOpen = False
        except Exception:  # noqa: BLE001
            pass
        doc = app.Documents.Open(
            str(input_path),
            ConfirmConversions=False,
            ReadOnly=True,
            AddToRecentFiles=False,
        )
        try:
            doc.Fields.Update()
        except Exception:  # noqa: BLE001 - field update is best effort
            pass
        try:
            doc.Repaginate()
        except Exception:  # noqa: BLE001
            pass
        doc.ExportAsFixedFormat(
            OutputFileName=str(output_path),
            ExportFormat=PDF_FORMAT,
            OpenAfterExport=False,
            OptimizeFor=0,
            Range=0,
            Item=0,
            IncludeDocProps=True,
            KeepIRM=True,
            CreateBookmarks=1,
            DocStructureTags=True,
            BitmapMissingFonts=True,
            UseISO19005_1=False,
        )
    finally:
        if doc is not None:
            try:
                doc.Close(SaveChanges=0)
            except Exception:  # noqa: BLE001
                pass
        try:
            app.Quit()
        except Exception:  # noqa: BLE001
            pass


def _powerpoint(input_path: Path, output_path: Path) -> None:
    import win32com.client

    app = win32com.client.DispatchEx("PowerPoint.Application")
    presentation = None
    alerts = None
    try:
        try:
            alerts = app.DisplayAlerts
        except Exception:  # noqa: BLE001
            pass
        try:
            # ppAlertsNone is 1 (0 is not a valid level): a damaged deck then fails to open
            # instead of leaving a repair prompt that blocks every later PowerPoint render.
            app.DisplayAlerts = PP_ALERTS_NONE
        except Exception:  # noqa: BLE001
            pass
        try:
            app.AutomationSecurity = 3
        except Exception:  # noqa: BLE001
            pass
        presentation = app.Presentations.Open(
            str(input_path), ReadOnly=True, Untitled=False, WithWindow=False
        )
        presentation.SaveAs(str(output_path), PP_SAVE_AS_PDF)
    finally:
        if presentation is not None:
            try:
                presentation.Close()
            except Exception:  # noqa: BLE001
                pass
        try:
            # PowerPoint runs one instance per session: leave it to presentations others opened.
            if app.Presentations.Count == 0:
                app.Quit()
            elif alerts is not None:
                app.DisplayAlerts = alerts
        except Exception:  # noqa: BLE001
            pass


def _excel_setup_pages(workbook) -> None:
    for sheet in workbook.Worksheets:
        try:
            used = sheet.UsedRange
            if used is None:
                continue
            sheet.PageSetup.Zoom = False
            sheet.PageSetup.FitToPagesWide = 1
            sheet.PageSetup.FitToPagesTall = False
            sheet.PageSetup.Orientation = 2 if used.Columns.Count > 8 else 1
            sheet.PageSetup.LeftMargin = 28
            sheet.PageSetup.RightMargin = 28
            sheet.PageSetup.TopMargin = 28
            sheet.PageSetup.BottomMargin = 28
        except Exception:  # noqa: BLE001 - page setup is best effort
            pass


def _excel_render(input_path: Path, output_path: Path) -> None:
    import win32com.client

    app = win32com.client.DispatchEx("Excel.Application")
    workbook = None
    try:
        for attr, value in (
            ("Visible", False),
            ("DisplayAlerts", False),
            ("AskToUpdateLinks", False),
            ("AutomationSecurity", 3),
        ):
            try:
                setattr(app, attr, value)
            except Exception:  # noqa: BLE001
                pass
        workbook = app.Workbooks.Open(str(input_path), 0, True)
        try:
            app.CalculateFullRebuild()
        except Exception:  # noqa: BLE001
            pass
        _excel_setup_pages(workbook)
        workbook.ExportAsFixedFormat(
            Type=XL_TYPE_PDF,
            Filename=str(output_path),
            Quality=0,
            IncludeDocProperties=True,
            IgnorePrintAreas=False,
            OpenAfterPublish=False,
        )
    finally:
        if workbook is not None:
            try:
                workbook.Close(SaveChanges=False)
            except Exception:  # noqa: BLE001
                pass
        try:
            app.Quit()
        except Exception:  # noqa: BLE001
            pass


def _excel_recalc(input_path: Path, output_path: Path) -> None:
    import win32com.client

    app = win32com.client.DispatchEx("Excel.Application")
    workbook = None
    try:
        for attr, value in (
            ("Visible", False),
            ("DisplayAlerts", False),
            ("AskToUpdateLinks", False),
            ("AutomationSecurity", 3),
            ("Calculation", -4105),  # xlCalculationAutomatic
            ("CalculateBeforeSave", True),
        ):
            try:
                setattr(app, attr, value)
            except Exception:  # noqa: BLE001
                pass
        workbook = app.Workbooks.Open(str(input_path), 0, False)
        app.CalculateFullRebuild()
        workbook.SaveAs(str(output_path), FileFormat=XL_OPENXML_WORKBOOK)
    finally:
        if workbook is not None:
            try:
                workbook.Close(SaveChanges=False)
            except Exception:  # noqa: BLE001
                pass
        try:
            app.Quit()
        except Exception:  # noqa: BLE001
            pass


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Office COM bridge")
    parser.add_argument("--app", required=True, choices=["word", "powerpoint", "excel"])
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--mode", default="render", choices=["render", "recalc"])
    args = parser.parse_args(argv)

    input_path = Path(args.input).resolve()
    output_path = Path(args.output).resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)

    try:
        import pythoncom

        pythoncom.CoInitialize()
    except Exception:  # noqa: BLE001 - COM may already be initialized
        pass

    try:
        if args.app == "word":
            _word(input_path, output_path)
        elif args.app == "powerpoint":
            _powerpoint(input_path, output_path)
        elif args.mode == "recalc":
            _excel_recalc(input_path, output_path)
        else:
            _excel_render(input_path, output_path)
        if not output_path.exists() or output_path.stat().st_size == 0:
            raise RuntimeError("Office reported success but produced no output")
        _json({"ok": True, "app": args.app, "mode": args.mode, "output": str(output_path)})
        return 0
    except Exception as exc:  # noqa: BLE001 - report any COM failure as JSON
        _json(
            {
                "ok": False,
                "app": args.app,
                "error": str(exc),
                "trace": traceback.format_exc(limit=4),
            }
        )
        return 1
    finally:
        try:
            import pythoncom

            pythoncom.CoUninitialize()
        except Exception:  # noqa: BLE001
            pass


if __name__ == "__main__":
    raise SystemExit(main())
