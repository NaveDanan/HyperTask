/**
 * What the owner asked for in the current file task: the messages the owner typed in this chat since the last run that
 * saved a file, oldest first, the current message last. Never bot text, hand-off text, file text or clicks on an
 * interactive reply. A shared room uses only the current message. One rule, so no message is guessed to belong to a
 * question or a file.
 */
import type { HyperBotsApproval, HyperBotsMessage } from '../shared/HyperBots';

export type HyperOwnerRequest = {
  /** Earlier owner messages of this task, oldest first. */
  earlier: string[];
  /** The owner message the run answers. */
  current: string;
  /** Every message above in one text, oldest first; exactly `current` when there is no earlier message. */
  text: string;
};

/** At most this many earlier messages, and this many characters in all, are kept; the oldest go first. */
const EARLIER_MESSAGES = 20;
const MAX_CHARACTERS = 16_000;
const FILE_WRITERS = new Set(['bot_create_file', 'bot_artifact_create', 'bot_artifact_edit']);

/** Whether a finished tool call saved a file (a Word file, a deck or any other), read from its stored result, which keeps `file` and `files`. */
export function hyperOwnerRequestSavedFile(approval: Pick<HyperBotsApproval, 'tool' | 'status' | 'result'>): boolean {
  if (approval.status !== 'done' || !FILE_WRITERS.has(approval.tool) || !approval.result) return false;
  try {
    const value = JSON.parse(approval.result) as { file?: unknown; files?: unknown };
    const files = [value?.file, ...(Array.isArray(value?.files) ? value.files : [])];
    return files.some(file => typeof (file as { name?: unknown } | null)?.name === 'string');
  } catch { return false; }
}

/**
 * `current` is the owner message the run answers: for a hand-off, the owner message the chain started from, never the
 * hand-off itself. `before` holds the room's messages stored before it, oldest first. `savedFile` names the owner
 * messages whose runs saved a file; collection stops at the newest of them. `skip` leaves out other owner messages
 * that are not requests (commands to another service).
 */
export function hyperOwnerRequest(input: {
  current: Pick<HyperBotsMessage, 'text'>;
  before: readonly HyperBotsMessage[];
  savedFile: ReadonlySet<string>;
  shared: boolean;
  skip?: (message: HyperBotsMessage) => boolean;
}): HyperOwnerRequest {
  const current = input.current.text;
  const earlier: string[] = [];
  if (!input.shared) {
    let characters = current.length;
    for (let at = input.before.length - 1; at >= 0 && earlier.length < EARLIER_MESSAGES; at--) {
      const message = input.before[at];
      if (input.savedFile.has(message.id)) break;
      if (message.author.kind !== 'user' || message.interaction || input.skip?.(message) || !message.text.trim()) continue;
      // A message too long to fit (a pasted letter) is left out; shorter ones before it still count.
      if (characters + message.text.length + 2 > MAX_CHARACTERS) continue;
      characters += message.text.length + 2;
      earlier.unshift(message.text);
    }
  }
  return { earlier, current, text: [...earlier, current].join('\n\n') };
}
