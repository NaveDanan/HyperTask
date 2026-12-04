# PDF

Build, inspect, and check PDF files.

## Included skills

- [`pdf`](skills/pdf/SKILL.md) Create, inspect, fill, split, merge, rotate, render, and verify PDF files. Use when the deliverable must be a pixel-stable PDF, a fillable form, or page operations on an existing PDF.

## Install

From the Artifact Runtime checkout, run the following command to install the skills in Codex.

```sh
uv run python scripts/install_skills.py --target codex --skills pdf
```

## Example prompts

- Build a two-page PDF from this outline.
- Check the attached PDF for clipped text.
