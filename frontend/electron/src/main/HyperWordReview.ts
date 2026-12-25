import crypto from 'node:crypto';
import fs from 'node:fs';
import type { HyperArtifactBridge } from './HyperArtifactBridge';

/**
 * HyperTask's review of a Word file before it is saved. It runs without a model, on the staged bytes, and never stops
 * the save: a file with faults is delivered marked "needs your review", and a review that fails or times out says
 * "not checked". The receipt it returns travels with the tool result (HyperAgentOutput keeps it when a result is
 * shortened), so the reply and later the done message are built from what was checked, not from the model's claim.
 *
 * Checks: `file` reads the file against its sources (direction of Hebrew and numbers, blanks left, wording or
 * separators around a blank that changed, copies that differ). `pages` compares the rendered pages with the file it was
 * edited from (HyperWordPages). `request` (compared with the owner's request) is filled in by a later review part; until
 * then it says "not_checked".
 */

export type HyperWordReviewStatus = 'checked' | 'needs_review' | 'not_checked';
/** fault: wrong for sure. unsure: needs the owner's eyes. note: information only. */
export type HyperWordReviewLevel = 'fault' | 'unsure' | 'note';
/** fill: the edit wrote values into its source. keep: it only rearranged existing text (merge, comments, changes). */
export type HyperWordReviewMode = 'fill' | 'keep';
export type HyperWordReviewCheck = 'request' | 'file' | 'pages';

export interface HyperWordReviewFinding {
  level: HyperWordReviewLevel;
  /**
   * Stable kind, for wording in the owner's language: split_number, hebrew_run, hebrew_paragraph, placeholder (a fault
   * once the edit filled another blank of its source), frame_changed (text around a blank changed), copies_differ.
   */
  code: string;
  /** The line's block id, as bot_artifact_inspect extract and line edits name it. */
  block: string;
  part: string;
  /** The line as it is in the saved file, shortened. */
  text: string;
  /** One English sentence for the model. */
  message: string;
  value?: string;
}

export interface HyperWordReviewReceipt {
  version: 1;
  /** needs_review when any check found a fault or an unsure item; checked when every check that ran passed. */
  status: HyperWordReviewStatus;
  /** SHA-256 of the bytes that were reviewed and saved. */
  sha256: string;
  checks: Record<HyperWordReviewCheck, HyperWordReviewStatus>;
  counts: Record<HyperWordReviewLevel, number>;
  /** At most HYPER_WORD_REVIEW_MAX_FINDINGS, faults first; `more` counts the rest. */
  findings: HyperWordReviewFinding[];
  more: number;
  /** Why the file check could not run. */
  reason?: string;
  /** The design comparison with the attached original the file was made from (HyperWordDesign): what it lost, if anything. */
  /** `sources`: every original a merge was compared with (it must keep all of each), when there were several. */
  design?: { source: string; lost: string[]; sources?: string[] };
  /**
   * A translation: its language, the ids of lines still in the other language (the first HYPER_WORD_NOT_DONE_IDS) and
   * how many there are.
   */
  translation?: { language: 'he' | 'en'; notDone: string[]; notDoneCount?: number };
  /** Whether the rendered pages were compared with the original's (HyperWordPages), by which renderer, or why not. */
  pages?: { looked: boolean; renderer?: 'microsoft-office' | 'libreoffice'; reason?: string };
  /** What the model should do with this result. */
  nextStep?: string;
}

export const HYPER_WORD_REVIEW_MAX_FINDINGS = 10;
/** The file check reads XML only and takes under 2 s; this is its own limit, apart from the edit's. */
export const HYPER_WORD_REVIEW_TIMEOUT_MS = 60_000;
const LEVELS: readonly HyperWordReviewLevel[] = ['fault', 'unsure', 'note'];
const STATUSES: readonly HyperWordReviewStatus[] = ['checked', 'needs_review', 'not_checked'];

const clip = (value: unknown, max: number) => typeof value === 'string' ? value.slice(0, max) : '';
const count = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;

function overall(checks: Record<HyperWordReviewCheck, HyperWordReviewStatus>): HyperWordReviewStatus {
  const values = Object.values(checks);
  if (values.includes('needs_review')) return 'needs_review';
  return checks.file === 'checked' ? 'checked' : 'not_checked';
}

function nextStep(receipt: Omit<HyperWordReviewReceipt, 'nextStep'>): string {
  const unseen = receipt.pages && !receipt.pages.looked ? ` Its pages were not looked at (${receipt.pages.reason ?? 'no renderer'}); do not say its layout was checked.` : '';
  return fileStep(receipt) + unseen;
}

