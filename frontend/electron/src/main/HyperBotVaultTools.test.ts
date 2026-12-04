import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { hyperBotCredentialUrl } from '@shared/HyperBotSecrets';
import { HyperBotVault, hyperBotClipboardOwned } from './HyperBotVault';
import { hyperBotVaultTools } from './HyperBotVaultTools';
import { HyperBotWorkspace } from './HyperBotWorkspace';
import { hyperBotFileTools } from './HyperBotFileTools';
import { HyperBotsRuntime } from './HyperBotsRuntime';
import { HyperBotsStore } from './HyperBotsStore';
import { HyperBotsTools } from './HyperBotsConnectors';
import type { HyperBotsEngine } from './HyperBotsEngine';

const roots: string[] = [];
const sample = 'fixture-secret-value';
const encode = (text: string) => Buffer.from(Buffer.from(text).toString('base64'));
const cipher = { isEncryptionAvailable: () => true, encryptString: encode, decryptString: (data: Buffer) => Buffer.from(data.toString(), 'base64').toString() };
afterEach(() => { vi.useRealTimers(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

const toolCall = (name: string, args: object, id = name) => ({ message: { role: 'assistant' as const, content: null,
  tool_calls: [{ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } }] }, finishReason: 'tool_calls' });
const done = { message: { role: 'assistant' as const, content: 'Done.' }, finishReason: 'stop' };
const roomId = 'dm-scout';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hyper-bot-secret-test-'));
  roots.push(root);
  const store = new HyperBotsStore(path.join(root, 'state.json'));
  let clipboardText = '';
  const clipboard = { writeText: vi.fn((text: string) => { clipboardText = text; }), readText: vi.fn(() => clipboardText), clear: vi.fn(() => { clipboardText = ''; }) };
  const vault = new HyperBotVault(root, cipher, clipboard);
  const fetcher = vi.fn<typeof fetch>();
  const tools = hyperBotVaultTools(vault, fetcher);
  const complete = vi.fn<HyperBotsEngine['complete']>().mockResolvedValue(done);
  const runtime = new HyperBotsRuntime({ store, vault, engine: { complete }, tools: new HyperBotsTools(tools), defaultModel: async () => 'fixture' });
  return { root, store, clipboard, vault, tools, fetcher, complete, runtime,
    post: (text = 'Request a login') => runtime.post({ roomId, text, clientMessageId: randomUUID() }),
    card: () => runtime.snapshot(roomId).messages.findLast(row => row.secretRequest)!,
  };
}

it('saves only encrypted values, rejects mismatched fields and duplicate answers, and reports metadata to the model', async () => {
  const t = setup();
  t.complete.mockResolvedValueOnce(toolCall('vault_request_secret', { label: 'חשבון', reason: 'Connect to the service', site: 'https://example.test' }));
  await t.post(); await t.runtime.idle();
  const card = t.card();
  expect(card.secretRequest).toMatchObject({ status: 'pending', fields: [{ name: 'username', masked: false }, { name: 'password', masked: true }] });
  const answer = { botId: 'scout', runId: card.runId!, requestId: card.id, decision: 'save' as const };
  expect(() => t.runtime.answerSecretRequest({ ...answer, runId: randomUUID(), values: { username: 'owner', password: sample } })).toThrow('ended');
  expect(() => t.runtime.answerSecretRequest({ ...answer, values: { password: sample } })).toThrow('Complete the fields');
  expect(() => t.runtime.answerSecretRequest({ ...answer, values: { username: 'owner', password: sample, extra: 'no' } })).toThrow('Complete the fields');
  t.runtime.answerSecretRequest({ ...answer, values: { username: 'owner', password: sample } });
  expect(() => t.runtime.answerSecretRequest({ ...answer, values: { username: 'owner', password: sample } })).toThrow('ended');
  await t.runtime.idle();
  expect(t.card().secretRequest?.status).toBe('saved');
  expect(t.vault.listForBots()).toMatchObject([{ id: card.id, label: 'חשבון', kind: 'login', site: 'https://example.test', username: 'owner', createdBy: 'scout' }]);
  const exportable = JSON.stringify(t.complete.mock.calls) + fs.readFileSync(t.store.file!, 'utf8') + JSON.stringify(t.runtime.snapshot(roomId));
  expect(exportable).not.toContain(sample);
  expect(exportable).toContain('saved');
  expect(t.vault.withCredential(card.id, (_entry, secret) => secret)).toBe(sample);
  await t.runtime.stop();
});

it('expires, declines and cancels cards with no credential written', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const t = setup();
  const ask = (id: string) => toolCall('vault_request_secret', { label: 'Token', reason: 'Connect', kind: 'token', timeoutSeconds: 1 }, id);
  t.complete.mockResolvedValueOnce(ask('one'));
  await t.post(); await t.runtime.idle();
  await vi.advanceTimersByTimeAsync(1000); await t.runtime.idle();
  expect(t.card().secretRequest?.status).toBe('timed_out');
  t.complete.mockResolvedValueOnce(ask('two'));
  await t.post(); await t.runtime.idle();
  const card = t.card();
  t.runtime.answerSecretRequest({ botId: 'scout', runId: card.runId!, requestId: card.id, decision: 'decline', values: {} });
  await t.runtime.idle();
  expect(t.card().secretRequest?.status).toBe('declined');
  t.complete.mockResolvedValueOnce(ask('three'));
  await t.post(); await t.runtime.idle();
  await t.runtime.stop();
  expect(t.card().secretRequest?.status).toBe('cancelled');
  expect(t.vault.list()).toEqual([]);
});

