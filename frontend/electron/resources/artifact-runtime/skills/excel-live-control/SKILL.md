---
name: excel-live-control
description: Read and write the workbook that is currently open in Microsoft Excel on Windows. Use only when the user explicitly wants live Excel interaction rather than an .xlsx file.
---

# Excel live control

Use this skill for a user-requested operation on the Excel session they already have open.
The CLI attaches to Excel on Windows through COM `GetActiveObject`.
Excel and the target workbook must already be open in an accessible desktop session.

For a worked example and recovery steps, read [the live Excel protocol](references/protocol.md).

## Session rules

- Leave the Excel application and all workbooks open. Never launch a second Excel process, close a workbook, or quit Excel.
- Run `artifacts excel list` before acting. Identify the intended workbook from that result.
- Read the full destination rectangle before writing. Show the user the workbook, sheet, exact destination, and the values or formulas that will go into it.
- Save only when the user explicitly asks. Leave `--save` off ordinary writes.
- Prefer a named range when the workbook has one for the requested data. Resolve it in Excel, then pass its A1 address to the CLI.
- Keep edits within the selected range. Check merges, formulas, and protection before replacing values.

## Identify the workbook and range

```text
artifacts excel list --json
```

Match the user's workbook to its listed name and path. If the intended workbook is unclear, confirm its identity before continuing.
The list shows each workbook's index, saved status, and sheet names. Use these to check the target before editing or saving.
Use `--workbook NAME` to keep commands targeted when the user changes the active window.
Use one selector per command. `--index 1` selects the first workbook in the list. Refresh the list before relying on an index after a workbook opens or closes.
If Excel is open and the target is missing, have the user open that workbook in their existing session and list again.

Specify the worksheet with `--sheet` and quote names that contain spaces.
For an address such as `B4:C5`, identify whether the first row contains data or labels.
Use `--no-headers` to omit the separate header field when the first row contains data.
The `values` matrix includes every cell in the specified range. Match its rows and columns to the same positions in `formulas` and `number_formats`.

For a named range, check its scope and current address in Excel. A name can refer to a different sheet or change extent as the workbook grows.
Pass the resolved rectangular range and the exact worksheet name to the CLI.

```text
artifacts excel read --workbook "Inventory.xlsx" --sheet "Stock Count" --range B3:C5 --no-headers --json
```

For a user request to read or summarize live data, stop after the read and report the workbook, worksheet, and cells you used.

## Prepare a write

1. Read the exact target cells and enough adjacent labels to confirm the meaning and units.
2. Check the intended row order against a stable label or key, especially after a sort or filter.
3. Compare each current value with the requested replacement.
4. Check the cells for merged areas, formulas, or structural boundaries such as headers and totals.
5. Save the intended rectangle to a UTF-8 JSON file and check its dimensions.
6. Tell the user which cells and values will be written before running the write.

Use a rectangular two-dimensional array. The outer array contains rows. Every inner array must have the same length.
For a one-cell change, use a one-by-one matrix such as `[[18]]`.
For a two-row single-column edit, use `[[18], [11]]`.
Use a single-cell address for a one-cell write. For multiple cells, supply the entire A1 rectangle and make the matrix match its height and width exactly.
Check deliberate blanks and formulas cell by cell before putting them in the matrix.

For example, save this as `stock-count-values.json` for a write to `B4:C5`.

```json
[
  [18, "Counted"],
  [11, "Counted"]
]
```

Show the proposed write to the user in cell order.

| Workbook | Worksheet | Destination |
| --- | --- | --- |
| Inventory.xlsx | Stock Count | B4:C5 |

| Row | B | C |
| --- | --- | --- |
| 4 | 18 | Counted |
| 5 | 11 | Counted |

A preview is sufficient when the user already requested these exact changes.
If the user asked for a proposal or the read leaves the target ambiguous, resolve that before writing.

## Write and read back

```text
artifacts excel write --workbook "Inventory.xlsx" --sheet "Stock Count" --range B4:C5 --values stock-count-values.json --json
artifacts excel read --workbook "Inventory.xlsx" --sheet "Stock Count" --range B4:C5 --no-headers --json
```

Compare the observed cells with the matrix. If a value differs, check whether Excel converted it based on its existing format.
Pay particular attention to IDs with leading zeros, dates, and text that begins with a formula marker.
Use separate explicitly targeted blocks if the requested cells are noncontiguous.

### Formulas and merged cells

- Treat a formula as workbook logic even if its displayed result looks like a constant. Check the `formulas` matrix alongside the displayed values before replacing a formula.
- If you intend to edit a formula, include the Excel expression as a string beginning with `=` and show it in the preview. Afterward verify the stored formula and, when relevant, the calculated result.
- Preserve formula cells outside the user's requested range. A rectangular write includes every cell inside its extent.
- For a merged range, identify its upper-left cell. Use a one-cell write to that anchor only if the user intends to change its displayed value.
- Resolve protected, locked, or partially merged destinations before writing. Ask the user to handle protection or selection through their existing session if needed.

## Recalculate

Use the live recalc command when the task calls for updated formula results.
It rebuilds calculation across the attached Excel instance and can update other open workbooks' calculated values. The selector identifies the workbook you will check.

```text
artifacts excel recalc --workbook "Inventory.xlsx" --json
```

Read the dependent cells after recalculation and compare them with the expected outputs.
Check relevant cells for formula errors and compare totals with the source rows if the request changed the inputs.
Keep save as a separate decision.

## Save on request

Use `--save` on a write when the user explicitly wants that write saved immediately.
For a sequence that needs read-back or recalculation first, use the separate save command after those checks.

```text
artifacts excel save --workbook "Inventory.xlsx" --json
```

A workbook save includes its other pending edits. If the user explicitly asked to save only a particular change and other unsaved changes are known, resolve that conflict before saving.
Report whether the result is saved to disk or present only in the open workbook.
For a new or read-only workbook, a live save may require the user to choose a writable location in Excel.

## Recover without changing the session

| Observation | Action |
| --- | --- |
| COM cannot attach | Check that the user has Excel open and can reach it from the same Windows desktop session. |
| Workbook is absent | Have the user open the intended file in their current Excel session, then list again. |
| Excel is busy | Let the user finish any cell edit or dismiss the relevant dialog. Refresh the list and reread the range before retrying. |
| Write or save returns an error | Check the destination before retrying an operation that may have partly applied. |
| Selection or labels changed | Reread the range and rebuild the preview from the new addresses. |

If a write returned an error, distinguish the live values you can verify from the file's save status.
When the session is unavailable, report the failed attachment or missing workbook. Keep offline editing as a separate user choice.

## CLI contract

```text
artifacts excel list [--json]
artifacts excel read --sheet Sheet1 --range A1:D20 [--workbook NAME] [--index 1] [--no-headers] [--json]
artifacts excel write --sheet Sheet1 --range A1 --values values.json [--workbook NAME] [--index 1] [--save] [--json]
artifacts excel recalc [--workbook NAME] [--index 1] [--json]
artifacts excel save [--workbook NAME] [--index 1] [--json]
```
