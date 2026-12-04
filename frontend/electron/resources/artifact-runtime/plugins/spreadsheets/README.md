# Spreadsheets

Build and inspect spreadsheets, including work in a connected Excel session.

## Included skills

- [`spreadsheets`](skills/spreadsheets/SKILL.md) Build, edit, inspect, render, and verify Excel workbooks from structured JSON specs. Use for financial models, trackers, dashboards, data tables, and any .xlsx deliverable.
- [`excel-live-control`](skills/excel-live-control/SKILL.md) Read and write the workbook that is currently open in Microsoft Excel on Windows. Use only when the user explicitly wants live Excel interaction rather than an .xlsx file.

## Install

From the Artifact Runtime checkout, run the following command to install the skills in Codex.

```sh
uv run python scripts/install_skills.py --target codex --skills spreadsheets,excel-live-control
```

## Example prompts

- Build a budget workbook with monthly totals.
- Update the totals in my active Excel workbook.
