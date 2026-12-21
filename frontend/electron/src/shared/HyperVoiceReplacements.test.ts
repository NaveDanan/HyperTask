import { decodeUnknownSync } from 'effect/Schema';
import { describe, expect, it } from 'vitest';
import { HyperVoiceClientSettings } from './hyper-voice/settings';
import {
  DEFAULT_HYPER_VOICE_REPLACEMENTS,
  hyperApplyVoiceReplacements,
} from './HyperVoiceReplacements';

describe('voice replacements', () => {
  it('ships English and Hebrew defaults and joins the mention to the following name', () => {
    const apply = (text: string) => hyperApplyVoiceReplacements(text, DEFAULT_HYPER_VOICE_REPLACEMENTS);
    expect(apply('Please LOOK   For Jane Doe.')).toBe('Please look @Jane Doe.');
    expect(apply('חפש את דנן נווה')).toBe('חפש @דנן נווה');
    expect(apply('חפש את המיילים מערן בזל')).toBe('חפש את המיילים מערן בזל');
    expect(apply('Look for emails from Jane Doe')).toBe('Look for emails from Jane Doe');
    expect(apply('קבע פגישה עם נווה דנן מחר')).toBe('קבע פגישה עם @נווה דנן מחר');
    expect(apply('Look for @Jane Doe')).toBe('look @Jane Doe');
    expect(apply('Look for @ Jane Doe')).toBe('look @Jane Doe');
  });

  it('keeps an existing mention marker when there is no name to join', () => {
    const apply = (text: string) => hyperApplyVoiceReplacements(text, DEFAULT_HYPER_VOICE_REPLACEMENTS);
    expect(apply(apply('פגישה עם'))).toBe('פגישה עם @');
    expect(apply('פגישה עם @.')).toBe('פגישה עם @.');
  });

  it('uses Unicode boundaries for letters, digits, underscores, and Hebrew marks', () => {
    const input = 'outlook for Jane; look for2; look forest; look for_name; נחפש את נווה; חפש אתם; חפש את\u05B0';
    expect(hyperApplyVoiceReplacements(input, DEFAULT_HYPER_VOICE_REPLACEMENTS)).toBe(input);
    expect(hyperApplyVoiceReplacements('(חפש את נווה)', DEFAULT_HYPER_VOICE_REPLACEMENTS)).toBe('(חפש @נווה)');
    expect(hyperApplyVoiceReplacements('ג׳ון, ג, Steve’s, Steve', [
      { kind: 'text', phrase: 'ג', text: 'X' },
      { kind: 'text', phrase: 'Steve', text: 'Y' },
    ])).toBe('ג׳ון, X, Steve’s, Y');
  });

  it('prefers the longest overlapping phrase and uses list order for equal phrases', () => {
    expect(hyperApplyVoiceReplacements('Please look for Jane and look again', [
      { kind: 'text', phrase: 'please look', text: 'find' },
      { kind: 'text', phrase: 'look', text: 'see' },
      { kind: 'text', phrase: 'look for Jane', text: 'find Jane' },
      { kind: 'text', phrase: 'LOOK', text: 'check' },
    ])).toBe('Please find Jane and see again');
    expect(hyperApplyVoiceReplacements('long word a a a', [
      { kind: 'text', phrase: 'long word a', text: 'long' },
      { kind: 'text', phrase: 'a a', text: 'short' },
    ])).toBe('long short');
  });

  it('supports mention functions, literal symbols, empty text, and non-recursive replacements', () => {
    expect(hyperApplyVoiceReplacements('Find person Dana Cohen; use c++; dash; filler', [
      { kind: 'mention', phrase: 'find person' },
      { kind: 'text', phrase: 'c++', text: '$&' },
      { kind: 'text', phrase: 'dash', text: 'find person' },
      { kind: 'text', phrase: 'filler', text: '' },
    ])).toBe('@Dana Cohen; use $&; find person; ');
  });

  it('reads defaults for old settings and preserves an explicitly empty list', () => {
    const decode = decodeUnknownSync(HyperVoiceClientSettings);
    expect(decode({ speechStreaming: false }).voiceReplacements).toEqual(DEFAULT_HYPER_VOICE_REPLACEMENTS);
    expect(decode({ voiceReplacements: [] }).voiceReplacements).toEqual([]);
  });
});
