---
name: documents
description: Create, edit, render, and verify polished Word documents from structured JSON specs. Use when asked to write a report, memo, proposal, contract, brief, or any .docx file.
---

# Word documents

## Choose the format

Use Word for editable reports, memos, proposals, contracts, and briefs. Use the PDF skill for fixed pagination, print delivery, fillable forms, or changes to individual PDF pages. Use the presentations skill for a slide deck intended to be shown to an audience.

For a new document, establish who will read it, what they need from it, and any required template, page limit, or review conventions. For an existing Word file, inspect the source and make the requested change in a separate output file.

## Create a document

1. Write an ordered JSON spec. Use the document's headings to reflect the reader's questions or decisions. Keep the content and layout in the JSON file.
2. Build the DOCX. If there is a supplied Word template, extract its theme and use the template workflow below.
3. Render every page to PNG. Open each path in the render response in page order and inspect the full page, then zoom into small text and graphics.
4. Fix content or layout in the spec, then rebuild and render. Check every page again because a change on one page can shift later pages.
5. Run verify on the final DOCX. Resolve errors and read warnings in context. Deliver only the final DOCX.

Save this minimal spec as `memo.json`.

```json
{
  "title": "Receiving hours",
  "theme": { "text": "#000000" },
  "blocks": [
    { "type": "heading", "level": 1, "text": "Receiving hours" },
    {
      "type": "paragraph",
      "text": "Starting Monday, deliveries will be accepted from 8 a.m. to 2 p.m."
    }
  ]
}
```

```powershell
artifacts docx create --spec memo.json --out memo.docx --json
artifacts docx render --input memo.docx --outdir "$PWD/memo-pages" --dpi 144 --json
```

After opening and checking the page images, verify the final file.

```powershell
artifacts docx verify --input memo.docx --outdir "$PWD/memo-verify" --dpi 144 --json
```

## Author the spec

Set `title` for the file's title metadata. Add `subtitle`, `author`, `date`, `subject`, and a `keywords` array when they apply. Use `cover: true` for a dedicated title page. Without a cover, add a visible title in `blocks`. Set `toc: true` when readers need a table of contents. Update the field in Word if the rendered copy shows a placeholder or stale page numbers, then save and re-render. Set `header` and `footer` for recurring text and page numbers.

Use `theme` for fonts, colors, type size, paper size, and margins. Put body content in `blocks`, in reading order. Give each block an explicit `type`.

| Block | Use |
| --- | --- |
| `heading` | Create a real Word heading level for a section or subsection. |
| `paragraph` | Write body text, with an optional bold prefix or lead treatment. |
| `bullets` | Group related items whose order is optional. |
| `numbered` | Present steps in the order a reader should follow them. |
| `table` | Align comparable values in rows and columns. |
| `image` | Place a local image with a caption and descriptive alt text. |
| `page_break` | Start the next content block on a new page. |
| `quote` | Set off a quotation and name its source using `attribution`. |
| `code` | Preserve line breaks in code or command text. |
| `keyvalue` | Show short labeled values. |
| `spacer` | Add a measured vertical gap in points. |

Read [the document spec reference](references/spec.md) for block fields, table sizing, and a complete example.

## Apply the house style

- Default to US Letter with 1-inch margins. Set body type to 11–12 pt and headings to black.
- Use real headings in order. Use one accent color and separate sections with generous whitespace. Keep titles free of horizontal rules and leave out callout boxes and accent bars.
- Use light gray table borders, `#D9D9D9`. Size columns for the actual values and repeat headers on later pages when a table spans pages.
- Give each image a caption that explains why it appears and alt text that conveys its essential information.
- Use the supplied template when the user asks to follow an existing style. Read [the design reference](references/design.md) for page layout and visual inspection checks.

## Use a template

First inspect the theme of the supplied Word file.

```powershell
artifacts docx theme --input letterhead.docx --json
```

