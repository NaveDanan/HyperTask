import type { HyperBotsFileCheck } from '@shared/HyperBots';
import type { HyperBotsApprovalRecord } from './HyperBotsStore';
import type { HyperWordReviewReceipt } from './HyperWordReview';
import type { HyperWordDesignItem } from './HyperWordDesign';
import { hyperWordPageFaultText } from './HyperWordPages';

/** Faults listed per file in a reply; the rest are counted. */
export const HYPER_BOT_FILE_CHECK_FAULTS = 8;
const FILE_TOOLS = new Set(['bot_create_file', 'bot_artifact_create', 'bot_artifact_edit']);

const parse = (text: string | null): Record<string, unknown> | undefined => {
  if (!text) return;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return; }
};
const fileOf = (result: Record<string, unknown>) => {
  const file = result.file && typeof result.file === 'object' ? result.file as Record<string, unknown> : undefined;
  return file && typeof file.name === 'string' && typeof file.digest === 'string'
    ? { name: file.name, digest: file.digest, projectId: typeof file.projectId === 'string' ? file.projectId : undefined } : undefined;
};
/** A fault's text or value as a stored message keeps it (160 characters at most). */
const cut = (text: string) => text.length > 160 ? `${text.slice(0, 159)}…` : text;

/**
 * What HyperTask checked in each Word file a reply hands over: the review receipt of the run's last create or edit that
 * saved that file. A file a later edit of this run used as its input is a step on the way, not the answer: `answer`
 * leaves those out, `steps` checks only those, and `all` checks both. Files without a receipt are left out.
 */
export function hyperBotFileChecks(completed: readonly HyperBotsApprovalRecord[],
  delivered: readonly { name: string; digest: string; projectId?: string }[], which: 'answer' | 'steps' | 'all' = 'answer'): HyperBotsFileCheck[] {
  const receipts = new Map<string, HyperWordReviewReceipt>();
  // The saved versions later edits read (scope, name and digest), each with the output it went into.
  const inputs: { file: string; output: string }[] = [];
  // Files saved so far, by scope, with their digests: an edit reads a project file of that name when the project has one,
  // else the bot folder's.
  const saved = new Map<string, string>();
  const key = (name: string, projectId?: string) => `${projectId ?? ''}\0${name.normalize().toLowerCase()}`;
  for (const approval of completed) {
    if (!FILE_TOOLS.has(approval.tool) || approval.status !== 'done') continue;
    const result = parse(approval.result);
    const file = result && fileOf(result);
    if (!file) continue;
    const review = result.review as HyperWordReviewReceipt | undefined;
    if (review && typeof review === 'object' && review.version === 1 && Array.isArray(review.findings)) receipts.set(file.digest + '\0' + file.name, review);
    const args = approval.args && typeof approval.args === 'object' ? approval.args as Record<string, unknown> : {};
    if (approval.tool === 'bot_artifact_edit') {
      // A merge reads each of its inputNames: a draft merged into the answer is a step too.
      const names = [args.inputName, ...(Array.isArray(args.inputNames) ? args.inputNames : [])].filter((name): name is string => typeof name === 'string');
      // Only a file this run saved before the edit can be a step of it, in the scope the edit read it from.
      const project = args.destination === 'project' && typeof args.projectId === 'string' ? args.projectId : undefined;
      for (const name of names) {
        const at = project && saved.has(key(name, project)) ? key(name, project) : key(name);
        const digest = saved.get(at);
        if (digest) inputs.push({ file: `${at}\0${digest}`, output: `${key(file.name, file.projectId)}\0${file.digest}` });
      }
    }
    saved.set(key(file.name, file.projectId), file.digest);
  }
  return delivered.flatMap(file => {
    const review = receipts.get(file.digest + '\0' + file.name);
    if (!review || !/\.docx$/i.test(file.name)) return [];
    // An edit that saved over its own input (same folder, name and bytes) did not make it a step; a copy of it did.
    const self = `${key(file.name, file.projectId)}\0${file.digest}`;
    const step = inputs.some(input => input.file === self && input.output !== self);
    if ((which === 'answer' && step) || (which === 'steps' && !step)) return [];
    // Each field within what the stored message keeps (HyperBotsStore), so a long list of missing styles is cut, not lost.
    // A fault two originals share (a merge that lost the border of each) is listed once.
    const found = review.findings.filter(finding => finding.level === 'fault');
    const unique = found.filter((finding, index) => found.findIndex(other => other.code === finding.code
      && other.block === finding.block && other.text === finding.text && other.value === finding.value) === index);
    const faults = unique.slice(0, HYPER_BOT_FILE_CHECK_FAULTS).map(finding => ({
      code: finding.code.slice(0, 40), ...(finding.block && { block: finding.block.slice(0, 20) }),
      ...(finding.text && { text: cut(finding.text) }), ...(finding.value && { value: cut(finding.value) }),
    }));
    const framedLeft = review.findings.filter(finding => finding.code === 'frame_direction').length;
    return [{
      name: file.name, digest: file.digest, ...(file.projectId && { projectId: file.projectId }),
      faults, more: Math.max(0, review.counts.fault - (found.length - unique.length) - faults.length),
      ...(review.design && { designSource: review.design.source }),
      ...(review.checks.file === 'not_checked' && { unchecked: true as const }),
      ...(framedLeft && { framedLeft }),
    }];
  });
}

