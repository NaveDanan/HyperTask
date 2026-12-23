import type {
  HyperTheatreBackdrop, HyperTheatreBoot, HyperTheatreFieldType, HyperTheatreFinding, HyperTheatreFindingCode,
  HyperTheatreReport, HyperTheatreSchema, HyperTheatreWorldId,
} from '@shared/HyperTheatre/HyperTheatreContract';
import { HYPER_THEATRE_FIELD_TYPES } from '@shared/HyperTheatre/HyperTheatreContract';

/**
 * Errors posted to the host per load. Equal to HYPER_THEATRE_ERROR_LIMIT in HyperTheatreMessages.ts
 * (a test keeps them equal); imported by value it would bundle zod into the frame.
 */
export const HYPER_THEATRE_RUNTIME_ERROR_LIMIT = 5;

/** Runtime-side copy of each world's motion and backdrop (a test keeps it equal to HYPER_THEATRE_WORLD). */
export const HYPER_THEATRE_RUNTIME_WORLDS: Record<HyperTheatreWorldId, { backdrop: HyperTheatreBackdrop; spring: { stiffness: number; damping: number } }> = {
  paper: { backdrop: 'grain', spring: { stiffness: 220, damping: 26 } },
  midnight: { backdrop: 'aurora', spring: { stiffness: 180, damping: 22 } },
  garden: { backdrop: 'waves', spring: { stiffness: 200, damping: 20 } },
  arcade: { backdrop: 'stars', spring: { stiffness: 420, damping: 24 } },
  sunroom: { backdrop: 'mesh', spring: { stiffness: 260, damping: 22 } },
  ink: { backdrop: 'none', spring: { stiffness: 300, damping: 32 } },
  blueprint: { backdrop: 'grain', spring: { stiffness: 380, damping: 34 } },
  aurora: { backdrop: 'aurora', spring: { stiffness: 160, damping: 20 } },
};

const MAX_FINDINGS = 100;

interface TheatreState {
  boot: HyperTheatreBoot;
  findings: HyperTheatreFinding[];
  seen: Set<string>;
  posted: number;
  ready: boolean;
  schema: HyperTheatreSchema;
}

export const theatre: TheatreState = {
  boot: { meta: { name: '', subtitle: '', world: 'paper' }, channel: '', hostOrigin: '*', locale: 'en-US', keys: [], icons: {} },
  findings: [], seen: new Set(), posted: 0, ready: false, schema: {},
};

export function hyperSetBoot(boot: HyperTheatreBoot) {
  const world = boot?.meta?.world && boot.meta.world in HYPER_THEATRE_RUNTIME_WORLDS ? boot.meta.world : 'paper';
  theatre.boot = {
    meta: { name: String(boot?.meta?.name ?? ''), subtitle: String(boot?.meta?.subtitle ?? ''), world },
    channel: String(boot?.channel ?? ''),
    hostOrigin: String(boot?.hostOrigin ?? '*'),
    locale: boot?.locale === 'he' ? 'he' : 'en-US',
    keys: Array.isArray(boot?.keys) ? boot.keys.filter(key => typeof key === 'string') : [],
    icons: boot?.icons && typeof boot.icons === 'object' ? boot.icons : {},
  };
  const root = document.documentElement;
  if (!root.lang) root.lang = theatre.boot.locale;
  if (!root.dir) root.dir = theatre.boot.locale === 'he' ? 'rtl' : 'ltr';
  if (!root.dataset.world) root.dataset.world = world;
}

export const hyperWorld = () => HYPER_THEATRE_RUNTIME_WORLDS[theatre.boot.meta.world] ?? HYPER_THEATRE_RUNTIME_WORLDS.paper;
export const hyperHebrew = () => theatre.boot.locale === 'he';
export const hyperRtl = () => (document.documentElement.dir || (hyperHebrew() ? 'rtl' : 'ltr')) === 'rtl';

/** Post a theatre message to the embedding host. The payload never carries saved data. */
export function hyperPost(message: Record<string, unknown>) {
  if (window.parent === window) return;
  try { window.parent.postMessage({ ...message, channel: theatre.boot.channel }, '*'); } catch { /* detached */ }
}

/** "App.tsx:31" from a stack trace or a `hyper-app://code/` URL. */
export function hyperAt(source: unknown): string | undefined {
  const text = typeof source === 'string' ? source : source instanceof Error ? source.stack ?? '' : '';
  const match = /hyper-app:\/\/code\/([A-Za-z0-9_\-./]+?):(\d+)/.exec(text);
  return match ? `${match[1]}:${match[2]}`.slice(0, 160) : undefined;
}

