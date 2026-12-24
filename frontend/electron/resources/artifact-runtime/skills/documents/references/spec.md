# Document JSON spec

Write a UTF-8 JSON object and pass it to `docx create` with `--spec`. Use the field names below, JSON booleans, and arrays in the order they should appear. Unknown keys fail validation.

## Document fields

| Field | Value and use |
| --- | --- |
| `title` | Required nonempty string. Used in file metadata and on the dedicated cover when requested. |
| `subtitle` | Optional string shown only on the cover. Without a cover it is reported as unused; put it in a paragraph block instead. |
| `author`, `date` | Optional strings shown on the cover. The author also sets file metadata. Without a cover the date opens the body, unless a block already contains it. Use the date as the reader should see it. |
| `subject` | Optional string for file metadata and the cover label. |
| `keywords` | Array of metadata strings. Defaults to an empty array. |
| `theme` | Object for type, colors, and page dimensions. |
| `cover` | Boolean. Set to `true` for a dedicated cover. When omitted or false, include the visible title as a body heading. |
| `toc` | Boolean. Set to `true` to insert a Word table-of-contents field for headings 1–3. Check that the field has been updated in the rendered output. |
| `header`, `footer` | Optional objects with `text`, `page_number` as a boolean, and `align` set to `left`, `center`, or `right`. |
| `blocks` | Ordered array of body blocks. |

Use `theme.font` for body type, `heading_font` for headings, and `mono_font` for code. Choose fonts present on the rendering machine. Use `body_size_pt` for the base size. Color keys are `text`, `muted`, `accent`, `accent2`, and `background`, with six-digit hex values. Omit `accent2` for the house style. Set `text` to `#000000` for the house text color.

Set `page_size` to `letter`, `a4`, or `legal`. Set `margins_in` to four numbers in top, right, bottom, left order. Use 0.2–2.0 inches per margin. The US Letter house setup uses `[1, 1, 1, 1]`, leaving 6.5 inches of text width. With `--template`, set only the theme keys you want to override.

## Block fields

Every block requires its `type` key.

| Type | Fields |
| --- | --- |
| `heading` | `text`, `level` from 1 to 6, optional `page_break_before` boolean. Use the next level only for a subsection. |
| `paragraph` | `text`, optional `bold_prefix` as a separate label, `lead` boolean, and `align` as `left`, `center`, or `right`. |
| `bullets` | Nonempty `items` array of strings. Set `level` from 0 to 4 for the whole list block. |
| `numbered` | Nonempty `items` array of strings. Set `level` from 0 to 4 for the whole list block. Keep a continuous sequence in a single block. |
| `table` | Optional `header` array of strings and `rows` array of arrays. Include at least a header or one row. Optional `widths_in`, `align`, `header_fill`, `header_color`, `zebra`, `caption`, and `font_size_pt`. |
| `image` | `path` to a local asset, optional `width_in`, `caption`, and `alt`. Include a useful caption and alt text. |
| `page_break` | No additional fields. Use before the first block on the new page. |
| `quote` | `text` and optional `attribution`. |
| `code` | `text`, optional `language` label and `caption`. Encode hard line breaks as `\n` in the JSON string. |
| `keyvalue` | Nonempty `items` array of objects with string `label` and `value`. Use `columns: 1` to put each label and its value on the same line, or `columns: 2` for a column of labels next to the values. |
| `spacer` | `height_pt` from 1 to 144. Default is 12. |

Table rows have one cell per column. Cells may be strings, numbers, booleans, or `null`. If you set `widths_in` or `align`, give one value per column. The widths should fit the usable page width. Align comparable numbers to the right, and give long descriptions room to wrap.

Keep images beside the spec or use an absolute path. Escape backslashes in JSON Windows paths, or use forward slashes. Write a caption that provides context and a separate alt description for the essential visual details.

## Complete example

Save as `opening-brief.json`. Put a PNG of the receiving entrance named `loading-map.png` in the same folder, or update `path` and the image descriptions to match your asset.

```json
{
  "title": "Receiving desk pilot",
  "subtitle": "Opening brief",
  "author": "Operations",
  "date": "January 14, 2027",
  "subject": "Site operations",
  "keywords": ["receiving", "pilot"],
  "theme": {
    "body_size_pt": 11,
    "text": "#000000",
    "accent": "#245779",
    "page_size": "letter",
    "margins_in": [1, 1, 1, 1]
  },
  "cover": true,
  "toc": false,
  "header": { "text": "Receiving desk pilot", "align": "left" },
  "footer": { "page_number": true, "align": "right" },
  "blocks": [
    { "type": "heading", "text": "Pilot schedule", "level": 1 },
    { "type": "paragraph", "text": "The receiving desk opens at 8 a.m. on Monday.", "lead": true },
    { "type": "bullets", "items": ["Use the west entrance.", "Keep the freight lane clear."] },
    {
      "type": "table",
      "header": ["Shift", "Hours"],
      "rows": [["Early", "8 a.m. to noon"], ["Late", "Noon to 2 p.m."]],
      "widths_in": [3, 3.5],
      "align": ["left", "right"],
      "header_fill": "#F2F2F2",
      "header_color": "#000000",
      "caption": "Staffed receiving hours during the pilot."
    },
    { "type": "quote", "text": "We will review the queue after the first week.", "attribution": "Site coordinator" },
    { "type": "spacer", "height_pt": 6 },
    { "type": "page_break" },
    { "type": "heading", "text": "Arrival procedure", "level": 1 },
    {
      "type": "image",
      "path": "loading-map.png",
      "width_in": 4,
      "caption": "Drivers check in inside the west receiving entrance.",
      "alt": "The check-in desk is on the left after the west entrance, before the loading bays."
    },
    { "type": "numbered", "items": ["Check the delivery reference.", "Log the arrival time."] },
    { "type": "code", "text": "arrival=08:15\nreference=DL-104", "caption": "Sample log entry" },
    { "type": "keyvalue", "items": [{ "label": "Owner", "value": "Site coordinator" }], "columns": 2 }
  ]
}
```

```powershell
artifacts docx create --spec opening-brief.json --out opening-brief.docx --render --render-dir "$PWD/opening-brief-pages" --json
```