/** What the model should do with this result. */
export const hyperWordReviewNextStep = nextStep;

function fileStep(receipt: Omit<HyperWordReviewReceipt, 'nextStep'>): string {
  if (receipt.findings.some(finding => finding.level === 'fault' && finding.code.startsWith('page_'))) {
    return 'The file was saved and is marked for the owner\'s review: its rendered pages show faults a reader would see, compared with the file it was made from (the page_ findings). Tell the owner what is wrong; do not say the design or layout was kept.';
  }
  if (receipt.checks.file === 'not_checked') {
    return 'The file was saved, but HyperTask could not review it. Tell the owner it was not checked.';
  }
  if (receipt.counts.fault) {
    return 'The file was saved and is marked for the owner\'s review because of the faults listed. Correct them once with an exact replace on the saved file under a new name; never rewrite the whole file for them. Do not say the file is correct.';
  }
  if (receipt.counts.unsure) {
    return 'The file was saved and is marked for the owner\'s review. Tell the owner which lines or pages to look at; do not edit the file again for these items.';
  }
  return 'The file reads cleanly. This checks how it is written, not its wording or meaning.';
}

/** At most this many untranslated line ids are kept on a receipt; notDoneCount has them all. */
export const HYPER_WORD_NOT_DONE_IDS = 40;

/**
 * A receipt with HyperTask's own checks of a file made from an attached original added: the design comparison and, for
 * a translation, the lines still in the other language. Their findings are faults and come first. `receipt` is the
 * edit's review, or undefined for a newly created file (which then gets a receipt only for these checks).
 */
export function hyperWordReviewWith(receipt: HyperWordReviewReceipt | undefined, sha256: string, added: {
  findings: HyperWordReviewFinding[];
  design?: HyperWordReviewReceipt['design'];
  translation?: HyperWordReviewReceipt['translation'];
}): HyperWordReviewReceipt {
  const base = receipt ?? {
    version: 1 as const, status: 'checked' as const, sha256,
    checks: { request: 'not_checked', file: 'checked', pages: 'not_checked' } as Record<HyperWordReviewCheck, HyperWordReviewStatus>,
    counts: { fault: 0, unsure: 0, note: 0 }, findings: [], more: 0,
  };
  const found = added.findings.filter(finding => finding.level === 'fault');
  // Page faults first: they are few, and a later edit of this file carries them on (HyperWordPages), so the limit
  // below must not drop them.
  const page = (finding: HyperWordReviewFinding) => finding.level === 'fault' && finding.code.startsWith('page_');
  const all = [...found, ...base.findings].sort((a, b) => Number(page(b)) - Number(page(a)));
  const kept = all.slice(0, HYPER_WORD_REVIEW_MAX_FINDINGS);
  const checks = found.length ? { ...base.checks, file: 'needs_review' as const } : base.checks;
  const next = {
    version: 1 as const, sha256: base.sha256, checks, status: overall(checks),
    counts: { ...base.counts, fault: base.counts.fault + found.length },
    findings: kept, more: base.more + all.length - kept.length,
    ...(base.reason && checks.file === 'not_checked' && { reason: base.reason }),
    ...(added.design && { design: added.design }),
    ...(added.translation && { translation: added.translation }),
    ...(base.pages && { pages: base.pages }),
  };
  const lostDesign = Boolean(added.design?.lost.length);
  const untranslated = Boolean(added.translation?.notDone.length);
  return { ...next, nextStep: lostDesign
    ? 'This file lost parts of the original\'s design (design_missing findings). It is delivered marked as faulty. Do not say the design was kept; tell the owner what is missing. To keep the design, edit the attached original with bot_artifact_edit action "replace" and edits by line id.'
    : untranslated
      ? `${added.translation!.notDoneCount ?? added.translation!.notDone.length} lines are still in the original language, so the translation is not done: ${added.translation!.notDone.slice(0, 20).join(', ')}. Translate them with one more bot_artifact_edit action "replace" on this saved file, edits by these ids, under a new outputName. Do not say the whole file was translated.`
      : nextStep(next) };
}

/**
 * The receipt with the faults `ease` picks turned into items for the owner to look at (unsure): a blank the owner said
 * to leave as it is is not a fault of the file.
 */
