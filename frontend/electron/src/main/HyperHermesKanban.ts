import { createHash } from 'node:crypto';
import { z } from 'zod';

// v1.0.8 kanban_db_context.py truncates opening posts and parent handoffs
// before the model sees them, independently of the model's context window.
const slug = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const cardId = z.string().regex(/^t_[0-9a-f]{8}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const packetId = z.string().min(1).max(128);
const body = z.string().max(16384).transform(s => s.replace(/\r\n?/g, '\n'))
  .refine(s => !!s.trim() && s.isWellFormed() && !s.includes('\0') && [...s].length <= 8192);
const planSchema = z.object({
  submissionKey: z.string().max(512).refine(s => !!s.trim() && s.isWellFormed()),
  packets: z.array(z.object({ id: packetId, body })).min(1).max(50),
  verifierBody: body, writerBody: body,
  profiles: z.object({ worker: slug, verifier: slug, writer: slug }),
});
export type HyperHermesKanbanPlan = z.input<typeof planSchema>;

const cardSchema = z.object({
  id: cardId, role: z.enum(['worker', 'verifier', 'writer']), packetId: packetId.nullable(),
  profile: slug, bodyDigest: digest,
});
const receiptSchema = z.object({
  board: slug, tenant: digest, digest, cards: z.array(cardSchema).min(3).max(52),
});
export type HyperHermesKanbanReceipt = z.infer<typeof receiptSchema>;
type Card = z.infer<typeof cardSchema>;
type Spec = Omit<Card, 'id'>;

const taskSchema = z.object({
  id: cardId, title: z.string(), body: z.string(), assignee: slug, tenant: digest, created_by: digest,
  status: z.enum(['triage', 'todo', 'scheduled', 'ready', 'running', 'blocked', 'review', 'done', 'archived']),
  workspace_kind: z.literal('scratch'), project_id: z.null(), skills: z.array(z.never()).max(0),
  model_override: z.null(), provider_override: z.null(), completion_contract: z.literal('local-only'),
  completed_at: z.int().nullable(), result: z.string().nullable(),
});
const showSchema = z.object({
  task: taskSchema, latest_summary: z.string().nullable(), parents: z.array(cardId), children: z.array(cardId),
  events: z.array(z.object({
    kind: z.string(), run_id: z.int().nullable(), payload: z.record(z.string(), z.unknown()).nullable(),
  })),
  runs: z.array(z.object({
    id: z.int().positive(), profile: z.string().nullable(), status: z.string(), outcome: z.string().nullable(),
    started_at: z.int(), ended_at: z.int().nullable(), summary: z.string().nullable(), error: z.string().nullable(),
  })),
});
type Detail = z.infer<typeof showSchema>;
type Task = Detail['task'];

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error('Hermes Kanban: ' + message);
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  check(parsed.success, 'invalid input or CLI response');
  return parsed.data;
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const unique = (values: unknown[]) => new Set(values).size === values.length;
const title = (spec: Spec, index: number) => 'HyperTask snapshot ' + spec.role + ' ' + (index + 1);
const sameIds = (got: string[], expected: string[]) =>
  got.length === expected.length && unique(got) && got.every(id => expected.includes(id));

function planDigest(board: string, tenant: string, specs: Spec[]) {
  return hash(JSON.stringify([board, tenant, specs.map(s => [s.role, s.packetId, s.profile, s.bodyDigest])]));
}

function validateSpecs(specs: Spec[]) {
  const workers = specs.slice(0, -2);
  const [verifier, writer] = specs.slice(-2);
  check(workers.every(c => c.role === 'worker' && c.packetId && c.profile === workers[0].profile)
    && unique(workers.map(c => c.packetId)) && verifier.role === 'verifier' && writer.role === 'writer'
    && verifier.packetId === null && writer.packetId === null
    && unique([workers[0].profile, verifier.profile, writer.profile]), 'invalid report roles or packets');
}

function parents(cards: Card[], role: Card['role']) {
  if (role === 'worker') return [];
  return cards.filter(c => c.role === (role === 'writer' ? 'verifier' : 'worker')).map(c => c.id);
}

function match(task: Task, scope: { tenant: string; digest: string }, spec: Spec, index: number) {
  check(task.tenant === scope.tenant && task.created_by === scope.digest && task.title === title(spec, index)
    && task.assignee === spec.profile && hash(task.body) === spec.bodyDigest, 'conflicting submission or changed card');
}

function staged(detail: Detail) {
  const [created, blocked] = detail.events;
  return detail.task.status === 'blocked' && !detail.runs.length && detail.events.length === 2
    && created.kind === 'created' && blocked.kind === 'blocked' && blocked.payload?.reason === 'initial_status';
}

function released(detail: Detail) {
  return detail.task.status !== 'archived' && detail.events.some(e => e.kind === 'unblocked');
}

// Match Python str.strip() in Hermes's _ctx_cap. JS trim() strips a BOM but leaves U+0085.
function parentLength(summary: string) {
  const chars = [...summary];
  const content = (c: string) => !/[\p{White_Space}\u001c-\u001f]/u.test(c);
  const first = chars.findIndex(content);
  return first < 0 ? 0 : chars.findLastIndex(content) - first + 1;
}

function completedOutput(detail: Detail, parentDetails: Detail[]) {
  const { runs, task, events } = detail;
  const run = runs.at(-1);
  // latest_summary can come from an earlier attempt if the latest one had no output.
  if (!run || run.outcome !== 'completed' || (run.status !== 'done' && run.status !== 'completed')
    || run.profile !== task.assignee || run.error !== null || run.ended_at === null
    || run.ended_at < run.started_at || runs.some(r => r.ended_at === null || r.id > run.id)
    || !unique(runs.map(r => r.id)) || !released(detail)
    || events.findLast(e => e.kind === 'completed')?.run_id !== run.id) return null;
  for (const parent of parentDetails) {
    const prior = parent.runs.at(-1);
    if (!prior || prior.id >= run.id || prior.ended_at === null || prior.ended_at > run.started_at) return null;
  }
  const output = run.summary;
  if (!output || detail.latest_summary !== output || !output.isWellFormed()) return null;
  // Hermes sorts parent completions by start second. On a tie the child
  // receives the older attempt, even though show reports the newer summary.
  if (detail.children.length) {
    const length = parentLength(output);
    if (!length || length > 4096 || runs.some(r =>
      r !== run && r.outcome === 'completed' && r.started_at === run.started_at)) return null;
  } else if (!output.trim()) return null;
  return output;
}

// Hermes checks idempotency before its write transaction. Serialize across client
// instances in Electron main. The host owns the single-process lease and tombstones.
const queues = new Map<string, Promise<void>>();
function serialized<T>(board: string, operation: () => Promise<T>) {
  const result = (queues.get(board) ?? Promise.resolve()).then(operation);
  const tail = result.then(() => {}, () => {});
  queues.set(board, tail);
  void tail.then(() => { if (queues.get(board) === tail) queues.delete(board); });
  return result;
}

/**
 * Hermes v1.0.8, dedicated board and host-approved profiles only. The runner
 * must reject nonzero exits, limit stdout/time, use UTF-8 and never invoke a shell.
 * Persist the scoped key + approved plan before stage. Retry the identical plan
 * after a lost create acknowledgement. Persist the receipt BEFORE dispatch. From
 * then on use the receipt, including on restart. Fence delivery before cancel.
 * Re-read immediately before release. Results are untrusted handoffs for the
 * host's report validator, never authority to publish or execute an action.
 * A done graph with null results has unusable evidence and needs review.
 */
export function createHyperHermesKanban(run: (args: string[], input?: string) => Promise<string>, board: string) {
  parse(slug, board);
  const command = async (args: string[], input?: string) => {
    try {
      return await run(['kanban', '--board', board, ...args], input);
    } catch {
      throw new Error('Hermes Kanban: ' + args[0] + ' failed or outcome unknown');
    }
  };
  async function json<T>(schema: z.ZodType<T>, args: string[], input?: string) {
    const stdout = await command([...args, '--json'], input);
    let value: unknown;
    try { value = JSON.parse(stdout); } catch { throw new Error('Hermes Kanban: malformed JSON'); }
    return parse(schema, value);
  }
  const list = (tenant: string) => json(z.array(taskSchema), ['list', '--archived', '--tenant', tenant]);
  const show = (id: string) => json(showSchema, ['show', id]);

  function validate(receipt: HyperHermesKanbanReceipt) {
    const copy = parse(receiptSchema, receipt);
    validateSpecs(copy.cards);
    check(copy.board === board && unique(copy.cards.map(c => c.id))
      && copy.digest === planDigest(board, copy.tenant, copy.cards), 'invalid receipt');
    return copy;
  }

  async function inspect(receipt: HyperHermesKanbanReceipt) {
    const { cards } = receipt;
    const details: Detail[] = [];
    // Read downstream first so a parent reopened during synthesis cannot
    // be mistaken for the successful attempt that supplied its input.
    for (let i = cards.length - 1; i >= 0; i--) {
      const card = cards[i];
      const detail = await show(card.id);
      match(detail.task, receipt, card, i);
      const children = cards.filter(c => parents(cards, c.role).includes(card.id));
      check(detail.task.id === card.id && sameIds(detail.parents, parents(cards, card.role))
        && sameIds(detail.children, children.map(c => c.id)), 'unexpected dependency graph');
      details[i] = detail;
    }
    const tasks = await list(receipt.tenant);
    check(sameIds(tasks.map(t => t.id), cards.map(c => c.id)), 'missing or duplicate cards');
    for (const [i, detail] of details.entries()) {
      const task = tasks.find(t => t.id === cards[i].id)!;
      match(task, receipt, cards[i], i);
      check((task.status === 'archived') === (detail.task.status === 'archived'), 'archive status changed');
      if (staged(detail)) check(task.status === 'blocked', 'staging status changed');
      if (detail.task.status === 'done') {
        check(task.status === 'done' && task.completed_at === detail.task.completed_at, 'completion changed');
      }
    }
    return details;
  }

  async function stage(plan: HyperHermesKanbanPlan): Promise<HyperHermesKanbanReceipt> {
    const { submissionKey, packets, verifierBody, writerBody, profiles } = parse(planSchema, plan);
    const bodies = [...packets.map(p => p.body), verifierBody, writerBody];
    const specs = bodies.map((text, i): Spec => {
      const role = i < packets.length ? 'worker' : i === packets.length ? 'verifier' : 'writer';
      return { role, packetId: packets[i]?.id ?? null, profile: profiles[role], bodyDigest: hash(text) };
    });
    validateSpecs(specs);
    // Neither list nor show exposes --idempotency-key. A stable tenant scopes
    // lookup, and created_by binds even the first card to the entire plan.
    const tenant = hash(submissionKey);
    const receipt: HyperHermesKanbanReceipt = { board, tenant, digest: planDigest(board, tenant, specs), cards: [] };
    return serialized(board, async () => {
      const existing = await list(tenant);
      const cards = receipt.cards;
      for (const [i, spec] of specs.entries()) {
        const task = existing.find(t => t.title === title(spec, i));
        if (!task) break;
        match(task, receipt, spec, i);
        check(task.status !== 'archived', 'retired submission');
        cards.push({ ...spec, id: task.id });
      }
      check(existing.length === cards.length && unique(cards.map(c => c.id)), 'ambiguous submission');
      if (cards.length < specs.length) {
        check(existing.every(t => t.status === 'blocked'), 'partly dispatched submission');
        for (let i = cards.length; i < specs.length; i++) {
          const spec = specs[i];
          const task = await json(taskSchema, [
            'create', title(spec, i), '--body-file', '-', '--workspace', 'scratch', '--initial-status', 'blocked',
            '--assignee', spec.profile, '--tenant', tenant, '--created-by', receipt.digest,
            '--idempotency-key', tenant + '-' + i, ...parents(cards, spec.role).flatMap(id => ['--parent', id]),
          ], bodies[i]);
          match(task, receipt, spec, i);
          check(task.status === 'blocked' && !cards.some(c => c.id === task.id), 'invalid create acknowledgement');
          cards.push({ ...spec, id: task.id });
        }
      }
      const details = await inspect(receipt);
      check(details.every(d => d.task.status !== 'archived')
        && (existing.length === cards.length || details.every(staged)), 'graph was not safely staged');
      return receipt;
    });
  }

  async function dispatch(receipt: HyperHermesKanbanReceipt) {
    const copy = validate(receipt);
    return serialized(board, async () => {
      const details = await inspect(copy);
      check(details.every(d => staged(d) || released(d)), 'cannot resume blocked or retired work');
      const ids = details.filter(staged).map(d => d.task.id).reverse();
      // unblock and archive have no JSON mode. Never interpret their display text.
      if (ids.length) {
        await command(['unblock', ...ids]);
        check((await inspect(copy)).every(released), 'unblock not confirmed');
      }
    });
  }

  async function reconcile(receipt: HyperHermesKanbanReceipt) {
    const copy = validate(receipt);
    return serialized(board, async () => {
      const details = await inspect(copy);
      const cards = copy.cards.map((card, i) => ({
        ...card, status: details[i].task.status, attemptId: details[i].runs.at(-1)?.id ?? null,
      }));
      if (!cards.every(c => c.status === 'done')) return { cards, results: null };
      const outputs = details.map(d => completedOutput(d, d.parents.map(id => details.find(p => p.task.id === id)!)));
      if (!outputs.every(output => output !== null)) return { cards, results: null };
      return { cards, results: { workers: outputs.slice(0, -2), verifier: outputs.at(-2)!, writer: outputs.at(-1)! } };
    });
  }

  async function cancel(receipt: HyperHermesKanbanReceipt) {
    const copy = validate(receipt);
    return serialized(board, async () => {
      const details = await inspect(copy);
      // Archived parents satisfy dependencies. Retire downstream first.
      const ids = details.filter(d => d.task.status !== 'archived').map(d => d.task.id).reverse();
      if (ids.length) await command(['archive', ...ids]);
      for (const d of ids.length ? await inspect(copy) : details) {
        const archived = d.events.findLast(e => e.kind === 'archived');
        check(d.task.status === 'archived' && archived && d.runs.every(r => r.ended_at !== null),
          'archive not confirmed');
        if (archived.run_id !== null) {
          const termination = d.events.findLast(e => e.kind === 'archive_worker_termination' && e.run_id === archived.run_id);
          check(termination?.payload?.terminated === true, 'worker termination not confirmed');
        }
      }
    });
  }

  return { stage, dispatch, reconcile, cancel };
}
