# Presentation spec

Provide a UTF-8 JSON object to `artifacts pptx create --spec`. Use the field names below. The model rejects unknown fields.

## Deck and theme

| Field | Type | Meaning |
| --- | --- | --- |
| `title` | Nonempty string | Deck metadata title. Supply slide text in `slides`. |
| `subtitle`, `author`, `date`, `subject` | Optional strings | Deck-level information. |
| `keywords` | Array of strings | Optional keywords. |
| `theme` | Object | Shared visual settings. |
| `slides` | Array of slide objects | Slide order. Supply at least one slide for delivery. |

Use `font` and `heading_font` for typefaces. Verify that the render host has those fonts.
Set `title_size_pt` for slide titles and `body_size_pt` for body copy.
Both values are numeric. The accepted ranges are 16–54 and 8–32 respectively. Start at 30–32 and 16–20 for a widescreen deck.
`slide_width_in` and `slide_height_in` default to 13.333 and 7.5. Set both for a different canvas.
Use six-digit RGB hex colors for `accent`, `accent2`, `text`, `muted`, and `background`.
Use `"#22645E"` for a green accent, for example. Prefer a light background with dark text unless the reference calls for another treatment.

## Slide fields

Each slide has a required `layout`. Fill the fields for that layout.

- `title` and `section` require a title. Use `subtitle` for a secondary line and `kicker` for a short scope label if needed.
- `bullets` requires a title and nonempty `bullets`. Each bullet is an object with nonempty `text` and an optional `level`. Level 0 is the default. The accepted range is 0–4.
- `two_column` requires a title and nonempty `left` and `right` bullet arrays. Add `left_title` and `right_title` to label the columns.
- `table`, `chart`, and `image` require a title and a matching content object.
- `quote` requires a nonempty `quote`. Add `attribution` to credit the speaker or source. A `title` is optional.

Use `notes` for speaker text and `background` for a slide-specific hex color. Use JSON `\n` escapes for breaks inside text strings.

## Tables

Provide a nonempty `header` array and a `rows` array. Each row must have the same number of cells as the header.
A cell can be a string, number, boolean, or `null`.
If you specify `widths_in`, give one width per column and leave enough space for slide margins.
Optional fields include `font_size_pt` (8–20), `header_fill`, `header_color`, and `caption`.
Check rendered row heights even when the column widths fit.

## Charts

The chart is an editable PowerPoint object. Set `type` to `bar`, `column`, `line`, or `pie`.
Provide `categories` in display order and at least one series object with `name` and `values`.
Each series must have one number or `null` for every category. Use `null` for a missing measurement.
Use an Excel number format string in `number_format`, for example `"0.0%"` for proportions stored as fractions.
Set `title` if the chart needs a separate label for units or scope. Use a single series for a pie and keep category labels short.
Set `legend` to `false` when the audience can identify the series without it.

## Images

Supply a readable local file as `image.path`. Relative paths can be resolved from the spec folder. Use an absolute path if the asset lives outside it.
Forward slashes work in a Windows JSON path, such as `"D:/assets/dispatch-queue.png"`.
Use `caption` for an on-slide explanation and `alt` for a description of the essential visual information.

## Append or insert slides

Save the following as `followup-slides.json` to use it with `pptx add`.

```json
{
  "slides": [
    {
      "layout": "bullets",
      "title": "Review staffing at the end of week two",
      "bullets": [
        {"text": "Compare wait times and exception counts by shift."}
      ],
      "notes": "Confirm which duty lead will circulate the results."
    }
  ]
}
```

A bare array of slide objects is also valid. Use `--before 3` to insert immediately before the current third slide.
Use an image slide like this when you have a local screenshot.

```json
{
  "layout": "image",
  "title": "The queue lists the next unassigned request",
  "image": {
    "path": "D:/assets/dispatch-queue.png",
    "caption": "The first row shows the oldest unassigned request.",
    "alt": "Dispatch queue sorted by arrival time with the oldest unassigned request first."
  }
}
```
