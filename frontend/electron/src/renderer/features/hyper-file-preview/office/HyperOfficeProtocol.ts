// Ported from t3code (apps/web/src/components/files/officePreviewProtocol.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See ../NOTICE.md.
import type { PreviewFailure } from "./HyperOfficeFailure";

/** The Office Open XML kinds the preview renders. */
export type HyperOfficeKind = "docx" | "xlsx" | "pptx";

export const OFFICE_PREVIEW_MAX_BYTES = 50 * 1024 * 1024;
export const OFFICE_PREVIEW_MAX_ROWS = 250_000;
export const OFFICE_PREVIEW_MAX_COLUMNS = 1024;

/** What a workbook's views ask of the preview that its engine does not read. */
export type WorkbookView = {
  /** The sheets, by index in workbook order, whose view hides gridlines. */
  readonly hiddenGridlines: readonly number[];
  /** The theme's heading and body fonts, which chart text names as `+mj-lt` and `+mn-lt`. */
  readonly themeFonts: { readonly major: string; readonly minor: string };
};

export type OfficeWorkerRequest = { readonly type: "open"; readonly kind: HyperOfficeKind; readonly bytes: ArrayBuffer };

export type OfficeWorkerResult =
  | ({ readonly type: "error" } & PreviewFailure)
  | {
      readonly type: HyperOfficeKind;
      readonly bytes: ArrayBuffer;
      readonly truncated: boolean;
      /** For a workbook; undefined for other files. */
      readonly view: WorkbookView | undefined;
    };
