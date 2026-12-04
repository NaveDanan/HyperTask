---
name: presentations
description: Build and edit polished .pptx decks from structured JSON specs. Use for slide decks, pitch decks, readouts, training, and executive presentations.
---

# Presentations

Use `artifacts pptx` to build a deck from a JSON spec or revise an existing PowerPoint file.
For fields, validation rules, and layout-specific examples, read [the presentation spec](references/spec.md).

## Plan the slides

1. Write down the audience, the decision or takeaway, and any required source material.
2. Order the slides so the audience can follow the argument from the opening to the next step.
3. Give each slide one idea. Use an action title or a claim the slide demonstrates, such as “Route exceptions to the duty lead.”
4. Put the detail that a presenter needs in optional speaker notes. Keep the evidence the audience needs on the slide.

Use 16:9 by default. Match the supplied template if it calls for another size.
Set body copy to 16–20 pt. Use at most six short bullets across a slide, including two-column slides.
Split dense material across slides or move supporting detail to notes. Keep margins and title positions consistent.
Use clipart-free visuals and keep accent bars out of the layout. A clear hierarchy and spacing can mark sections.

## Choose a layout

| Layout | Use | Fields |
| --- | --- | --- |
| `title` | Open with the subject and scope. | `title`, optional `subtitle` and `kicker` |
| `section` | Mark a change of topic. | `title`, optional `subtitle` and `kicker` |
| `bullets` | List actions or findings that share one point. | `title`, `bullets` |
| `two_column` | Compare two plans or explain responsibilities side by side. | `title`, `left`, `right`, optional `left_title` and `right_title` |
| `table` | Show exact values or decisions people need to look up. | `title`, `table` |
| `chart` | Show a trend, ranking, or share with an editable PowerPoint chart. | `title`, `chart` |
| `image` | Show a photo, screenshot, or diagram that carries evidence. | `title`, `image` |
| `quote` | Present a short quotation with its source. | `quote`, optional `title` and `attribution` |

Any slide can carry `notes` and a six-digit hex `background` override.
Match chart number formats to the data units. Use a legend when readers need it to identify multiple series.
For images, check that the source has enough resolution at its displayed size and include useful alternate text.

## Build a new deck

Save the example as `pilot.json` in UTF-8. It runs without external assets.

```json
{
  "title": "Dispatch pilot readout",
  "subject": "Results and rollout decision",
  "theme": {
    "font": "Aptos",
    "heading_font": "Aptos Display",
    "body_size_pt": 18,
    "title_size_pt": 32,
    "accent": "#22645E",
    "accent2": "#A55532",
    "text": "#17292D",
    "background": "#FFFFFF"
  },
  "slides": [
    {
      "layout": "title",
      "title": "Dispatch pilot readout",
      "subtitle": "Four-week routing trial"
    },
    {
      "layout": "section",
      "title": "What changed in the trial",
      "background": "#E7F2EF"
    },
    {
      "layout": "chart",
      "title": "Median wait fell to six minutes",
      "chart": {
        "type": "line",
        "title": "Median wait in minutes",
        "categories": ["Week 1", "Week 2", "Week 3", "Week 4"],
        "series": [
          {"name": "Median wait", "values": [12, 9, 8, 6]}
        ],
        "number_format": "0",
        "legend": false
      },
      "notes": "Explain how the team measured wait from arrival to assignment."
    },
    {
      "layout": "quote",
      "quote": "We could see who owned each exception.",
      "attribution": "Illustrative pilot feedback"
    },
    {
      "layout": "two_column",
      "title": "Keep routine routing and assign exceptions",
      "left_title": "Routine requests",
      "left": [
        {"text": "Assign by queue age."},
        {"text": "Record the handoff in the dispatch log."}
      ],
      "right_title": "Exceptions",
      "right": [
        {"text": "Send priority changes to the duty lead."},
        {"text": "Review unresolved items at shift change."}
      ]
    },
    {
      "layout": "table",
      "title": "Assign an owner to each rollout check",
      "table": {
        "header": ["Check", "Owner"],
        "rows": [
          ["Confirm coverage", "Operations"],
          ["Review exception routing", "Duty leads"]
        ],
        "font_size_pt": 16
      }
    },
    {
      "layout": "bullets",
      "title": "Expand the trial to the evening shift",
      "bullets": [
        {"text": "Start on the next staffed Monday."},
        {"text": "Review wait and exception counts after two weeks."}
      ]
    }
  ]
}
```

```text
artifacts pptx create --spec pilot.json --out pilot.pptx --render --render-dir pilot-preview --dpi 144 --json
```

For a supplied `.pptx` template, inspect its theme before setting typography and colors.
Pass it through `--template` on create. Compare the rendered deck with the reference before delivery.

## Edit a deck

Inspect the source first, record the relevant slide numbers, and use a new output path.
Slide numbers in notes edits, insertions, and deletions start at 1.
For `add`, the JSON can be a bare array of SlideSpec objects or an object with a `slides` array.
Omit `--before` to append. If both insertion and deletion are needed, inspect the intermediate deck before applying slide numbers again.

```text
artifacts pptx inspect --input pilot.pptx --json
artifacts pptx edit --input pilot.pptx --replace "evening shift=weekend shift" --out pilot-edited.pptx --json
artifacts pptx edit --input pilot-edited.pptx --notes "2=Introduce the measurement period." --out pilot-with-notes.pptx --json
artifacts pptx add --input pilot-with-notes.pptx --spec followup-slides.json --before 3 --out pilot-expanded.pptx --json
artifacts pptx delete --input pilot-expanded.pptx --slides "2,4" --out pilot-trimmed.pptx --json
artifacts pptx theme --input pilot.pptx --json
```

## Render and inspect

Run verification against the exact file you will deliver. Render it unless creation or verification already provided images for that revision.

```text
artifacts pptx verify --input pilot.pptx --outdir pilot-qa --dpi 144 --json
artifacts pptx render --input pilot.pptx --outdir pilot-preview --dpi 144 --json
```

Open every rendered slide image at a size where labels and table contents are legible.
Compare the number and order of the renders with the deck.

- Check titles, footnotes, labels, and tables for clipping, wrapping, and overlap.
- Compare alignment and margins across slides. Check contrast against every background.
- Check chart category order, units, data values, and legend labels against the spec.
- Confirm that inserted or deleted slides are in the intended positions and requested notes are on the right slides.

Change the spec or edit the deck, then render the revised file. A successful command does not substitute for opening the slide images.
If the renderer is unavailable or fails, report which visual checks could not run.
Deliver the final `.pptx` and any previews the user requested.

## CLI contract

```text
artifacts pptx create --spec SPEC --out OUT.pptx [--template T.pptx] [--render] [--render-dir DIR] [--dpi 144] [--json]
artifacts pptx edit --input IN.pptx [--replace "old=new"] [--notes "2=text"] [--out OUT.pptx] [--json]
artifacts pptx inspect --input IN.pptx [--json]
artifacts pptx render --input IN.pptx [--outdir DIR] [--dpi 144] [--json]
artifacts pptx verify --input IN.pptx [--outdir DIR] [--dpi 144] [--json]
artifacts pptx add --input IN.pptx --spec SLIDES.json [--before N] [--out OUT.pptx] [--json]
artifacts pptx delete --input IN.pptx --slides "2,4" [--out OUT.pptx] [--json]
artifacts pptx theme --input IN.pptx [--json]
```
