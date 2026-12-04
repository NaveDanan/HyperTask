# PDF JSON spec

A `PdfSpec` is a UTF-8 JSON object for `pdf create --spec`. It shares the Word spec's `blocks` and `theme` schemas. Write the content in reading order and give each block an explicit `type`. Unknown keys fail validation.

## Document settings

| Key | Use |
| --- | --- |
| `title` | Required nonempty string. Sets PDF title metadata and the displayed title on a dedicated cover. |
| `subtitle`, `date` | Optional strings for the cover. Format the date as it should appear. |
| `author`, `subject` | Optional strings for PDF metadata and cover information. |
| `keywords` | Array of strings for PDF metadata. |
| `cover` | Boolean. Set to `true` to put title information on a separate page before the body. For a single-page notice, put the visible title in the first block. |
| `theme` | Object that describes fonts, colors, and page setup. |
| `header`, `footer` | Optional objects with `text`, `page_number` as a boolean, and `align` set to `left`, `center`, or `right`. Check actual placement and pagination in the renders. |
| `blocks` | Ordered body content. |

`PdfSpec` omits the Word-only `toc` key. Omit the header and footer when the layout does not need running text or page numbers. With a cover, inspect both the cover and the first body page to check where the running text starts.

Use `theme.page_size` with `letter`, `a4`, or `legal`. Use `margins_in` with four numbers in top, right, bottom, left order. Each margin is 0.2–2.0 inches. Letter with `[1, 1, 1, 1]` leaves 6.5 inches of usable width. Use `body_size_pt` for the base size, and `font`, `heading_font`, or `mono_font` to describe type choices. Use six-digit hex values for `text`, `muted`, `accent`, `accent2`, or `background`. Inspect the resulting font metrics, glyphs, and colors when a design depends on them.

## Body blocks

| Type | Fields and layout |
| --- | --- |
| `heading` | `text` and `level` from 1 to 6. The shared schema accepts `page_break_before`. Use an explicit `page_break` block for PDF pagination. |
| `paragraph` | `text` with optional `bold_prefix`, `lead`, and `align`. Allowed alignments are `left`, `center`, and `right`. |
| `bullets` | Nonempty `items` array of strings. Optional `level` from 0 to 4 controls indentation. |
| `numbered` | Nonempty `items` array of strings. Optional `level` from 0 to 4. Keep steps that should share numbering in one block. |
| `table` | `header` array of strings, `rows` array of arrays, or both. Optional `widths_in`, `align`, `header_fill`, `header_color`, `zebra`, `caption`, and `font_size_pt`. Check the renderer's output for typography and header contrast. |
| `image` | Local `path`, optional `width_in`, `caption`, and `alt`. Supply a meaningful caption and alt text. Check separately for embedded accessibility tags when required. |
| `page_break` | No extra fields. Put it between the last block on one page and the first block on the next. |
| `quote` | `text` and optional `attribution`. |
| `code` | `text`, optional `language` label and `caption`. Encode a line break as `\n`. Keep lines short enough for the page. |
| `keyvalue` | Nonempty `items` array of objects with string `label` and `value` keys. The shared schema accepts `columns` as 1 or 2. Use 2 for a PDF column of labels beside their values. |
| `spacer` | Optional `height_pt` from 1 to 144. Default is 12. Use for an intentional gap. |

Table cells may contain strings, numbers, booleans, or `null`. Match the number of cells in every row to the number of columns. Supply one alignment or width per column when using either array. Keep the total width inside the printable body. Put image files beside the spec or use absolute paths. Use forward slashes or escape backslashes in Windows JSON paths.

## Full example

Save as `visitor-guide.json`. Place a PNG of the entrance in the same directory as `entrance-map.png`, or point the image block at your own asset and update its descriptions.

```json
{
  "title": "Visitor check-in",
  "subtitle": "Directions for early arrivals",
  "author": "Facilities",
  "date": "January 14, 2027",
  "subject": "Visitor guide",
  "keywords": ["visitor", "directions"],
  "theme": {
    "body_size_pt": 11,
    "text": "#000000",
    "accent": "#245779",
    "page_size": "letter",
    "margins_in": [1, 1, 1, 1]
  },
  "cover": true,
  "header": { "text": "Visitor check-in", "align": "left" },
  "footer": { "page_number": true, "align": "right" },
  "blocks": [
    { "type": "heading", "text": "Before you arrive", "level": 1 },
    { "type": "paragraph", "text": "Ask your host to confirm your arrival time.", "lead": true },
    { "type": "bullets", "items": ["Bring photo ID.", "Keep your host's number available."] },
    {
      "type": "table",
      "header": ["Desk", "Hours"],
      "rows": [["South lobby", "7 a.m. to noon"], ["Main lobby", "Noon to 5 p.m."]],
      "widths_in": [3.5, 3],
      "align": ["left", "right"],
      "caption": "Reception hours on weekdays."
    },
    { "type": "quote", "text": "Call the host if the desk is closed.", "attribution": "Reception desk" },
    { "type": "spacer", "height_pt": 6 },
    { "type": "page_break" },
    { "type": "heading", "text": "At the south lobby", "level": 1 },
    {
      "type": "image",
      "path": "entrance-map.png",
      "width_in": 4,
      "caption": "South lobby entrance from the visitor lot.",
      "alt": "The sidewalk from the visitor lot ends at the south lobby entrance."
    },
    { "type": "numbered", "items": ["Show ID at reception.", "Wait in the lobby for your host."] },
    { "type": "code", "text": "visit=V-14\ndesk=south", "caption": "Example check-in record" },
    { "type": "keyvalue", "items": [{ "label": "Desk", "value": "South lobby" }], "columns": 2 }
  ]
}
```

```powershell
artifacts pdf create --spec visitor-guide.json --out visitor-guide.pdf --render --render-dir visitor-guide-pages --json
```