const ITEMS: Record<HyperWordDesignItem, string> = {
  pictures: 'pictures (such as a logo)', shapes: 'shapes and lines', headers: 'page headers', footers: 'page footers',
  tables: 'tables', frames: 'frames and text boxes', borders: 'borders', styles: 'text styles',
};

/** One fault in HyperTask's own English words (the renderer words the same data in the owner's language). */
function faultText(fault: HyperBotsFileCheck['faults'][number], check: HyperBotsFileCheck): string {
  if (fault.code.startsWith('page_')) return hyperWordPageFaultText(fault);
  if (fault.code === 'design_missing') {
    const item = ITEMS[fault.value as HyperWordDesignItem] ?? 'part of the design';
    return `It is missing the ${item} that the original, ${check.designSource ?? 'the attached file'}, has${fault.text ? ` (${fault.text})` : ''}.`;
  }
  if (fault.code === 'not_edited') return 'No changed copy of this attached file was made, so nothing in it was translated or changed.';
  if (fault.code === 'untranslated') return `Not translated: line ${fault.block ?? '?'} "${fault.text ?? ''}".`;
  if (fault.code === 'frame_changed') return `Line ${fault.block || '?'} changed the original's fixed text "${fault.value ?? ''}"${fault.text ? `: "${fault.text}"` : ''}.`;
  if (fault.code === 'placeholder') return `Line ${fault.block || '?'} is still an unfilled template blank${fault.text ? ` "${fault.text}"` : ''}.`;
  return `A problem on line ${fault.block || '?'}${fault.text ? ` "${fault.text}"` : ''}.`;
}

/** The line under a reply for a Word file built anew while an attached Word file has a logo or layout it lacks (English). */
export function hyperBotNewDocumentText(check: HyperBotsFileCheck): string {
  return `${check.name} is a new document. ${check.newFrom ?? 'The attached file'} itself was not changed, and the new file does not carry its logo or layout.`;
}

/** The notice for translated lines in frames that kept left-to-right paragraph direction (English). */
export function hyperBotFramedLeftText(check: HyperBotsFileCheck): string {
  const count = check.framedLeft ?? 0;
  return `In ${check.name}, ${count === 1 ? '1 line sits' : `${count} lines sit`} in a frame and kept left-to-right paragraph direction, so Word keeps the frame in place. Their Hebrew text still reads right to left.`;
}

/**
 * HyperTask's own message for a reply that hands over a Word file with faults (English; the renderer shows the same
 * from `fileChecks` in the owner's language). The model's prose is kept apart as its draft.
 */
export function hyperBotFileCheckText(checks: readonly HyperBotsFileCheck[]): string {
  const marked = checks.some(check => check.faults.some(fault => fault.code !== 'not_edited'));
  const lines = [marked
    ? 'HyperTask checked the Word files of this answer and found problems. A file with problems is attached marked for your review.'
    : 'HyperTask checked this answer: no changed copy of the attached Word file was saved.'];
  for (const check of checks.filter(row => row.faults.length)) {
    lines.push('', `${check.name}:`, ...check.faults.map(fault => `- ${faultText(fault, check)}`));
    if (check.more) lines.push(`- ${check.more} more ${check.more === 1 ? 'problem' : 'problems'}.`);
  }
  for (const check of checks.filter(row => !row.faults.length && row.unchecked)) lines.push('', `HyperTask could not check ${check.name}. Check it before you use it.`);
  for (const check of checks.filter(row => row.framedLeft)) lines.push('', hyperBotFramedLeftText(check));
  for (const check of checks.filter(row => row.newFrom)) lines.push('', hyperBotNewDocumentText(check));
  return lines.join('\n');
}
