import { z } from 'zod';
import { HyperBotFileBotId, HyperBotFileDigest } from './HyperBotFiles';

export const HYPER_BOT_NOTE_LENGTH = 16_000;
const note = z.string().max(HYPER_BOT_NOTE_LENGTH);
export const HyperBotNotesContent = z.strictObject({ memory: note, soul: note });
export type HyperBotNotesContent = z.infer<typeof HyperBotNotesContent>;
export type HyperBotNotesView = HyperBotNotesContent & { revision: string; canUndo: boolean };
const Target = z.strictObject({ botId: HyperBotFileBotId, revision: HyperBotFileDigest });
export const HyperBotNotesEdit = Target.extend({ content: HyperBotNotesContent });
export const HyperBotNotesUndo = Target;
export const HyperBotMemoryActivity = z.strictObject({
  id: z.uuid(), botId: HyperBotFileBotId, at: z.iso.datetime(), summary: z.string().min(1).max(240),
});
export type HyperBotMemoryActivity = z.infer<typeof HyperBotMemoryActivity>;
