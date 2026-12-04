---
name: spreadsheets
description: Build, edit, inspect, render, and verify Excel workbooks from structured JSON specs. Use for financial models, trackers, dashboards, data tables, and any .xlsx deliverable.
---

# Spreadsheets

Use `artifacts xlsx` for files on disk. Use `artifacts csv` to profile or convert a CSV.
For JSON fields and edit operations, read [the workbook spec](references/spec.md).

## Plan the workbook

- Give each sheet one purpose and a descriptive tab name. Keep inputs, calculations, and summaries easy to trace across tabs.
- Use one header row for a data table. Freeze it so labels stay visible when scrolling. Add filters to the header if users will subset the records.
- Write formulas for derived values. Put assumptions and raw inputs in identifiable cells. Use consistent units across formulas and show those units in the headers.
- Format numbers by meaning. Use the same decimal precision for comparable values, currency symbols only on money, and percentages on fractions intended for display as rates.
- Set widths for labels, expected values, and number formats. Keep text left-aligned and numbers easy to compare. Avoid merged cells inside a sortable table.
- Use a chosen header fill in place of standard Excel blue styling. Use light borders or subtle shading to distinguish headers, totals, and sections. Keep the body grid quiet.
- Chart a comparison or trend only when it helps the reader. Reserve a clear area where the chart cannot cover table rows. Use descriptive titles and check source ranges and units.
- Use conditional formatting for meaningful exceptions. Give an explicit threshold and apply the rule to data cells. Use data validation for allowed statuses, numeric bounds, and other constraints on inputs.

## Build a workbook

Save the example as `dispatch.json`. It has an input sheet for weekly measurements and a summary sheet with cross-sheet formulas and an editable line chart.

```json
{
  "title": "Dispatch pilot tracker",
  "theme": {
    "font": "Calibri",
    "accent": "#22645E",
    "accent2": "#A55532",
    "text": "#17292D",
    "background": "#FFFFFF",
    "margins_in": [0.5, 0.5, 0.5, 0.5]
  },
  "sheets": [
    {
      "name": "Inputs",
      "header_fill": "#214943",
      "show_gridlines": false,
      "freeze": "A2",
      "autofilter": true,
      "columns": [
        {"header": "Week", "width": 15},
        {"header": "Requests", "width": 14, "number_format": "#,##0"},
        {"header": "Within target", "width": 16, "number_format": "#,##0"},
        {"header": "Status", "width": 15}
      ],
      "rows": [
        ["Week 1", 160, 135, "Closed"],
        ["Week 2", 172, 152, "Closed"],
        ["Week 3", 184, 170, "Closed"],
        ["Week 4", 192, 180, "Reviewed"]
      ],
      "data_validations": [
        {
          "range": "D2:D5",
          "type": "list",
          "values": ["Pending", "Reviewed", "Closed"],
          "allow_blank": false,
          "prompt": "Choose the review status for this week."
        }
      ]
    },
    {
      "name": "Summary",
      "header_fill": "#214943",
      "show_gridlines": false,
      "freeze": "A2",
      "columns": [
        {"header": "Week", "width": 15},
        {"header": "Within target (%)", "width": 22, "number_format": "0.0%"}
      ],
      "rows": [
        ["Week 1", {"formula": "=Inputs!C2/Inputs!B2"}],
        ["Week 2", {"formula": "=Inputs!C3/Inputs!B3"}],
        ["Week 3", {"formula": "=Inputs!C4/Inputs!B4"}],
        ["Week 4", {"formula": "=Inputs!C5/Inputs!B5"}]
      ],
      "conditional_formats": [
        {
          "range": "B2:B5",
          "type": "cell",
          "operator": "lessThan",
          "formula": "0.9",
          "fill": "#FCE8DA"
        }
      ],
      "charts": [
        {
          "type": "line",
          "title": "Weekly share within target",
          "data_range": "A1:B5",
          "anchor": "D2",
          "width_cm": 10,
          "height_cm": 6
        }
      ]
    }
  ]
}
```

