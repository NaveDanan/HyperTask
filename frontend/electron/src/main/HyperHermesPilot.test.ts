import { mkdtemp, readFile, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runHyperHermesPilot } from './HyperHermesPilot';
import { hyperHermesConfig, hyperHermesEnvironment, HyperHermesRoute } from './HyperHermesRuntime';

const client = vi.hoisted(() => ({
  stage: vi.fn(), dispatch: vi.fn(), reconcile: vi.fn(), cancel: vi.fn(), gateway: vi.fn(),
  render: vi.fn(), setup: vi.fn(),
}));
vi.mock('./HyperHermesRuntime', async importOriginal => ({
  ...await importOriginal<typeof import('./HyperHermesRuntime')>(),
  createHyperHermesRuntime: client.setup,
}));
vi.mock('./HyperHermesKanban', () => ({ createHyperHermesKanban: () => client }));
vi.mock('./HyperHermesReport', async importOriginal => ({
  ...await importOriginal<typeof import('./HyperHermesReport')>(), renderHyperHermesReport: client.render,
}));

const route = { model: 'pilot-model', contextWindow: 120_000, port: 8000 };
const input = { revision: 'week-1', language: 'en', route, projects: [{ id: 'a', name: 'A', summary: 'Ready' }] };
const done = { cards: [{ id: 'a', attemptId: 1 }], results: { workers: ['{}'], verifier: '{}', writer: '{}' } };
let directory: string;
const run = (command: Parameters<typeof runHyperHermesPilot>[0]) =>
  runHyperHermesPilot(command, '/test', directory, command === 'submit' ? input : undefined);

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'hermes-pilot-'));
  vi.resetAllMocks();
  client.setup.mockResolvedValue({ gateway: client.gateway });
  client.stage.mockResolvedValue({ cards: [{ id: 'a' }] });
  client.reconcile.mockResolvedValue(done);
  client.render.mockResolvedValue(Buffer.from('validated draft'));
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

it('requires at least 120k on every role and strips ambient credentials and tool settings', () => {
  for (const contextWindow of [undefined, 119_999, 120000.1, Infinity]) {
    expect(HyperHermesRoute.safeParse({ ...route, contextWindow }).success).toBe(false);
  }
  for (const owner of [true, false]) {
    const config = hyperHermesConfig(route, owner);
    expect(config.model.context_length).toBe(120000);
    expect(config.kanban.dispatch_profiles).toHaveLength(owner ? 3 : 0);
    expect(config.platform_toolsets.cli).toEqual([]);
    expect(config.plugins.auto_apply).toBe(false);
    expect(config.security.allow_lazy_installs).toBe(false);
    expect(config.gateway.multiplex_profiles).toBe(true);
  }
  const env = hyperHermesEnvironment('private', 'scratch', {
    HERMES_HOME: 'personal', OPENAI_API_KEY: 'dummy', PYTHONPATH: 'untrusted', OTEL_EXPORTER_OTLP_ENDPOINT: 'external',
  });
  expect(env.HERMES_HOME).toBe('private');
  expect(JSON.stringify(env)).not.toMatch(/personal|dummy|untrusted|external/);
});

it('recovers acknowledgement loss with one key, then uses the receipt after interrupted dispatch', async () => {
  client.stage.mockRejectedValueOnce(new Error('ack'));
  client.dispatch.mockRejectedValueOnce(new Error('dispatch'));
  await expect(run('submit')).rejects.toThrow('ack');
  await expect(run('submit')).rejects.toThrow('dispatch');
  await expect(run('submit')).resolves.toEqual({ status: 'queued', cards: 1 });
  expect(client.stage).toHaveBeenCalledTimes(2);
  expect(client.stage.mock.calls[0][0].submissionKey).toBe(client.stage.mock.calls[1][0].submissionKey);
  await expect(runHyperHermesPilot('submit', '/test', directory, { ...input, revision: 'week-2' }))
    .rejects.toThrow('new pilot directory');
});

it('cancels an incomplete admission without trying to start a broken runtime again', async () => {
  client.setup.mockRejectedValue(new Error('missing installation'));
  await expect(run('submit')).rejects.toThrow('missing installation');
  await expect(run('cancel')).resolves.toEqual({ status: 'cancelled' });
  await expect(run('submit')).rejects.toThrow('cancelled');
  expect(client.setup).toHaveBeenCalledOnce();
  expect(client.cancel).not.toHaveBeenCalled();
});

it('persists cancellation before trying to retire cards and refuses late delivery', async () => {
  await run('submit');
  client.cancel.mockRejectedValueOnce(new Error('offline'));
  await expect(run('cancel')).rejects.toThrow('offline');
  for (const command of ['submit', 'collect', 'gateway'] as const) {
    await expect(run(command)).rejects.toThrow('cancelled');
  }
  expect(client.gateway).not.toHaveBeenCalled();
  expect(client.render).not.toHaveBeenCalled();
  await expect(run('cancel')).resolves.toEqual({ status: 'cancelled' });
});

it('blocks a changed attempt during rendering', async () => {
  await run('submit');
  client.reconcile.mockResolvedValueOnce(done).mockResolvedValueOnce({ ...done, cards: [{ id: 'a', attemptId: 2 }] });
  await expect(run('collect')).rejects.toThrow('board changed');
  await expect(readFile(join(directory, 'weekly-report.pptx'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('distinguishes pending work from unusable completion records', async () => {
  await run('submit');
  client.reconcile.mockResolvedValueOnce({ cards: [{ id: 'a', status: 'ready' }], results: null })
    .mockResolvedValueOnce({ cards: [{ id: 'a', status: 'done' }], results: null });
  await expect(run('collect')).resolves.toMatchObject({ status: 'pending' });
  await expect(run('collect')).rejects.toThrow('lack usable evidence');
  expect(client.render).not.toHaveBeenCalled();
});

it('refuses a conflicting draft and recovers the original staged bytes without rendering twice', async () => {
  await run('submit');
  const output = join(directory, 'weekly-report.pptx');
  await writeFile(output, 'user file');
  await expect(run('collect')).rejects.toThrow('replacing');
  expect(await readFile(output, 'utf8')).toBe('user file');
  await unlink(output);
  await expect(run('collect')).resolves.toEqual({ status: 'complete', draft: output });
  expect(await readFile(output, 'utf8')).toBe('validated draft');
  expect(client.render).toHaveBeenCalledOnce();
  await writeFile(output, 'user edit');
  await expect(run('collect')).rejects.toThrow('draft changed');
});

it('rejects a preexisting non-pilot home before running the CLI', async () => {
  await writeFile(join(directory, 'secret'), 'personal');
  await expect(run('submit')).rejects.toThrow('empty directory');
  expect(client.stage).not.toHaveBeenCalled();
});