export function hyperMessage(error: unknown): string {
  if (error instanceof Error) return (error.message || error.name || 'Error').slice(0, 500);
  if (typeof error === 'string') return error.slice(0, 500);
  try { return JSON.stringify(error)?.slice(0, 500) ?? String(error); } catch { return String(error).slice(0, 500); }
}

const NOT_POSTED: ReadonlySet<HyperTheatreFindingCode> = new Set(['console-error']);

/** Record a finding for `__hyperReport()`; up to the error limit per load also go to the host. */
export function hyperRecord(code: HyperTheatreFindingCode, detail: string, at?: string) {
  const finding: HyperTheatreFinding = { code, detail: String(detail).slice(0, 500), ...(at ? { at: String(at).slice(0, 160) } : {}) };
  const id = `${code}|${finding.detail}|${finding.at ?? ''}`;
  if (theatre.seen.has(id) || theatre.findings.length >= MAX_FINDINGS) return;
  theatre.seen.add(id);
  theatre.findings.push(finding);
  if (NOT_POSTED.has(code) || theatre.posted >= HYPER_THEATRE_RUNTIME_ERROR_LIMIT) return;
  theatre.posted++;
  hyperPost({ type: 'hyper-theatre-error', message: finding.detail, ...(finding.at ? { at: finding.at } : {}) });
}

export function hyperDeclareFields(key: string, fields: unknown) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return;
  const declared: Record<string, HyperTheatreFieldType> = {};
  for (const [name, type] of Object.entries(fields as Record<string, unknown>)) {
    if (typeof type === 'string' && (HYPER_THEATRE_FIELD_TYPES as readonly string[]).includes(type)) declared[name] = type as HyperTheatreFieldType;
  }
  theatre.schema[key] = { ...theatre.schema[key], ...declared };
}

export function hyperReport(): HyperTheatreReport {
  return { errors: theatre.findings.map(finding => ({ ...finding })), schema: JSON.parse(JSON.stringify(theatre.schema)), ready: theatre.ready };
}

const STRINGS = {
  en: {
    removed: 'Removed', cleared: 'Cleared', undo: 'Undo', saveFailed: 'Could not save. Your change is kept until you close the app.',
    loadFailed: 'Could not load saved data. Changes will not be saved.', confirm: 'Confirm', cancel: 'Cancel', close: 'Close',
    stopped: 'This part stopped working', retry: 'Try again', missing: 'Missing component', cannotStart: 'This app could not start',
    opening: 'Setting the stage', mute: 'Mute sounds', unmute: 'Turn sounds on', canvasFailed: 'This drawing stopped',
    saveUnavailable: 'Saving files is not available here yet.', savedFile: 'Saved', saveFileFailed: 'Could not save the file.', pickFailed: 'Could not add files.',
    cutoutUnavailable: 'Background removal is not available here yet.', cutoutFailed: 'Could not remove the background.',
  },
  he: {
    removed: 'נמחק', cleared: 'נוקה', undo: 'ביטול', saveFailed: 'לא ניתן לשמור. השינוי נשמר עד לסגירת האפליקציה.',
    loadFailed: 'לא ניתן לטעון את הנתונים השמורים. שינויים לא יישמרו.', confirm: 'אישור', cancel: 'ביטול', close: 'סגירה',
    stopped: 'החלק הזה הפסיק לעבוד', retry: 'נסו שוב', missing: 'רכיב חסר', cannotStart: 'לא ניתן להפעיל את האפליקציה',
    opening: 'מכינים את הבמה', mute: 'השתקת צלילים', unmute: 'הפעלת צלילים', canvasFailed: 'הציור הזה נעצר',
    saveUnavailable: 'שמירת קבצים עדיין לא זמינה כאן.', savedFile: 'נשמר:', saveFileFailed: 'לא ניתן לשמור את הקובץ.', pickFailed: 'לא ניתן להוסיף קבצים.',
    cutoutUnavailable: 'הסרת רקע עדיין לא זמינה כאן.', cutoutFailed: 'לא ניתן להסיר את הרקע.',
  },
} as const;

export type HyperTheatreString = keyof typeof STRINGS.en;
export const hyperText = (key: HyperTheatreString) => STRINGS[hyperHebrew() ? 'he' : 'en'][key];
