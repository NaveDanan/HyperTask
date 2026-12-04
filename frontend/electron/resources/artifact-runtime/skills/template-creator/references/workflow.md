# Template workflow

## Material to extract from the reference

| File | Inspect |
| --- | --- |
| PowerPoint | Slide dimensions, master and example layouts, line lengths, text hierarchy, and native chart styles. |
| Word | Page size, margins, headings, headers and footers, tables, caption placement, and pagination. |
| Excel | Sheet roles, title and header rows, widths, number formats, formulas, conditional formats, and chart placement. |
| PDF | Page geometry, headings, table density, image placement, and repeated page elements. |

When the reference has a cover or a dashboard, also inspect a representative content page or sheet. Pick conventions that recur or serve a specific role. For example, a cover may use a full-bleed photo while ordinary slides use a white canvas with aligned titles.
Keep working notes grounded in the file. If a font name or color cannot be determined precisely, use the available metadata or record an approximation for later review.

## Validate a generated package

Use `artifacts template inspect --input DIR --json` with the generated skill folder as `DIR`.
Review the reported type and asset paths, then read the manifest and verify that its referenced files exist.
Compare the copied reference with the input. For the example PowerPoint package, these PowerShell commands should return identical SHA-256 hashes.

```powershell
(Get-FileHash -LiteralPath './Quarterly Operations.pptx' -Algorithm SHA256).Hash
(Get-FileHash -LiteralPath './generated-skills/artifact-template-quarterly-operations-deck/assets/reference.pptx' -Algorithm SHA256).Hash
```

Open the preview as an image. Check for a blank output, accidental cropping, or a representative page that shows the wrong source.
If a source is password-protected or cannot render, resolve access or use an export the user supplies. Keep the original source unchanged.

## Install into the intended scope

| Installer target | Intended skill scope |
| --- | --- |
| `opencode` | The user's OpenCode skills. |
| `codex` | The user's Codex skills. |
| `claude` | The user's Claude skills. |
| `project` | The project's `.opencode/skills` directory. |

Use actual paths reported by the installer's dry run or the agent's configured skills directory.
For example, when the generated skill is listed in the installer's source, run this for a project install.

```text
uv run python scripts/install_skills.py --target project --skills artifact-template-quarterly-operations-deck --dry-run
uv run python scripts/install_skills.py --target project --skills artifact-template-quarterly-operations-deck
```

For a generated folder outside the installer's source, copy the folder directly. This PowerShell example installs into Codex's user skills directory and refuses to replace an existing skill with the same name.

```powershell
$templateSource = './generated-skills/artifact-template-quarterly-operations-deck'
$templateRoot = if ($env:CODEX_HOME) {
    Join-Path $env:CODEX_HOME 'skills'
} else {
    Join-Path $HOME '.codex/skills'
}
$templateDestination = Join-Path $templateRoot (Split-Path -Leaf $templateSource)
if (Test-Path -LiteralPath $templateDestination) {
    throw "Template skill already exists at $templateDestination"
}
[void][IO.Directory]::CreateDirectory($templateRoot)
Copy-Item -LiteralPath $templateSource -Destination $templateDestination -Recurse
Get-ChildItem -LiteralPath $templateDestination -Recurse -File
```

Check that Codex can reach the installed `SKILL.md` and each packaged asset from the chosen skill scope. If the agent caches its skill list, refresh it through the agent's normal mechanism.

## Use the packaged reference

For the example deck, start with a current `quarterly.json` spec and use the installed asset as a template.
The PowerShell example assumes `$templateDestination` still points at the installed folder.

```powershell
$packagedDeck = Join-Path $templateDestination 'assets/reference.pptx'
artifacts pptx create --spec quarterly.json --out quarterly.pptx --template $packagedDeck --render --render-dir quarterly-preview --json
```

Open every slide in the new render. Compare the typography, canvas, and layout against the slides that informed the design.
For a workbook template, change the inputs and verify that dependent cells and charts update.
For a document or PDF, compare page breaks, headings, and repeated page elements after populating the new content.