Pass the template to `create` to inherit its fonts, colors, and margins. Omit theme keys you want inherited. The spec supplies the replacement body, so include any boilerplate that should appear in the output. Run this example with the `memo.json` above after removing its explicit `theme` object if the template's text color should apply.

```powershell
artifacts docx create --spec memo.json --template letterhead.docx --out letter.docx --render --render-dir "$PWD/letter-pages" --dpi 144 --json
```

Use the generated PNGs for the same page-by-page review. Check that the output has the expected running header and footer as well as the new body.

## Edit or review an existing document

Inspect the source before choosing a change. Use repeated `--replace` arguments for exact text replacements. The edit preserves existing formatting, so check the text at run boundaries and confirm the new wording still fits. Compare the reported replacement count with the intended occurrences and inspect the resulting text.

```powershell
artifacts docx inspect --input draft.docx --json
artifacts docx edit --input draft.docx --replace "8 a.m.=9 a.m." --out revised.docx --json
```

List comments before stripping them. Strip comments when the request calls for their removal. Accept tracked changes only when asked. If both changes are requested, pass the output of the first operation to the second.

```powershell
artifacts docx comments --input reviewed.docx --json
artifacts docx comments --input reviewed.docx --strip --out clean.docx --json
artifacts docx accept-changes --input reviewed.docx --out accepted.docx --json
```

For a merge, supply one `--input` per source in the desired order. Check the joins for changes in page setup, numbering, or running text. Render and verify each final output.

```powershell
artifacts docx merge --input proposal.docx --input appendix.docx --out packet.docx --json
```

## CLI

Run `uv run artifacts ...` inside this repository and `artifacts ...` when installed. Use `--json` in agent runs of the commands below. Brackets indicate optional arguments.

```text
artifacts docx create --spec SPEC --out OUT.docx [--template T.docx] [--render] [--render-dir DIR] [--dpi 144] [--json]
artifacts docx edit --input IN.docx --replace "old=new" [--replace ...] [--out OUT.docx] [--title T] [--author A] [--subject S] [--json]
artifacts docx inspect --input IN.docx [--json]
artifacts docx render --input IN.docx [--outdir DIR] [--dpi 144] [--json]
artifacts docx verify --input IN.docx [--outdir DIR] [--dpi 144] [--json]
artifacts docx merge --input A.docx [--input B.docx] --out OUT.docx [--json]
artifacts docx comments --input IN.docx [--strip] [--out OUT.docx] [--json]
artifacts docx accept-changes --input IN.docx [--out OUT.docx] [--json]
artifacts docx theme --input IN.docx [--json]
```

Render and verify return the following JSON shapes. A question mark indicates an optional key.

```text
Render: {ok,input,kind,backend,pdf,outdir,page_count,pages:[{page,path,width,height,bytes,blank}],duration_seconds}
Verify: {ok,file,checks,warnings,errors?,inspection?,render?}
```

Confirm that render succeeded and that `page_count` equals the number of entries in `pages`. Open each `path`, including those flagged `blank`. For verify, read `checks`, `warnings`, and any `errors`. Use the reported `file` to confirm the check used the exact DOCX being delivered.

## Recover from a render failure

Use `artifacts doctor` to diagnose backends. Run it as `artifacts doctor --json` and check whether Microsoft Office or LibreOffice is available to the runtime. Check the input and output paths and the reported error before retrying. Use an absolute render output directory with the desktop Word backend. If neither backend is available, report that visual review is pending. Claim visual verification only after opening and checking every page PNG from the final file.

## Final checklist

- [ ] Output contains the requested content or edits, with the correct metadata and template when supplied.
- [ ] Headings, tables, figures, and page furniture follow the requested layout.
- [ ] Every final page PNG has been opened and checked. Page breaks and blank pages are intentional.
- [ ] Verify reports success for the delivery file. Any warnings have been reviewed.
- [ ] Deliver only the finished `.docx`.
