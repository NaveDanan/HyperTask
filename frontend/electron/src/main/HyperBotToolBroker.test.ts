// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { expect, it, vi } from 'vitest';
import { HyperBotToolBroker } from './HyperBotToolBroker';
import { hyperReadFixture, list, search } from './HyperBotToolBroker.test-support';

const query = { name: search, arguments: { query: 'budget' } };

async function active(unreadable = false) {
  const fixture = await hyperReadFixture(unreadable);
  const controller = new AbortController();
  const broker = new HyperBotToolBroker(fixture.host, controller.signal);
  fixture.attest(broker.list());
  broker.start('turn');
  return { ...fixture, controller, broker };
}

it('runs real project and core search tools strictly inside the selected project', async () => {
  const { broker, reads, core } = await active();
  expect(broker.list().map(spec => spec.name)).toEqual([list, search]);
  const docs = (await broker.call({ name: list })).content[0]!.text;
  expect(JSON.parse(docs).documents.map((d: { documentId: string }) => d.documentId)).toEqual(['project', 'child']);
  const result = (await broker.call(query)).content[0]!.text;
  expect(JSON.parse(result)).toMatchObject({ total: 1, items: [{ id: 'child', snippet: 'Budget meeting' }] });
  expect(reads).toEqual(['child']);
  expect(docs + result).not.toMatch(/Private parent|secret|authoringGuide|cursor/i);
  expect(core.state.events.every(e => /^(Get|Read)/.test(e))).toBe(true);
});

it('distinguishes an unreadable page from a complete search with no matches', async () => {
  const { broker } = await active(true);
  const result = (await broker.call(query)).content[0]!.text;
  expect(JSON.parse(result)).toMatchObject({ total: 0, items: [], scanned: { unreadable: 1 } });
});

it('keeps discovery read-free and rejects ungranted tools, scope overrides and invalid registry arguments', async () => {
  const { host, state, core, attest } = await hyperReadFixture();
  state.grant.tools = [search];
  const broker = new HyperBotToolBroker(host, new AbortController().signal);
  attest(broker.list());
  await expect(broker.call(query)).rejects.toThrow();
  broker.start('turn');
  core.state.events.length = 0;
  for (const name of [list, 'hypertask_create_document', 'hypertask_list_projects', 'outlook_list_events', '__proto__']) {
    await expect(broker.call({ name })).rejects.toThrow();
  }
  for (const args of [{ sources: ['rows'] }, { parentId: 'other' }, { cursor: 'old' }, { limit: null }, { query: 'x\ny' }]) {
    await expect(broker.call({ name: search, arguments: { query: 'x', ...args } })).rejects.toThrow();
  }
  expect(core.state.events).toEqual([]);
});

it.each(['account', 'lease', 'instance', 'removed', 'changed schema', 'expired', 'policy', 'manifest', 'workspace', 'revoked'])(
  'revalidates on every call after %s change', async reason => {
    const { broker, host, core, state, bot, reads } = await active();
    switch (reason) {
      case 'account': state.grant.ownerKey = 'another'; break;
      case 'lease': state.grant.leaseEpoch++; break;
      case 'instance': state.grant.botInstance = 'new'; break;
      case 'removed': state.grant.tools.pop(); break;
      case 'changed schema': host.tools.get(search)!.parameters = { type: 'object', anyOf: [] }; break;
      case 'expired': state.grant.expiresAt = 0; break;
      case 'policy': bot.toolPolicies![search] = 'ask'; break;
      case 'manifest': state.session!.effectiveTools.push({ name: 'terminal', description: '', inputSchema: {} }); break;
      case 'workspace': core.state.workspaceId = 'elsewhere'; break;
      case 'revoked': host.current = () => null; break;
    }
    await expect(broker.call(query)).rejects.toThrow();
    expect(reads).toEqual([]);
  });

it('fences a revoked binding and a late result', async () => {
  const { broker, host, controller } = await active();
  const tool = host.tools.get(search)!;
  const run = vi.spyOn(tool, 'run');
  run.mockImplementationOnce(async () => { controller.abort(); return { total: 0, items: [] }; });
  await expect(broker.call(query)).rejects.toThrow();
  expect(run).toHaveBeenCalledOnce();

  const next = await active();
  const pending = next.broker.call(query);
  next.state.grant.attempt++;
  await expect(pending).rejects.toThrow();
  expect(next.reads).toEqual([]);
});
