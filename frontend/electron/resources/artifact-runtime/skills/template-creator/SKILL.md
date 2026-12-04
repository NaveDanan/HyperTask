---
name: template-creator
description: Turn a user-supplied reference file into a reusable artifact template skill with a manifest and preview. Use when the user provides a branded deck, document, workbook, or PDF and wants future artifacts to match it.
---

# Template creator

Use this workflow when the user wants to make a reusable skill from a reference file.
A generated skill keeps its own copy of the reference and ships with a manifest and PNG preview.
For installation paths and an example of using the skill on a later request, read [the template workflow](references/workflow.md).

## Inspect the reference

1. Locate the exact file the user supplied and confirm it is readable.
2. Verify the artifact type by opening or inspecting the file. This workflow covers PowerPoint `.pptx`, Word `.docx`, Excel `.xlsx`, and `.pdf`.
3. Identify what future artifacts should inherit. For a deck, look at title and body slide patterns. For a document or PDF, check page geometry and type hierarchy. For a workbook, check sheet roles, header treatment, number formats, and chart styling.
4. Check whether the reference contains information that should not travel with the generated skill. Its packaged copy contains the full source, including content absent from the preview.
5. If the user supplied several plausible references or the file type contradicts the request, resolve which source to package. Use the clear type and source when the evidence agrees.

Treat the source file as read-only. The generator must copy it into the skill. Keep the output directory separate from the reference.

## Choose the name and output

Use `--name` for the display name. Choose a label recognizable in a skills list, such as `Quarterly Operations Deck`.
Use `--description` to state when the generated skill should activate. Name the artifact and the distinguishing style or audience.
Use `--skill-name` when the user specifies the invocation name. The folder slug comes from the display name. The custom invocation name goes into the manifest and skill frontmatter.
For example, `--name "Quarterly Operations Deck" --skill-name ops-quarterly` uses the folder `artifact-template-quarterly-operations-deck` and the invocation `$ops-quarterly`.

Use a staging directory for `--out`. The command puts the skill in an `artifact-template-<slug>` folder under it.
Check for an existing destination before using `--force`. An existing package may contain hand edits or a reference the user still needs.

If the user asks to update an installed template, inspect that package first. Generate and verify a revised package in staging before replacing the installed copy.
Keep the invocation name stable when future requests still refer to it. Update the description if the reference format or intended use changes.

## Generate and inspect

This example uses a supplied PowerPoint file named `Quarterly Operations.pptx`.

```text
artifacts template create --reference "Quarterly Operations.pptx" --out generated-skills --name "Quarterly Operations Deck" --description "Create quarterly operations decks in the style of the supplied reference." --json
```

Use the generated path from the command output. For the example slug `quarterly-operations-deck`, inspect the resulting folder this way.

```text
artifacts template inspect --input generated-skills/artifact-template-quarterly-operations-deck --json
```

Open the generated files and verify this package structure.

```text
artifact-template-quarterly-operations-deck/
  SKILL.md
  artifact-template.json
  agents/
    openai.yaml
  assets/
    reference.pptx
    preview.png
```

The reference extension follows the supplied file type. The filename inside the package starts with `reference`.
For a Word source use `assets/reference.docx`, for an Excel source use `assets/reference.xlsx`, and for a PDF use `assets/reference.pdf` when checking the package.

### Check the package

- Open `SKILL.md` and check that it names the intended type and points to its packaged reference.
- Parse `artifact-template.json`. Check `kind` and `extension` against the input. Resolve `reference` and `preview` from the skill folder and check that they point to the packaged assets.
- Read `agents/openai.yaml` and match its label to the intended template. Compare the default prompt's invocation with the manifest's `skill_name`.
- Review the manifest's `theme` and `warnings`. Compare inherited font and color settings with the source if theme extraction was incomplete.
- Compare the packaged reference with the input file. A byte-for-byte comparison or matching hashes verifies that the entire source was copied.
- Open `assets/preview.png`. Check that the preview corresponds to the reference and can be read at its intended display size.

