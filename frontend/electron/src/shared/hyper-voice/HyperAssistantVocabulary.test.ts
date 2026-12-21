import { describe, expect, it, vi } from 'vitest';
import * as Schema from 'effect/Schema';
import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS as defaults, SpeechTranscriptionOptions } from './speech';
import { hyperLocalVoiceOptions, hyperSpeechVocabulary } from './HyperAssistantVocabulary';

const local = { ...defaults, speechLanguage: 'he' };
const alias = { name: 'נווה דנן', spokenName: 'דנן נווה', source: 'ad' as const, email: 'nave@example.com' };

describe('Hebrew assistant speech context', () => {
  it('uses confirmed names only as on-device recognition hints, never email addresses or replacements', async () => {
    const options = await hyperLocalVoiceOptions(local, 'en-US', async () => [
      alias, { ...alias, spokenName: 'user@example.com', name: 'https://דוגמה' },
    ]);
    expect(Schema.decodeUnknownSync(SpeechTranscriptionOptions)(options)).toEqual(options);
    const vocabulary = hyperSpeechVocabulary(['Scout'], options);
    expect(vocabulary).toEqual(expect.arrayContaining(['Scout', alias.name, alias.spokenName, 'שלח מייל תזכורת']));
    expect(vocabulary.join(' ')).not.toMatch(/@|https/);
    expect(options.speechCustomWords).toEqual([]);
    expect(local).not.toHaveProperty('speechLocalVocabulary');
  });

  it('respects language, translation and the priority of explicit custom terms', async () => {
    const read = vi.fn().mockResolvedValue([alias]);
    for (const opts of [{ ...local, speechLanguage: 'en' }, { ...local, speechTranslateToEnglish: true }]) {
      expect(await hyperLocalVoiceOptions(opts, 'he', read)).toBe(opts);
    }
    expect(read).not.toHaveBeenCalled();
    expect(await hyperLocalVoiceOptions(defaults, 'en-US')).toBe(defaults);
    const hints = await hyperLocalVoiceOptions(defaults, 'he-IL', async () => { throw Error('unavailable'); });
    expect(hints.speechLocalVocabulary).toContain('חפש מיילים מאת איש קשר');
    expect(hints.speechLocalVocabulary).toContain('מיילים שלא נקראו');
    const full = Array.from({ length: 100 }, (_, i) => 'term' + i);
    expect(hyperSpeechVocabulary(full, hints)).toEqual(full);
  });

  it('limits lookup time and the number of names included in the local request', async () => {
    vi.useFakeTimers();
    try {
      const pending = hyperLocalVoiceOptions(local, 'he', () => new Promise(() => {}));
      await vi.advanceTimersByTimeAsync(125);
      expect((await pending).speechLocalVocabulary).toContain('שלח מייל תזכורת');
      const loaded = await hyperLocalVoiceOptions(defaults, 'en', async () => [alias]);
      expect(loaded.speechLocalVocabulary).toContain(alias.spokenName);
    } finally { vi.useRealTimers(); }
  });
});
