import { describe, expect, it, vi } from 'vitest';
import type { HyperArtifactBridge } from './HyperArtifactBridge';
import type { HyperBotsApprovalRecord } from './HyperBotsStore';
import { hyperBotFileCheckText, hyperBotFileChecks } from './HyperBotFileChecks';
import { HYPER_WORD_PAGES_TIMEOUT_S, hyperWordPageLosses, hyperWordPages } from './HyperWordPages';
import { hyperWordReviewWith, type HyperWordReviewReceipt } from './HyperWordReview';

const clean: HyperWordReviewReceipt = {
  version: 1, status: 'checked', sha256: 'abc',
  checks: { request: 'not_checked', file: 'checked', pages: 'not_checked' },
  counts: { fault: 0, unsure: 0, note: 0 }, findings: [], more: 0, nextStep: 'The file reads cleanly.',
};
const lostDesign = {
  ok: true, version: 1, checked: true, renderer: 'microsoft-office', pages: { source: 1, result: 1 },
  counts: { fault: 2, unsure: 1 },
  findings: [
    { level: 'fault', code: 'page_border_lost', page: null, message: 'The page border of the original is gone.', value: 'border' },
    { level: 'fault', code: 'page_blank', page: 2, message: 'Page 2 is blank.' },
    { level: 'unsure', code: 'page_size_changed', page: null, message: 'Its page size differs.', value: '595x842/612x792' },
  ],
};

function bridgeAnswering(answer: () => unknown) {
  const runArtifactCli = vi.fn(async (_cli: string[], _options: unknown) => answer());
  return { bridge: { runArtifactCli } as unknown as HyperArtifactBridge, runArtifactCli };
}

const look = (bridge: HyperArtifactBridge, receipt = clean, signal = new AbortController().signal) =>
  hyperWordPages({ bridge, candidate: 'C:/staging/out-letter.docx', source: 'C:/staging/in-0-letter.docx', cwd: 'C:/staging', signal }, receipt);

