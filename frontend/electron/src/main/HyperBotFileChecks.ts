import type { HyperBotsFileCheck } from '@shared/HyperBots';
import type { HyperBotsApprovalRecord } from './HyperBotsStore';
import type { HyperWordReviewReceipt } from './HyperWordReview';
import type { HyperWordDesignItem } from './HyperWordDesign';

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
const same = (a: string, b: string) => a.normalize().toLowerCase() === b.normalize().toLowerCase();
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
  const inputs: { name: string; projectId?: string; output?: string }[] = [];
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
      for (const name of names) inputs.push({ name, projectId: typeof args.projectId === 'string' ? args.projectId : undefined, output: file.digest });
    }
  }
  return delivered.flatMap(file => {
    const review = receipts.get(file.digest + '\0' + file.name);
    if (!review || !/\.docx$/i.test(file.name)) return [];
    const step = inputs.some(input => same(input.name, file.name) && (input.projectId ?? '') === (file.projectId ?? '') && input.output !== file.digest);
    if ((which === 'answer' && step) || (which === 'steps' && !step)) return [];
    // Each field within what the stored message keeps (HyperBotsStore), so a long list of missing styles is cut, not lost.
    const faults = review.findings.filter(finding => finding.level === 'fault').slice(0, HYPER_BOT_FILE_CHECK_FAULTS).map(finding => ({
      code: finding.code.slice(0, 40), ...(finding.block && { block: finding.block.slice(0, 20) }),
      ...(finding.text && { text: cut(finding.text) }), ...(finding.value && { value: cut(finding.value) }),
    }));
    return [{
      name: file.name, digest: file.digest, ...(file.projectId && { projectId: file.projectId }),
      faults, more: Math.max(0, review.counts.fault - faults.length),
      ...(review.design && { designSource: review.design.source }),
      ...(review.checks.file === 'not_checked' && { unchecked: true as const }),
    }];
  });
}

const ITEMS: Record<HyperWordDesignItem, string> = {
  pictures: 'pictures (such as a logo)', shapes: 'shapes and lines', headers: 'page headers', footers: 'page footers',
  tables: 'tables', frames: 'frames and text boxes', borders: 'borders', styles: 'text styles',
};

/** One fault in HyperTask's own English words (the renderer words the same data in the owner's language). */
function faultText(fault: HyperBotsFileCheck['faults'][number], check: HyperBotsFileCheck): string {
  if (fault.code === 'design_missing') {
    const item = ITEMS[fault.value as HyperWordDesignItem] ?? 'part of the design';
    return `It is missing the ${item} that the original, ${check.designSource ?? 'the attached file'}, has${fault.text ? ` (${fault.text})` : ''}.`;
  }
  if (fault.code === 'not_edited') return 'No changed copy of this attached file was made, so nothing in it was translated or changed.';
  if (fault.code === 'untranslated') return `Not translated: line ${fault.block ?? '?'} "${fault.text ?? ''}".`;
  return `A problem on line ${fault.block || '?'}${fault.text ? ` "${fault.text}"` : ''}.`;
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
  return lines.join('\n');
}
