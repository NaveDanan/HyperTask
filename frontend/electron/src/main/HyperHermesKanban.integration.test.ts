/** Opt in with an absolute HYPER_HERMES_KANBAN_TEST_EXE pointing at v1.0.8. No gateway or provider. */
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { expect, it } from 'vitest';
import { createHyperHermesKanban } from './HyperHermesKanban';

const executable = process.env.HYPER_HERMES_KANBAN_TEST_EXE;

it.skipIf(!executable)('recovers a lost create, gates the report and retires the real Hermes graph', async () => {
  if (!executable || !isAbsolute(executable)) throw new Error('Expected an absolute Hermes executable path');
  const home = await mkdtemp(join(tmpdir(), 'hyper-hermes-kanban-'));
  const board = 'hyper-synthetic';
  const env = {
    SystemRoot: process.env.SystemRoot, PATH: process.platform === 'win32' ? join(process.env.SystemRoot!, 'System32') : '/usr/bin:/bin',
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home, TMPDIR: home,
    HERMES_HOME: home, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1',
  };
  const run = (args: string[], input?: string) => new Promise<string>((resolve, reject) => {
    const child = execFile(executable, args, { cwd: home, env, timeout: 60_000, windowsHide: true },
      (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin!.end(input);
  });
  const cli = (...args: string[]) => run(['kanban', '--board', board, ...args]);
  const plan = {
    submissionKey: 'weekly-1',
    packets: [{ id: 'packet-1', body: 'Synthetic שבוע\n--help' }, { id: 'packet-2', body: 'Synthetic second topic' }],
    verifierBody: 'Check both.', writerBody: 'Draft the verified report.',
    profiles: { worker: 'hyper-collector', verifier: 'hyper-review', writer: 'hyper-writer' },
  };
  try {
    await cli('boards', 'create', board);
    const interrupted = createHyperHermesKanban(async (args, input) => {
      const stdout = await run(args, input);
      if (args.includes('create')) throw new Error('Lost acknowledgement');
      return stdout;
    }, board);
    await expect(interrupted.stage(plan)).rejects.toThrow();
    const original = JSON.parse(await cli('list', '--json'));
    expect(original).toMatchObject([{ status: 'blocked', body: plan.packets[0].body }]);
    const client = createHyperHermesKanban(run, board);
    const receipt = await client.stage(plan);
    const [first, second, verifier, writer] = receipt.cards;
    expect(first.id).toBe(original[0].id);
    expect(JSON.parse(await cli('list', '--json'))).toMatchObject(Array(4).fill({ status: 'blocked' }));
    await client.dispatch(JSON.parse(JSON.stringify(receipt)));
    const progress = await client.reconcile(receipt);
    expect(progress.cards.map(card => card.status)).toEqual(['ready', 'ready', 'todo', 'todo']);
    expect(progress.results).toBeNull();
    // Act as synthetic workers via the public CLI. Only constant fixture values go in test argv.
    await expect(cli('complete', verifier.id, '--summary', 'early')).rejects.toThrow();
    await cli('complete', second.id, '--summary', 'second');
    await cli('complete', first.id, '--summary', 'first');
    await cli('complete', verifier.id, '--summary', 'verified');
    await cli('complete', writer.id, '--summary', 'draft');
    expect((await client.reconcile(receipt)).results).toEqual({
      workers: ['first', 'second'], verifier: 'verified', writer: 'draft',
    });
    await client.cancel(receipt);
    await expect(client.stage(plan)).rejects.toThrow();
    expect(JSON.parse(await cli('list', '--archived', '--json'))).toMatchObject(Array(4).fill({ status: 'archived' }));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, 600_000);
