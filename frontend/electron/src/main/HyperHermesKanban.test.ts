import { describe, expect, it, vi } from 'vitest';
import { createHyperHermesKanban } from './HyperHermesKanban';

const plan = {
  submissionKey: 'owner/logical-run/revision-1',
  packets: [{ id: 'topic-a', body: 'First\n--archived' }, { id: 'topic-b', body: 'שלום' }],
  verifierBody: 'Cross-check both', writerBody: 'Draft report',
  profiles: { worker: 'collect', verifier: 'verify', writer: 'write' },
};

type Event = { kind: string; run_id: number | null; payload: Record<string, unknown> | null };
type Attempt = {
  id: number; status: string; outcome: string; profile: string; started_at: number; ended_at: number | null;
  summary: string | null; error: string | null;
};
type Detail = {
  task: { id: string; body: string; status: string; assignee: string; completed_at: number | null };
  parents: string[]; children: string[]; events: Event[]; runs: Attempt[]; latest_summary: string | null;
};

// Stateful responses for transport failures and races that the real CLI test cannot inject.
function fixture() {
  const rows: Detail[] = [];
  const run = vi.fn(async (args: string[], input?: string) => {
    expect(args.slice(0, 3)).toEqual(['kanban', '--board', 'default']);
    const flag = (name: string) => args[args.indexOf('--' + name) + 1];
    const find = (id: string) => rows.find(r => r.task.id === id)!;
    const [, , , verb, ...rest] = args;
    if (verb === 'unblock' || verb === 'archive') {
      for (const id of rest) {
        const row = find(id);
        const status = verb === 'archive' ? 'archived' : row.parents.length ? 'todo' : 'ready';
        row.task.status = status;
        row.events.push({ kind: verb === 'archive' ? 'archived' : 'unblocked', run_id: null, payload: null });
      }
      return 'human-readable output';
    }
    expect(args.at(-1)).toBe('--json');
    if (verb === 'list') {
      expect(args).toContain('--archived');
      return JSON.stringify(rows.map(r => r.task));
    }
    if (verb === 'show') return JSON.stringify(find(rest[0]));
    expect(verb).toBe('create');
    expect(flag('body-file')).toBe('-');
    expect(flag('idempotency-key')).toBe(flag('tenant') + '-' + rows.length);
    const task = {
      id: 't_' + String(rows.length + 1).padStart(8, '0'), title: rest[0], body: input!, assignee: flag('assignee'),
      status: flag('initial-status'), workspace_kind: flag('workspace'), tenant: flag('tenant'), created_by: flag('created-by'),
      project_id: null, model_override: null, provider_override: null, skills: [], completion_contract: 'local-only',
      completed_at: null, result: null,
    };
    const parents = args.flatMap((arg, i) => arg === '--parent' ? [args[i + 1]] : []);
    for (const id of parents) find(id).children.push(task.id);
    rows.push({ task, parents, children: [], latest_summary: null, runs: [], events: [
      { kind: 'created', run_id: null, payload: {} },
      { kind: 'blocked', run_id: null, payload: { reason: 'initial_status' } },
    ] });
    return JSON.stringify(task);
  });
  const client = createHyperHermesKanban(run, 'default');
  const commands = (verb: string) => run.mock.calls.filter(([args]) => args[3] === verb).map(([args]) => args.slice(4));
  return { rows, run, client, commands };
}

async function complete() {
  const f = fixture();
  const receipt = await f.client.stage(plan);
  await f.client.dispatch(receipt);
  f.rows.forEach((r, i) => {
    const id = i + 1;
    r.task.status = 'done';
    r.task.completed_at = id;
    r.latest_summary = 'summary' + id;
    r.runs.push({ id, status: 'done', outcome: 'completed', summary: r.latest_summary, profile: r.task.assignee,
      error: null, started_at: id, ended_at: id });
    r.events.push({ kind: 'completed', run_id: id, payload: {} });
  });
  return { ...f, receipt };
}

