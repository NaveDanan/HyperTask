// Ported from t3code (apps/web/src/components/files/OpenXmlOfficeViewer.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See ../NOTICE.md.
// Word, Excel and PowerPoint files: a worker checks and bounds the file, then each kind's engine opens it in a worker
// of its own (HyperOfficeWord, HyperOfficeSpreadsheet, HyperOfficePresentation) and paints its pages, slides or cells.
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { tr, useTr } from "@/i18n";
import { HyperFilePreviewFailure, HyperFilePreviewLoading, HyperFilePreviewNotice } from "../HyperFilePreviewChrome";
import type { HyperFilePreviewRendererProps } from "../HyperFilePreviewRenderers";
import { hyperFilePreviewKind } from "../HyperFilePreviewKind";
import { OFFICE_PREVIEW_MAX_BYTES, type HyperOfficeKind, type OfficeWorkerResult } from "./HyperOfficeProtocol";
import { hyperOfficeFailureKey, isPreviewError, type PreviewFailure } from "./HyperOfficeFailure";

const WordDocument = lazy(() => import("./HyperOfficeWord"));
const Spreadsheet = lazy(() => import("./HyperOfficeSpreadsheet"));
const Presentation = lazy(() => import("./HyperOfficePresentation"));

/** How long the file may take to be checked and bounded before the preview gives up. */
export const HYPER_OFFICE_PREPARE_TIMEOUT = 30_000;

/** The text a failure shows: a worker's code translated, a library's message as is, else `fallback`. */
export function hyperOfficeErrorText(cause: unknown, fallback: string) {
  if (isPreviewError(cause)) return tr(hyperOfficeFailureKey(cause.code));
  if (cause instanceof Error && cause.message) return cause.message;
  return fallback;
}

function failureText(failure: PreviewFailure) {
  return failure.code ? tr(hyperOfficeFailureKey(failure.code)) : failure.message;
}

export default function HyperOfficeViewer(props: HyperFilePreviewRendererProps) {
  const { tr: t } = useTr();
  const [attempt, setAttempt] = useState(0);
  const kind = hyperFilePreviewKind({ name: props.name });
  if (kind !== "docx" && kind !== "xlsx" && kind !== "pptx") return null;
  // Try again starts over: a new worker reads the file afresh.
  return (
    <HyperOfficeDocument
      key={attempt}
      data={props.data}
      kind={kind}
      size={props.size}
      onRetry={() => setAttempt((value) => value + 1)}
      fitLabel={t("hyperBots.preview.office.fitToWidth")}
    />
  );
}

function HyperOfficeDocument(props: {
  readonly data: Uint8Array;
  readonly kind: HyperOfficeKind;
  readonly size: number;
  readonly fitLabel: string;
  readonly onRetry: () => void;
}) {
  const { tr: t } = useTr();
  const [error, setError] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<Extract<OfficeWorkerResult, { bytes: ArrayBuffer }>>();
  const [details, setDetails] = useState("");
  const fail = useCallback(
    (cause: unknown) => setError(hyperOfficeErrorText(cause, tr("hyperBots.preview.office.renderError"))),
    [],
  );
  useEffect(() => {
    if (Math.max(props.size, props.data.byteLength) > OFFICE_PREVIEW_MAX_BYTES) {
      // The size is checked before an engine starts.
      setError(tr("hyperBots.preview.office.failure.file-too-large"));
      return;
    }
    const controller = new AbortController();
    const worker = new Worker(new URL("./HyperOfficePrepare.worker.ts", import.meta.url), {
      type: "module",
    });
    const failure = (cause: unknown) => {
      if (!controller.signal.aborted) fail(cause);
      controller.abort();
      worker.terminate();
    };
    const timer = setTimeout(
      () => failure(new Error(tr("hyperBots.preview.office.failure.office-timeout"))),
      HYPER_OFFICE_PREPARE_TIMEOUT,
    );
    worker.addEventListener("error", () => failure(new Error(tr("hyperBots.preview.office.viewerLoad"))));
    worker.addEventListener("messageerror", () =>
      failure(new Error(tr("hyperBots.preview.office.failure.office-engine-unreadable"))),
    );
    worker.addEventListener("message", (event: MessageEvent<OfficeWorkerResult>) => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      if (event.data.type === "error") failure(new Error(failureText(event.data)));
      else {
        setPrepared(event.data);
        worker.terminate();
      }
    });
    // The worker takes the copy; the panel keeps the file's bytes for Save and a retry.
    const bytes = props.data.slice().buffer;
    worker.postMessage({ type: "open", kind: props.kind, bytes }, [bytes]);
    return () => {
      controller.abort();
      worker.terminate();
      clearTimeout(timer);
    };
  }, [props.data, props.kind, props.size, fail]);
  if (error)
    return (
      <HyperFilePreviewFailure message={error} onRetry={props.onRetry}>
        <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">{t("hyperBots.preview.office.errorHelp")}</p>
      </HyperFilePreviewFailure>
    );
  if (!prepared) return <HyperFilePreviewLoading />;
  const Viewer = props.kind === "docx" ? WordDocument : Presentation;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-office-kind={props.kind}>
      {details ? (
        <div className="hfp-subheader" data-surface-subheader>
          <span className="text-xs text-muted-foreground" aria-live="polite">
            {details}
            {props.kind !== "xlsx" ? ` · ${props.fitLabel}` : ""}
          </span>
        </div>
      ) : null}
      {prepared.truncated ? (
        <HyperFilePreviewNotice>{t("hyperBots.preview.office.truncated")}</HyperFilePreviewNotice>
      ) : null}
      <Suspense fallback={<HyperFilePreviewLoading />}>
        {prepared.view ? (
          <Spreadsheet bytes={prepared.bytes} view={prepared.view} onDetails={setDetails} onError={fail} />
        ) : (
          <Viewer bytes={prepared.bytes} onDetails={setDetails} onError={fail} />
        )}
      </Suspense>
    </div>
  );
}
