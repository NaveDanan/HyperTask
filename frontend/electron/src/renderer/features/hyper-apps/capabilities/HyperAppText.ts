import type { HyperAppText } from '@shared/HyperAppCapabilities/HyperAppCapability';
import type { TrOptions } from '@/i18n/translator';

/** Host text by catalog key. Values are inserted as plain text; an unknown key shows nothing rather than the key. */
export function hyperAppText(tr: (key: string, options?: TrOptions) => string, text: HyperAppText | undefined): string {
  if (!text || !/^hyperApps\.[A-Za-z0-9_.]+$/.test(text.key)) return '';
  const value = tr(text.key, text.values ? { namedArgs: text.values } : undefined);
  return value === text.key ? '' : value;
}

/** Bytes as "12.4 MB" in the person's language. */
export function hyperAppBytesText(bytes: number, locale: string) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  // Isolated left-to-right, so Hebrew text keeps the number before its unit ("0 B", not "B 0").
  return '\u2066' + new Intl.NumberFormat(locale, { maximumFractionDigits: unit ? 1 : 0 }).format(value) + ' ' + units[unit] + '\u2069';
}