describe('Hermes snapshot board', () => {
  it('serializes identical submissions, stages only blocked scratch cards, and keeps bodies off argv and disk receipts', async () => {
    const { client, rows, run, commands } = fixture();
    const [receipt, duplicate] = await Promise.all([client.stage(plan), createHyperHermesKanban(run, 'default').stage(plan)]);
    expect(duplicate).toEqual(receipt);
    expect(rows).toHaveLength(4);
    const [a, b, verify, write] = receipt.cards.map(c => c.id);
    expect(new Set([a, b, verify, write]).size).toBe(4);
    expect(rows.map(r => r.parents)).toEqual([[], [], [a, b], [verify]]);
    expect(rows.map(r => r.task.status)).toEqual(Array(4).fill('blocked'));
    expect(commands('unblock')).toHaveLength(0);
    const exposed = JSON.stringify([run.mock.calls.map(([args]) => args), receipt]);
    for (const text of [plan.submissionKey, ...plan.packets.map(p => p.body), plan.verifierBody, plan.writerBody]) {
      expect(exposed).not.toContain(JSON.stringify(text).slice(1, -1));
    }
    expect(JSON.stringify(commands('create'))).not.toContain('topic-a');
    await expect(client.stage({ ...plan, writerBody: 'changed' })).rejects.toThrow(/conflict/);
    expect(commands('create')).toHaveLength(4);
  });

  it('checks the full original plan before filling a prefix left by an ambiguous create', async () => {
    const { run, rows, client } = fixture();
    const broken = createHyperHermesKanban(async (args, input) => {
      const result = await run(args, input);
      if (args[3] === 'create') throw new Error('private stderr');
      return result;
    }, 'default');
    await expect(broken.stage(plan)).rejects.toThrow(/outcome unknown/);
    await expect(client.stage({ ...plan, writerBody: 'different' })).rejects.toThrow(/conflict/);
    expect(rows).toHaveLength(1);
    const recovered = await client.stage(plan);
    expect(recovered.cards[0].id).toBe(rows[0].task.id);
    expect(rows).toHaveLength(4);
  });

  it.each(['blocked', 'scheduled'])('resumes partial unblock without changing a released %s worker', async status => {
    const { run, client, commands, rows } = fixture();
    const receipt = await client.stage(plan);
    const ids = receipt.cards.map(c => c.id).reverse();
    const interrupted = createHyperHermesKanban(async (args, input) => {
      if (args[3] !== 'unblock') return run(args, input);
      await run(args.slice(0, 7));
      throw new Error('interrupted');
    }, 'default');
    await expect(interrupted.dispatch(receipt)).rejects.toThrow(/unknown/);
    rows[1].task.status = status;
    await client.dispatch(JSON.parse(JSON.stringify(receipt)));
    expect(rows[1].task.status).toBe(status);
    rows[0].task.status = 'running';
    await client.dispatch(receipt);
    expect(commands('unblock')).toEqual([ids.slice(0, 3), ids.slice(3)]);
    rows[0].task.status = 'blocked';
    await client.dispatch(receipt);
    expect(commands('unblock')).toHaveLength(2);
  });

  it('confirms release by event if a worker immediately blocks again', async () => {
    const { run, rows, commands } = fixture();
    const client = createHyperHermesKanban(async (args, input) => {
      const result = await run(args, input);
      if (args[3] === 'unblock') {
        rows[0].task.status = 'blocked';
        rows[0].events.push({ kind: 'blocked', run_id: null, payload: { reason: 'needs_input' } });
      }
      return result;
    }, 'default');
    const receipt = await client.stage(plan);
    await client.dispatch(receipt);
    await client.dispatch(receipt);
    expect(commands('unblock')).toHaveLength(1);
    expect(rows[0].task.status).toBe('blocked');
  });

  it('rejects unsafe input, excessive context, duplicate packets and aliased roles before running Hermes', async () => {
    const { client, run } = fixture();
    expect(() => createHyperHermesKanban(run, '../other')).toThrow();
    for (const invalid of [
      { packets: [] }, { packets: Array(51).fill(plan.packets[0]) }, { packets: [plan.packets[0], plan.packets[0]] },
      { writerBody: 'א'.repeat(8193) }, { verifierBody: 'bad\0data' }, { profiles: { ...plan.profiles, writer: '--help' } },
      { profiles: { ...plan.profiles, verifier: 'collect' } },
    ]) await expect(client.stage({ ...plan, ...invalid })).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });

  it('rejects drift, duplicates, mismatched receipts, and malformed CLI replies before unblocking', async () => {
    const { client, run, rows, commands } = fixture();
    const receipt = await client.stage(plan);
    const swapped = structuredClone(receipt);
    swapped.cards[0].id = swapped.cards[1].id;
    await expect(client.dispatch(swapped)).rejects.toThrow();
    await expect(client.dispatch({ ...receipt, board: 'elsewhere' })).rejects.toThrow();
    rows.push(rows[0]);
    await expect(client.dispatch(receipt)).rejects.toThrow(/duplicate/);
    rows.pop();
    rows[2].parents.reverse();
    rows[2].parents.push(rows[1].task.id);
    await expect(client.dispatch(receipt)).rejects.toThrow(/graph/);
    rows[2].parents.pop();
    rows[3].task.body = 'changed';
    await expect(client.dispatch(receipt)).rejects.toThrow(/conflict/);
    run.mockResolvedValueOnce('warning\n{}');
    await expect(client.dispatch(receipt)).rejects.toThrow(/malformed/);
    run.mockResolvedValueOnce('{}');
    await expect(client.dispatch(receipt)).rejects.toThrow(/invalid/);
    expect(commands('unblock')).toHaveLength(0);
  });

  it('orders handoffs by packet, rejects stale attempts and withholds results on reopen', async () => {
    const { rows, client, receipt, commands } = await complete();
    await client.dispatch(receipt);
    expect(commands('unblock')).toHaveLength(1);
    expect((await client.reconcile(receipt)).results).toEqual({
      workers: ['summary1', 'summary2'], verifier: 'summary3', writer: 'summary4',
    });
    rows[0].task.status = 'ready';
    expect((await client.reconcile(receipt)).results).toBeNull();
    rows[0].task.status = 'done';
    rows[0].runs[0].id = 5;
    rows[0].events.at(-1)!.run_id = 5;
    expect((await client.reconcile(receipt)).results).toBeNull();
    rows[0].runs[0].id = 1;
    rows[0].events.at(-1)!.run_id = 1;
    rows[0].runs[0].summary = null;
    const missing = await client.reconcile(receipt);
    expect(missing.results).toBeNull();
    expect(missing.cards.map(c => c.status)).toEqual(Array(4).fill('done'));
    rows[0].runs[0].summary = rows[0].latest_summary;
    rows[0].runs[0].ended_at = null;
    expect((await client.reconcile(receipt)).results).toBeNull();
  });

  it('only caps upstream handoffs, and withholds ambiguous same-second parent attempts', async () => {
    const { rows, client, receipt } = await complete();
    const writer = 'w'.repeat(8193);
    rows[3].runs[0].summary = rows[3].latest_summary = writer;
    expect((await client.reconcile(receipt)).results?.writer).toBe(writer);
    rows[1].runs[0].summary = rows[1].latest_summary = 'א'.repeat(4097);
    expect((await client.reconcile(receipt)).results).toBeNull();
    rows[1].runs[0].summary = rows[1].latest_summary = '\uFEFF' + 'א'.repeat(4096);
    expect((await client.reconcile(receipt)).results).toBeNull();
    rows[1].runs[0].summary = rows[1].latest_summary = '\uFEFF';
    expect((await client.reconcile(receipt)).results?.workers[1]).toBe('\uFEFF');
    rows[1].runs[0].summary = rows[1].latest_summary = '\u0085';
    expect((await client.reconcile(receipt)).results).toBeNull();
    rows[1].runs[0].summary = rows[1].latest_summary = '\u0085' + 'א'.repeat(4096) + '\n';
    expect((await client.reconcile(receipt)).results?.workers).toHaveLength(2);
    rows[3].runs[0].id = rows[3].events.at(-1)!.run_id = 5;
    rows[2].runs[0].id = rows[2].events.at(-1)!.run_id = 4;
    rows[1].runs[0].id = rows[1].events.at(-1)!.run_id = 3;
    rows[1].runs.unshift({ ...rows[1].runs[0], id: 2, summary: 'previous choice' });
    expect((await client.reconcile(receipt)).results).toBeNull();
  });

  it('archives descendants and scheduled work first, keeps tombstones and checks termination evidence', async () => {
    const { client, rows, commands } = fixture();
    const receipt = await client.stage(plan);
    await client.dispatch(receipt);
    rows[1].task.status = 'scheduled';
    await client.cancel(receipt);
    await client.cancel(receipt);
    expect(commands('archive')).toEqual([receipt.cards.map(c => c.id).reverse()]);
    await expect(client.stage(plan)).rejects.toThrow(/retired/);
    await expect(client.dispatch(receipt)).rejects.toThrow();
    rows[0].events.at(-1)!.run_id = 1;
    await expect(client.cancel(receipt)).rejects.toThrow(/termination/);
    rows[0].events.push({ kind: 'archive_worker_termination', run_id: 1, payload: { terminated: true } });
    await client.cancel(receipt);
    expect((await client.reconcile(receipt)).results).toBeNull();
  });
});
