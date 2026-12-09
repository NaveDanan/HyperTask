import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { HyperOutlookTrace } from './HyperOutlookTrace';

it('rotates a full trace file once to <file>.old, so a forgotten trace stays bounded', ({ onTestFinished }) => {
  const folder = mkdtempSync(join(tmpdir(), 'HyperTask-Outlook-trace-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'trace.jsonl');
  // An earlier run already filled most of the file.
  writeFileSync(file, 'x'.repeat(900) + '\n');
  const trace = new HyperOutlookTrace(file, 1000);
  for (let i = 0; i < 40; i++) trace.record({ op: 'status', caller: 'test', queued: 0, sent: 0 }, 'ok');
  expect(statSync(file).size).toBeLessThanOrEqual(1000);
  expect(statSync(file + '.old').size).toBeLessThanOrEqual(1000);
  for (const line of readFileSync(file, 'utf8').trim().split('\n')) expect(JSON.parse(line)).toMatchObject({ op: 'status', outcome: 'ok' });
});
