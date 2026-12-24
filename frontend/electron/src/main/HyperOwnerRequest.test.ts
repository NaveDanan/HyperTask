import { describe, expect, it } from 'vitest';
import type { HyperBotsMessage } from '../shared/HyperBots';
import { hyperOwnerRequest, hyperOwnerRequestSavedFile } from './HyperOwnerRequest';

// Made-up chat: no real documents or people.
let seq = 0;
const owner = (text: string, extra: Partial<HyperBotsMessage> = {}): HyperBotsMessage => ({
  id: 'm' + ++seq, roomId: 'dm-scout', clientMessageId: 'c' + seq, author: { kind: 'user' }, text, model: null, runId: null, hop: 0,
  createdAt: '2026-12-24T10:00:00Z', ...extra,
});
const bot = (text: string, clientMessageId = 'run:r' + seq) =>
  owner(text, { author: { kind: 'bot', botId: 'scout' }, clientMessageId, runId: 'r' + seq });

describe('hyperOwnerRequest', () => {
  it('keeps a single message exactly as typed', () => {
    const request = hyperOwnerRequest({ current: owner('Rewrite the letter to Ron Ashkenazi.'), before: [], savedFile: new Set(), shared: false });
    expect(request).toEqual({ earlier: [], current: 'Rewrite the letter to Ron Ashkenazi.', text: 'Rewrite the letter to Ron Ashkenazi.' });
  });

  it('collects what the owner typed since the last saved Word file, oldest first, and nothing a bot, a hand-off or a click wrote', () => {
    const done = owner('Write a thank-you note from the Galil Bakery.');
    const before = [
      owner('Older request that came before the saved note.'), done, bot('Saved note.docx.'),
      owner('Fill the letter for Erin Watts with the closing "See you soon".'), bot('Which phone number should I use?'),
      bot('Hand-off to @scribe: write it in French', 'handoff:r1:h'), owner('Option B', { interaction: { kind: 'openui' } as never }),
      owner('   '),
    ];
    const request = hyperOwnerRequest({ current: owner('Use 03-5550199. Go ahead.'), before, savedFile: new Set([done.id]), shared: false });
    expect(request.earlier).toEqual(['Fill the letter for Erin Watts with the closing "See you soon".']);
    expect(request.text).toBe('Fill the letter for Erin Watts with the closing "See you soon".\n\nUse 03-5550199. Go ahead.');
  });

  it('uses only the current message in a shared room, and leaves out skipped messages', () => {
    const before = [owner('/hermes status'), owner('Change the date to 3 March 2027.')];
    expect(hyperOwnerRequest({ current: owner('Go ahead.'), before, savedFile: new Set(), shared: true }).text).toBe('Go ahead.');
    expect(hyperOwnerRequest({ current: owner('Go ahead.'), before, savedFile: new Set(), shared: false, skip: m => m.text.startsWith('/hermes') }).earlier)
      .toEqual(['Change the date to 3 March 2027.']);
  });

  it('drops the oldest messages first when the request grows too long', () => {
    const before = Array.from({ length: 30 }, (_, i) => owner(`Note ${i}`));
    expect(hyperOwnerRequest({ current: owner('Go ahead.'), before, savedFile: new Set(), shared: false }).earlier)
      .toEqual(Array.from({ length: 20 }, (_, i) => `Note ${i + 10}`));
    const long = hyperOwnerRequest({ current: owner('Go ahead.'), before: [owner('a'.repeat(9_000)), owner('b'.repeat(9_000))], savedFile: new Set(), shared: false });
    expect(long.earlier).toEqual(['b'.repeat(9_000)]);
    // A pasted letter too long to fit is left out; the owner's wording before it still counts.
    const pasted = hyperOwnerRequest({ current: owner('Go ahead.'), before: [owner('Close with "Kind regards".'), owner('c'.repeat(17_000))], savedFile: new Set(), shared: false });
    expect(pasted.earlier).toEqual(['Close with "Kind regards".']);
  });
});

describe('hyperOwnerRequestSavedFile', () => {
  const done = (tool: string, result: unknown) => ({ tool, status: 'done' as const, result: JSON.stringify(result) });
  it('is true only for a finished write that saved a file of any kind', () => {
    expect(hyperOwnerRequestSavedFile(done('bot_artifact_edit', { file: { name: 'Letter.DOCX' } }))).toBe(true);
    expect(hyperOwnerRequestSavedFile(done('bot_create_file', { files: [{ name: 'a.txt' }], fileCount: 1 }))).toBe(true);
    // A saved deck ends its task too, so an old deck request never joins the next rewrite.
    expect(hyperOwnerRequestSavedFile(done('bot_artifact_create', { file: { name: 'deck.pptx' } }))).toBe(true);
    expect(hyperOwnerRequestSavedFile(done('bot_artifact_edit', { ok: true }))).toBe(false);
    expect(hyperOwnerRequestSavedFile(done('bot_artifact_inspect', { file: { name: 'letter.docx' } }))).toBe(false);
    expect(hyperOwnerRequestSavedFile({ ...done('bot_artifact_edit', { file: { name: 'letter.docx' } }), status: 'failed' })).toBe(false);
    expect(hyperOwnerRequestSavedFile({ tool: 'bot_artifact_edit', status: 'done', result: 'not json' })).toBe(false);
  });
});
