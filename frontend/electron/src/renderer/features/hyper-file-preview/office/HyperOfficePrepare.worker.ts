// Ported from t3code (apps/web/src/components/files/officePreview.worker.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See ../NOTICE.md.
// Checks and bounds an Office file off the window before an engine opens it: the archive guard in HyperOfficeArchive.
import { prepareOffice } from "./HyperOfficeArchive";
import type { OfficeWorkerRequest, OfficeWorkerResult } from "./HyperOfficeProtocol";
import { previewFailure } from "./HyperOfficeFailure";

function reply(result: OfficeWorkerResult) {
  self.postMessage(result, { transfer: "bytes" in result ? [result.bytes] : [] });
}
async function handle(input: OfficeWorkerRequest) {
  reply({ type: input.kind, ...(await prepareOffice(input.bytes, input.kind)) });
}
self.addEventListener("message", (event: MessageEvent<OfficeWorkerRequest>) => {
  void handle(event.data).catch((cause: unknown) =>
    reply({ type: "error", ...previewFailure(cause, "parse-failed") }),
  );
});
