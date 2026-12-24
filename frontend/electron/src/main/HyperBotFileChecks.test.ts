import { describe, expect, it } from 'vitest';
import { hyperBotFileChecks } from './HyperBotFileChecks';
import type { HyperBotsApprovalRecord } from './HyperBotsStore';

/** A done file call of a run that saved `file`, with a clean review receipt. */
const saved = (tool: string, args: Record<string, unknown>, file: { name: string; digest: string; projectId?: string },
  findings: { level: string; code: string; block?: string; text?: string; value?: string }[] = [], faultCount = findings.length) => ({
  tool, status: 'done', args,
  result: JSON.stringify({ file, review: { version: 1, findings, counts: { fault: faultCount, unsure: 0, note: 0 }, checks: { file: 'checked' } } }),
}) as unknown as HyperBotsApprovalRecord;
const names = (checks: ReturnType<typeof hyperBotFileChecks>) => checks.map(check => `${check.projectId ?? 'bot'}/${check.name}`);

describe('hyperBotFileChecks: which handed-over Word files were only steps to the answer', () => {
  const draft = { name: 'draft.docx', digest: 'd1' };
  const merged = { name: 'merged.docx', digest: 'm1', projectId: 'p1' };
  const merge = saved('bot_artifact_edit', { action: 'merge', format: 'docx', inputNames: ['draft.docx', 'letter.docx'], destination: 'project', projectId: 'p1', outputName: 'merged.docx' }, merged);

  it('takes a draft a later merge read as a step, in the folder the merge read it from', () => {
    const completed = [saved('bot_create_file', { name: 'draft.docx', format: 'docx' }, draft), merge];
    expect(names(hyperBotFileChecks(completed, [merged, draft]))).toEqual(['p1/merged.docx']);
    expect(names(hyperBotFileChecks(completed, [merged, draft], 'steps'))).toEqual(['bot/draft.docx']);
  });

  it('does not take a project file of the same name saved after the merge as its step', () => {
    // The merge into the project read the bot folder's draft: the project had no draft.docx yet.
    const later = { name: 'draft.docx', digest: 'd2', projectId: 'p1' };
    const completed = [saved('bot_create_file', { name: 'draft.docx', format: 'docx' }, draft), merge,
      saved('bot_create_file', { name: 'draft.docx', format: 'docx', destination: 'project', projectId: 'p1' }, later)];
    expect(names(hyperBotFileChecks(completed, [merged, later]))).toEqual(['p1/merged.docx', 'p1/draft.docx']);
  });

  it('takes a merged draft a cleanup left byte for byte the same as a step of it', () => {
    const clean = { name: 'clean.docx', digest: 'm1', projectId: 'p1' };
    const completed = [merge, saved('bot_artifact_edit', { action: 'comments_strip', format: 'docx', inputName: 'merged.docx', destination: 'project', projectId: 'p1' }, clean)];
    expect(names(hyperBotFileChecks(completed, [merged, clean]))).toEqual(['p1/clean.docx']);
  });

  it('lists a fault two originals share once, and does not count the copy as one more', () => {
    const border = { level: 'fault', code: 'design_missing', block: '', text: '1 → 0', value: 'borders' };
    const header = { level: 'fault', code: 'design_missing', block: '', text: '1 → 0', value: 'headers' };
    const [check] = hyperBotFileChecks([saved('bot_artifact_edit', { action: 'merge', format: 'docx', inputNames: ['a.docx', 'b.docx'] }, draft, [border, header, border], 4)], [draft]);
    expect(check?.faults.map(fault => fault.value)).toEqual(['borders', 'headers']);
    expect(check?.more).toBe(1);
  });

  it('does not take a draft saved again after the merge as its step', () => {
    const again = { name: 'draft.docx', digest: 'd2' };
    const completed = [saved('bot_create_file', { name: 'draft.docx', format: 'docx' }, draft), merge,
      saved('bot_create_file', { name: 'draft.docx', format: 'docx' }, again)];
    expect(names(hyperBotFileChecks(completed, [merged, again]))).toEqual(['p1/merged.docx', 'bot/draft.docx']);
  });
});
