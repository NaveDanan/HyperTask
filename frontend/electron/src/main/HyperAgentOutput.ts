import { hyperBotIsFileTool } from '@shared/HyperBots';
import { hyperAgentOutputLimit } from './HyperAgentLimits';

const MAX_RESULT = 20_000;
const HYPER_BOT_REPLY_ATTACHMENTS = 20;
/** JSON stays parseable while external text cannot forge standalone harness blocks. */
export const hyperAgentEscapeJson = (text: string) => text.replace(/</g, '\\u003c');

/**
 * The stored result of a call. A file tool's oversized result keeps its saved files (capped) so the reply can still
 * attach them; any other oversized object or list keeps its structure with its longest texts and lists shortened.
 * Only what cannot be shortened that way is cut to MAX_RESULT as text.
 */
export function hyperBotsStoredResult(tool: string, value: unknown): string {
  const text = hyperAgentEscapeJson(JSON.stringify(value ?? null) ?? 'null');
  if (text.length <= MAX_RESULT) return text;
  if (hyperBotIsFileTool(tool) && value && typeof value === 'object' && !Array.isArray(value)) {
    const { file, files, fileCount, projectId, projectName, changed, review } = value as Record<string, unknown>;
    const list = Array.isArray(files) ? files : [];
    // Only a result that saved files is reduced to them; an inspection keeps its content below. What an edit changed
    // stays, or at least its summary, so the reply cannot describe more than the file holds. The review receipt always
    // stays whole: the reply and the done message are built from it.
    const summary = changed && typeof changed === 'object' && typeof (changed as { summary?: unknown }).summary === 'string'
      ? { summary: (changed as { summary: string }).summary } : undefined;
    if (file !== undefined || list.length) for (const kept of [changed, summary]) {
      const compact = hyperAgentEscapeJson(JSON.stringify({
        ...(file !== undefined && { file }),
        ...(list.length && { files: list.slice(0, HYPER_BOT_REPLY_ATTACHMENTS), fileCount: typeof fileCount === 'number' ? fileCount : list.length }),
        ...(typeof projectId === 'string' && { projectId }), ...(typeof projectName === 'string' && { projectName }),
        ...(kept !== undefined && { changed: kept }),
        ...(review !== undefined && { review }),
        truncated: `The full result (${text.length} characters) was shortened; every file listed in fileCount was saved.`,
      }));
      if (compact.length <= MAX_RESULT) return compact;
    }
  }
  const fitted = hyperBotsFitResult(text);
  if (fitted !== null) return fitted;
  return hyperBotsCutText(text);
}

/** `text` cut so that the stored JSON string, escapes included, fits MAX_RESULT. */
function hyperBotsCutText(text: string): string {
  let keep = MAX_RESULT;
  for (;;) {
    if (/[\uD800-\uDBFF]/.test(text[keep - 1] ?? '')) keep -= 1;
    const stored = hyperAgentEscapeJson(JSON.stringify(`${text.slice(0, keep)}...`));
    if (stored.length <= MAX_RESULT || keep <= 0) return stored;
    // Every escaped character adds at least one: dropping the excess always makes progress.
    keep -= stored.length - MAX_RESULT;
  }
}

/** Head and tail are both useful in logs; code-point boundaries survive JSON transport. */
export function truncateHyperAgentText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars < 32) return text.slice(0, Math.max(0, maxChars)).replace(/[\uD800-\uDBFF]$/, '');
  let keep = maxChars - 32;
  for (;;) {
    let head = Math.ceil(keep / 2), tail = text.length - Math.floor(keep / 2);
    if (/[\uD800-\uDBFF]/.test(text[head - 1] ?? '')) head--;
    if (/[\uDC00-\uDFFF]/.test(text[tail] ?? '')) tail++;
    const result = `${text.slice(0, head)}…[${tail - head} characters cut]…${text.slice(tail)}`;
    if (result.length <= maxChars) return result;
    keep -= result.length - maxChars;
  }
}

/** A paged source stays contiguous. Never put a truncation marker into code the model must edit. */
export function hyperAgentStoredResult(tool: string, value: unknown, calibration = 1.2): string {
  const max = hyperAgentOutputLimit(tool, calibration);
  const text = JSON.stringify(value ?? null) ?? 'null';
  if (text.length <= max) return text;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const page = value as Record<string, unknown>;
    if (typeof page.content === 'string' && typeof page.offset === 'number') {
      let low = 0, high = page.content.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        const candidate = JSON.stringify({ ...page, content: page.content.slice(0, mid), nextOffset: page.offset + mid, truncated: true });
        if (candidate.length <= max) low = mid; else high = mid - 1;
      }
      if (/[\uD800-\uDBFF]/.test(page.content[low - 1] ?? '')) low--;
      return JSON.stringify({ ...page, content: page.content.slice(0, low), nextOffset: page.offset + low, truncated: true });
    }
  }
  const fitted = hyperBotsFitResult(text, max);
  if (fitted) return fitted;
  let cut = max;
  for (;;) {
    const result = JSON.stringify(truncateHyperAgentText(text, cut));
    if (result.length <= max) return result;
    cut = Math.max(0, cut - (result.length - max));
  }
}