describe('hyperWordPages', () => {
  it('adds the page faults to the receipt, first, and marks the file for review', async () => {
    const { bridge, runArtifactCli } = bridgeAnswering(() => ({ ok: true, data: lostDesign }));
    const receipt = await look(bridge);
    expect(runArtifactCli).toHaveBeenCalledWith(
      ['docx', 'pages', '--input', 'C:/staging/out-letter.docx', '--source', 'C:/staging/in-0-letter.docx', '--timeout', String(HYPER_WORD_PAGES_TIMEOUT_S)],
      expect.objectContaining({ cwd: 'C:/staging', timeoutMs: (HYPER_WORD_PAGES_TIMEOUT_S + 30) * 1000 }),
    );
    expect(receipt).toMatchObject({
      status: 'needs_review', checks: { file: 'checked', pages: 'needs_review' }, counts: { fault: 2, unsure: 1 },
      pages: { looked: true, renderer: 'microsoft-office' },
    });
    expect(receipt.findings.map(finding => [finding.level, finding.code, finding.value])).toEqual([
      ['fault', 'page_border_lost', 'border'], ['fault', 'page_blank', '2'], ['unsure', 'page_size_changed', '595x842/612x792'],
    ]);
    expect(receipt.nextStep).toMatch(/rendered pages show faults a reader would see/);
  });

  it('keeps the file\'s own faults and the ten-finding limit', async () => {
    const fileFaults = Array.from({ length: 10 }, (_, index) => ({ level: 'unsure' as const, code: 'placeholder', block: `b${index}`, part: 'word/document.xml', text: 'NAME', message: 'A blank.' }));
    const { bridge } = bridgeAnswering(() => ({ ok: true, data: lostDesign }));
    const receipt = await look(bridge, { ...clean, status: 'needs_review', checks: { ...clean.checks, file: 'needs_review' }, counts: { fault: 0, unsure: 10, note: 0 }, findings: fileFaults });
    expect(receipt.findings).toHaveLength(10);
    expect(receipt.findings.slice(0, 2).map(finding => finding.code)).toEqual(['page_border_lost', 'page_blank']);
    expect(receipt.more).toBe(3);
    expect(receipt.counts).toEqual({ fault: 2, unsure: 11, note: 0 });
  });

  it('says the pages were looked at and found as the original\'s, without changing the rest', async () => {
    const { bridge } = bridgeAnswering(() => ({ ok: true, data: { ...lostDesign, renderer: 'libreoffice', counts: { fault: 0, unsure: 0 }, findings: [] } }));
    const receipt = await look(bridge);
    expect(receipt).toEqual({ ...clean, checks: { ...clean.checks, pages: 'checked' }, pages: { looked: true, renderer: 'libreoffice' }, nextStep: 'The file reads cleanly. This checks how it is written, not its wording or meaning.' });
  });

  it('says the pages were not looked at, and why, and never throws', async () => {
    const answers: [unknown, string][] = [
      [{ ok: true, data: { ok: true, version: 1, checked: false, reason: 'no_renderer' } }, 'Neither Microsoft Word nor LibreOffice is available here.'],
      [{ ok: true, data: { ok: true, version: 1, checked: false, reason: 'render_failed' } }, 'The pages could not be rendered.'],
      [{ ok: true, data: { ok: true, version: 1, checked: false, reason: 'timeout' } }, 'Rendering the pages took too long.'],
      [{ ok: false, code: 'timeout', error: 'Artifact command timed out.', timedOut: true }, 'Rendering the pages took too long.'],
      [{ ok: false, code: 'unexpected_error', error: 'KeyError' }, 'The page check failed.'],
      [{ ok: true, data: { ok: true } }, 'The page check gave no usable result.'],
    ];
    for (const [answer, reason] of answers) {
      const receipt = await look(bridgeAnswering(() => answer).bridge);
      expect(receipt).toMatchObject({ status: 'checked', checks: { pages: 'not_checked' }, findings: [], pages: { looked: false, reason } });
      expect(receipt.nextStep).toContain(`Its pages were not looked at (${reason})`);
    }
    const thrown = await look(bridgeAnswering(() => { throw new Error('spawn failed'); }).bridge);
    expect(thrown.pages).toEqual({ looked: false, reason: 'The page check failed.' });
  });

  it('keeps the saved file when the owner stops the run during the look', async () => {
    const controller = new AbortController();
    const { bridge } = bridgeAnswering(() => { controller.abort(); return { ok: false, code: 'aborted', error: 'cancelled', aborted: true }; });
    const receipt = await look(bridge, clean, controller.signal);
    expect(receipt.pages).toEqual({ looked: false, reason: 'The run was stopped before the pages were looked at.' });
  });

  it('keeps a page loss through the file checks that follow, however many lines they find untranslated', async () => {
    const { bridge } = bridgeAnswering(() => ({ ok: true, data: lostDesign }));
    const draft = await look(bridge);
    const untranslated = Array.from({ length: 12 }, (_, index) => ({ level: 'fault' as const, code: 'untranslated', block: `b${index}`, part: 'word/document.xml', text: 'Dear reader', message: 'Not translated.' }));
    const checked = hyperWordReviewWith(draft, 'abc', { findings: untranslated, translation: { language: 'he', notDone: untranslated.map(row => row.block), notDoneCount: 12 } });
    expect(checked.findings).toHaveLength(10);
    expect(hyperWordPageLosses(checked).map(finding => finding.code)).toEqual(['page_border_lost']);
    expect(checked.findings.slice(0, 2).map(finding => finding.code)).toEqual(['page_border_lost', 'page_blank']);
  });

  it('carries a draft\'s text off the page only while the edit of it still has text off the page', () => {
    const off = { level: 'fault' as const, code: 'page_text_off', block: '', part: 'page 1', text: '', message: 'Text off.', value: '1' };
    const draft = { ...clean, findings: [off] };
    const still = { ...clean, findings: [{ ...off, level: 'unsure' as const, code: 'page_text_off_still' }] };
    expect(hyperWordPageLosses(draft, still)).toEqual([off]);
    expect(hyperWordPageLosses(draft, clean)).toEqual([]);
    expect(hyperWordPageLosses(draft)).toEqual([]);
  });

  it('puts the page faults in HyperTask\'s own reply text', async () => {
    const { bridge } = bridgeAnswering(() => ({ ok: true, data: lostDesign }));
    const review = await look(bridge);
    const approval = {
      tool: 'bot_artifact_edit', status: 'done', args: { inputName: 'letter.docx' },
      result: JSON.stringify({ file: { name: 'letter-he.docx', digest: 'd1' }, review }),
    } as unknown as HyperBotsApprovalRecord;
    const checks = hyperBotFileChecks([approval], [{ name: 'letter-he.docx', digest: 'd1' }]);
    expect(checks[0]!.faults.map(fault => fault.code)).toEqual(['page_border_lost', 'page_blank']);
    const text = hyperBotFileCheckText(checks);
    expect(text).toContain('- Its pages lost the page border of the original.');
    expect(text).toContain('- Page 2 is blank.');
  });
});
