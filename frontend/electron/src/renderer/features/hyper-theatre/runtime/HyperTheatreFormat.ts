import { hyperHebrew, hyperRtl } from './HyperTheatreState';

/** Locale-aware formatting helpers exported as `format`, plus `today()` and `locale`. */
const language = () => (hyperHebrew() ? 'he-IL' : 'en-US');

/** Dates from Date, epoch ms, ISO strings, or "YYYY-MM-DD" (read as a local date, never UTC). */
export function hyperDate(value: unknown): Date | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value;
  if (typeof value === 'number') return Number.isFinite(value) ? new Date(value) : undefined;
  if (typeof value === 'string') {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }
}

const number = (value: unknown) => (typeof value === 'number' ? value : Number(value));
const safe = (fn: () => string, fallback: unknown) => { try { return fn(); } catch { return String(fallback ?? ''); } };

export const format = {
  number: (value: unknown, options?: Intl.NumberFormatOptions) => safe(() => new Intl.NumberFormat(language(), { maximumFractionDigits: 2, ...options }).format(number(value)), value),
  currency: (value: unknown, code?: string) => safe(() => new Intl.NumberFormat(language(), { style: 'currency', currency: (code || (hyperHebrew() ? 'ILS' : 'USD')).toUpperCase(), maximumFractionDigits: 2 }).format(number(value)), value),
  percent: (value: unknown, digits = 0) => safe(() => new Intl.NumberFormat(language(), { style: 'percent', maximumFractionDigits: digits }).format(number(value)), value),
  date: (value: unknown, options?: Intl.DateTimeFormatOptions) => {
    const date = hyperDate(value);
    return date ? safe(() => new Intl.DateTimeFormat(language(), options ?? { day: 'numeric', month: 'short', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }).format(date), value) : '';
  },
  time: (value: unknown, options?: Intl.DateTimeFormatOptions) => {
    const date = hyperDate(value);
    return date ? safe(() => new Intl.DateTimeFormat(language(), options ?? { hour: '2-digit', minute: '2-digit' }).format(date), value) : '';
  },
  relative: (value: unknown) => {
    const date = hyperDate(value);
    if (!date) return '';
    const seconds = (date.getTime() - Date.now()) / 1000;
    const units: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]];
    const [unit, size] = units.find(([, size]) => Math.abs(seconds) >= size) ?? ['second', 1];
    return safe(() => new Intl.RelativeTimeFormat(language(), { numeric: 'auto' }).format(Math.round(seconds / size), unit), value);
  },
};

/** Local calendar day as YYYY-MM-DD. */
export function today(date: Date = new Date()) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const locale = Object.freeze({
  get language() { return hyperHebrew() ? 'he' : 'en-US'; },
  get dir() { return hyperRtl() ? 'rtl' : 'ltr'; },
});

type ClassValue = string | number | null | undefined | false | ClassValue[] | Record<string, unknown>;
/** Join class names: strings, arrays and `{name: condition}` objects; falsy values are skipped. */
export function cn(...classes: ClassValue[]): string {
  const out: string[] = [];
  const add = (value: ClassValue) => {
    if (!value && value !== 0) return;
    if (typeof value === 'string' || typeof value === 'number') out.push(String(value));
    else if (Array.isArray(value)) value.forEach(add);
    else if (typeof value === 'object') for (const [name, on] of Object.entries(value)) if (on) out.push(name);
  };
  classes.forEach(add);
  return out.join(' ').replace(/\s+/g, ' ').trim();
}
