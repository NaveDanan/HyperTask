# Workbook spec

Supply a UTF-8 JSON object to `artifacts xlsx create --spec`. Use a JSON array of operation objects for `artifacts xlsx edit --ops`.

## Workbook and sheets

A WorkbookSpec requires a nonempty `title` and at least one sheet in `sheets`.
Optional workbook metadata includes `subject`, `author`, and `keywords`. Use `theme` for the workbook's font, colors, page size, and margins.
`margins_in` gives top, right, bottom, and left in inches. `page_size` accepts `letter`, `a4`, or `legal`.

| Sheet field | Meaning |
| --- | --- |
| `name` | A tab name up to 31 characters, unique ignoring case. |
| `columns` | A nonempty array of column definitions. Each requires a `header` and accepts `width`, `number_format`, and `align` (`left`, `center`, or `right`). |
| `rows` | Data arrays in column order. A row can be shorter than `columns`, leaving the remaining cells blank. |
| `title` | Optional title in row 1, above the header if present. |
| `header` | Show the header row. Defaults to `true`. |
| `header_fill`, `header_color` | Header background and text colors, as six-digit hex values. |
| `zebra`, `show_gridlines` | Control alternating fills and gridline visibility. |
| `freeze`, `autofilter` | Freeze at an A1 cell and enable filtering over the data area. |
| `merged`, `row_heights`, `tab_color` | Merge ranges, map row numbers to heights in points, or set a tab's hex color. |
| `charts`, `conditional_formats`, `data_validations` | Arrays of worksheet settings described below. |

With a header and no title, the data starts in row 2 and `freeze: "A2"` keeps the header visible.
With a title and a header, the data starts in row 3. Use `"A3"` to keep both visible or `"B3"` to also freeze column A.
Adjust formulas, chart ranges, validation ranges, and conditional-format ranges if you add a title row.

## Cells and styles

Use a JSON string, number, boolean, or `null` for an ordinary cell. Use `null` for a blank.
A cell object accepts `value`, `formula`, and `style`. Use the formula field for an Excel expression, such as `{"formula":"=SUM(B2:B5)"}`.
Use `{"value":"=pending"}` when a string starting with an equals sign must be stored as text.
Quote sheet names containing spaces in formulas, as in `='Weekly Inputs'!B2`.

A style object accepts `bold`, `italic`, `underline`, `color`, `fill`, `font`, `size_pt`, `number_format`, `align`, and `wrap`.
Supply only the fields the cell needs.
Use a percentage format such as `0.0%` on a fraction, such as `0.875`.
If a header needs more width, set the column's width and check the render. Use `row_heights` when wrapped cells also need more height.

## Charts

Set `type` to `bar`, `column`, `line`, or `pie`. Set `data_range` to a rectangular A1 range.
It can refer to another sheet, for example `'Weekly Inputs'!A1:B5`.
Start the range at the source header if the chart should use it to name series. For a category chart, put text labels in the first column and numeric series to their right.
A pie chart uses a single numeric series. Use a line chart for ordered periods and a bar or column chart for comparable groups.
`anchor` is the chart's upper-left cell. `width_cm` and `height_cm` control its size.
Allocate space around the chart and inspect its axis and number formats after recalculation.

## Conditional formats

Set `range` and choose `type` from `cell`, `color_scale`, `data_bar`, or `formula`.
A `cell` rule has an `operator` such as `greaterThan`, `lessThan`, or `between`.
Give one threshold as a formula string, or two formula strings in an array for `between`.
For a `formula` rule, write a condition for the upper-left cell of the range and anchor references that should stay fixed.
Use `fill` and `font_color` for rule styling and `color` for scales and bars. Check records on both sides of a threshold.

## Data validation

Set `range` and choose `type` from `list`, `whole`, `decimal`, `date`, or `textLength`.
For a `list`, give the `values` array of permitted strings or a `formula` that resolves to the allowed list.
Use a source range when the inline list is long or includes commas.
For other types, give one lower bound or a pair of bounds through `values` or a `formula` followed by any second bound in `values`.
Set `allow_blank` explicitly when blanks are invalid. Use `prompt` to state the allowed input.
Verify that validation covers all intended rows and applies only to input cells.

## Edit operations

Pass a JSON array. The engine applies each record in order. The `action` string selects the operation.
Later operations must use any sheet name introduced by an earlier rename. Supply `--out` to keep the source file intact.

| Action | Fields and behavior |
| --- | --- |
| `set` | `sheet`, `cell`, exactly one of `value` or `formula`, optional `style`. Use `"value": null` to clear a cell. |
| `append` | `sheet`, `rows`. Each row is an array of scalar cells. The operation adds rows below the occupied sheet area. |
| `rename_sheet` | `sheet`, `new_name`. Recheck formulas, charts, and named ranges that referenced the old tab. |
| `delete_sheet` | `sheet`. Check dependents first. Keep at least one visible worksheet. |
| `add_sheet` | `name`, optional `columns` array of header strings. Supplied headers go in row 1. |
| `width` | `sheet`, `column` as a letter or 1-based number, and numeric `width`. |
| `merge` | `sheet`, `range`. Preserve content needed from other cells before merging. The upper-left cell holds the merged value. |
| `format` | `sheet`, `range`, `style`. Apply the style fields to the specified cell or rectangle. |
| `freeze` | `sheet`, `cell`. Use the first scrollable cell or `null` to remove frozen panes. |
| `autofilter` | `sheet`, `range`. Include the header row or use `null` to clear the filter. |

This example uses the workbook from the main skill. Save the array as `edits.json`.

```json
[
  {"action": "set", "sheet": "Inputs", "cell": "D5", "value": "Closed"},
  {"action": "append", "sheet": "Inputs", "rows": [["Week 5", 203, 193, "Reviewed"]]},
  {"action": "autofilter", "sheet": "Inputs", "range": "A1:D6"},
  {"action": "set", "sheet": "Summary", "cell": "A6", "value": "Week 5"},
  {"action": "set", "sheet": "Summary", "cell": "B6", "formula": "=Inputs!C6/Inputs!B6"},
  {"action": "format", "sheet": "Summary", "range": "B2:B6", "style": {"number_format": "0.0%"}},
  {"action": "width", "sheet": "Summary", "column": "B", "width": 24},
  {"action": "add_sheet", "name": "Review", "columns": ["Review note"]},
  {"action": "rename_sheet", "sheet": "Review", "new_name": "Review Notes"},
  {"action": "merge", "sheet": "Review Notes", "range": "A1:B1"},
  {"action": "freeze", "sheet": "Review Notes", "cell": "A2"}
]
```

When you add records, check related formulas, chart ranges, filters, and validation rules that refer to the existing data area.
For the example, the appended row tests formulas and formatting. The chart and original validation ranges still cover the original weeks.
If you need to extend those ranges with this example, update the original workbook spec and rebuild.
Use `[{"action":"delete_sheet","sheet":"Review Notes"}]` in a separate edit when that sheet is no longer needed.

```text
artifacts xlsx edit --input dispatch.xlsx --ops edits.json --out dispatch-edited.xlsx --json
```
