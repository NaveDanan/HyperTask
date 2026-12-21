import type { HyperVoiceNameAlias } from '../HyperVoiceNameAliases';
import type { SpeechTranscriptionOptions } from './speech';

// Short fragments help multilingual speech engines distinguish מיילים from מילים.
// These are decoding hints only. They never rewrite a transcript or authorize a recipient.
const commands = ['שלח מייל תזכורת', 'כתוב הודעה', 'חפש מיילים מאת איש קשר',
  'מיילים שלא נקראו', 'תראה אם יש לי משימות', 'קבע פגישה ביומן', 'מה יש לי השבוע'];
const hebrew = (s: string) => /[\u05d0-\u05ea]/u.test(s);
const heLocale = (s: string) => /^(?:he|iw)(?:[-_]|$)/i.test(s);

/** Only called on the local assistant capture path, after the cloud path has returned. */
export async function hyperLocalVoiceOptions(
  options: SpeechTranscriptionOptions, locale: string,
  readNames?: () => Promise<readonly HyperVoiceNameAlias[] | null>,
): Promise<SpeechTranscriptionOptions> {
  const language = options.speechLanguage;
  if (options.speechTranslateToEnglish || (language !== 'auto' && !heLocale(language))) return options;
  // Reading a previous voice correction is optional. Never let a busy account store delay capture.
  let aliases: readonly HyperVoiceNameAlias[] | null = null;
  if (readNames) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      aliases = await Promise.race([readNames(), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 120); })]);
    } catch { /* The model can still use the owner's dictionary. */ }
    finally { clearTimeout(timer); }
  }
  const names = (aliases ?? []).slice(-12).flatMap(row => [row.name, row.spokenName])
    .map(s => s.trim().normalize('NFC').replace(/\s+/g, ' '))
    .filter(s => hebrew(s) && s.length <= 50 && /^[\p{L}\p{M} '’״׳־-]+$/u.test(s));
  if (language === 'auto' && !heLocale(locale) && !names.length && !options.speechCustomWords.some(w => hebrew(w.term))) return options;
  return { ...options, speechLocalVocabulary: [...new Set([...commands, ...names])] };
}

/** Unsupported models use the existing dictionary corrector, without command or contact injection. */
export function hyperSpeechVocabulary(custom: string[], options: SpeechTranscriptionOptions) {
  return options.speechLocalVocabulary?.length
    ? [...new Set([...custom, ...options.speechLocalVocabulary])].slice(0, 100) : custom;
}