If the source copy is missing, the manifest points to the wrong asset, or the preview is unusable, resolve the issue before installing.
When regenerating, use a fresh staging directory if you need to preserve the preceding package for comparison.

## Show the preview

Show the actual `assets/preview.png` image to the user with the skill name and reference type.
If rendering failed, the generator can produce a text preview with a warning in the manifest. Say what the image shows and report the render problem before using it as a visual reference.
Describe which slide, sheet, or page it depicts if you can identify it. Inspect the rest of the reference when it establishes additional layout or data conventions.

When the first slide or page is a cover, compare one content slide or page before drawing conclusions about body or table styling.
For workbooks, use the sheet roles and formula structure observed in the workbook. A preview can show formatting without establishing how the workbook calculates.

## Install the generated skill

1. Identify the agent and skill scope the user wants. Prefer the active project's skill directory when the reference is project-specific and that agent supports project skill discovery.
2. Check whether that directory already contains a skill with the generated name. Preserve an existing copy unless the user chooses replacement.
3. Install the whole generated folder together so that its manifest, reference, and preview stay reachable from `SKILL.md`.
4. Open the installed `SKILL.md` and verify that its asset links resolve inside the installed folder.
5. Use the installed frontmatter name or the manifest's `skill_name` when telling the user how to invoke it on future requests.

The repository installer supports four targets for skills available to it. Run it from the runtime repo so `scripts/install_skills.py` resolves.

```text
uv run python scripts/install_skills.py --target opencode|codex|claude|project --skills all|name1,name2 [--dry-run] [--force]
```

Choose one literal target and one skill selection. The vertical bars and brackets above denote alternatives and optional flags.
Check a dry run before using the installer for a generated package. If the generated name is absent from the installer's source, copy the staged folder directly into the selected agent's skills directory.

```text
uv run python scripts/install_skills.py --target codex --skills template-creator --dry-run
uv run python scripts/install_skills.py --target codex --skills template-creator
```

This example installs the authoring skill. Select the generated folder name when it is available to the installer.
Use `--skills all` only when the request covers all the available skills.

### Resolve installation scope

| Target | Check |
| --- | --- |
| `opencode` | Confirm the user-level OpenCode directory from the dry run. |
| `codex` | Confirm the Codex user directory, especially if the session uses a custom skills root. |
| `claude` | Confirm the user-level Claude directory. |
| `project` | Confirm the project directory. The repository installer uses its `.opencode/skills` subdirectory. |

If the dry run reports that a skill already exists, inspect that package before you pick a new name or replace it.
After a direct copy, check that the destination is one skill folder deep and contains `SKILL.md` at its root.

## Use the skill later

Open the generated `SKILL.md` and confirm the new artifact type is compatible with the packaged reference.
Inspect the asset to identify the layout and styling needed for the new content.
Build a new output with the requested text or data. Apply the packaged reference as a template where the artifact command supports it.
For `.pptx`, `.xlsx`, and `.docx`, pass the packaged reference to the relevant create command using `--template`.
For PDF, transfer the observed layout and styling to a fresh spec using its supported fields.

Render the new artifact and compare it with the reference. Check the places where new content is likely to change the layout, such as filled tables, wrapped titles, or shifted page breaks.
Keep the generated skill's assets read-only during use.

A later request can invoke the generated skill by name.

```text
Use $artifact-template-quarterly-operations-deck for the current quarter's operations readout.
```

## Deliver

- Link the installed skill and the packaged preview.
- State the skill's invocation name and where you installed it.
- Identify any package or visual check that failed and whether installation succeeded.

## CLI contract

```text
artifacts template create --reference REF --out DIR [--name NAME] [--description TEXT] [--skill-name NAME] [--force] [--json]
artifacts template inspect --input DIR [--json]
```
