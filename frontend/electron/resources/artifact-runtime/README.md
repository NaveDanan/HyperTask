# Artifact Runtime

Artifact Runtime is a Python CLI for creating editable Word documents, presentations, and spreadsheets, as well as finished PDFs. Version the JSON spec and its assets, build the file locally, then render and inspect it before delivery. Agent skills describe the workflow for each format. Codex plugin bundles package those skills for distribution.

## Capabilities

| Format | What you can do |
| --- | --- |
| Word | Build DOCX reports with covers, a table of contents, headings, tables, images, and page fields. Inspect comments and tracked changes, replace text or metadata, merge documents, and accept revisions. |
| PDF | Build paginated PDFs with figures and tables. Inspect text, fonts, images, and forms. Fill or flatten AcroForms, merge, split, extract, and rotate pages. |
| PowerPoint | Build widescreen decks with native tables, charts, and speaker notes. Replace text, edit notes, insert or delete slides, and check for overflow. |
| Excel and CSV | Build workbooks with formulas, charts, conditional formatting, validation, and freeze panes. Edit cells and sheets, recalculate workbooks, profile CSVs, and convert between formats. On Windows, read or write ranges in an open Excel workbook. |
| Template skills | Package a reference file, extracted theme, and preview as a reusable skill. |

## Requirements and install

