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

`create` generates new content from the spec; `--template` inherits design settings and does not copy the reference's body or slides. To keep an existing Word or PowerPoint file's structure and change only text, use `edit` instead.

`create` writes the artifact. It can also render previews with `--render`. The default preview folder is `<stem>-render` beside the artifact. The default raster resolution is 144 DPI. Word accepts DOCX and DOTX templates. PowerPoint accepts PPTX templates. Excel uses the theme of a workbook template. PDF accepts any supported reference file and inherits its page size, fonts, colors, and margins; explicit theme fields in the PDF spec take precedence.

`inspect` reads structure without rendering. `render` emits a PNG per output page or slide. A worksheet can span multiple print pages. `verify` runs structural checks and renders again. Supply `--outdir` to retain its PNGs at a known location. `theme` extracts the format's available design settings.

### Word

```text
docx edit --input FILE [--replace "OLD=NEW"]... [--replacements-json FILE] [--title TEXT] [--author TEXT] [--subject TEXT] [--out FILE]
docx extract --input FILE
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
pptx edit --input FILE [--replace "OLD=NEW"]... [--replacements-json FILE] [--notes "N=TEXT"]... [--out FILE]
pptx extract --input FILE
pptx add --input FILE --spec FILE [--before N] [--out FILE]
pptx delete --input FILE --slides "2,4" [--out FILE]
```

`edit` requires at least one replacement or notes value. Notes and insertion positions are 1-based. `add` accepts a slide array or an object with a `slides` array, and appends by default. `delete` takes comma-separated 1-based slide numbers. Each command updates the input when `--out` is omitted.

### Preserve a Word or PowerPoint reference

Use `docx extract` or `pptx extract` to read exact editable text, including headers, footers, footnotes, tables, textboxes, slide notes, and diagram text. Use `edit` with a separate output path to keep the original file.

For replacements containing `=` or starting with `-`, put the mapping in a UTF-8 JSON file, for example `{"x=1": "x=2"}`, and pass `--replacements-json replacements.json`. Replacements are simultaneous, apply to all exact matches, and may span text runs within one paragraph. Use enough surrounding text to identify the intended occurrence. A missing key fails the complete edit without publishing a partial output. The refusal can include exact current-text suggestions from the selected source parts, helping a bot recover from punctuation or casing mistakes. Suggestions never cause fuzzy or automatic replacements. Text in images, embedded Office files, and field instructions is not rewritten.

Text edits patch only the matched XML text. Other package parts retain their original bytes; images, relationships, styles, RTL settings, numbering, tables, masters, and page or slide geometry are kept. Unchanged copies are byte-identical to their source. `fidelity.changed_parts` lists the parts changed, and `replacement_counts` gives the number of matches per source string. Metadata and notes updates change their own parts; combined text/metadata/notes edits publish atomically.

Formatting and geometry preservation do not guarantee that longer text fits. Render the output in the intended Office application to check wrapping, overflow, and pagination.

Run the local fixture harness with private files outside the checkout. It writes unchanged and edited copies plus `report.json`; its test edit changes one existing digit. It checks full-file equality for unchanged copies and independently checks that actual edits preserve all nontext XML and binary assets. It does not render files.

```text
uv run python scripts/HyperOfficeFidelity.py --input reference.docx --input deck.pptx --outdir /path/to/local-results
```

From `frontend/electron`, run the real bot-tool integration against the same local report:

```text
HYPER_OFFICE_FIDELITY_REPORT=/path/to/local-results/report.json npm test -- src/main/HyperBotArtifactFidelity.integration.test.ts
```

The integration test skips when the environment variable is absent; private fixtures stay outside the repository.

To add full-resolution **Original** and **Generated** PNG snapshots for every page or slide, including hidden PowerPoint slides, run:

```text
uv run python scripts/HyperOfficeSnapshots.py --report /path/to/local-results/report.json --outdir /path/to/local-results/snapshots
```

This needs a local Office/LibreOffice renderer with the document fonts. Alternatively, mount the snapshots output directory at `/work` in an existing local container with LibreOffice and add `--container NAME`. The script also renders an unchanged copy independently as a control. Its report checks complete slide coverage, matching page counts, expected text edits, unchanged text positions, and zero pixel differences outside edited glyphs. Each fixture has `original.png`, `generated.png`, PDFs, every page PNG, and difference images. Microsoft Office pagination can differ from LibreOffice when fonts are substituted.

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

## Managed reference rewrites in HyperTask bots

For an owner request to copy a Word or PowerPoint reference while changing its text, `bot_artifact_edit` uses `action: "rewrite"` with `inputName` or a saved `templateId`, `format`, a new `outputName`, and the destination. The runtime supplies the original owner message directly. Models do not transcribe source replacement keys or rebuild the document from a content spec.