it('ends a waiting run when its bot is deleted from a surviving group', async () => {
  const t = setup();
  t.complete.mockResolvedValueOnce(toolCall('vault_request_secret', { label: 'Service', reason: 'Sign in' }));
  const posted = await t.runtime.post({ roomId: 'ops', text: '@scout Connect to the service', clientMessageId: randomUUID() });
  await t.runtime.idle();
  const run = posted.runs[0]!;
  expect(t.store.getRun(run.id)?.status).toBe('waiting_approval');
  const settings = t.runtime.settings();
  t.runtime.saveSettings({ ...settings, bots: settings.bots.filter(bot => bot.id !== 'scout'), rooms: settings.rooms
    .filter(room => room.id !== 'dm-scout').map(room => ({ ...room, botIds: room.botIds.filter(id => id !== 'scout') })) });
  expect(t.store.getRun(run.id)?.status).toBe('failed');
  expect(t.runtime.snapshot('ops').messages.find(message => message.secretRequest)?.secretRequest?.status).toBe('cancelled');
  await t.runtime.stop();
});

it('binds HTTP to the approved origin, strips credential echoes and requires owner approval even with Full access', async () => {
  const t = setup();
  t.runtime.saveSettings({ ...t.runtime.settings(), permissionLevel: 'full' });
  const entry = t.vault.add({ label: 'Service', username: '', password: sample, kind: 'token', site: 'https://example.test', botsMayUse: true });
  const args = { entryId: entry.id, url: 'https://example.test/service?q=1', method: 'GET' };
  const tool = t.tools.find(row => row.name === 'vault_http_request')!;
  await expect(tool.bind!({ ...args, url: 'https://example.test.evil.test/' }, new AbortController().signal)).rejects.toThrow('outside');
  const pathOf = async (url: string) => (await tool.bind!({ ...args, url }, new AbortController().signal)).card?.find(row => row.label === 'Path')?.value;
  expect(await pathOf('https://example.test/%D7%93%D7%95%D7%97?%D7%A9%D7%A0%D7%94=2026')).toBe('/דוח?שנה=2026');
  expect(await pathOf('https://example.test/a%2Fb%E2%80%AE')).toBe('/a%2Fb%E2%80%AE');
  expect(hyperBotCredentialUrl('http://127.evil.test')).toBeUndefined();
  expect(hyperBotCredentialUrl('http://127.2.1.1')?.origin).toBe('http://127.2.1.1');
  expect(() => tool.parse({ ...args, headers: { authorization: 'forbidden' } })).toThrow();
  t.complete.mockResolvedValueOnce(toolCall(tool.name, args));
  t.fetcher.mockResolvedValueOnce(Response.json({ echo: sample, authorization: 'Bearer ' + sample }));
  await t.post('Read the saved service status'); await t.runtime.idle();
  const approval = t.runtime.snapshot(roomId).approvals[0]!;
  expect(approval).toMatchObject({ status: 'pending', destination: 'https://example.test', card: [
    { label: 'Vault entry', value: 'Service' }, { label: 'Method', value: 'GET' }, { label: 'Path', value: '/service?q=1' },
  ] });
  expect(approval.turnId).toBeUndefined();
  expect(t.fetcher).not.toHaveBeenCalled();
  t.runtime.decide(approval.id, true); await t.runtime.idle();
  expect(t.fetcher.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual', credentials: 'omit', cache: 'no-store', headers: { authorization: 'Bearer ' + sample } });
  expect(JSON.stringify(t.complete.mock.calls)).toContain('[redacted]');
  expect(JSON.stringify(t.complete.mock.calls)).not.toContain(sample);
  expect(fs.readFileSync(t.store.file!, 'utf8')).not.toContain(sample);
  await t.runtime.stop();
});

it('migrates vault rows, restricts bot metadata, and retries clipboard locks without releasing ownership early', async () => {
  vi.useFakeTimers();
  const t = setup();
  const id = randomUUID();
  fs.writeFileSync(path.join(t.root, 'vault.enc'), encode(JSON.stringify([{ id, label: 'Legacy', username: 'owner', password: sample }])));
  expect(t.vault.list()).toMatchObject([{ id, kind: 'login', botsMayUse: false, createdBy: 'user' }]);
  expect(t.vault.listForBots()).toEqual([]);
  t.vault.setBotAccess(id, true);
  expect(t.vault.listForBots()[0]?.id).toBe(id);
  await t.vault.copy(id);
  t.clipboard.readText.mockImplementationOnce(() => { throw new Error('locked'); });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(hyperBotClipboardOwned(t.clipboard)).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(t.clipboard.readText()).toBe('');
  expect(hyperBotClipboardOwned(t.clipboard)).toBe(false);
  await t.runtime.stop();
});

it('unblocks clipboard access immediately when Windows reports a replacement', async () => {
  vi.useFakeTimers();
  const t = setup();
  let sequence = 1;
  const vault = new HyperBotVault(t.root, cipher, t.clipboard, () => sequence);
  const entry = vault.add({ label: 'Clipboard entry', username: '', password: sample });
  await vault.copy(entry.id);
  expect(hyperBotClipboardOwned(t.clipboard)).toBe(true);
  t.clipboard.writeText('new text');
  sequence++;
  expect(hyperBotClipboardOwned(t.clipboard)).toBe(false);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(t.clipboard.readText()).toBe('new text');
  await vault.stop();
});

it('refuses an oversized encrypted vault without replacing the readable file', () => {
  const t = setup();
  const original = t.vault.add({ label: 'First entry', username: '', password: sample });
  const oversized = new HyperBotVault(t.root, { ...cipher, encryptString: () => Buffer.alloc(4 * 1024 * 1024 + 1) }, t.clipboard);
  expect(() => oversized.add({ label: 'New entry', username: '', password: sample })).toThrow('out of space');
  expect(t.vault.list()).toEqual([original]);
});

it('emits endpoint-safe Unicode regular expressions in vault and file tool schemas', () => {
  const t = setup();
  function check(value: unknown) {
    if (!value || typeof value !== 'object') return;
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'pattern') expect(() => new RegExp(String(entry), 'u')).not.toThrow();
      else check(entry);
    }
  }
  for (const tool of [...t.tools, ...hyperBotFileTools(new HyperBotWorkspace(t.root))]) check(tool.parameters);
});
