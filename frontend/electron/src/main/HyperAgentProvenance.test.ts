import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS } from '@shared/HyperBots';
import { HyperBotsStore, type HyperBotsRun } from './HyperBotsStore';
import { HyperBotsRuntime, hyperBotsVerifiedEmails } from './HyperBotsRuntime';
import { hyperBotsCoreLoaded } from './HyperBotsCoreLoader';
import { normalizeForPrompt } from './HyperAgentContext';
import type { HyperAgentFullHistory, HyperAgentModelView } from './HyperAgentTypes';

function fixture(file: string | null = null) {
  const store = new HyperBotsStore(file);
  const complete = vi.fn(async () => ({ message: { role: 'assistant' as const, content: 'done' }, finishReason: 'stop' }));
  const runtime = new HyperBotsRuntime({ store, engine: { complete }, defaultModel: async () => 'm', tools: { get: () => undefined, specs: () => [] } });
  runtime.saveSettings({ ...HYPER_BOTS_DEFAULT_SETTINGS, bots: [{ id: 'scout', name: 'Scout', instructions: '', model: 'm', tools: [] }], rooms: [{ id: 'ops', name: 'Ops', botIds: ['scout'] }] });
  const owner = store.addMessage({ roomId: 'ops', clientMessageId: crypto.randomUUID(), author: { kind: 'user' }, text: 'Owner request', model: null, runId: null, hop: 0 }).message;
  const run = store.createRun({ roomId: 'ops', botId: 'scout', triggerMessageId: owner.id, model: 'm', transcript: [{ role: 'system', content: 'System' }, { role: 'user', content: owner.text }] });
  return { store, runtime, run, complete };
}
const external = (runtime: HyperBotsRuntime, run: HyperBotsRun) => (runtime as unknown as { externalInput(run: HyperBotsRun): boolean }).externalInput(run);

it('persists sticky external provenance across model projection and restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hyper-agent-provenance-'));
  try {
    const file = path.join(dir, 'state.json');
    const f = fixture(file);
    expect(external(f.runtime, f.run)).toBe(false);
    f.run.transcript.push({ role: 'assistant', content: null, tool_calls: [{ id: 'read', type: 'function', function: { name: 'outlook_list_events', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'read', content: '{}' });
    f.store.updateRun(f.run.id, { transcript: f.run.transcript });
    expect(external(f.runtime, f.run)).toBe(true);
    const projection = normalizeForPrompt(f.run.transcript.slice(0, 2), 'm');
    expect(projection).toHaveLength(2);
    expect(external(f.runtime, f.store.getRun(f.run.id)!)).toBe(true);
    expect(new HyperBotsStore(file).getRun(f.run.id)?.externalSeen).toBe(true);
    // A continuation inherits the complete history and sticky provenance, even if it starts on a local tool.
    const next = f.store.createRun({ roomId: 'ops', botId: 'scout', triggerMessageId: f.run.triggerMessageId, model: 'm', transcript: f.run.transcript });
    f.store.updateRun(next.id, { externalSeen: true });
    expect(external(f.runtime, f.store.getRun(next.id)!)).toBe(true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

it('keeps plans local and saved-output reads external', () => {
  for (const name of ['update_plan', 'hyper_read_output']) {
    const f = fixture();
    f.run.transcript.push({ role: 'assistant', content: null, tool_calls: [{ id: 'internal', type: 'function', function: { name, arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'internal', content: '{}' });
    expect(external(f.runtime, f.run)).toBe(name === 'hyper_read_output');
  }
});

it('fails closed on missing history instead of asking the model again', async () => {
  const f = fixture();
  f.store.updateRun(f.run.id, { steps: 1, transcript: [] });
  f.runtime.start(); await f.runtime.idle();
  expect(f.store.getRun(f.run.id)).toMatchObject({ status: 'failed', error: 'Stored run history is missing; the run was stopped.' });
  expect(f.complete).not.toHaveBeenCalled();
});

it('safety gates are wired to full history, never the model view', () => {
  const source = fs.readFileSync(path.resolve('src/main/HyperBotsRuntime.ts'), 'utf8');
  expect(source.match(/hyperBotsCoreLoaded\(run!?\.transcript\)/g)?.length).toBeGreaterThanOrEqual(3);
  expect(source).toContain('hyperBotsVerifiedEmails(run.transcript, ownerWords)');
  expect(source).toContain('run.transcript.some((m) => m.role');
  expect(source).not.toMatch(/(?:hyperBotsCoreLoaded|hyperBotsVerifiedEmails)\([^\n]*(?:\.view\(|normalizeForPrompt)/);
});

// Compile-time invariant: a branded projection cannot be passed to an authorization helper.
function typeInvariant(view: HyperAgentModelView, full: HyperAgentFullHistory) {
  hyperBotsCoreLoaded(full); hyperBotsVerifiedEmails(full, []);
  // @ts-expect-error compacted view is not durable provenance
  hyperBotsCoreLoaded(view);
  // @ts-expect-error compacted view is not durable provenance
  hyperBotsVerifiedEmails(view, []);
}
void typeInvariant;
