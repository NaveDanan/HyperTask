import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, type HyperBotsEvent } from '@shared/HyperBots';
import type { HyperAgentEvent, HyperAgentTraceEntry } from '@shared/HyperAgent';
import type { HyperAgentSample } from './HyperAgentModel';
import { HyperBotsOpenAIEngine, type HyperBotsEngine } from './HyperBotsEngine';
import { HyperBotsRuntime, type HyperBotsTool, type HyperBotsToolRegistry } from './HyperBotsRuntime';
import {
  HYPER_BOTS_RECOVER_ERROR,
  HyperBotsStore,
  hyperBotsRunSummary,
  hyperBotsSanitizeTraceArgs,
  hyperBotsSanitizeTraceText,
  hyperBotsToolTarget,
} from './HyperBotsStore';

const tempDir = () => mkdtempSync(join(tmpdir(), 'hyper-bots-trace-'));

describe('HyperBots trace sanitization and target extraction', () => {
  it('extracts concise targets across file, search, patch, and vault tools', () => {
    expect(hyperBotsToolTarget('bot_read_file', { name: 'Q4-Budget-Forecast.xlsx' })).toBe('Q4-Budget-Forecast.xlsx');
    expect(hyperBotsToolTarget('bot_search_files', { name: 'notes.md', query: 'staffing' })).toBe('notes.md (staffing)');
    expect(hyperBotsToolTarget('bot_search_files', { query: 'backfill' })).toBe('backfill');
    expect(hyperBotsToolTarget('bot_apply_patch', { patch: '*** Begin Patch\n*** Update File: Launch-Readiness-Notes.md\n@@\n-old\n+new\n*** End Patch' })).toBe('Launch-Readiness-Notes.md');
    expect(hyperBotsToolTarget('bot_apply_patch', {}, undefined, [{ id: 'file-update', label: 'Update', value: 'files/report.md' }])).toBe('report.md');
    expect(hyperBotsToolTarget('bot_list_files', {})).toBe('Bot files');
    expect(hyperBotsToolTarget('vault_request_secret', { label: 'Jira Token', password: 'secret' })).toBeUndefined();
  });

  it('strips secrets and bulky payloads from trace args while computing patch line stats', () => {
    const patch = [
      '*** Begin Patch',
      '*** Update File: Launch-Readiness-Notes.md',
      '@@',
      ' context',
      '-old line',
      '+new line 1',
      '+new line 2',
      '*** End Patch',
    ].join('\n');
    expect(hyperBotsSanitizeTraceArgs('bot_apply_patch', {
      destination: 'bot',
      patch,
      apiKey: 'sk-SUPERSECRET1234567890',
      headers: { Authorization: 'Bearer secret-token' },
    })).toEqual({
      files: ['Launch-Readiness-Notes.md'],
      addedLines: 2,
      removedLines: 1,
      fileVerb: 'edited',
      destination: 'bot',
    });
    // What the patch did to its file is kept, so a finished step still says deleted or moved.
    expect(hyperBotsSanitizeTraceArgs('bot_apply_patch', { patch: '*** Begin Patch\n*** Delete File: old.md\n*** End Patch' })).toMatchObject({ files: ['old.md'], fileVerb: 'deleted' });
    expect(hyperBotsSanitizeTraceArgs('bot_apply_patch', { patch: '*** Begin Patch\n*** Update File: a.md\n*** Move to: b.md\n*** End Patch' })).toMatchObject({ fileVerb: 'moved' });
    // The patch applier trims each header line, so an indented move still moves the file.
    expect(hyperBotsSanitizeTraceArgs('bot_apply_patch', { patch: '*** Begin Patch\n  *** Update File: a.md\n  *** Move to: b.md\n*** End Patch' })).toMatchObject({ files: ['a.md'], fileVerb: 'moved' });
    // A patch the applier rejects never ran, so it gets no verb and no preview link.
    expect(hyperBotsSanitizeTraceArgs('bot_apply_patch', { patch: '*** Update File: a.md\n+x' })).not.toHaveProperty('fileVerb');
    // A lone carriage return is a line break to the applier too, so the names and verb match what it did.
    expect(hyperBotsSanitizeTraceArgs('bot_apply_patch', { patch: '*** Begin Patch\r*** Add File: a.md\n+x\n*** Delete File: b.md\n*** End Patch' })).toMatchObject({ files: ['a.md', 'b.md'], fileVerb: 'created' });

    expect(hyperBotsSanitizeTraceArgs('bot_create_file', {
      name: 'Q4-Launch-Audit.md',
      format: 'md',
      destination: 'bot',
      content: 'huge file body '.repeat(500),
      blocks: [{ type: 'p', text: 'secret' }],
    })).toEqual({
      name: 'Q4-Launch-Audit.md',
      format: 'md',
      destination: 'bot',
    });

    expect(hyperBotsSanitizeTraceArgs('vault_request_secret', { label: 'API key', token: 'abc' })).toBeUndefined();
    expect(hyperBotsSanitizeTraceText('Token is Bearer eyJhbGciOiJIUzI1NiJ9 and sk-secret1234567890')).toBe('Token is [redacted] and [redacted]');
    expect(hyperBotsSanitizeTraceText('password=my-secret-pw ok')).toBe('[redacted] ok');
  });
});

