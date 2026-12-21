import { Array as SchemaArray, Literal, String as SchemaString, Struct, Union, isMaxLength } from 'effect/Schema';

export const HYPER_VOICE_REPLACEMENT_LIMIT = 50;
export const HYPER_VOICE_REPLACEMENT_LENGTH = 160;

const Phrase = SchemaString.check(isMaxLength(HYPER_VOICE_REPLACEMENT_LENGTH));
export const HyperVoiceReplacementRules = SchemaArray(Union([
  Struct({ phrase: Phrase, kind: Literal('text'), text: Phrase }),
  Struct({ phrase: Phrase, kind: Literal('mention') }),
])).check(isMaxLength(HYPER_VOICE_REPLACEMENT_LIMIT));

export type HyperVoiceReplacementRules = typeof HyperVoiceReplacementRules.Type;
export type HyperVoiceReplacementRule = HyperVoiceReplacementRules[number];

export const DEFAULT_HYPER_VOICE_REPLACEMENTS: HyperVoiceReplacementRules = [
  { phrase: 'look for', kind: 'text', text: 'look @' },
  { phrase: 'חפש את', kind: 'text', text: 'חפש @' },
  { phrase: 'פגישה עם', kind: 'text', text: 'פגישה עם @' },
];

const wordChar = '[\\p{L}\\p{M}\\p{N}\\p{Pc}]';
const wordJoiner = '["\'’׳״־]';
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Match the original transcript once, choosing the longest phrase and breaking ties by settings order. */
export function hyperApplyVoiceReplacements(
  transcript: string,
  rules: HyperVoiceReplacementRules,
  mentionMarker = '@',
): string {
  const matchers = rules.map((rule) => ({
    phrase: rule.phrase.trim().replace(/\s+/gu, ' '),
    replacement: rule.kind === 'mention' ? '@' : rule.text,
  })).filter(({ phrase }) => phrase).sort((a, b) => b.phrase.length - a.phrase.length);
  if (!matchers.length) return transcript;

  const occupied = new Uint8Array(transcript.length);
  const matches: Array<{ start: number; end: number; replacement: string }> = [];
  for (const { phrase, replacement } of matchers) {
    const words = phrase.split(' ').map(escapeRegex).join('\\s+');
    // Join a trailing @ to the following name, including when the speech engine emitted an @ already.
    const joinMention = replacement.endsWith('@')
      ? '(?:[^\\S\\r\\n]*@)?(?:[^\\S\\r\\n]*(?=[\\p{L}\\p{M}\\p{N}]|\\[))?'
      : '';
    // Test without consuming text so a shorter rule can still match after an overlapping longer match.
    const before = '(?<!' + wordChar + ')(?<!' + wordChar + wordJoiner + ')';
    const after = '(?!' + wordChar + ')(?!' + wordJoiner + wordChar + ')';
    const pattern = new RegExp(before + '(?=(' + words + after + joinMention + '))', 'giu');
    for (const match of transcript.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[1]!.length;
      // The default "look for" and "חפש את" shortcuts normally introduce a person.
      // Leave an actual mail search intact so neither the preview nor dispatch calls it @emails.
      const searchShortcut = (phrase === 'חפש את' && replacement === 'חפש @') ||
        (phrase.toLowerCase() === 'look for' && replacement === 'look @');
      if (searchShortcut && /^(?:e-?mails?|mail|messages?|ה?(?:אי?מיילים|מיילים|מייל|אימייל|דוא["״]?ל|דואר|הודעות|הודעה))(?=\s|$)/iu.test(transcript.slice(end))) continue;
      if (occupied.subarray(start, end).includes(1)) continue;
      occupied.fill(1, start, end);
      matches.push({ start, end, replacement });
    }
  }

  const output: string[] = [];
  let previousEnd = 0;
  for (const { start, end, replacement } of matches.sort((a, b) => a.start - b.start)) {
    output.push(transcript.slice(previousEnd, start), replacement.replaceAll('@', mentionMarker));
    previousEnd = end;
  }
  output.push(transcript.slice(previousEnd));
  return output.join('');
}
