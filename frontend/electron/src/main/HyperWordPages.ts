import type { HyperArtifactBridge } from './HyperArtifactBridge';
import {
  HYPER_WORD_REVIEW_MAX_FINDINGS, hyperWordReviewNextStep, type HyperWordReviewFinding, type HyperWordReviewLevel,
  type HyperWordReviewReceipt,
} from './HyperWordReview';

/**
 * HyperTask's look at the pages of a Word file an edit saved, against the one file it was edited from (an attached file
 * or a saved template). The runtime renders both with the same renderer (Word when installed, else LibreOffice) and
 * compares the pages for faults a reader would see: pictures, colours, filled areas or the page border gone, a blank
 * page, text off the page. Reflow (a translation, longer or shorter text, a right-to-left layout) is not a fault; what
 * may be one (more pages, another page size, content at the edge of a page) is "unsure".
 *
 * It runs after the save, within its own time, and never throws: with no renderer, a failed render, no time left or a
 * Stop, the receipt says the pages were not looked at.
 */

/** Seconds the runtime gives both renders and the comparison; the command itself gets a little more to start and answer. */
export const HYPER_WORD_PAGES_TIMEOUT_S = 90;
const START_MS = 30_000;
const LEVELS: readonly HyperWordReviewLevel[] = ['fault', 'unsure', 'note'];
const RENDERERS = ['microsoft-office', 'libreoffice'] as const;

export type HyperWordPagesRenderer = typeof RENDERERS[number];

const REASONS: Record<string, string> = {
  no_renderer: 'Neither Microsoft Word nor LibreOffice is available here.',
  render_failed: 'The pages could not be rendered.',
  timeout: 'Rendering the pages took too long.',
};

/** The receipt with the pages marked as not looked at, and why. */
function notLooked(receipt: HyperWordReviewReceipt, reason: string): HyperWordReviewReceipt {
  const next = { ...receipt, checks: { ...receipt.checks, pages: 'not_checked' as const }, pages: { looked: false, reason } };
  return { ...next, nextStep: hyperWordReviewNextStep(next) };
}

/** The runtime's page findings, as review findings: `value` holds the page a finding is on, when it is on one. */
function findingsOf(data: Record<string, unknown>): HyperWordReviewFinding[] {
  if (!Array.isArray(data.findings)) return [];
  return data.findings.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    if (row.level !== 'fault' && row.level !== 'unsure') return [];
    if (typeof row.code !== 'string' || !row.code.startsWith('page_')) return [];
    const page = typeof row.page === 'number' && Number.isInteger(row.page) && row.page > 0 ? row.page : undefined;
    return [{
      level: row.level, code: row.code.slice(0, 40), block: '', part: page ? `page ${page}` : 'pages', text: '',
      message: typeof row.message === 'string' ? row.message.slice(0, 300) : '',
      ...(page ? { value: String(page) } : typeof row.value === 'string' && { value: row.value.slice(0, 40) }),
    }];
  });
}

/** `receipt` (the edit's review of the saved bytes) with what the pages show added. */
export function hyperWordReviewWithPages(receipt: HyperWordReviewReceipt, data: Record<string, unknown>): HyperWordReviewReceipt {
  if (data.ok !== true || data.version !== 1) return notLooked(receipt, 'The page check gave no usable result.');
  if (data.checked !== true) {
    const reason = typeof data.reason === 'string' ? REASONS[data.reason] ?? 'The pages were not looked at.' : 'The pages were not looked at.';
    return notLooked(receipt, reason);
  }
  const renderer = RENDERERS.find(name => name === data.renderer);
  const found = findingsOf(data);
  const order = (finding: HyperWordReviewFinding) => LEVELS.indexOf(finding.level);
  // Faults first, the page's before the file's: they are what a reader sees.
  const all = [...found, ...receipt.findings].sort((a, b) => order(a) - order(b));
  const kept = all.slice(0, HYPER_WORD_REVIEW_MAX_FINDINGS);
  const checks = { ...receipt.checks, pages: found.length ? 'needs_review' as const : 'checked' as const };
  const counts = { ...receipt.counts };
  for (const finding of found) counts[finding.level] += 1;
  const next = {
    ...receipt, checks, counts, findings: kept, more: receipt.more + all.length - kept.length,
    status: Object.values(checks).includes('needs_review') ? 'needs_review' as const : receipt.status,
    pages: { looked: true, ...(renderer && { renderer }) },
  };
  return { ...next, nextStep: hyperWordReviewNextStep(next) };
}

/**
 * Look at the pages of the saved Word file at `candidate` against its staged `source`, and add what they show to
 * `receipt`. Never throws.
 */
export async function hyperWordPages(input: {
  bridge: HyperArtifactBridge;
  candidate: string;
  source: string;
  cwd: string;
  signal: AbortSignal;
}, receipt: HyperWordReviewReceipt): Promise<HyperWordReviewReceipt> {
  try {
    const result = await input.bridge.runArtifactCli([
      'docx', 'pages', '--input', input.candidate, '--source', input.source, '--timeout', String(HYPER_WORD_PAGES_TIMEOUT_S),
    ], { cwd: input.cwd, signal: input.signal, timeoutMs: HYPER_WORD_PAGES_TIMEOUT_S * 1000 + START_MS });
    if (input.signal.aborted) return notLooked(receipt, 'The run was stopped before the pages were looked at.');
    if (result.ok) return hyperWordReviewWithPages(receipt, result.data);
    return notLooked(receipt, result.timedOut || result.code === 'timeout' ? REASONS.timeout! : 'The page check failed.');
  } catch {
    return notLooked(receipt, input.signal.aborted ? 'The run was stopped before the pages were looked at.' : 'The page check failed.');
  }
}

const PAGE_FAULTS: Record<string, (page: string) => string> = {
  page_pictures_lost: () => 'Its pages are missing the pictures (such as a logo) of the original.',
  page_colour_lost: () => 'Its pages lost the colours of the original.',
  page_fills_lost: () => 'Its pages lost the filled or coloured areas of the original (such as bands or shading).',
  page_border_lost: () => 'Its pages lost the page border of the original.',
  page_blank: page => `Page ${page} is blank.`,
  page_text_off: page => `Text on page ${page} is placed off the page, where nobody can read it.`,
};

const LOSSES = new Set(['page_pictures_lost', 'page_colour_lost', 'page_fills_lost', 'page_border_lost']);

/**
 * The page faults of a draft's receipt that a later edit of the draft keeps: pictures, colours, fills or border lost,
 * and text off the page while the edit's own receipt (compared with the draft) says it is still off.
 */
export function hyperWordPageLosses(draft: HyperWordReviewReceipt | undefined, receipt?: unknown): HyperWordReviewFinding[] {
  const findings = receipt && typeof receipt === 'object' && Array.isArray((receipt as HyperWordReviewReceipt).findings) ? (receipt as HyperWordReviewReceipt).findings : [];
  const stillOff = findings.some(finding => finding.code === 'page_text_off_still');
  return (draft?.findings ?? []).filter(finding => finding.level === 'fault' && (LOSSES.has(finding.code) || (stillOff && finding.code === 'page_text_off')));
}

/** A page fault in HyperTask's own English words (the renderer words the same codes in the owner's language). */
export function hyperWordPageFaultText(fault: { code: string; value?: string }): string {
  return PAGE_FAULTS[fault.code]?.(fault.value ?? '?') ?? 'Its pages differ from the original\'s in a way a reader would see.';
}
