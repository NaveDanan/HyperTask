# Word design and visual review

## Page layout

- Start with US Letter, 1-inch margins, and 11–12 pt body text. Use the paper size and margins specified by the user or inherited from their template.
- Set headings in black and use real Word heading styles. Make the level visible through size, weight, and spacing. Keep a heading with its first paragraph or list item.
- Use one accent color. Give the title room through whitespace and leave the space beneath it clear. Use paragraphs and headings for emphasis without callout boxes, accent bars, or horizontal rules.
- Plan breaks around content boundaries. Use paragraph and heading spacing for the regular rhythm and reserve spacer blocks for exceptional gaps. Check the resulting pagination at the actual page size.

## Tables and figures

- Use light gray `#D9D9D9` grid lines. Reserve extra width for long labels, descriptions, or values with units. Right-align numbers if readers need to compare magnitudes.
- Read the widest value in each column before setting `widths_in`. On Letter with 1-inch left and right margins, fit the widths into 6.5 inches. Test table breaks with actual data. Keep header labels and units legible.
- Keep the caption beside its image. Use the caption to explain relevance and the alt text to describe the information a reader would miss without the image. Review both against the actual asset.
- Open image-heavy pages at a readable zoom. Check crop, aspect ratio, source resolution, and the smallest labels.

## Inspect each rendered page

1. Open the PNGs from the final render response in order. Compare the output page count with the intended sections and breaks.
2. Scan page tops and bottoms for stray blank pages, isolated headings, orphaned lines, clipped footers, or overflow.
3. Zoom into tables and figures. Check wrapped headers, values that may have been clipped, caption placement, and contrast.
4. Read the running header and footer across section boundaries. If the DOCX has a contents field, compare the displayed entries and page numbers with the actual pages.
5. Check that quotation marks, symbols, and non-Latin characters render in the expected font. Review each page again after rebuilding.

For a template, compare the source and output page size, margins, typography, headers, and footers. For an edit, confirm the replacement reads correctly in context and that any retained review markup appears where expected.
