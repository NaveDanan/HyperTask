# Third-party notice

The Hyper-Bot file preview panel (this folder) ports code, behaviour and styling from t3code, which is licensed under the MIT License below. Files that carry this notice keep the copyright line of the upstream project. HyperTask is not affiliated with or endorsed by its authors.

Upstream: https://github.com/pingdotgg/t3code (apps/web/src/components/files/AttachmentFilePreview.tsx, BrowserDocumentFrame.tsx, FileBreadcrumbs.tsx, FileBrowserPanel.tsx, FileExplorerPane.tsx, PdfViewer.tsx, pdfDocument.ts, pdfLayout.ts, pdfViewer.css, PreviewImageContent.tsx, fileSurfaceChrome.tsx; apps/web/src/components/chat/ExpandedImageDialog.tsx, ZoomableImage.tsx; apps/web/src/components/media/MediaActions.tsx, mediaContent.ts; apps/web/src/components/preview/PreviewPanelShell.tsx, RightPanelResizeHandle.tsx; apps/web/src/components/RightPanelTabs.tsx, RightPanelSheet.tsx; apps/web/src/hooks/useResizeDrag.ts, useResizableWidth.ts, usePreviewPanelInlineSize.ts; packages/shared/src/filePreview.ts, delimitedPreview.ts, markdownFrontmatter.ts). The heading ids and '#' link handling of the Markdown preview (features/hyper-openbot/transcript/HyperMarkdownFragments.ts) port apps/web/src/components/chat/markdownFragments.ts. The source view's selection and copy across virtualised rows (HyperFilePreviewSelection.ts, HyperFilePreviewSource.tsx) port apps/web/src/components/files/sourceSelection.ts and ReadOnlySourcePreview.tsx. The table's wrapped cells and its row and column count follow apps/web/src/components/files/VirtualTablePreview.tsx and LargeTextViewer.tsx.

The Word, Excel and PowerPoint preview (the `office` folder) ports t3code's Office Open XML viewer: apps/web/src/components/files/OpenXmlOfficeViewer.tsx, officePreview.worker.ts, officePreviewProtocol.ts, officeArchive.ts, previewFailure.ts, previewFailureMessages.ts and the office/ folder; apps/web/src/lib/observeResize.ts; packages/shared/src/imageDimensions.ts, url.ts; packages/client-runtime/src/zip/zipDirectory.ts, zipError.ts.

---

MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

## PDF.js

The PDF renderer bundles PDF.js (pdfjs-dist), its worker, standard fonts and CMaps. PDF.js is Copyright Mozilla and contributors and is licensed under the Apache License, Version 2.0 (https://www.apache.org/licenses/LICENSE-2.0). The text layer rules in HyperFilePreviewPdf.css follow PDF.js's text layer.

---

## opencode

Several files in the `office` folder were adapted by t3code from opencode and keep its header ("Adapted from opencode (MIT). Copyright (c) 2025 opencode."). The opencode license is also in `office/LICENSE.opencode`:

MIT License

Copyright (c) 2025 opencode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

## BetterOffice engines and fonts

The Word, Excel and PowerPoint previews bundle @betteroffice/docx, @betteroffice/xlsx and @betteroffice/pptx 0.5.1 (Copyright 2026 Elia Hilse, The OpenOOXML Project) and @betteroffice/fonts 0.4.0 (Copyright 2026 The OpenOOXML contributors), including their WebAssembly engines. They are licensed under the Apache License, Version 2.0, whose full text ships as `THIRD-PARTY-FILE-PREVIEW-APACHE-2.0.txt`.

The bundled font files (Caladea, Carlito, Comic Relief, DM Sans, DM Serif Display, Gelasio, Heebo, Inter, Liberation, Montserrat, Noto Sans Arabic, Noto Naskh Arabic, Noto Sans Hebrew, Open Sans, Oswald, Poppins, Roboto, Source Sans 3) are licensed under the SIL Open Font License, Version 1.1. Each family's license ships in `THIRD-PARTY-FILE-PREVIEW-FONTS`. The optional Chinese, Japanese and Korean add-on (@betteroffice/fonts-cjk) is not included.

---

## saxes, xmlchars and JSZip

The Office preview checks documents with saxes 6.0.0 (ISC License; Copyright Louis-Dominique Dubeau and contributors, derived from sax-js, Copyright Isaac Z. Schlueter and contributors), which uses xmlchars (MIT License; Copyright Louis-Dominique Dubeau and contributors to xmlchars), and JSZip (MIT License; Copyright Stuart Knightley, David Duponchel, Franz Buchinger, António Afonso).

ISC License: Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
