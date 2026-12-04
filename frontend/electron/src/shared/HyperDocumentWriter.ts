// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { z } from 'zod';
import {
  HyperDocumentPayloadSchema,
  buildHyperDocumentWritePlan,
  hyperDocumentPayloadsEqual,
  readHyperDocument,
  type HyperDocumentPayload,
} from './HyperDocumentModel';
import {
  ApplyActionPayloadPBSchema,
  BlockActionPBSchema,
  BlockActionTypePB,
  DocumentDataPBSchema,
  OpenDocumentPayloadPBSchema,
  TextDeltaPayloadPBSchema,
  type BlockActionPB,
} from './protobuf/hyper-document/entities_pb';
import { ErrorCode } from './protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from './protobuf/hyper-error/errors_pb';
import { ViewIdPBSchema, ViewPBSchema } from './protobuf/hyper-folder/view_pb';

/**
 * A core event handled in the main process, not by the Rust core: the renderer's document pages save
 * through it so every HyperDocument write in the app (pages and Hyper-Bot) runs through one serialized,
 * version-checked writer.
 */
export const HYPER_DOCUMENT_WRITE_EVENT = 'HyperDocumentWrite';

const STATUS_OK = 0;
const STATUS_ERR = 1;

export interface HyperDocumentCoreReply {
  status: number;
  payload: Uint8Array;
}
export type HyperDocumentCoreRequest = (event: string, payload: Uint8Array) => Promise<HyperDocumentCoreReply>;

export const HyperDocumentWriteInputSchema = z.strictObject({
  documentId: z.string().min(1).max(128),
  payload: HyperDocumentPayloadSchema,
  /**
   * The fingerprint of the stored version the new content is based on. When storage holds another version
   * the write is refused as a conflict instead of saving over it. Omit for an unconditional write.
   */
  base: z.string().max(64).nullable().optional(),
  /**
   * Refuse with HyperDocumentLockedError when the page (its view) is locked, checked under the document lock right
   * before the change is applied. Hyper-Bot writes set it; the page editor is read-only on a locked page anyway.
   */
  refuseLocked: z.boolean().optional(),
});
export type HyperDocumentWriteInput = z.input<typeof HyperDocumentWriteInputSchema>;

export type HyperDocumentWriteResult =
  /** Storage now holds `fingerprint`; it differs from the written payload's only if another editor changed it meanwhile. */
  | { status: 'saved'; fingerprint: string; changed: boolean }
  /** Storage holds another version than `base`; nothing was written. */
  | { status: 'conflict'; fingerprint: string; payload: HyperDocumentPayload };

export class HyperDocumentWriteError extends Error {}
/** The page was locked when the change was about to be applied; nothing was written. */
export class HyperDocumentLockedError extends HyperDocumentWriteError {}
/** The core refused a compare-and-apply because the document changed after it was read. */
class HyperDocumentRevisionConflict extends HyperDocumentWriteError {}

async function call(request: HyperDocumentCoreRequest, event: string, payload: Uint8Array): Promise<Uint8Array> {
  const reply = await request(event, payload);
  if (reply.status === STATUS_OK) return reply.payload;
  let message = `${event} failed.`;
  let code: ErrorCode | undefined;
  if (reply.status === STATUS_ERR) {
    try {
      const error = fromBinary(HyperErrorSchema, reply.payload);
      message = error.msg || message;
      code = error.code;
    } catch {
      // keep the generic message
    }
  } else if (reply.payload.length) {
    message = new TextDecoder().decode(reply.payload);
  }
  throw code === ErrorCode.Conflict ? new HyperDocumentRevisionConflict(message) : new HyperDocumentWriteError(message);
}

/**
 * The plan's texts as InsertText actions in the same ApplyAction, right before the mirror paragraph that uses them,
 * so a compare-and-apply covers them too (a separate CreateText would itself change the revision).
 */
function withTextActions(plan: ReturnType<typeof buildHyperDocumentWritePlan>): BlockActionPB[] {
  if (!plan.textsToCreate.length) return plan.actions;
  const texts = plan.textsToCreate.map((text) => create(BlockActionPBSchema, {
    action: BlockActionTypePB.InsertText,
    payload: { oneOfTextId: { case: 'textId', value: text.textId }, oneOfDelta: { case: 'delta', value: text.delta } },
  }));
  const mirror = plan.actions.findIndex((action) => action.action === BlockActionTypePB.Insert
    && action.payload?.oneOfBlock.case === 'block' && action.payload.oneOfBlock.value.id === plan.mirrorBlockId);
  const at = mirror >= 0 ? mirror : 0;
  return [...plan.actions.slice(0, at), ...texts, ...plan.actions.slice(at)];
}

const locks = new Map<string, Promise<unknown>>();

/** Runs document writes one at a time per document, across every writer in this process. */
function withDocumentLock<T>(documentId: string, run: () => Promise<T>): Promise<T> {
  const previous = locks.get(documentId) ?? Promise.resolve();
  const work = previous.then(run);
  const tail = work.then(
    () => undefined,
    () => undefined,
  );
  locks.set(documentId, tail);
  void tail.then(() => {
    if (locks.get(documentId) === tail) locks.delete(documentId);
  });
  return work;
}

const RETRY_DELAYS_MS = [40, 160];

