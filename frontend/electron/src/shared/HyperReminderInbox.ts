// HyperReminderInbox: which reminders the notification inbox shows (ReminderBloc.checkReminderAvailable). One rule
// for the panel (renderer features/sidebar/stores/reminder-store.ts) and Hyper-Bot's inbox tools (src/main/
// HyperBotsCoreSidebar.ts), so a bot's "all" never reaches items the owner cannot see in the inbox.
import type { BlockPB, DocumentDataPB } from './protobuf/hyper-document/entities_pb';
import type { ReminderPB } from './protobuf/hyper-user/reminder_pb';

export interface HyperReminderDeltaOp {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

/** The block (editor node) with the given id. */
export function hyperReminderFindBlock(doc: DocumentDataPB, blockId: string): BlockPB | undefined {
  return doc.blocks[blockId];
}

/** The node's delta: text_map[external_id], or `data.delta` for older documents. */
export function hyperReminderBlockDelta(doc: DocumentDataPB, block: BlockPB): HyperReminderDeltaOp[] | null {
  const externalId = block.oneOfExternalId.case === 'externalId' ? block.oneOfExternalId.value : '';
  const text = externalId ? doc.meta?.textMap[externalId] : undefined;
  try {
    if (text) {
      const ops = JSON.parse(text);
      if (Array.isArray(ops)) return ops as HyperReminderDeltaOp[];
    }
    const data = block.data ? JSON.parse(block.data) : null;
    if (data && Array.isArray(data.delta)) return data.delta as HyperReminderDeltaOp[];
  } catch {
    // invalid JSON: no delta
  }
  return null;
}

/** Whether a text insert of the node mentions one of the given reminders. */
export function hyperReminderDeltaMentions(ops: HyperReminderDeltaOp[], reminderIds: Set<string>): boolean {
  return ops.some((op) => {
    if (typeof op.insert !== 'string') return false;
    const mention = op.attributes?.mention as Record<string, unknown> | undefined;
    const id = mention?.reminder_id;
    return typeof id === 'string' && reminderIds.has(id);
  });
}

/** Grid, board and calendar layouts (view-ext isDatabaseLayout). */
const DATABASE_LAYOUTS = new Set([1, 2, 3]);

export interface HyperReminderInboxDeps {
  now: number;
  /** The page a reminder points at (from all views); undefined when it no longer exists. */
  view(viewId: string): { id: string; layout: number } | undefined;
  /** The document's content (OpenDocument); null when it cannot be opened. */
  openDocument(documentId: string): Promise<DocumentDataPB | null>;
}

/**
 * The inbox shows a reminder when it is due (or read), its page exists, and, on a document page, the mention that set it
 * is still in the document. `reminderIds`: every reminder's ID (a mention names its reminder).
 */
export async function hyperReminderInInbox(reminder: ReminderPB, reminderIds: Set<string>, deps: HyperReminderInboxDeps): Promise<boolean> {
  if (!(deps.now > Number(reminder.scheduledAt) * 1000) && !reminder.isRead) return false;
  const view = deps.view(reminder.objectId);
  if (!view) return false;
  if (DATABASE_LAYOUTS.has(view.layout)) return true;
  const blockId = reminder.meta.block_id;
  if (blockId === undefined) return false;
  const doc = await deps.openDocument(view.id);
  if (!doc) return false;
  const block = hyperReminderFindBlock(doc, blockId);
  if (!block) return false;
  const delta = hyperReminderBlockDelta(doc, block);
  if (!delta) return false;
  return hyperReminderDeltaMentions(delta, reminderIds);
}