export function hyperWordReviewEased(receipt: HyperWordReviewReceipt, ease: (finding: HyperWordReviewFinding) => boolean): HyperWordReviewReceipt {
  const eased = receipt.findings.filter(finding => finding.level === 'fault' && ease(finding)).length;
  if (!eased) return receipt;
  const findings = receipt.findings.map(finding => finding.level === 'fault' && ease(finding) ? { ...finding, level: 'unsure' as const } : finding);
  const faults = Math.max(0, receipt.counts.fault - eased);
  const next = { ...receipt, findings, counts: { ...receipt.counts, fault: faults, unsure: receipt.counts.unsure + eased } };
  return { ...next, nextStep: nextStep(next) };
}

/** A receipt for a file whose review did not run: the file is still saved, marked "not checked". */
export function hyperWordReviewNotChecked(sha256: string, reason: string): HyperWordReviewReceipt {
  const base = {
    version: 1 as const,
    status: 'not_checked' as const,
    sha256,
    checks: { request: 'not_checked', file: 'not_checked', pages: 'not_checked' } as Record<HyperWordReviewCheck, HyperWordReviewStatus>,
    counts: { fault: 0, unsure: 0, note: 0 },
    findings: [],
    more: 0,
    reason: clip(reason, 300),
  };
  return { ...base, nextStep: nextStep(base) };
}

/** The runtime's answer as a receipt, or null when it is not one (a crash or an older runtime). */
function parseReceipt(data: Record<string, unknown>, sha256: string): HyperWordReviewReceipt | null {
  if (data.ok !== true || data.version !== 1 || data.sha256 !== sha256 || !Array.isArray(data.findings)) return null;
  const raw = data.checks && typeof data.checks === 'object' ? data.checks as Record<string, unknown> : {};
  const checks = {} as Record<HyperWordReviewCheck, HyperWordReviewStatus>;
  for (const name of ['request', 'file', 'pages'] as const) {
    checks[name] = STATUSES.includes(raw[name] as HyperWordReviewStatus) ? raw[name] as HyperWordReviewStatus : 'not_checked';
  }
  if (checks.file === 'not_checked') return null;
  const findings: HyperWordReviewFinding[] = data.findings.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const finding = item as Record<string, unknown>;
    if (!LEVELS.includes(finding.level as HyperWordReviewLevel)) return [];
    return [{
      level: finding.level as HyperWordReviewLevel,
      code: clip(finding.code, 40),
      block: clip(finding.block, 20),
      part: clip(finding.part, 80),
      text: clip(finding.text, 120),
      message: clip(finding.message, 300),
      ...(typeof finding.value === 'string' && { value: clip(finding.value, 120) }),
    }];
  });
  const counted = data.counts && typeof data.counts === 'object' ? data.counts as Record<string, unknown> : {};
  const counts = Object.fromEntries(LEVELS.map(level => [level, count(counted[level])])) as Record<HyperWordReviewLevel, number>;
  const kept = findings.slice(0, HYPER_WORD_REVIEW_MAX_FINDINGS);
  const base = {
    version: 1 as const,
    status: overall(checks),
    sha256,
    checks,
    counts,
    findings: kept,
    more: count(data.more) + findings.length - kept.length,
  };
  return { ...base, nextStep: nextStep(base) };
}

/**
 * Review the staged Word file at `candidate` against its staged `sources` (none for a new file). Returns a receipt for
 * the bytes on disk; it throws only when `signal` is aborted (the owner stopped the run), never for a fault or a
 * failed review.
 */
export async function hyperWordReview(input: {
  bridge: HyperArtifactBridge;
  candidate: string;
  sources: readonly string[];
  mode: HyperWordReviewMode;
  cwd: string;
  signal: AbortSignal;
  timeoutMs?: number;
}): Promise<HyperWordReviewReceipt> {
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(input.candidate)).digest('hex');
  let reason: string;
  try {
    const result = await input.bridge.runArtifactCli([
      'docx', 'review', '--input', input.candidate, ...input.sources.flatMap(source => ['--source', source]), '--mode', input.mode,
    ], { cwd: input.cwd, signal: input.signal, timeoutMs: input.timeoutMs ?? HYPER_WORD_REVIEW_TIMEOUT_MS });
    input.signal.throwIfAborted();
    if (result.ok) {
      const receipt = parseReceipt(result.data, sha256);
      if (receipt) return receipt;
      reason = 'The review gave no usable result.';
    } else {
      reason = result.timedOut || result.code === 'timeout' ? 'The review timed out.' : `The review failed: ${result.error}`;
    }
  } catch (error) {
    input.signal.throwIfAborted();
    reason = `The review failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  return hyperWordReviewNotChecked(sha256, reason);
}
