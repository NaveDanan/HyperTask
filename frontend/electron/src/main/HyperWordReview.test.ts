import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HyperArtifactBridge } from './HyperArtifactBridge';
import { hyperBotsStoredResult } from './HyperAgentOutput';
import { HYPER_WORD_REVIEW_MAX_FINDINGS, HYPER_WORD_REVIEW_TIMEOUT_MS, hyperWordReview, type HyperWordReviewReceipt } from './HyperWordReview';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

function staged() {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hypertask-word-review-test-'));
  dirs.push(dir);
  const candidate = path.join(dir, 'out-letter.docx');
  fs.writeFileSync(candidate, 'made-up bytes');
  return { dir, candidate, sha256: crypto.createHash('sha256').update('made-up bytes').digest('hex') };
}

const fault = { level: 'fault', code: 'split_number', block: 'b1', part: 'word/document.xml', text: 'Town, 16 March 2026', value: '2026', message: 'The number "2026" is written partly right-to-left and partly left-to-right.' };

function bridgeAnswering(answer: (cli: string[]) => unknown) {
  const runArtifactCli = vi.fn(async (cli: string[], _options: unknown) => answer(cli));
  return { bridge: { runArtifactCli } as unknown as HyperArtifactBridge, runArtifactCli };
}

const review = (bridge: HyperArtifactBridge, at: ReturnType<typeof staged>, signal = new AbortController().signal) =>
  hyperWordReview({ bridge, candidate: at.candidate, sources: [path.join(at.dir, 'in-0-letter.docx')], mode: 'fill', cwd: at.dir, signal });

describe('hyperWordReview', () => {
  it('turns the runtime answer into a receipt for the staged bytes, with its own time limit', async () => {
    const at = staged();
    const { bridge, runArtifactCli } = bridgeAnswering(() => ({ ok: true, data: {
      ok: true, version: 1, sha256: at.sha256, checks: { request: 'not_checked', file: 'needs_review', pages: 'not_checked' },
      counts: { fault: 1, unsure: 0, note: 0 }, findings: [fault], more: 0,
    } }));
    const receipt = await review(bridge, at);
    expect(runArtifactCli).toHaveBeenCalledWith(
      ['docx', 'review', '--input', at.candidate, '--source', path.join(at.dir, 'in-0-letter.docx'), '--mode', 'fill'],
      expect.objectContaining({ cwd: at.dir, timeoutMs: HYPER_WORD_REVIEW_TIMEOUT_MS }),
    );
    expect(receipt).toMatchObject({ version: 1, status: 'needs_review', sha256: at.sha256, findings: [fault], more: 0 });
    expect(receipt.nextStep).toMatch(/Correct them once with an exact replace on the saved file under a new name/);
  });

  it('says "not checked", and never throws, when the review crashes, times out, answers for other bytes or is missing', async () => {
    const at = staged();
    const answers: unknown[] = [
      { ok: false, code: 'unexpected_error', error: 'KeyError: b9' },
      { ok: false, code: 'timeout', error: 'Artifact command timed out after 60s.', timedOut: true },
      { ok: true, data: { ok: true, version: 1, sha256: 'other', checks: { file: 'checked' }, findings: [] } },
      { ok: true, data: { ok: true, replacements: 1 } },
    ];
    const reasons = [];
    for (const answer of answers) {
      const receipt = await review(bridgeAnswering(() => answer).bridge, at);
      expect(receipt).toMatchObject({ status: 'not_checked', sha256: at.sha256, checks: { request: 'not_checked', file: 'not_checked', pages: 'not_checked' }, findings: [] });
      expect(receipt.nextStep).toMatch(/could not review it/);
      reasons.push(receipt.reason);
    }
    expect(reasons).toEqual(['The review failed: KeyError: b9', 'The review timed out.', 'The review gave no usable result.', 'The review gave no usable result.']);
    const thrown = await review(bridgeAnswering(() => { throw new Error('spawn failed'); }).bridge, at);
    expect(thrown).toMatchObject({ status: 'not_checked', reason: 'The review failed: spawn failed' });
  });

  it('stops when the owner stops the run', async () => {
    const at = staged();
    const controller = new AbortController();
    const { bridge } = bridgeAnswering(() => { controller.abort(); return { ok: false, code: 'aborted', error: 'cancelled', aborted: true }; });
    await expect(review(bridge, at, controller.signal)).rejects.toThrow();
  });

  it('keeps at most ten findings and counts the rest', async () => {
    const at = staged();
    const findings = Array.from({ length: 12 }, (_, index) => ({ ...fault, level: 'unsure', code: 'placeholder', block: `b${index + 1}` }));
    const { bridge } = bridgeAnswering(() => ({ ok: true, data: {
      ok: true, version: 1, sha256: at.sha256, checks: { request: 'not_checked', file: 'needs_review', pages: 'not_checked' },
      counts: { fault: 0, unsure: 15, note: 0 }, findings, more: 3,
    } }));
    const receipt = await review(bridge, at);
    expect(receipt.findings).toHaveLength(HYPER_WORD_REVIEW_MAX_FINDINGS);
    expect(receipt.more).toBe(5);
    expect(receipt.nextStep).toMatch(/do not edit the file again for these items/);
  });
});

describe('the review receipt in a long tool result', () => {
  const receipt: HyperWordReviewReceipt = {
    version: 1, status: 'needs_review', sha256: 'a'.repeat(64),
    checks: { request: 'not_checked', file: 'needs_review', pages: 'not_checked' },
    counts: { fault: 10, unsure: 0, note: 0 },
    findings: Array.from({ length: 10 }, (_, index) => ({ ...fault, level: 'fault' as const, block: `b${index + 1}`, text: 'ש'.repeat(80) })),
    more: 4, nextStep: 'Correct them once.',
  };

  it('survives when the result is cut down to its saved file', () => {
    const stored = JSON.parse(hyperBotsStoredResult('bot_artifact_edit', {
      file: { name: 'letter-v2.docx' }, changed: { summary: 'x'.repeat(30_000) }, result: { blocks: 'y'.repeat(40_000) }, review: receipt, warnings: [],
    }));
    expect(stored.review).toEqual(receipt);
    expect(stored.file).toEqual({ name: 'letter-v2.docx' });
  });

  it('survives when a long result keeps its structure and only its longest fields are cut', () => {
    const stored = JSON.parse(hyperBotsStoredResult('bot_artifact_inspect', {
      items: Array.from({ length: 400 }, (_, index) => ({ id: index, text: 'z'.repeat(80) })), review: receipt,
    }));
    expect(stored.resultTruncated).toBeTruthy();
    expect(stored.review).toEqual(receipt);
  });
});