```text
artifacts xlsx create --spec dispatch.json --out dispatch-draft.xlsx --json
artifacts xlsx recalc --input dispatch-draft.xlsx --out dispatch.xlsx --json
artifacts xlsx verify --input dispatch.xlsx --outdir dispatch-qa --dpi 144 --json
```

If the user supplied a reference workbook, inspect its sheet structure and theme.
Use `--template T.xlsx` on create, and compare the new workbook with the reference after rendering.

## Edit a workbook

Inspect the input to identify sheets, ranges, existing formulas, and charts.
Save the requested operations as a JSON array. Use an explicit output path to retain the source.
The supported operations are `set`, `append`, `rename_sheet`, `delete_sheet`, `add_sheet`, `width`, `merge`, `format`, `freeze`, and `autofilter`.
Use [the edit operation shapes](references/spec.md#edit-operations) to prepare the payload.
For structural edits, check formulas and chart references that depend on the affected sheets.

```text
artifacts xlsx inspect --input dispatch.xlsx --json
artifacts xlsx edit --input dispatch.xlsx --ops edits.json --out dispatch-edited.xlsx --json
artifacts xlsx recalc --input dispatch-edited.xlsx --out dispatch-final.xlsx --json
artifacts xlsx theme --input dispatch-final.xlsx --json
```

## Work with CSV

Profile the CSV before conversion. Check delimiter interpretation, header names, empty fields, and sample records.
After conversion, inspect identifiers with leading zeros, date strings, and long numeric-looking identifiers for changes in value or representation.

```text
artifacts csv summarize --input data.csv --rows 20 --json
artifacts csv to-xlsx --input data.csv --out data.xlsx --sheet Sheet1 --json
artifacts xlsx to-csv --input dispatch.xlsx --sheet Summary --out dispatch-summary.csv --json
```

A CSV represents one sheet's tabular values. If formulas feed the exported data, recalculate the workbook first and compare the exported fields with the intended results.

## Recalculate and verify

Recalculate a workbook with formulas before delivery, after the final edit. Open or inspect the result to check both the formulas and their calculated values.
For the example, the first weekly share should be 84.4% and the last 93.8% when rounded to one decimal place.
Check that errors such as `#REF!` and `#DIV/0!` are absent from the intended calculation ranges.

```text
artifacts xlsx verify --input dispatch.xlsx --outdir dispatch-qa --dpi 144 --json
artifacts xlsx render --input dispatch.xlsx --outdir dispatch-preview --dpi 144 --json
```

Review every rendered sheet and each page of multi-page output. Use the sheet list to check coverage.
A workbook can open and calculate while its print layout still splits a table or hides a chart.

- Check for clipped headers, truncated values, blank pages, and charts or totals split at page breaks.
- Check that widths and number formats distinguish text, amounts, percentages, and date values.
- Confirm chart series and labels use the intended cells, including the first and last data rows.
- Confirm freeze panes, filters, validation ranges, and conditional-format rules match the intended data region.
- Confirm each expected sheet is present, ordered as needed, and represented in the render when visible.

After corrections, recalculate as needed and review the new renders. If a backend is unavailable, report which recalculation or visual checks could not run.
Deliver the verified workbook and any CSV or preview the user requested.

## CLI contract

```text
artifacts xlsx create --spec SPEC --out OUT.xlsx [--template T.xlsx] [--render] [--render-dir DIR] [--dpi 144] [--json]
artifacts xlsx edit --input IN.xlsx --ops OPS.json [--out OUT.xlsx] [--json]
artifacts xlsx inspect --input IN.xlsx [--json]
artifacts xlsx render --input IN.xlsx [--outdir DIR] [--dpi 144] [--json]
artifacts xlsx verify --input IN.xlsx [--outdir DIR] [--dpi 144] [--json]
artifacts xlsx recalc --input IN.xlsx [--out OUT.xlsx] [--json]
artifacts xlsx to-csv --input IN.xlsx --sheet Sheet1 [--out OUT.csv] [--json]
artifacts xlsx theme --input IN.xlsx [--json]
artifacts csv summarize --input data.csv [--rows 20] [--json]
artifacts csv to-xlsx --input data.csv --out data.xlsx [--sheet Sheet1] [--json]
```
