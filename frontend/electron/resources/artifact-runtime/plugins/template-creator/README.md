# Template Creator

Turn a reference artifact into a reusable template skill.

## Included skills

- [`template-creator`](skills/template-creator/SKILL.md) Turn a user-supplied reference file into a reusable artifact template skill with a manifest and preview. Use when the user provides a branded deck, document, workbook, or PDF and wants future artifacts to match it.

## Install

From the Artifact Runtime checkout, run the following command to install the skills in Codex.

```sh
uv run python scripts/install_skills.py --target codex --skills template-creator
```

## Example prompts

- Make a reusable template skill from this report.
- Update my template skill to match this example.
