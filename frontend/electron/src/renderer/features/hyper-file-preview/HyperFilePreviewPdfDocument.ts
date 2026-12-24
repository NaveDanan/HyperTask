// Ported from t3code (apps/web/src/components/files/pdfDocument.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { getDocument, GlobalWorkerOptions, PDFWorker } from 'pdfjs-dist';
// A bundled same-origin file: the renderer's policy allows scripts from 'self' only.
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import fallbackUrl from 'pdfjs-dist/wasm/openjpeg_nowasm_fallback.js?url';

GlobalWorkerOptions.workerSrc = workerUrl;

const standardFonts = import.meta.glob<string>('../../../../node_modules/pdfjs-dist/standard_fonts/*', {
  query: '?url',
  import: 'default',
  eager: true,
});
const cMaps = import.meta.glob<string>('../../../../node_modules/pdfjs-dist/cmaps/*.bcmap', {
  query: '?url',
  import: 'default',
  eager: true,
});
const wasm = import.meta.glob<string>('../../../../node_modules/pdfjs-dist/wasm/*.{wasm,js}', {
  query: '?url',
  import: 'default',
  eager: true,
});

/** Serves pdf.js's fonts, CMaps and decoders from the app bundle; the worker never fetches by itself. */
export class HyperFilePreviewPdfData {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const assets = kind === 'cMapUrl' ? cMaps : kind === 'wasmUrl' ? wasm : standardFonts;
    const directory = kind === 'cMapUrl' ? 'cmaps' : kind === 'wasmUrl' ? 'wasm' : 'standard_fonts';
    const url = assets[`../../../../node_modules/pdfjs-dist/${directory}/${filename}`];
    if (!url) throw new Error(`Unsupported PDF ${directory} asset.`);
    const response = await fetch(url);
    if (!response.ok || response.headers.get('content-type')?.startsWith('text/html'))
      throw new Error(`PDF ${directory} asset unavailable.`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

// Without a shared worker, pdf.js starts a worker and compiles its 1.3 MB script again for every document.
let worker: PDFWorker | undefined;

/** Opens a PDF from bytes. pdf.js transfers (detaches) the buffer it gets, so it receives a copy. */
export function hyperOpenPdf(data: Uint8Array) {
  worker ??= new PDFWorker();
  return getDocument({
    worker,
    data: data.slice(),
    useSystemFonts: true,
    useWorkerFetch: false,
    BinaryDataFactory: HyperFilePreviewPdfData,
    // pdf.js imports its JavaScript decoders directly, bypassing BinaryDataFactory.
    wasmUrl: new URL('.', new URL(fallbackUrl, window.location.href)).href,
    canvasMaxAreaInBytes: 32 * 1024 * 1024,
    useWasm: true,
  });
}
