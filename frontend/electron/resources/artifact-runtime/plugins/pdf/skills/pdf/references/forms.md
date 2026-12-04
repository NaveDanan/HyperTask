# Fill PDF forms

## Discover the field names

```powershell
artifacts pdf inspect --input visit-request.pdf --json
```

Use the field names and types reported by inspect. Preserve capitalization, spaces, and qualified names such as `Applicant.Name`. The visible label beside a field can differ from its internal name. If the choice export value is unclear, inspect the AcroForm field and its widget appearance states with `pypdf`. Check the widget's on-state for a checkbox with a custom export value. If a checkbox uses an on-state other than `/Yes`, use that exact export value as a string to select it. A scan without fields cannot be filled with this command.

## Write the data file

Use a flat JSON object keyed by the exact field names. Include the fields the user wants filled. Use strings for displayed text, including IDs, dates, and other values that need leading zeroes. Use JSON `true` to select a checkbox and `false` to clear it. For a radio group, use the group's field name and the exact choice export value exposed by the form.

For a form with the fields and radio choice shown here, save this as `visit-answers.json`.

```json
{
  "Applicant.Name": "Sam Rivera",
  "Visit.Date": "2027-01-14",
  "NeedsParking": true,
  "NeedsEscort": false,
  "PreferredEntrance": "South"
}
```

The example assumes that `PreferredEntrance` is a radio group and `South` is one of its export values. Use values from the actual form.

## Fill and check

```powershell
artifacts pdf fill --input visit-request.pdf --data visit-answers.json --out completed.pdf --json
artifacts pdf inspect --input completed.pdf --json
artifacts pdf render --input completed.pdf --outdir completed-pages --dpi 144 --json
```

Read `fields_filled` and `fields_missing` in the fill response to find keys that did not match. For editable delivery, compare saved field values to the data file. Confirm false checkboxes are off, true checkboxes are on, and the radio group has the intended choice. Open the image of each page and read all filled text. Check clipped text, missing marks, and fields repeated on multiple pages. A stored value can be correct while its rendered appearance is missing.

When the request calls for a frozen form, run the same fill from the original source into a separate output with `--flatten`.

```powershell
artifacts pdf fill --input visit-request.pdf --data visit-answers.json --out completed-flat.pdf --flatten --json
artifacts pdf inspect --input completed-flat.pdf --json
artifacts pdf render --input completed-flat.pdf --outdir completed-flat-pages --dpi 144 --json
artifacts pdf verify --input completed-flat.pdf --outdir completed-flat-verify --dpi 144 --json
```

Flattening makes fields uneditable. Confirm the flattened file has no editable fields, then read the values back from the rendered pages, using text extraction as a cross-check when available. Use the same verify step on `completed.pdf` if it is the delivery file.

Keep the source PDF and its security settings intact. If the form is signed or restricted, check that completing it is permitted and that the requested output preserves any existing signatures before using fill or flatten.