describe('HyperBotsStore trace persistence and backward compatibility', () => {
  it('persists startedAt, finishedAt, durationMs, and sanitized trace across reload and clones in hyperBotsRunSummary', () => {
    const dir = tempDir();
    const file = join(dir, 'hyper-bots.json');
    try {
      const store = new HyperBotsStore(file);
      const run = store.createRun({ roomId: 'r1', botId: 'scout', triggerMessageId: 'm1', model: 'gpt-x', transcript: [] });
      const trace: HyperAgentTraceEntry[] = [
        { kind: 'thought', id: 'th-1', step: 1, text: 'Inspecting sk-secret1234567890 file', startedAt: 1000, finishedAt: 1500, durationMs: 500 },
        { kind: 'tool', id: 'tool-1', step: 1, callId: 'c1', tool: 'bot_read_file', title: 'Read file', target: 'notes.md', args: { name: 'notes.md', content: 'huge', token: 'secret' }, status: 'running', startedAt: 1500 },
      ];
      store.updateRun(run.id, { status: 'running', startedAt: 1000, trace });
      store.updateRun(run.id, { status: 'done', finishedAt: 2800 });

      const reopened = new HyperBotsStore(file);
      const loaded = reopened.getRun(run.id)!;
      expect(loaded.startedAt).toBe(1000);
      expect(loaded.finishedAt).toBe(2800);
      expect(loaded.durationMs).toBe(1800);
      expect(loaded.trace).toHaveLength(2);
      expect(loaded.trace![0]).toMatchObject({ kind: 'thought', text: 'Inspecting [redacted] file', durationMs: 500 });
      expect(loaded.trace![1]).toMatchObject({ kind: 'tool', status: 'done', target: 'notes.md', args: { name: 'notes.md' }, finishedAt: 2800, durationMs: 1300 });
      expect(readFileSync(file, 'utf8')).not.toContain('sk-secret1234567890');

      const summary = hyperBotsRunSummary(loaded);
      expect(summary.trace).toHaveLength(2);
      summary.trace!.pop();
      expect(reopened.getRun(run.id)!.trace).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads legacy runs without trace fields and tolerates malformed trace without quarantining the run', () => {
    const dir = tempDir();
    const file = join(dir, 'state.json');
    const stamp = '2026-01-01T00:00:00.000Z';
    try {
      writeFileSync(file, JSON.stringify({
        version: 1, seq: 0, messages: [], approvals: [], settings: null,
        runs: [
          { id: 'legacy-1', roomId: 'r1', botId: 'b1', triggerMessageId: 'm1', model: 'gpt-x', status: 'done', steps: 1, error: null, createdAt: stamp, updatedAt: stamp, transcript: [] },
          { id: 'bad-trace', roomId: 'r1', botId: 'b1', triggerMessageId: 'm2', model: 'gpt-x', status: 'done', steps: 1, error: null, createdAt: stamp, updatedAt: stamp, transcript: [], trace: [{ kind: 'bogus' }] },
        ],
      }));
      const store = new HyperBotsStore(file);
      expect(store.getRun('legacy-1')?.status).toBe('done');
      expect(store.getRun('legacy-1')?.trace).toBeUndefined();
      expect(store.getRun('bad-trace')?.status).toBe('done');
      expect(store.getRun('bad-trace')?.trace).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('finalizes running tool trace entries on recover()', () => {
    const store = new HyperBotsStore(null);
    const run = store.createRun({ roomId: 'r1', botId: 'scout', triggerMessageId: 'm1', model: 'gpt-x', transcript: [] });
    store.updateRun(run.id, {
      status: 'running',
      trace: [{ kind: 'tool', id: 't1', step: 1, tool: 'bot_read_file', status: 'running', startedAt: 1000 }],
    });
    store.recover();
    const recovered = store.getRun(run.id)!;
    expect(recovered.status).toBe('queued');
    expect(recovered.trace![0]).toMatchObject({ kind: 'tool', status: 'failed', error: HYPER_BOTS_RECOVER_ERROR });
  });
});

describe('HyperBotsRuntime live agent events and persisted CoT trace', () => {
  it('streams thinking and generates a temporary status with the same model before the final reply', async () => {
    const store = new HyperBotsStore(null);
    store.saveSettings(structuredClone(HYPER_BOTS_DEFAULT_SETTINGS));
    const events: HyperAgentEvent[] = [];
    const requests: Record<string, unknown>[] = [];
    const selected: string[] = [];
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const send = (delta: object, finish_reason?: string) => stream.enqueue(new TextEncoder().encode(
      'data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n',
    ));
    const engine = new HyperBotsOpenAIEngine({
      endpoint: async model => {
        selected.push(model);
        return { baseUrl: 'https://chat.test/v1', apiKey: '', defaultModel: 'fallback', selection: { id: 'chosen', fast: false, effort: 'high' } };
      },
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        if (body.messages[0].content.startsWith('Extract durable preferences')) {
          return Response.json({ choices: [{ message: { role: 'assistant', content: '{"suggestions":[]}' } }] });
        }
        requests.push(body);
        if (!body.stream) return Response.json({ choices: [{ message: { role: 'assistant', content: 'Comparing budget totals.' } }] });
        return new Response(new ReadableStream({ start(controller) {
          stream = controller;
          send({ reasoning_content: '**Checking totals**\n\nInspecting Q4.' });
        } }), { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const runtime = new HyperBotsRuntime({ store, engine, tools: { get: () => undefined, specs: () => [] }, defaultModel: async () => 'fallback' });
    runtime.events.on('event', (event: HyperBotsEvent) => { if (event.type === 'agent') events.push(event.event); });
    const posted = await runtime.post({ roomId: 'dm-scout', clientMessageId: '00000000-0000-4000-8000-000000000919',
      model: 'selected-route', text: 'Compare the budget' });
    try {
      await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'status.updated', text: 'Comparing budget totals' })), { timeout: 5000 });
      expect(events.some(e => e.kind === 'thought.delta')).toBe(true);
      expect(events.some(e => e.kind === 'run.finished')).toBe(false);
      expect(selected.every(id => id === 'selected-route')).toBe(true);
      expect(requests).toMatchObject([
        { model: 'chosen', stream: true, reasoning_effort: 'high' },
        { model: 'chosen', stream: false, max_completion_tokens: 48 },
      ]);
      expect(requests[1]).not.toHaveProperty('reasoning_effort');
      expect(requests[1]).not.toHaveProperty('tools');
    } finally {
      send({ content: 'Final answer' }, 'stop');
      stream.close();
      await runtime.idle();
    }
    const run = store.getRun(posted.runs[0]!.id)!;
    expect(run.status).toBe('done');
    expect(run.trace).toMatchObject([{ kind: 'thought', text: '**Checking totals**\n\nInspecting Q4.' }]);
    expect(JSON.stringify(run.transcript)).not.toContain('Comparing budget totals');
    expect(run.transcript.at(-1)?.content).toBe('Final answer');
  });

  it('emits thought.*, plan.updated, tool.started, and single tool.completed events and exposes persisted trace in snapshot', async () => {
    const store = new HyperBotsStore(null);
    const settings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS);
    settings.permissionLevel = 'full';
    settings.bots[0]!.permissionLevel = 'full';
    settings.bots[0]!.tools = ['bot_read_file', 'bot_apply_patch'];
    settings.bots[0]!.toolPolicies = { bot_read_file: 'allow', bot_apply_patch: 'allow' };
    store.saveSettings(settings);

    const readTool: HyperBotsTool = {
      name: 'bot_read_file',
      access: 'read',
      description: 'Read a file',
      parameters: { type: 'object', properties: { name: { type: 'string' } } },
      parse: args => args,
      summarize: args => `Read bot files · ${(args as { name?: string }).name ?? ''}`,
      run: async args => ({ name: (args as { name?: string }).name, text: 'budget data' }),
    };
    const patchTool: HyperBotsTool = {
      name: 'bot_apply_patch',
      access: 'write',
      description: 'Edit files',
      parameters: { type: 'object', properties: { destination: { type: 'string' }, patch: { type: 'string' } } },
      parse: args => args,
      summarize: () => 'Update notes.md',
      run: async () => ({ changes: [{ action: 'updated', name: 'notes.md' }] }),
    };
    const registry: HyperBotsToolRegistry = {
      get: name => (name === 'bot_read_file' ? readTool : name === 'bot_apply_patch' ? patchTool : undefined),
      specs: names => names.map(name => registry.get(name)).filter((t): t is HyperBotsTool => !!t).map(t => ({
        type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters },
      })),
    };

    const patchText = '*** Begin Patch\n*** Update File: notes.md\n@@\n-24 FTE\n+28 FTE\n*** End Patch';
    const samples: HyperAgentSample[] = [
      {
        message: {
          role: 'assistant',
          content: 'Checking budget.xlsx and drafting a working plan.',
          tool_calls: [
            {
              id: 'call_plan_1',
              type: 'function',
              function: {
                name: 'update_plan',
                arguments: JSON.stringify({
                  explanation: 'Reconcile staffing numbers',
                  plan: [
                    { step: 'Read budget.xlsx', status: 'in_progress' },
                    { step: 'Update notes.md', status: 'pending' },
                  ],
                }),
              },
            },
            {
              id: 'call_read_1',
              type: 'function',
              function: { name: 'bot_read_file', arguments: JSON.stringify({ name: 'budget.xlsx' }) },
            },
          ],
        },
        finish: 'tool_calls',
        incomplete: [],
        thought: 'Need to inspect budget.xlsx first.',
        activeMs: 310,
      },
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call_patch_1',
              type: 'function',
              function: { name: 'bot_apply_patch', arguments: JSON.stringify({ destination: 'bot', patch: patchText }) },
            },
            {
              id: 'call_plan_2',
              type: 'function',
              function: {
                name: 'update_plan',
                arguments: JSON.stringify({
                  explanation: 'Reconciled and updated',
                  plan: [
                    { step: 'Read budget.xlsx', status: 'completed' },
                    { step: 'Update notes.md', status: 'completed' },
                  ],
                }),
              },
            },
          ],
        },
        finish: 'tool_calls',
        incomplete: [],
        thought: 'Patching notes.md with 28 FTE.',
        activeMs: 240,
      },
      {
        message: { role: 'assistant', content: 'Updated notes.md to 28 FTE.' },
        finish: 'stop',
        incomplete: [],
        thought: 'Done verifying.',
        activeMs: 120,
      },
    ];
    let turn = 0;
    const engine: HyperBotsEngine = {
      complete: async () => { throw new Error('expected sample()'); },
      sample: async () => {
        await new Promise(r => setTimeout(r, 20));
        return samples[turn++]!;
      },
    };

    const runtime = new HyperBotsRuntime({
      store,
      engine,
      tools: registry,
      defaultModel: async () => 'gpt-5.4',
    });

    const agentEvents: HyperAgentEvent[] = [];
    runtime.events.on('event', (ev: HyperBotsEvent) => {
      if (ev.type === 'agent') agentEvents.push(ev.event);
    });

    const posted = await runtime.post({
      roomId: 'dm-scout',
      clientMessageId: '00000000-0000-4000-8000-000000000901',
      text: 'Reconcile budget.xlsx and update notes.md',
    });

    // Wait for run completion, approving the write gate when the security policy requests owner review
    const runId = posted.runs[0]!.id;
    for (let i = 0; i < 100; i++) {
      const st = store.getRun(runId)?.status;
      if (st === 'waiting_approval') {
        const pending = store.listApprovals({ runId, status: ['pending'] });
        for (const approval of pending) runtime.decide(approval.id, true);
      }
      if (st === 'done' || st === 'failed') break;
      await new Promise(r => setTimeout(r, 10));
    }

    const snap = runtime.snapshot('dm-scout');
    const runSummary = snap.runs.find(r => r.id === runId)!;
    expect(runSummary.status).toBe('done');
    expect(runSummary.startedAt).toBeTypeOf('number');
    expect(runSummary.finishedAt).toBeTypeOf('number');
    expect(runSummary.durationMs).toBeGreaterThanOrEqual(0);
    expect(runSummary.workPlan?.plan.every(item => item.status === 'completed')).toBe(true);

    // Check emitted live events
    const thoughtCompleted = agentEvents.filter(e => e.kind === 'thought.completed');
    expect(thoughtCompleted).toHaveLength(3);
    expect(thoughtCompleted[0]).toMatchObject({
      step: 1,
      text: 'Need to inspect budget.xlsx first.\n\nChecking budget.xlsx and drafting a working plan.',
    });
    expect(thoughtCompleted[0]!.durationMs).toBeGreaterThanOrEqual(10);

    const toolStarted = agentEvents.filter(e => e.kind === 'tool.started');
    expect(toolStarted.map(e => [e.tool, e.target])).toEqual([
      ['bot_read_file', 'budget.xlsx'],
      ['bot_apply_patch', 'notes.md'],
    ]);
    expect(toolStarted[1]).toMatchObject({
      tool: 'bot_apply_patch',
      target: 'notes.md',
      args: { files: ['notes.md'], addedLines: 1, removedLines: 1, destination: 'bot' },
    });

    const toolCompletedForRead = agentEvents.filter(e => e.kind === 'tool.completed' && e.callId === 'call_read_1');
    const toolCompletedForPatch = agentEvents.filter(e => e.kind === 'tool.completed' && e.callId === 'call_patch_1');
    expect(toolCompletedForRead).toHaveLength(1);
    expect(toolCompletedForPatch).toHaveLength(1);
    expect(toolCompletedForRead[0]).toMatchObject({ ok: true, target: 'budget.xlsx' });
    expect(toolCompletedForPatch[0]).toMatchObject({ ok: true, target: 'notes.md' });

    // Check persisted chronological trace exposed via snapshot()
    // On step 2, update_plan runs immediately before bot_apply_patch executes after owner approval.
    const trace = runSummary.trace!;
    expect(trace.map(t => t.kind)).toEqual(['thought', 'plan', 'tool', 'thought', 'plan', 'tool', 'thought']);
    const patchTrace = trace.find(t => t.kind === 'tool' && t.tool === 'bot_apply_patch');
    expect(patchTrace).toMatchObject({
      kind: 'tool',
      tool: 'bot_apply_patch',
      target: 'notes.md',
      status: 'done',
      args: { files: ['notes.md'], addedLines: 1, removedLines: 1, destination: 'bot' },
    });
    expect(JSON.stringify(trace)).not.toContain('*** Begin Patch');
  });

  it('records denied tool calls in persisted run trace when owner declines approval', async () => {
    const store = new HyperBotsStore(null);
    const settings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS);
    settings.permissionLevel = 'supervised';
    settings.bots[0]!.permissionLevel = 'supervised';
    settings.bots[0]!.tools = ['bot_apply_patch'];
    settings.bots[0]!.toolPolicies = { bot_apply_patch: 'ask' };
    store.saveSettings(settings);

    const patchTool: HyperBotsTool = {
      name: 'bot_apply_patch',
      access: 'write',
      description: 'Edit files',
      parameters: { type: 'object', properties: { destination: { type: 'string' }, patch: { type: 'string' } } },
      parse: args => args,
      summarize: () => 'Update secret.md',
      run: async () => ({ changes: [] }),
    };
    const registry: HyperBotsToolRegistry = {
      get: name => (name === 'bot_apply_patch' ? patchTool : undefined),
      specs: () => [{ type: 'function', function: { name: patchTool.name, description: patchTool.description, parameters: patchTool.parameters } }],
    };

    const samples: HyperAgentSample[] = [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call_deny_1', type: 'function', function: { name: 'bot_apply_patch', arguments: JSON.stringify({ destination: 'bot', patch: '*** Begin Patch\n*** Update File: secret.md\n@@\n-a\n+b\n*** End Patch' }) } }],
        },
        finish: 'tool_calls',
        incomplete: [],
        thought: 'Proposing edit to secret.md.',
        activeMs: 50,
      },
      {
        message: { role: 'assistant', content: 'Understood, skipped editing secret.md.' },
        finish: 'stop',
        incomplete: [],
        activeMs: 40,
      },
    ];
    let turn = 0;
    const runtime = new HyperBotsRuntime({
      store,
      engine: { complete: async () => { throw new Error('expected sample()'); }, sample: async () => samples[turn++]! },
      tools: registry,
      defaultModel: async () => 'gpt-5.4',
    });

    const posted = await runtime.post({
      roomId: 'dm-scout',
      clientMessageId: '00000000-0000-4000-8000-000000000902',
      text: 'Update secret.md',
    });
    const runId = posted.runs[0]!.id;
    for (let i = 0; i < 100; i++) {
      const st = store.getRun(runId)?.status;
      if (st === 'waiting_approval') {
        for (const approval of store.listApprovals({ runId, status: ['pending'] })) runtime.decide(approval.id, false);
      }
      if (st === 'done' || st === 'failed') break;
      await new Promise(r => setTimeout(r, 10));
    }

    const runSummary = runtime.snapshot('dm-scout').runs.find(r => r.id === runId)!;
    expect(runSummary.status).toBe('done');
    const denied = runSummary.trace?.find(entry => entry.kind === 'tool' && entry.tool === 'bot_apply_patch');
    expect(denied).toMatchObject({ kind: 'tool', tool: 'bot_apply_patch', target: 'secret.md', status: 'denied' });
  });
});
