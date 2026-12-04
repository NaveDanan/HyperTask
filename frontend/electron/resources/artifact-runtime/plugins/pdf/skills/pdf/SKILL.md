---
name: pdf
description: Create, inspect, fill, split, merge, rotate, render, and verify PDF files. Use when the deliverable must be a pixel-stable PDF, a fillable form, or page operations on an existing PDF.
---

# PDF files

## Choose the format

Use PDF when the reader needs fixed pagination, a print-ready handout, an existing form filled in, or an operation on individual PDF pages. Use the documents skill when the reader needs to edit the body text in Word. Use the presentations skill for a deck that will be presented or edited as slides.

Before modifying an existing PDF, inspect it and preserve the supplied source. Do not strip signatures or security settings. If a requested edit would invalidate a signature or bypass restrictions, stop and explain the conflict before writing a modified file.

## Create from a spec

1. Establish what the PDF is for, the target paper size, and any print or accessibility requirements.
2. Write a UTF-8 JSON `PdfSpec`. It uses the same ordered block types as the Word spec and has PDF-specific layout behavior. Read [the PDF spec reference](references/spec.md) for fields and a full example.
3. Create the PDF and render every page to PNG. Open each PNG and check it in page order.
4. Fix the spec and rebuild until the final rendering passes the visual review below. Run verify on that PDF.

Save this as `notice.json`.

```json
{
  "title": "West entrance closure",
  "theme": { "page_size": "letter", "margins_in": [1, 1, 1, 1] },
  "blocks": [
    { "type": "heading", "level": 1, "text": "West entrance closure" },
    { "type": "paragraph", "text": "Use the south entrance on Monday, 7 a.m. to noon." }
  ]
}
```

```powershell
artifacts pdf create --spec notice.json --out notice.pdf --render --render-dir notice-pages --dpi 144 --json
```

A `theme` controls fonts, colors, page size, and margins. Set `cover: true` to put title information on a dedicated page. Use `header` and `footer` objects for recurring text or page numbers. Set the exact reading order in `blocks`.

| Block | Use |
| --- | --- |
| `heading` | Mark a section or subsection in the visible hierarchy. |
| `paragraph` | Write prose, with an optional bold prefix or lead treatment. |
| `bullets` | Present unordered items. |
| `numbered` | Present ordered items. |
| `table` | Lay out rows and columns with widths that fit the page. |
| `image` | Place a local image and keep its caption with it. |
| `page_break` | Begin the next content on a fresh page. |
| `quote` | Set off quoted text and optionally name the source. |
| `code` | Show preformatted text. Break long lines before building. |
| `keyvalue` | Lay out labeled values. |
| `spacer` | Add vertical space in points. |

## Inspect existing pages

```powershell
artifacts pdf inspect --input source.pdf --json
artifacts pdf extract --input source.pdf --pages "1-3" --out source-text.txt --json
```

Check the page count, page dimensions, and any reported form fields. Use `pdfplumber` for positioned text and table data and `pypdf` for page boxes, rotation, and AcroForm structure. Count pages from 1 in CLI page selectors. Use page indexes from 0 when calling either library directly.

Text extraction can miss scanned text and can report text in an order different from the visible layout. Render and read those pages directly. Treat empty extraction as a reason to inspect the page image.

## Fill an existing form

1. Run `pdf inspect` to discover exact field names, types, and choices. Use the field identifiers from the report as JSON keys.
2. Write a flat JSON object of values. Use JSON booleans for checkboxes and the reported export choice for radio buttons.
3. Fill a separate output file. Add `--flatten` only when the requested output should have no editable fields.
4. Inspect the output and read the saved values back. Render it and compare the visible entries and marks to the requested data. For flattened output, use the rendered pages and any extractable text to check the visible values.

```powershell
artifacts pdf inspect --input form.pdf --json
artifacts pdf fill --input form.pdf --data answers.json --out completed.pdf --json
artifacts pdf inspect --input completed.pdf --json
```

Read [the form reference](references/forms.md) for field mapping and editable versus flattened verification.

## Apply page operations

Inspect each input, then select pages using 1-based numbers and ranges. A comma combines pages and ranges. Quote the selector in shell examples. Use one `--input` per file for a merge. Input order is output order.

