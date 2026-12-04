# Live Excel protocol

## Worked example

The user asks to update two stock counts in the workbook they already have open. They say that bolts should be 18 and washers should be 11, and that both rows should say Counted. They give no save instruction.

1. Run the list and read commands.

   ```text
   artifacts excel list --json
   artifacts excel read --workbook "Inventory.xlsx" --sheet "Stock Count" --range A3:C5 --no-headers --json
   ```

2. Match the returned cells to the intended records. The example read corresponds to this grid.

   | Row | A | B | C |
   | --- | --- | --- | --- |
   | 3 | Part | Units | Status |
   | 4 | Bolts | 16 | Pending |
   | 5 | Washers | 12 | Pending |

3. Inspect `B4:C5` for merged cells or formulas before replacing its values. Check the read's `formulas` matrix and use Excel to establish any merge boundaries. Stop before editing any cell whose effect is ambiguous.
4. Tell the user that `Inventory.xlsx`, sheet `Stock Count`, range `B4:C5` will receive `[[18, "Counted"], [11, "Counted"]]`. Save that matrix as `stock-count-values.json`.

   ```json
   [
     [18, "Counted"],
     [11, "Counted"]
   ]
   ```

5. Apply the write and read back the destination.

   ```text
   artifacts excel write --workbook "Inventory.xlsx" --sheet "Stock Count" --range B4:C5 --values stock-count-values.json --json
   artifacts excel read --workbook "Inventory.xlsx" --sheet "Stock Count" --range B4:C5 --no-headers --json
   ```

6. Compare the four cells with the preview. Report the verified change and that the workbook is open with unsaved edits.
7. If the user later asks to save, list again to confirm the workbook and use `artifacts excel save --workbook "Inventory.xlsx" --json`.

## If the workbook is missing

Run `artifacts excel list --json`. If the requested file is missing, tell the user which workbook to open in the existing Excel session.
If Excel itself is closed, have the user open Excel and the workbook. Then list again and read the intended sheet and range.
Do not open the workbook through the CLI, start another instance, or select a similarly named workbook. An on-disk copy may differ from what the user has open.

## Recovering after an error

1. For an attach failure, confirm the user has the desktop Excel application open in the Windows session accessible to the CLI.
2. For a busy or blocked session, ask the user to finish cell editing or address any open dialog. Keep the workbook and Excel open.
3. For an invalid address, confirm the listed workbook name and exact sheet name. Check that a named range resolves to the intended sheet and a contiguous rectangle. Pass the resolved A1 address.
4. For an invalid payload, check that it is valid UTF-8 JSON, every row is an array of the same length, and the matrix matches the destination.
5. For a failed write or an uncertain response, read the destination. If the intended values are present, avoid a duplicate write. If the observed range is unexpected, explain which cells differ and resolve the discrepancy before another edit.
6. For a failed save, report the live values separately from the save error. Check read-only status, destination access, or Excel dialogs before attempting another save. An unsuccessful save alone is not a reason to repeat the write.

Excel may interpret a value according to its destination format. Verify string-like identifiers, date representations, and formula cells against the user's intent. Avoid applying a blanket conversion to fix one cell.

## Closeout

Leave the session open with the workbook in place. Identify the workbook, sheet, and range in the response. For an edit, state what you verified on read-back and whether Excel saved it. For a blocked operation, report the last verified state and the specific missing access or information.
