import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HyperBotCheckpoint } from './HyperBotProfile';
import { HyperBotsStore, hyperBotsRunSummary } from './HyperBotsStore';

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
it('keeps full authorization history when the model view is compacted', async () => {
  const store = new HyperBotsStore(null);
  let run = store.createRun({ roomId: 'ops', botId: 'scout', triggerMessageId: 'owner', model: 'gpt-6.1-sol', transcript: [{ role: 'system', content: 'System' }, { role: 'user', content: 'Find my events' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'read', type: 'function', function: { name: 'outlook_list_events', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'read', content: '{"id":"verified-item"}' }] });
  const checkpoint = new HyperBotCheckpoint(() => run, patch => { run = store.updateRun(run.id, patch); });
  await checkpoint.compacted({ throughIndex: 4, replacement: [{ role: 'system', content: 'System' }, { role: 'user', content: 'Short summary' }], summary: 'Short summary' });
  expect(checkpoint.view()).toHaveLength(2);
  expect(checkpoint.items()).toHaveLength(4);
  expect(store.getRun(run.id)!.transcript[3]!.content).toContain('verified-item');
  await checkpoint.append([{ role: 'assistant', content: 'Done' }]);
  expect(checkpoint.view()).toHaveLength(3); expect(store.getRun(run.id)!.transcript).toHaveLength(5);
});
it('persists counters and incomplete-call quarantine across restart while keeping reasoning private', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'hyper-bot-checkpoint-')); directories.push(directory);
  const file = join(directory, 'state.json'), store = new HyperBotsStore(file);
  let run = store.createRun({ roomId: 'ops', botId: 'scout', triggerMessageId: 'owner', model: 'gpt-6.1-sol', transcript: [{ role: 'system', content: 'System' }, { role: 'user', content: 'Create a ticket' }] });
  const checkpoint = new HyperBotCheckpoint(() => run, patch => { run = store.updateRun(run.id, patch); });
  await checkpoint.append([{ role: 'assistant', content: null, incomplete: ['write'], reasoning: { model: run.model, kind: 'responses', items: [{ encrypted_content: 'private-reasoning' }] },
    tool_calls: [{ id: 'write', type: 'function', function: { name: 'jira_create_issue', arguments: '{"summary":"unfinished"' } }] }], { steps: 1, inputTokens: 1234 });
  expect(checkpoint.items().at(-1)?.reasoning).toBeTruthy();
  expect(readFileSync(file, 'utf8')).not.toContain('private-reasoning');
  const reopened = new HyperBotsStore(file), recovered = reopened.getRun(run.id)!;
  const restored = new HyperBotCheckpoint(() => recovered, () => {});
  expect(restored.state()).toMatchObject({ steps: 1, inputTokens: 1234 });
  expect(restored.items().at(-1)).toMatchObject({ incomplete: ['write'] });
  expect(restored.items().at(-1)?.reasoning).toBeUndefined();
  expect(hyperBotsRunSummary(recovered)).not.toHaveProperty('agentState');
});