Use Python 3.11 or newer and [uv](https://docs.astral.sh/uv/). Windows with desktop Microsoft Word, PowerPoint, and Excel is recommended for Office rendering. LibreOffice is the fallback for Office file rendering and workbook recalculation. Live Excel commands require desktop Excel on Windows and an open workbook. Direct PDF rendering uses the bundled Python dependency `pypdfium2`.

Run from the repository root.

```powershell
uv sync
uv run artifacts --version
```

For development dependencies, `uv sync` installs the `dev` dependency group. The Python package installs the CLI. See [Skills and plugins](#skills-and-plugins) for agent installation.

## Quickstart

```powershell
uv run artifacts doctor --json
uv run artifacts schemas --out output/schemas --json
uv run artifacts docx create --spec examples/document-report.json --out output/report.docx --json
uv run artifacts docx render --input output/report.docx --outdir output/report-render --json
uv run artifacts docx verify --input output/report.docx --outdir output/report-verify --json
```

Check `ok` in the verification JSON. Open every PNG listed by `render` and check the contents, pagination, and alignment. See the [example commands](examples/README.md) for PDF, PowerPoint, and Excel.

## Architecture and specs

1. **Engine.** [`src/artifact_runtime/`](src/artifact_runtime/) holds the argparse CLI, Pydantic spec models, format builders, inspectors, editors, and shared rendering code.
2. **Skills.** [`skills/`](skills/) holds the agent entry points and format-specific references. These procedures use the CLI to build and review files.
3. **Plugins.** [`plugins/`](plugins/) holds generated Codex bundles. [`mapping.json`](mapping.json) indexes each bundle and its skills.

[`specs.py`](src/artifact_runtime/specs.py) defines the schemas. `artifacts schemas` exports the four JSON Schema files to `schemas/` by default. Set `--out` to write them elsewhere.

| Model | Schema file | Primary content |
| --- | --- | --- |
| `DocumentSpec` | `document.schema.json` | `blocks` with a `type` per block, plus optional cover and contents page. |
| `PdfSpec` | `pdf.schema.json` | `blocks`, with optional cover, header, and footer. |
| `PresentationSpec` | `presentation.schema.json` | `slides` with a `layout` per slide and layout-specific fields. |
| `WorkbookSpec` | `spreadsheet.schema.json` | Named `sheets` with `columns`, `rows`, and sheet settings. |

All four models accept a `theme`. Page margins are in inches in top, right, bottom, left order. Relative image paths resolve from the spec directory first. The models reject unknown keys. Look at [the examples](examples/) for complete specs and the [skill references](skills/) for field meanings.

## CLI reference

Prefix commands with `uv run artifacts` from the checkout. Brackets mark optional arguments. Run `uv run artifacts <group> <command> --help` for any command. Every command below accepts `--json`.

### Shared create, inspect, render, verify, and theme commands

Replace `GROUP` with `docx`, `pdf`, `pptx`, or `xlsx`.

```text
GROUP create --spec FILE --out FILE [--template FILE] [--render] [--render-dir DIR] [--dpi N]
GROUP inspect --input FILE
GROUP render --input FILE [--outdir DIR] [--dpi N]
GROUP verify --input FILE [--outdir DIR] [--dpi N]
GROUP theme --input FILE
```

`create` writes the artifact. It can also render previews with `--render`. The default preview folder is `<stem>-render` beside the artifact. The default raster resolution is 144 DPI. Word accepts DOCX and DOTX templates. PowerPoint accepts PPTX templates. Excel uses the theme of a workbook template. PDF accepts any supported reference file and inherits its page size, fonts, colors, and margins; explicit theme fields in the PDF spec take precedence.

`inspect` reads structure without rendering. `render` emits a PNG per output page or slide. A worksheet can span multiple print pages. `verify` runs structural checks and renders again. Supply `--outdir` to retain its PNGs at a known location. `theme` extracts the format's available design settings.

### Word

```text
docx edit --input FILE [--replace "OLD=NEW"]... [--title TEXT] [--author TEXT] [--subject TEXT] [--out FILE]
docx merge --input FILE [--input FILE]... --out FILE
docx comments --input FILE [--strip] [--out FILE]
docx accept-changes --input FILE [--out FILE]
```

`edit` requires a replacement or metadata flag. Repeat `--replace` for multiple replacements and `--input` for each merge source in order. `comments` lists comments by default. Use `--strip` to remove them. The edit, strip, and accept commands write to the input path when `--out` is omitted.

### PDF

```text
pdf fill --input FILE --data JSON --out FILE [--flatten]
pdf merge --input FILE [--input FILE]... --out FILE
pdf split --input FILE --outdir DIR [--pages "1-3,5"]
pdf extract --input FILE [--pages "1-3,5"] [--out FILE]
pdf rotate --input FILE --degrees N [--pages "1-3,5"] [--out FILE]
```

`fill` takes a JSON object keyed by form field name. It keeps fields interactive by default. Use `--flatten` for a static copy. `merge` uses input order. Page selections are 1-based. `split` writes one PDF per range or page listed and one PDF per page when the selection is omitted. `extract` returns text in the result or writes a UTF-8 text file with `--out`. `rotate` takes clockwise quarter turns in degrees and updates the input when `--out` is omitted.

### PowerPoint

```text
pptx edit --input FILE [--replace "OLD=NEW"]... [--notes "N=TEXT"]... [--out FILE]
pptx add --input FILE --spec FILE [--before N] [--out FILE]
pptx delete --input FILE --slides "2,4" [--out FILE]
```

`edit` requires at least one replacement or notes value. Notes and insertion positions are 1-based. `add` accepts a slide array or an object with a `slides` array, and appends by default. `delete` takes comma-separated 1-based slide numbers. Each command updates the input when `--out` is omitted.

### Excel files and CSV

```text
xlsx edit --input FILE --ops JSON [--out FILE]
xlsx recalc --input FILE [--out FILE]
xlsx to-csv --input FILE --sheet NAME [--out FILE]
csv summarize --input FILE [--rows N]
csv to-xlsx --input FILE --out FILE [--sheet NAME]
```

`xlsx edit` applies a JSON array of operations in order. See the [operation reference](skills/spreadsheets/references/spec.md#edit-operations). It updates the input when `--out` is omitted. `xlsx recalc` writes a `<stem>.recalculated.<ext>` copy by default. Recalculate before exporting formula cells to CSV so the workbook has cached results. `xlsx to-csv` defaults to a CSV named after the workbook and sheet. `csv summarize` defaults to 20 preview rows and `csv to-xlsx` defaults to a sheet named `Sheet1`.

### Live Excel

```text
excel list
excel read --sheet NAME --range A1:C6 [--workbook NAME | --index N] [--no-headers]
excel write --sheet NAME --range A1:C6 --values JSON --workbook NAME --path FULL_PATH
excel recalc [--workbook NAME | --index N]
excel save --workbook NAME --path FULL_PATH [--expect-saved]
```

Open the workbook in desktop Excel and use `excel list` to find its name, full path, or 1-based index. For `read` and `recalc` the active workbook is the default. `write` and `save` need the exact name and full path from `excel list` (an empty `--path` for a workbook never saved). `read` treats the first row as headers unless you pass `--no-headers`. `write` takes a rectangular two-dimensional JSON array sized to the destination; a string is literal text and `{"formula": "=..."}` is a formula. `write` never saves; use `excel save` to persist changes to disk.

### Template, diagnostics, and schemas

```text
template create --reference FILE --out DIR [--name TEXT] [--description TEXT] [--skill-name SLUG] [--force]
template inspect --input DIR_OR_MANIFEST
doctor
schemas [--out DIR]
```

`doctor` reports package versions, installed Office apps, LibreOffice availability, and available render backends. `schemas` writes the four model schemas.

## Render and verify JSON

A successful `render --json` returns `ok`, `input`, `kind`, `backend`, `pdf`, `outdir`, `page_count`, `pages`, and `duration_seconds`. Each entry in `pages` has a 1-based `page`, an absolute `path`, pixel `width` and `height`, `bytes`, and a `blank` flag. `pdf` points to the original PDF for PDF input or the exported PDF for Office input. Backend values are `pdf`, `microsoft-office`, and `libreoffice`.

`verify --json` returns `ok`, `file`, `checks`, and `warnings`. Each check has `name`, `ok`, and `detail`. Warnings have `name` and `detail`. When available, the result also includes `inspection`, `render`, and `errors`. The render details vary by format and include the output folder and count when rendering succeeds. Inspect warned pages for intentional blanks and treat `ok: false` as a failed check.

CLI errors use `ok: false`, `code`, `error`, and optional `details`. Read JSON `ok` even when the process exits with status 0. A returned verification report can fail checks while the command completes. With `create --render`, also read `render.ok` because the file can be created successfully when the preview fails.

## Skills and plugins

The skills are [documents](skills/documents/SKILL.md), [pdf](skills/pdf/SKILL.md), [presentations](skills/presentations/SKILL.md), [spreadsheets](skills/spreadsheets/SKILL.md), [excel-live-control](skills/excel-live-control/SKILL.md), and [template-creator](skills/template-creator/SKILL.md).

```powershell
uv run python scripts/install_skills.py --target codex --skills documents,pdf
uv run python scripts/install_skills.py --target project --skills all --dry-run --json
```

| Target | Destination |
| --- | --- |
| `opencode` (default) | `~/.config/opencode/skills` |
| `codex` | `~/.codex/skills` |
| `claude` | `~/.claude/skills` |
| `project` | `.opencode/skills` under the checkout or the directory passed with `--project`. |

The installer defaults to all available skills and accepts repeated or comma-separated targets. It copies skill directories by default. `--link` tries a directory symlink and falls back to a copy. Existing installs are skipped unless you pass `--force`.

Build and check the five Codex bundles from the source skills.

```powershell
uv run python scripts/build_plugins.py
uv run python scripts/build_plugins.py --check
```

The build refreshes the bundles in `plugins/` and the root `mapping.json`. Each bundle contains a Codex manifest, a README, icons, and its skills. The spreadsheets bundle includes `excel-live-control`. Edit the source skills and rebuild to update the copies. See [script options](scripts/README.md).

## Template creator output

Create a reusable skill from a reference DOCX, PPTX, XLSX, XLSM, PDF, Markdown, or text file. This example uses the quickstart report.

```powershell
uv run artifacts template create --reference output/report.docx --out output/templates --name "Pickup report" --json
uv run artifacts template inspect --input output/templates/artifact-template-pickup-report --json
```

The output folder contains `SKILL.md`, `agents/openai.yaml`, `artifact-template.json`, `assets/reference.<ext>`, and `assets/preview.png`. The manifest stores the theme, reference path, example invocation, and any preview warnings. The preview uses the first rendered page where available and falls back to a generated card. Use only reference files you can redistribute when sharing the packaged skill. For PDF, copy the manifest theme to your PDF spec. For Markdown and text, use the bundled reference as writing guidance.

## Design rules

- Lead with the decision or task. Use heading styles for hierarchy, and keep captions with their figures and tables.
- Fit page tables within the usable width. Right-align comparable numbers, include units in headers, and keep numeric precision consistent.
- Give each slide one job. Shorten slide text before reducing type. Use speaker notes for supporting detail.
- Keep workbook inputs and calculations easy to find. Set meaningful widths, formats, and freeze panes, then recalculate and check totals against the source data.
- Preserve the reference layout when using a template. Inspect every rendered PNG for clipping, missing glyphs, awkward breaks, chart labels, and empty pages.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Office file fails to render | Run `doctor --json`. Check the reported Office executable and `pywin32` status. For LibreOffice, make sure `soffice` is on PATH or installed in its standard location. Check the renderer's error details for failed backend attempts. |
| Word contents page shows an update prompt | Open the DOCX in Word, update the entire table of contents, and save. The Office renderer updates fields for preview when it can. |
| CSV exports formula text instead of values | Run `xlsx recalc --input FILE --out RECALCULATED.xlsx` and export from the recalculated copy. |
| A spec fails to load | Read the field paths in the JSON error `details`. Compare the spec with the matching schema. For an image error, check the path relative to the spec. |
| A renderer substitutes fonts | Install the requested fonts on the rendering machine and render again. Use the target Office app to check final pagination. |
| A render folder has extra PNGs | Use the `pages` list in the current render result, or render to a fresh folder. |

## Development

```powershell
uv sync
uv run pytest
uv run ruff check .
uv run python scripts/build_plugins.py --check
```

Use `uv run pytest -m "not render"` when no Office or LibreOffice renderer is available. See [AGENTS.md](AGENTS.md) for the change and verification workflow.

## HyperTask changes

HyperTask bundles this runtime for Hyper-Bot styled files and keeps upstream changes minimal:

- `common/render.py`: rendering stops after `MAX_RENDER_PAGES` (40) pages. The render result keeps `page_count` (pages rendered) and adds `total_pages` and `truncated`. A long PDF can no longer exhaust time or disk during `render`, `verify`, or `create --render`.
- `tests/test_pdf.py`: `test_render_artifact_caps_rendered_pages` covers the cap.
- `spreadsheets/live.py` and `cli.py` (live Excel, used by the Hyper-Bot `excel_live_*` tools):
  - `excel write` no longer saves: its `--save` option is removed, so a write can never save the workbook. Saving is only `excel save`.
  - `excel write` and `excel save` take `--workbook=<exact name>` and `--path=<exact full path>` (empty for a workbook never saved) instead of `--workbook`/`--index`. The workbook must match both exactly (`_resolve_exact`): no index, active-workbook or partial-name fallback, so an approved unsaved `Book1` never resolves to `Book10`. The same COM workbook object is used for the whole operation. `excel read` keeps the upstream selector.
  - `excel save --expect-saved` refuses (`workbook_changed`) when a workbook approved as already saved has changes made since.
  - Cells: a string is always literal text (entered with Excel's `'` text prefix, so `+1-212-555-0100` or `=x` stay text); only `{"formula": "=..."}` is a formula.
  - Every check (workbook, sheet, range, values, a protected sheet with locked cells: `sheet_protected`) happens before writing. A failure while Excel writes or saves is `excel_write_incomplete` / `excel_save_incomplete` (outcome unknown); a failed read-back after a completed write is reported in the result (`readback_error`), not as a failure.
  - `excel list` adds `autosave` per workbook (AutoSave on: changes are saved to the file right away).
- `tests/test_live_excel.py` covers these with fake Excel COM objects.

HyperTask runs the CLI with a minimal environment and writes `.hypertask-artifact-ready.json` into the synced virtual environment after `uv sync --frozen` succeeds. The marker records a hash of `uv.lock` and the runtime version, so an interrupted sync or a changed lock file is synced again. See `src/main/HyperArtifactBridge.ts` in the HyperTask app.

The template-creator skill (`skills/template-creator`, `artifacts template create`) is used unchanged by the Hyper-Bot tools `bot_artifact_template_create` and `bot_artifact_template_list`. HyperTask passes options as `--name=` and `--description=` (so text that starts with `--` stays a value), never passes `--force`, and runs the CLI on a staged copy of the reference in a temporary folder. It then checks the generated package (exactly `SKILL.md`, `artifact-template.json`, `agents/openai.yaml`, `assets/reference.<ext>` and `assets/preview.png`, an unchanged reference and a PNG preview) and stores it per account in `<account>/artifact-templates/<templateId>/`. `bot_artifact_create` passes a saved template as `--template` when a bot gives its `templateId`. See `src/main/HyperBotArtifactTemplates.ts` and `src/main/HyperBotArtifactTemplateTools.ts` in the HyperTask app.

## License

MIT. See [LICENSE](LICENSE).