/** Text shorter than this is never cut; lists are shortened once no longer text is left. */
const FIT_MIN_TEXT = 1_000;
/** Top-level fields kept whole: a Word review receipt is small by construction (HyperWordReview) and must stay exact. */
const FIT_KEEP = new Set(['review']);
const CUT_MARK = /^([\s\S]*)… \[(\d+) more characters cut\]$/;
/** What is left of a text cut earlier, and how many characters were cut from it so far. */
const cutText = (text: string) => {
  const mark = CUT_MARK.exec(text);
  return mark ? { kept: mark[1]!, cut: Number(mark[2]) } : { kept: text, cut: 0 };
};
/**
 * An oversized JSON object or list, kept structured within MAX_RESULT: the longest strings are cut first (each marked
 * with how much was cut), then the longest lists; `resultTruncated` says so. Null when it cannot fit that way.
 */
export function hyperBotsFitResult(text: string, max = MAX_RESULT): string | null {
  const root = JSON.parse(text) as unknown;
  if (!root || typeof root !== 'object') return null;
  const note = `The full result (${text.length} characters) was too large; its longest fields were shortened (marked "more characters cut" or "more items cut"). Ask for less, or a narrower part, to see the rest.`;
  const wrapped: Record<string, unknown> = Array.isArray(root) ? { items: root, resultTruncated: note } : { ...root, resultTruncated: note };
  const target = max - 256;
  type Slot = { holder: Record<string, unknown> | unknown[]; key: string | number; size: number };
  for (let round = 0; round < 400; round++) {
    const current = hyperAgentEscapeJson(JSON.stringify(wrapped));
    if (current.length <= target) return current;
    let longText: Slot | null = null, longList: Slot | null = null;
    const visit = (holder: Record<string, unknown> | unknown[], key: string | number, child: unknown) => {
      if (typeof child === 'string') {
        const size = JSON.stringify(child).length;
        // A text cut in an earlier round can be cut again while what is left of it is still long.
        if (cutText(child).kept.length > FIT_MIN_TEXT && size > (longText?.size ?? 0)) longText = { holder, key, size };
      } else if (Array.isArray(child)) {
        const size = JSON.stringify(child).length;
        if (child.length > 1 && size > (longList?.size ?? 0)) longList = { holder, key, size };
        child.forEach((item, index) => visit(child, index, item));
      } else if (child && typeof child === 'object') {
        for (const [name, item] of Object.entries(child)) visit(child as Record<string, unknown>, name, item);
      }
    };
    for (const [name, item] of Object.entries(wrapped)) if (name !== 'resultTruncated' && !FIT_KEEP.has(name)) visit(wrapped, name, item);
    const excess = current.length - target;
    const slot = (longText ?? longList) as Slot | null;
    if (!slot) return null;
    const at = slot.holder as Record<string | number, unknown>;
    const share = Math.max(0, 1 - (excess + 64) / slot.size);
    if (typeof at[slot.key] === 'string') {
      const { kept: whole, cut } = cutText(at[slot.key] as string);
      let keep = Math.min(whole.length - 1, Math.max(FIT_MIN_TEXT, Math.floor(whole.length * share)));
      if (/[\uD800-\uDBFF]/.test(whole[keep - 1] ?? '')) keep -= 1;
      at[slot.key] = `${whole.slice(0, keep)}… [${cut + whole.length - keep} more characters cut]`;
    } else {
      const list = at[slot.key] as unknown[];
      const marked = typeof list.at(-1) === 'string' && / more items cut\]$/.test(list.at(-1) as string);
      const items = marked ? list.slice(0, -1) : list;
      const cut = marked ? Number(/(\d+) more items cut/.exec(list.at(-1) as string)?.[1] ?? 0) : 0;
      const keep = Math.min(items.length - 1, Math.max(1, Math.floor(items.length * share)));
      if (keep < 1 || keep >= items.length) return null;
      at[slot.key] = [...items.slice(0, keep), `[… ${cut + items.length - keep} more items cut]`];
      // A cut page of a paged result continues right after the items it kept, never after the ones it dropped.
      const page = slot.holder as Record<string, unknown>;
      if (slot.key === 'items' && !Array.isArray(slot.holder) && typeof page.offset === 'number') page.nextOffset = page.offset + keep;
    }
  }
  return null;
}