/**
 * Saves a page: under a per-document lock, reads the stored version, refuses with a conflict when it is not
 * `base`, writes the convergent plan, and on a failed apply re-reads and retries with a fresh plan (backing
 * off) so a write interrupted by another editor never leaves a half-written page. A page whose content already
 * matches is not rewritten, so renaming or reading a standard document never converts it.
 *
 * The per-document lock only orders writers in this process; the open editor's own edits (ApplyTextDeltaEvent) go to
 * the core directly. So the plan is applied as a compare-and-apply: ApplyAction carries the revision the plan was
 * computed from and the core applies it only to exactly that content, checked under the document's write lock. An
 * edit that landed after the read makes the core refuse, and the retry reads it (a `base` write then reports the
 * conflict). A core without revisions (DocumentDataPB.revision empty) gets the earlier CreateText + ApplyAction.
 */
export function hyperDocumentWrite(
  request: HyperDocumentCoreRequest,
  input: HyperDocumentWriteInput,
): Promise<HyperDocumentWriteResult> {
  const { documentId, base, refuseLocked } = HyperDocumentWriteInputSchema.parse(input);
  const payload = HyperDocumentPayloadSchema.parse(input.payload);
  const encode = <T extends DescMessage>(schema: T, value: MessageInitShape<T>) =>
    toBinary(schema, create(schema, value));
  const assertUnlocked = async () => {
    const view = fromBinary(ViewPBSchema, await call(request, 'GetView', encode(ViewIdPBSchema, { value: documentId })));
    if (view.oneOfIsLocked.case === 'isLocked' && view.oneOfIsLocked.value) {
      throw new HyperDocumentLockedError('The page is locked. Nothing was written.');
    }
  };

  return withDocumentLock(documentId, async () => {
    for (let attempt = 0; ; attempt++) {
      // ApplyAction needs an open document; OpenDocument is idempotent and returns the current data.
      const doc = fromBinary(
        DocumentDataPBSchema,
        await call(request, 'OpenDocument', encode(OpenDocumentPayloadPBSchema, { documentId })),
      );
      const stored = readHyperDocument(doc);
      if (stored.unsupported) {
        throw new HyperDocumentWriteError('This page was saved by a newer version of HyperTask. Update HyperTask to edit it.');
      }
      const same = hyperDocumentPayloadsEqual(stored.payload, payload) && !stored.clipped;
      if (base != null && stored.fingerprint !== base && !same) {
        return { status: 'conflict', fingerprint: stored.fingerprint, payload: stored.payload };
      }
      if (same && (stored.legacy || stored.importedMirrorEdit || stored.importedBlockIds.length > 0)) {
        return { status: 'saved', fingerprint: stored.fingerprint, changed: false };
      }
      const plan = buildHyperDocumentWritePlan(doc, payload);
      if (!plan.hasChanges) return { status: 'saved', fingerprint: stored.fingerprint, changed: false };
      // Checked as late as possible: the core has no lock check of its own for document content.
      if (refuseLocked) await assertUnlocked();
      try {
        if (doc.revision) {
          await call(request, 'ApplyAction', encode(ApplyActionPayloadPBSchema, {
            documentId,
            actions: withTextActions(plan),
            oneOfExpectedRevision: { case: 'expectedRevision', value: doc.revision },
          }));
        } else {
          for (const text of plan.textsToCreate) {
            await call(request, 'CreateText', encode(TextDeltaPayloadPBSchema, {
              documentId,
              textId: text.textId,
              oneOfDelta: { case: 'delta', value: text.delta },
            }));
          }
          await call(request, 'ApplyAction', encode(ApplyActionPayloadPBSchema, { documentId, actions: plan.actions }));
        }
      } catch (error) {
        // Another editor changed the page between the read and the apply. Read again and rebuild the plan.
        const delay = RETRY_DELAYS_MS[attempt];
        if (delay === undefined) {
          if (error instanceof HyperDocumentRevisionConflict) {
            throw new HyperDocumentWriteError('The page kept changing while it was being saved. Nothing was written; try again.');
          }
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }
      const confirmed = readHyperDocument(
        fromBinary(
          DocumentDataPBSchema,
          await call(request, 'GetDocumentData', encode(OpenDocumentPayloadPBSchema, { documentId })),
        ),
      );
      return { status: 'saved', fingerprint: confirmed.fingerprint, changed: true };
    }
  });
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function errorReply(code: ErrorCode, msg: string): HyperDocumentCoreReply {
  return { status: STATUS_ERR, payload: toBinary(HyperErrorSchema, create(HyperErrorSchema, { code, msg })) };
}

/** Wraps a core request function so HYPER_DOCUMENT_WRITE_EVENT runs hyperDocumentWrite in this process. */
export function hyperCoreWithDocumentWrites<R extends HyperDocumentCoreRequest>(request: R): R {
  return (async (event: string, payload: Uint8Array) => {
    if (event !== HYPER_DOCUMENT_WRITE_EVENT) return request(event, payload);
    let input: HyperDocumentWriteInput;
    try {
      input = HyperDocumentWriteInputSchema.parse(JSON.parse(decoder.decode(payload)));
    } catch {
      return errorReply(ErrorCode.InvalidParams, 'The document save request was not valid.');
    }
    try {
      const result = await hyperDocumentWrite(request, input);
      return { status: STATUS_OK, payload: encoder.encode(JSON.stringify(result)) };
    } catch (error) {
      return errorReply(ErrorCode.Internal, error instanceof Error ? error.message : 'Could not save the page.');
    }
  }) as R;
}

/** Encodes a write request for HYPER_DOCUMENT_WRITE_EVENT. */
export function hyperDocumentWriteRequest(input: HyperDocumentWriteInput): Uint8Array {
  return encoder.encode(JSON.stringify(input));
}

/** Decodes the reply payload of HYPER_DOCUMENT_WRITE_EVENT. */
export function hyperDocumentWriteReply(payload: Uint8Array): HyperDocumentWriteResult {
  return JSON.parse(decoder.decode(payload)) as HyperDocumentWriteResult;
}
