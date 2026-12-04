// Reading reminder targets out of a document (DocumentDataPB → editor Node lookups used by
// ReminderBloc.checkReminderAvailable and NotificationReminderBloc). The lookups the inbox's availability rule uses
// live in @shared/HyperReminderInbox, which Hyper-Bot's inbox tools share.
import type { BlockPB, DocumentDataPB } from '@shared/protobuf/hyper-document/entities_pb';
import { hyperReminderBlockDelta, hyperReminderDeltaMentions, hyperReminderFindBlock, type HyperReminderDeltaOp } from '@shared/HyperReminderInbox';

export type DeltaOp = HyperReminderDeltaOp;

/** The block (editor node) with the given id. */
export const findBlock: (doc: DocumentDataPB, blockId: string) => BlockPB | undefined = hyperReminderFindBlock;

/** The node's delta: text_map[external_id], or `data.delta` for older documents. */
export const blockDelta: (doc: DocumentDataPB, block: BlockPB) => DeltaOp[] | null = hyperReminderBlockDelta;

/** node.path.first: the index of the block's top-level ancestor among the page's children. */
export function topLevelIndex(doc: DocumentDataPB, blockId: string): number | null {
  const page = doc.blocks[doc.pageId];
  if (!page) return null;
  const topLevel = doc.meta?.childrenMap[page.childrenId]?.children ?? [];
  let current: BlockPB | undefined = doc.blocks[blockId];
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.parentId === page.id) {
      const index = topLevel.indexOf(current.id);
      return index >= 0 ? index : null;
    }
    current = doc.blocks[current.parentId];
  }
  return null;
}

/** Whether a text insert of the node mentions one of the given reminders. */
export const deltaMentionsReminder: (ops: DeltaOp[], reminderIds: Set<string>) => boolean = hyperReminderDeltaMentions;

/** Plain text of a delta; mentions are rendered through `mention`. */
export function deltaPlainText(ops: DeltaOp[], mention: (attributes: Record<string, unknown>) => string): string {
  return ops
    .map((op) => {
      if (typeof op.insert !== 'string') return '';
      const m = op.attributes?.mention as Record<string, unknown> | undefined;
      return m ? mention(m) : op.insert;
    })
    .join('');
}
