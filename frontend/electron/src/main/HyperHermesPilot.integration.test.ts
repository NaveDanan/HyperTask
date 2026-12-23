import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect } from 'vitest';
import { runHyperHermesPilot } from './HyperHermesPilot';
import { createHyperHermesRuntime } from './HyperHermesRuntime';
import { planHyperHermesReport } from './HyperHermesReport';

const source = process.env.HYPER_HERMES_TEST_SOURCE;

it('refuses implicit dotenv credentials before invoking Hermes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hyper-hermes-credentials-'));
  try {
    await writeFile(join(root, '.env'), 'KEY=dummy');
    await expect(createHyperHermesRuntime(root, join(root, 'job'), {
      model: 'pilot-model', contextWindow: 120000, port: 8000,
    })).rejects.toThrow('without .env');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.skipIf(!source)('stages and collects a real board with synthetic answers and no provider', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hyper-hermes-report-'));
  const snapshot = {
    revision: 'pilot', language: 'en',
    route: { model: 'pilot-model', contextWindow: 120000, port: 8000 },
    projects: [{ id: 'P-001', name: 'First', summary: 'Ready to test' }],
  };
  try {
    const submit = () => runHyperHermesPilot('submit', source!, directory, snapshot);
    expect(await submit()).toMatchObject({ status: 'queued', cards: 3 });
    expect(await submit()).toMatchObject({ status: 'queued', cards: 3 });
    const runtime = await createHyperHermesRuntime(source!, directory, snapshot.route);
    const cli = (...args: string[]) => runtime.run(['kanban', '--board', 'default', ...args]);
    const cards: { id: string; assignee: string }[] = JSON.parse(await cli('list', '--json'));
    expect(cards).toHaveLength(3);
    const { revision, digest } = planHyperHermesReport(snapshot.projects, snapshot.revision);
    for (const [assignee, evidence] of [
      ['hyper-collector', { packetId: 'packet-1', items: [{ id: 1, line: 1, text: 'Ready to test' }] }],
      ['hyper-review', { accepted: true, items: [[1, 1]] }],
      ['hyper-writer', { items: [[1, 1]] }],
    ] as const) {
      const card = cards.find(c => c.assignee === assignee)!;
      await cli('complete', card.id, '--summary', JSON.stringify({ revision, digest, ...evidence }));
    }
    const first = await runHyperHermesPilot('collect', source!, directory);
    expect(first.status).toBe('complete');
    expect((await readFile(join(directory, 'weekly-report.pptx'))).subarray(0, 2).toString()).toBe('PK');
    expect(await runHyperHermesPilot('collect', source!, directory)).toEqual(first);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 600_000);