```powershell
artifacts pdf merge --input cover.pdf --input report.pdf --out packet.pdf --json
artifacts pdf split --input packet.pdf --outdir packet-pages --pages "1-3,5" --json
artifacts pdf rotate --input packet.pdf --degrees 90 --pages "1,3" --out packet-rotated.pdf --json
```

For the split above, `1-3` selects a three-page output and `5` selects a separate one-page output. Choose page groups by matching source page numbers to the intended content. Printed page labels can differ from those numbers.

| Operation | Check after writing |
| --- | --- |
| Merge | The output count equals the sum of source page counts. Verify the first page of each source at the expected join. |
| Split | Use a fresh directory. Match each returned file and its page list to the requested groups. |
| Rotate | Confirm each selected page turns clockwise by the requested degrees and check the orientation of adjacent pages. |
| Extract | Match the first and last excerpts to the selected pages. For scans, read the corresponding rendered pages. |

Render and verify all PDF files intended for delivery.

## Render and verify

```powershell
artifacts pdf render --input packet.pdf --outdir packet-qa --dpi 144 --json
artifacts pdf verify --input packet.pdf --outdir packet-verify --dpi 144 --json
```

Render reports the backend, page count, and the path and blank flag for each page PNG. The list determines which files to open. A blank flag still calls for visual inspection. Verify returns structural and render checks. Read its warnings even when `ok` is `true`.

Use a separate QA directory for each output if the task produces multiple PDFs. Match the render's reported input path to the file you intend to deliver before reviewing its pages.

- Open every final page PNG named in the render response. Check page order, orientation, intended blank pages, and clipped content near the edges. Zoom into small text, tables, graphics, and form fields.
- For print, check page dimensions, margins, effective image resolution, and legibility at actual size. If there is a print specification, check its requirements for bleed, page boxes, fonts, and color profile.
- Check contrast and confirm that labels or patterns carry any meaning conveyed by color. For monochrome printing, check the pages in grayscale.
- Check selectable text and reading order. If the user requires an accessible PDF, inspect structural tags, headings, link text, image descriptions, and form labels in a PDF accessibility checker. PNGs cannot verify that structure.
- If a render fails, check the error and recover before declaring visual review complete. Fix the source or rerun the page operation, then check every page of the rebuilt file.

Use raster renders only for QA. Deliver the finished PDF with its text, vectors, and requested form behavior intact. Do not rasterize an entire PDF for delivery.

## CLI

Run `uv run artifacts ...` inside this repository and `artifacts ...` when installed. Use `--json` in agent runs of the commands below. Brackets indicate optional arguments.

```text
artifacts pdf create --spec SPEC --out OUT.pdf [--render] [--render-dir DIR] [--dpi 144] [--json]
artifacts pdf inspect --input IN.pdf [--json]
artifacts pdf render --input IN.pdf [--outdir DIR] [--dpi 144] [--json]
artifacts pdf verify --input IN.pdf [--outdir DIR] [--dpi 144] [--json]
artifacts pdf fill --input FORM.pdf --data DATA.json --out OUT.pdf [--flatten] [--json]
artifacts pdf merge --input A.pdf [--input B.pdf] --out OUT.pdf [--json]
artifacts pdf split --input IN.pdf --outdir DIR [--pages "1-3,5"] [--json]
artifacts pdf extract --input IN.pdf [--pages "1-3"] [--out OUT.txt] [--json]
artifacts pdf rotate --input IN.pdf --degrees 90 [--pages "1,3"] --out OUT.pdf [--json]
artifacts pdf theme --input IN.pdf [--json]
```

Use `pdf theme` to extract page setup when a reference PDF supplies the design. Use the result to choose the paper size and inspect the reference pages for typography and color.

Quote paths that contain spaces, including both paths in a file-to-file operation.

```powershell
artifacts pdf theme --input reference.pdf --json
```

## Final checklist

- [ ] Page count, order, orientation, and page sizes match the request.
- [ ] All final page PNGs have been opened. Text, images, tables, and form values are legible.
- [ ] Forms have the requested editability and verified values.
- [ ] The requested print, color, and accessibility checks are complete.
- [ ] Verify reports success for each delivery file. Any warnings have been reviewed.
