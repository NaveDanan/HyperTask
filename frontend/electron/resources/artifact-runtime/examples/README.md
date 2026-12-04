# Runnable examples

Run these commands in PowerShell 7 from the repository root after installing the CLI. The examples use fictional pickup pilot data. The source specs and the shared [illustration](assets/hero.png) are included.

## Word report

The report has a cover, a Word table of contents, and a one-page closeout.

```powershell
uv run artifacts docx create --spec examples/document-report.json --out output/examples/document-report.docx --render --json && uv run artifacts docx verify --input output/examples/document-report.docx --outdir output/examples/document-report-verify --json
```

## PDF field guide

The two-page handoff guide uses the same illustration as the slide deck.

```powershell
uv run artifacts pdf create --spec examples/pdf-guide.json --out output/examples/pdf-guide.pdf --render --json && uv run artifacts pdf verify --input output/examples/pdf-guide.pdf --outdir output/examples/pdf-guide-verify --json
```

## PowerPoint readout

The eight-slide readout has a native chart, a table, and speaker notes.

```powershell
uv run artifacts pptx create --spec examples/presentation-readout.json --out output/examples/presentation-readout.pptx --render --json && uv run artifacts pptx verify --input output/examples/presentation-readout.pptx --outdir output/examples/presentation-readout-verify --json
```

## Excel model

The Weekly tab holds order counts and rates. Summary links to Weekly to compare volume with plan and chart the share of orders ready by 18:00.

```powershell
uv run artifacts xlsx create --spec examples/spreadsheet-model.json --out output/examples/spreadsheet-model.xlsx --render --json && uv run artifacts xlsx verify --input output/examples/spreadsheet-model.xlsx --outdir output/examples/spreadsheet-model-verify --json
```

Check `render.ok` in the create response and `ok` in the verify response. Open every PNG in the corresponding `-verify` directory to check the final layout, text, numbers, and page breaks. The Word contents page may need a field update when you open the editable DOCX.

Regenerate the shared illustration with `uv run python examples/make_demo_assets.py`. The script writes a 1600 × 900 PNG.
