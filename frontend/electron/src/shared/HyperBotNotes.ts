
import { z } from 'zod';
import { HyperBotFileBotId, HyperBotFileDigest } from './HyperBotFiles';

// A bot's brain lives in its Files library (<bot>/files). MEMORY.md and SOUL.md are indexes: each line points to one
// area file in memory/ (what the bot remembers) or soul/ (how the bot speaks). The indexes hold no memories themselves.

/** The longest any one brain file (an index or an area) may be, in characters. */
export const HYPER_BOT_NOTE_LENGTH = 16_000;
/** How many area files each of memory/ and soul/ may hold. */
export const HYPER_BOT_BRAIN_AREA_LIMIT = 24;
export const HYPER_BOT_BRAIN_KINDS = ['memory', 'soul'] as const;
export type HyperBotBrainKind = typeof HYPER_BOT_BRAIN_KINDS[number];
export const HYPER_BOT_BRAIN_INDEX = { memory: 'MEMORY.md', soul: 'SOUL.md' } as const satisfies Record<HyperBotBrainKind, string>;
const area = '[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?';
export const HyperBotBrainArea = z.string().regex(new RegExp('^' + area + '$'), 'Use 1-40 lowercase letters, digits or dashes.');
export const HyperBotBrainPath = z.string().regex(new RegExp('^(?:MEMORY\\.md|SOUL\\.md|(?:memory|soul)/' + area + '\\.md)$'),
  'Use MEMORY.md, SOUL.md, memory/<area>.md or soul/<area>.md.');
export type HyperBotBrainPath = z.infer<typeof HyperBotBrainPath>;

/** What a brain path names: the index of a kind (no area) or one of its area files. */
export function hyperBotBrainPathInfo(path: string): { kind: HyperBotBrainKind; area?: string } | undefined {
  if (!HyperBotBrainPath.safeParse(path).success) return;
  if (path === HYPER_BOT_BRAIN_INDEX.memory) return { kind: 'memory' };
  if (path === HYPER_BOT_BRAIN_INDEX.soul) return { kind: 'soul' };
  const [kind, file] = path.split('/') as [HyperBotBrainKind, string];
  return { kind, area: file.slice(0, -3) };
}

export const HyperBotBrainFile = z.strictObject({
  path: HyperBotBrainPath,
  content: z.string().max(HYPER_BOT_NOTE_LENGTH),
  modifiedAt: z.string().optional(),
});
export type HyperBotBrainFile = z.infer<typeof HyperBotBrainFile>;
/** Every brain file, indexes first: MEMORY.md, memory/*, SOUL.md, soul/*. */
export type HyperBotNotesView = { files: HyperBotBrainFile[]; revision: string; canUndo: boolean };
const Target = z.strictObject({ botId: HyperBotFileBotId, revision: HyperBotFileDigest });
/** Saves one brain file. A new area file is added to its index. */
export const HyperBotNotesEdit = Target.extend({ path: HyperBotBrainPath, content: z.string().max(HYPER_BOT_NOTE_LENGTH) });
export type HyperBotNotesEdit = z.infer<typeof HyperBotNotesEdit>;
/** Deletes one brain file. An area also leaves its index; a deleted index is rebuilt from the areas. */
export const HyperBotNotesRemove = Target.extend({ path: HyperBotBrainPath });
export type HyperBotNotesRemove = z.infer<typeof HyperBotNotesRemove>;
export const HyperBotNotesUndo = Target;
export const HyperBotMemoryActivity = z.strictObject({
  id: z.uuid(), botId: HyperBotFileBotId, at: z.iso.datetime(), summary: z.string().min(1).max(240),
});
export type HyperBotMemoryActivity = z.infer<typeof HyperBotMemoryActivity>;