The managed service addresses immutable source blocks, binds exact requested literals, drafts and reviews prose with the bot's configured model, and applies edits against the frozen original. For longer Hebrew technical paragraphs it selects protected vocabulary by source-token IDs and checks the exact source spellings, keeping term transcription out of the model's edit plan. Hebrew drafting and review use Hebrew instructions. Each private draft must pass source-text coverage, unchanged package structure/assets, page counts, paragraph line counts, fixed picture geometry, and untouched text-position checks using an installed Office or LibreOffice renderer. It tries alternative wording and revises offending passages automatically. Only accepted drafts are published; a failed managed operation cannot be bypassed with legacy create/replace in the same run. Missing render support or an incompatible exact literal causes a refusal, rather than a success claim.

The corresponding low-level CLI commands are available for both `docx` and `pptx`:

```text
GROUP blocks --input ORIGINAL --json
GROUP apply-blocks --input ORIGINAL --plan PLAN.json --out GENERATED --json
GROUP check-layout --input ORIGINAL --candidate GENERATED --plan PLAN.json --outdir DIR --json
```

A block plan contains `source_sha256` from `blocks` and `edits: [{"id": "b1", "text": "New wording"}]`. IDs belong to that exact source digest. `apply-blocks` alone does not establish visual fidelity; `check-layout` must also pass. Rendering validates the selected local backend/font environment; another Office version or font installation can lay out a document differently. Text embedded in images and new structural content are outside this text-rewrite operation.

## Substantial text-rewrite demonstrations

A one-digit fixture change tests precise replacement, but does not prove that a model can write new content. For a substantive live run, provide `--cases FILE` to `HyperOfficeModelEval.py` instead of `--report`. Each private case can name its `input`, `format`, a complete natural-language `request`, `requiredText`, and `minChangedParts`; `savedTemplate: true` additionally requires the model to create a template and rewrite from its ID. the selected live bot model writes the new prose and selects actual file tools.

Word/PowerPoint edit replacement keys accept complete source paragraphs up to 4,000 characters. The optional `parts` array limits text edits to exact XML parts from extraction labels (for example `word/document.xml` or `ppt/slides/slide2.xml`). It preserves matching text elsewhere in headers, notes or masters. Selected parts appear on the approval card and are included in its fingerprint.

Cases that include `validation` thresholds, `targetParts` and optional `targetParagraphs` are automatically checked by the live evaluation with `hyper_validate_office_rewrite`: full target coverage, meaningful alphabetic changes, unchanged package structure and untouched assets. A partial rewrite fails the aggregate report even when the bot runtime completed. The validator never edits the output. Then pass its report to `HyperOfficeSnapshots.py --rewrite-validation FILE`. This additional comparison mode verifies page/slide counts, unchanged render controls, rendered image assets, and visibility of the new wording. Managed rewrites also pass the stricter publication gate described above. Changed words necessarily have different pixels.

## Live model fidelity evaluation

The ordinary fixture checks call real file tools but do not ask a model to choose its actions. Run the opt-in live model test to exercise the production `HyperBotsRuntime`, real `HyperBotsOpenAIEngine` requests, model-selected tools, normal file approvals, and exact output comparisons.

```text
uv run python scripts/HyperOfficeModelEval.py --report /path/to/local-results/report.json --outdir /path/to/new-model-results --endpoint-config /path/to/private-endpoint.json --language en
```

Provide credentials through your local environment or an existing private JSON endpoint file (`--endpoint-config FILE` with `baseUrl` and `apiKey`); never commit them. An explicitly selected Codex provider configuration can also supply a local gateway (`--codex-config FILE`). Use a new output directory for each independent run and `--language he` for Hebrew requests.

The default model is `gpt-4o`. Select an older available model explicitly with `--model`, for example `gpt-4`, `gpt-4-0613`, `gpt-4.1-2025-04-14`, or `claude-haiku-4-5` through an OpenAI-compatible endpoint. Every response must confirm the requested model or a matching snapshot; a gateway that redirects GPT-4 to GPT-4.1 fails before any tool executes. The test also fails on missing outputs, rebuilt documents, or any unexpected Office package part. Model responses and file tools are not mocked. Without live endpoint/fixture configuration, this test is skipped and does not establish model compatibility.

The edit tool accepts a redundant `storageScope` copied from an inspection call when it agrees with the required `destination`; conflicting destinations are refused. This covers a tool-argument error observed in the live GPT-4o trial.

Substantial rewrites use the owner's normal production step limit; the test allows up to ten minutes per fixture for small models to complete their own retries. The report records returned model versions, actual tool selections, requests, transcripts, and generated files outside the checkout. Each independent run starts from the original input with one owner request; the harness does not add corrective messages or change the model-generated output. Provider HTTP 429 limits are recorded as blocked calls and are never counted as successful model reproductions. To validate the generated files visually, render them with `HyperOfficeSnapshots.py` using a manifest whose `input`, `edited_copy`, and `unchanged_copy` point to the original, model-generated output, and identical original control.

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
