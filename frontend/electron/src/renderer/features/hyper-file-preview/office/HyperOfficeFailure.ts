// Ported from t3code (apps/web/src/components/files/previewFailure.ts, previewFailureMessages.ts and
// packages/client-runtime/src/zip/zipError.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See ../NOTICE.md.
import * as Schema from "effect/Schema";

/**
 * Why an Office preview failed. Workers have no translations, so a failure crosses `postMessage` as one of these codes
 * and the window shows `hyperBots.preview.office.failure.<code>`.
 */
export const HYPER_OFFICE_FAILURE_CODES = [
  "file-too-large",
  "archive-too-many-entries",
  "archive-path-too-long",
  "zip-unreadable",
  "zip64-unsupported",
  "zip64-damaged",
  "zip-directory-damaged",
  "parse-failed",
  "sheet-unavailable",
  "office-xml-declarations",
  "word-xml-nesting",
  "word-section-markup",
  "word-limited-section-markup",
  "word-no-body",
  "word-limited-aliased-part",
  "word-limited-relationship",
  "word-limited-xml-nesting",
  "word-limited-archive-paths",
  "word-limited-auxiliary-markup",
  "word-limited-expanded-markup",
  "word-fonts-unprepared",
  "word-no-pages",
  "workbook-cell-coordinates",
  "workbook-dimensions",
  "workbook-xml-nesting",
  "workbook-structure",
  "workbook-row-coordinates",
  "workbook-too-many-rows",
  "workbook-inconsistent-rows",
  "workbook-too-many-cells",
  "workbook-cell-metadata",
  "workbook-no-data",
  "workbook-duplicate-styles",
  "workbook-number-formats",
  "workbook-sheet-count",
  "workbook-missing-sheet",
  "office-too-large-expanded",
  "office-invalid",
  "office-too-many-entries",
  "office-not-open-xml",
  "office-timeout",
  "office-engine-stopped",
  "office-engine-unreadable",
  "presentation-no-worker-fonts",
] as const;

export type PreviewFailureCode = (typeof HYPER_OFFICE_FAILURE_CODES)[number];

/** A preview failure that crosses a worker boundary: a code the window translates, or text from a library. */
export type PreviewFailure = { readonly message: string; readonly code?: PreviewFailureCode };

/** Thrown where translations are not loaded (workers); the window shows `hyperOfficeFailureKey`'s text. */
export class PreviewError extends Schema.TaggedError<PreviewError>()("PreviewError", {
  code: Schema.Literals(HYPER_OFFICE_FAILURE_CODES),
}) {}

export const isPreviewError = Schema.is(PreviewError);

export function previewFailure(cause: unknown, fallback: PreviewFailureCode): PreviewFailure {
  if (isPreviewError(cause)) return { code: cause.code, message: cause.code };
  if (cause instanceof Error) return { message: cause.message };
  return { code: fallback, message: fallback };
}

/** The i18n key for a failure code. */
export function hyperOfficeFailureKey(code: PreviewFailureCode) {
  return `hyperBots.preview.office.failure.${code}`;
}
