import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, HYPER_BOTS_MAIL_ORGANIZE_TOOLS, HYPER_BOTS_PROJECT_SETUP_TOOLS, hyperBotSetLiveExcel, hyperBotsWithDirectRooms, HyperBotsChannel as B, type HyperBotsConnections, type HyperBotsSettings } from '@shared/HyperBots';
const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>(), shell: { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() } }));
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => ipc.handlers.set(name, fn), removeHandler: (name: string) => ipc.handlers.delete(name) }, shell: ipc.shell }));
import { HyperBotsRuntime, HyperBotsRuntimeError } from './HyperBotsRuntime';
import { HyperBotsStore } from './HyperBotsStore';
import { HyperBotsHub, type HyperBotsUser } from './HyperBotsHub';
import { HyperBotsTools, hyperBotsJiraTool, hyperBotsReadJira } from './HyperBotsConnectors';
import type { HyperBotsEngine } from './HyperBotsEngine';
import { registerHyperBotsIpc, registerHyperBotsUnavailable } from './HyperBotsIpc';
import { HyperTrustedWindows } from './HyperTrustedWindows';

const MESSAGE = '33333333-3333-4333-8333-333333333333';
const CONNECTIONS: HyperBotsConnections = { model: { ready: true, detail: 'm at x', defaultModel: 'm' }, outlook: { ready: false, problem: 'Classic Outlook' }, jira: { ready: false, problem: 'Jira tab' } };
const A: HyperBotsUser = { key: 'a'.repeat(64), userId: '1' };
const B2: HyperBotsUser = { key: 'b'.repeat(64), userId: '2' };
let dir = '';
beforeEach(() => { ipc.handlers.clear(); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hyper-bots-ipc-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

// Each account's Jira tab settings and token; a fake Jira records which account and project received a write.
const jiraPrefs: Record<string, unknown> = {
  'hypertask.jira.1.config': { baseUrl: 'https://a.example', projectKey: 'AAA', username: '' },
  'hypertask.jira.2.config': { baseUrl: 'https://b.example', projectKey: 'BBB', username: '' },
};
const jiraCredentials = { read: async (id: string) => ({ username: '', secret: 'tok-' + id.split('|')[0] }) };
// The model asks Scribe's Jira tool once, then answers.
const engine: HyperBotsEngine = {
  async complete(input) {
    return input.messages.some(m => m.role === 'tool')
      ? { message: { role: 'assistant', content: 'Filed.' }, finishReason: 'stop' }
      : { message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'jira_create_issue', arguments: '{"summary":"Fix login"}' } }] }, finishReason: 'tool_calls' };
  },
};

function setup(onOutlookPresenceChange?: (listener: () => void) => () => void, liveExcel: { prepare?: () => Promise<unknown>; onChange?: (listener: () => void) => () => void } = {}) {
  let who: HyperBotsUser | null = A;
  const jiraFetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ key: 'X-1' }), { status: 201 }));
  const runtimes: HyperBotsRuntime[] = [];
  const hub = new HyperBotsHub({
    directory: dir, identity: async () => who,
    create: (user, file) => {
      const runtime = new HyperBotsRuntime({ store: new HyperBotsStore(file), engine, defaultModel: async () => 'm',
        tools: new HyperBotsTools([hyperBotsJiraTool({ access: () => hyperBotsReadJira({ get: async k => jiraPrefs[k] }, jiraCredentials, user.userId), fetch: jiraFetch as never })]) });
      runtimes.push(runtime);
      return runtime;
    },
  });
  const contents = { mainFrame: {}, isDestroyed: vi.fn(() => false), send: vi.fn() };
  const owner = { webContents: contents, isDestroyed: () => false };
  const trustedWindows = new HyperTrustedWindows();
  trustedWindows.add(owner as never);
  const newsletter = { status: vi.fn(async (_key: string) => null), save: vi.fn(async (_key: string, _input: unknown) => null) };
  const deps = { hub, newsletter, onOutlookPresenceChange, prepareLiveExcel: liveExcel.prepare, onLiveExcelChange: liveExcel.onChange, connections: vi.fn(async (_user: HyperBotsUser) => CONNECTIONS), models: vi.fn(async () => ['m', 'n']) };
  const unregister = registerHyperBotsIpc(trustedWindows, deps);
  const event = { sender: contents, senderFrame: contents.mainFrame };
  const call = (channel: string, args?: unknown, from: object = event) => ipc.handlers.get(channel)!(from, args);
  return { hub, runtimes, contents, deps, unregister, event, call, jiraFetch, trustedWindows, as: (user: HyperBotsUser | null) => { who = user; } };
}

it('accepts template actions only from trusted windows and refuses paths, account overrides and fabricated offers', async () => {
  const h = setup();
  try {
    for (const channel of [B.ListTemplates, B.OpenTemplate, B.ExportTemplate, B.AnswerTemplate, B.ChooseTemplate]) {
      expect(await h.call(channel, {}, { ...h.event, senderFrame: {} })).toMatchObject({ ok: false, message: expect.stringMatching(/untrusted/i) });
    }
    expect(await h.call(B.ListTemplates, { botId: 'scout', account: B2.key })).toMatchObject({ ok: false, kind: 'format' });
    expect(await h.call(B.OpenTemplate, { botId: 'scout', templateId: '../files' })).toMatchObject({ ok: false, kind: 'format' });
    const answer = { messageId: MESSAGE, offerId: MESSAGE, templateName: 'Team Report' };
    expect(await h.call(B.AnswerTemplate, { ...answer, name: 'other.docx' })).toMatchObject({ ok: false, kind: 'format' });
    expect(await h.call(B.AnswerTemplate, answer)).toMatchObject({ ok: false, kind: 'state' });
    expect(await h.call(B.ChooseTemplate, { runId: MESSAGE, pickerId: MESSAGE, templateId: null })).toMatchObject({ ok: false, kind: 'state' });
  } finally { h.unregister(); await h.hub.stop(); }
});

it('only accepts Newsletter setup from trusted windows and resolves the signed-in account in main', async () => {
  const h = setup();
  const input = { baseUrl: 'https://newsletter.example', token: 'nlpat_' + 'x'.repeat(48) };
  try {
    expect(await h.call(B.SaveNewsletterConnection, input, { ...h.event, senderFrame: {} })).toMatchObject({ ok: false });
    expect(await h.call(B.SaveNewsletterConnection, { ...input, userKey: A.key })).toMatchObject({ ok: false, kind: 'format' });
    expect(h.deps.newsletter.save).not.toHaveBeenCalled();
    h.as(B2);
    expect(await h.call(B.SaveNewsletterConnection, input)).toMatchObject({ ok: true });
    expect(h.deps.newsletter.save).toHaveBeenCalledWith(B2.key, input);
    expect(await h.call(B.NewsletterConnection)).toEqual({ ok: true, value: null });
    expect(h.deps.newsletter.status).toHaveBeenCalledWith(B2.key);
    expect(h.contents.send).toHaveBeenCalledWith(B.Event, { type: 'connections' });
  } finally { h.unregister(); await h.hub.stop(); }
});

it('shares per-account permission settings between trusted chat and voice windows and persists them', async () => {
  const h = setup();
  const voice = { mainFrame: {}, isDestroyed: () => false, send: vi.fn() };
  h.trustedWindows.add({ webContents: voice } as never);
  const voiceSender = { sender: voice, senderFrame: voice.mainFrame };
  try {
    expect(await h.call(B.Permissions)).toEqual({ ok: true, value: { level: 'supervised', legacyReadOverrides: false } });
    expect(await h.call(B.Permissions, 'unsafe', voiceSender)).toMatchObject({ ok: false, kind: 'format' });
    expect(await h.call(B.Permissions, 'full', voiceSender)).toEqual({ ok: true, value: { level: 'full', legacyReadOverrides: false } });
    expect(await h.call(B.Permissions)).toMatchObject({ value: { level: 'full' } });
    expect(await h.call(B.Permissions, { botId: 'scout', level: 'elevated' })).toMatchObject({ value: { level: 'elevated' } });
    expect(await h.call(B.Permissions, { botId: 'scribe' })).toMatchObject({ value: { level: 'full' } });
    expect(h.contents.send).toHaveBeenCalledWith(B.Event, { type: 'settings' });
    h.as(B2);
    expect(await h.call(B.Permissions, undefined, voiceSender)).toMatchObject({ value: { level: 'supervised' } });
    h.as(A);
    expect(await h.call(B.Permissions)).toMatchObject({ value: { level: 'full' } });
    expect(await h.call(B.Permissions, { botId: 'scout' })).toMatchObject({ value: { level: 'elevated' } });
  } finally { h.unregister(); await h.hub.stop(); }
});

it('opens the recent conversation while an Outlook probe is still pending', async () => {
  const h = setup();
  let release!: (value: HyperBotsConnections) => void;
  h.deps.connections.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  try {
    const result = await h.call(B.Open, { limit: 40 });
    expect(result).toMatchObject({ ok: true, value: { roomId: 'dm-scout', connections: { model: { checking: true } }, messages: [] } });
    release(CONNECTIONS);
    await vi.waitFor(() => expect(h.contents.send).toHaveBeenCalledWith(B.Event, { type: 'connections' }));
    expect(await h.call(B.Snapshot, { roomId: 'dm-scout', limit: 40 })).toMatchObject({ ok: true, value: { connections: CONNECTIONS } });
  } finally { release?.(CONNECTIONS); h.unregister(); await h.hub.stop(); }
});

it('discards a deferred connection result when the signed-in account changes', async () => {
  const h = setup();
  let release!: (value: HyperBotsConnections) => void;
  h.deps.connections.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  try {
    await h.call(B.Open, { limit: 16 });
    h.as(B2);
    await h.call(B.Open, { limit: 16 });
    await vi.waitFor(() => expect(h.contents.send).toHaveBeenCalledWith(B.Event, { type: 'connections' }));
    h.contents.send.mockClear();
    release({ ...CONNECTIONS, jira: { ready: true, detail: 'Old project' } });
    const result = await h.call(B.Snapshot, { roomId: 'ops', limit: 16 });
    expect(result.value.connections).toEqual(CONNECTIONS);
    expect(h.contents.send).not.toHaveBeenCalled();
  } finally { release?.(CONNECTIONS); h.unregister(); await h.hub.stop(); }
});

it('refuses untrusted senders and frames before any runtime work', async () => {
  const h = setup();
  const refused = { ok: false, kind: 'state', message: 'Untrusted HyperBots caller refused.' };
  for (const from of [{ sender: h.contents, senderFrame: {} }, { sender: { mainFrame: {} }, senderFrame: {} }]) {
    for (const channel of [B.Open, B.Snapshot, B.Post, B.Decide, B.SaveSettings, B.Permissions, B.Skills, B.SaveSkill,
      B.Personalization, B.SavePersonalization, B.Models]) expect(await h.call(channel, { roomId: 'ops' }, from)).toEqual(refused);
  }
  expect(h.deps.models).not.toHaveBeenCalled();
  expect(h.runtimes).toHaveLength(0);
  await h.hub.stop();
});

it('keeps personalization within the main-verified account and rejects caller-supplied identities', async () => {
  const h = setup();
  const args = { botId: 'scout' };
  const preference = { kind: 'soul', field: 'format', value: 'Use short bullet points.' };
  try {
    expect(await h.call(B.Personalization, { ...args, account: B2.key })).toMatchObject({ ok: false, kind: 'format' });
    expect(await h.call(B.SavePersonalization, { ...args, userId: B2.userId, revision: 0, change: { type: 'save', draft: preference } }))
      .toMatchObject({ ok: false, kind: 'format' });
    expect(await h.call(B.SavePersonalization, { ...args, revision: 0, change: { type: 'save', draft: preference } }))
      .toMatchObject({ ok: true, value: { entries: [{ draft: preference }] } });
    expect(h.contents.send).toHaveBeenCalledWith(B.Event, { type: 'personalization', botId: 'scout' });
    h.as(B2);
    expect(await h.call(B.Personalization, args)).toEqual({ ok: true, value: { revision: 0, mode: 'learn', entries: [], suggestions: [] } });
    h.as(A);
    expect(await h.call(B.Personalization, args)).toMatchObject({ ok: true, value: { entries: [{ draft: preference }] } });
  } finally { h.unregister(); await h.hub.stop(); }
});

it('validates every argument strictly and passes only parsed input', async () => {
  const h = setup();
  const base = { roomId: 'ops', clientMessageId: MESSAGE, text: 'Hi' };
  for (const args of [undefined, { ...base, clientMessageId: 'x' }, { ...base, text: '' }, { ...base, text: '   ' }, { ...base, text: 'x'.repeat(20001) }, { ...base, model: '' }, { ...base, model: 'm'.repeat(201) }, { ...base, extra: 1 }, { ...base, roomId: 'Ops!' }]) {
    expect(await h.call(B.Post, args)).toMatchObject({ ok: false, kind: 'format' });
  }
  // The renderer can no longer say who it is.
  for (const args of [{ userId: '2' }, { roomId: 'ops', userId: '2' }, { roomId: 'Ops!' }]) expect(await h.call(B.Open, args)).toMatchObject({ ok: false, kind: 'format' });
  for (const args of [{ approvalId: 'x', approved: true }, { approvalId: MESSAGE, approved: 'yes' }, { approvalId: MESSAGE, approved: true, delivery: 'later' }]) expect(await h.call(B.Decide, args)).toMatchObject({ ok: false, kind: 'format' });
  expect(await h.call(B.SaveSettings, { ...HYPER_BOTS_DEFAULT_SETTINGS, version: 2 })).toMatchObject({ ok: false, kind: 'format' });
  expect(await h.call(B.SaveSkill, { id: MESSAGE, revision: 1, delete: true, userId: '2' })).toMatchObject({ ok: false, kind: 'format' });
  expect(h.runtimes).toHaveLength(0);
  const posted = await h.call(B.Post, { ...base, text: 'Hi @nobody', model: 'gpt-y' });
  expect(posted).toMatchObject({ ok: true, value: { created: true, message: { text: 'Hi @nobody', model: 'gpt-y' } } });
  expect(await h.call(B.Models)).toEqual({ ok: true, value: ['m', 'n'] });
  expect(await h.call(B.Skills)).toMatchObject({ ok: true, value: { assets: [], bots: [{ id: 'scout' }, { id: 'scribe' }] } });
  expect(await h.call(B.SaveSettings, HYPER_BOTS_DEFAULT_SETTINGS)).toEqual({ ok: true, value: hyperBotsWithDirectRooms(HYPER_BOTS_DEFAULT_SETTINGS) });
  await h.hub.stop();
});

it('gives bots of an older settings file project setup, and the upgraded settings save again unchanged', async () => {
  const h = setup();
  try {
    const old: HyperBotsSettings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS);
    delete old.projectCreationVersion;
    old.bots = old.bots.map(bot => ({ ...bot, tools: bot.tools.filter(tool => !(HYPER_BOTS_PROJECT_SETUP_TOOLS as readonly string[]).includes(tool)) }));
    const saved = await h.call(B.SaveSettings, old);
    expect(saved).toMatchObject({ ok: true, value: { projectCreationVersion: 1 } });
    for (const bot of saved.value.bots) expect(bot.tools).toEqual(expect.arrayContaining([...HYPER_BOTS_PROJECT_SETUP_TOOLS]));
    expect(await h.call(B.SaveSettings, saved.value)).toEqual(saved);
    // Project setup comes after the project page upgrade: a bot that edits tasks but never listed projects gains no page edits.
    const older: HyperBotsSettings = { ...structuredClone(old), bots: [{ ...old.bots[0]!, tools: ['hypertask_update_task'] }, old.bots[1]!] };
    delete older.projectDocumentsVersion;
    const upgraded = await h.call(B.SaveSettings, older);
    expect(upgraded.value.bots[0].tools).toEqual(expect.arrayContaining([...HYPER_BOTS_PROJECT_SETUP_TOOLS]));
    expect(upgraded.value.bots[0].tools).not.toContain('hypertask_update_document');
  } finally { await h.hub.stop(); }
});

it('gives bots of an older settings file the mail organizing tools, each asking, and the upgraded settings save again unchanged', async () => {
  const h = setup();
  try {
    const old: HyperBotsSettings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS);
    delete old.mailOrganizeVersion;
    old.permissionLevel = 'elevated';
    old.bots = old.bots.map(bot => ({ ...bot, tools: bot.tools.filter(tool => !(HYPER_BOTS_MAIL_ORGANIZE_TOOLS as readonly string[]).includes(tool)) }));
    const saved = await h.call(B.SaveSettings, old);
    expect(saved).toMatchObject({ ok: true, value: { mailOrganizeVersion: 1 } });
    for (const bot of saved.value.bots as HyperBotsSettings['bots']) {
      expect(bot.tools).toEqual(expect.arrayContaining([...HYPER_BOTS_MAIL_ORGANIZE_TOOLS]));
      for (const tool of HYPER_BOTS_MAIL_ORGANIZE_TOOLS) expect(bot.toolPolicies?.[tool]).toBe('ask');
    }
    // Twice through HyperBotsArgs.settings: the marker and the asks pass its strict schema, and nothing is added again.
    expect(await h.call(B.SaveSettings, saved.value)).toEqual(saved);
    // An owner who then allows a mail read keeps that choice on every later save.
    const allowed: HyperBotsSettings = { ...saved.value, bots: saved.value.bots.map((bot: HyperBotsSettings['bots'][number]) => ({ ...bot, toolPolicies: { ...bot.toolPolicies, outlook_list_mail_folders: 'allow' } })) };
    const kept = await h.call(B.SaveSettings, allowed);
    for (const bot of kept.value.bots as HyperBotsSettings['bots']) expect(bot.toolPolicies?.outlook_list_mail_folders).toBe('allow');
    expect(await h.call(B.SaveSettings, kept.value)).toEqual(kept);
  } finally { await h.hub.stop(); }
});

it('installs the Excel runtime when a bot is saved with the live Excel switch on, and shows the switch status afresh', async () => {
  const prepare = vi.fn(async () => undefined);
  let changed: (() => void) | undefined;
  const unsubscribe = vi.fn();
  const h = setup(undefined, { prepare, onChange: listener => { changed = listener; return unsubscribe; } });
  const excel = (ready: boolean) => ({ ...CONNECTIONS, excel: ready ? { ready: true as const, detail: 'Excel' } : { ready: false as const, problem: 'Installing the Artifact Runtime' } });
  h.deps.connections.mockResolvedValue(excel(false));
  try {
    const settings = (await h.call(B.Open, {})).value.settings as HyperBotsSettings;
    expect(await h.call(B.SaveSettings, settings)).toMatchObject({ ok: true });
    expect(prepare).not.toHaveBeenCalled();
    const withExcel = { ...settings, bots: settings.bots.map((bot, i) => i === 0 ? hyperBotSetLiveExcel(bot, true) : bot) };
    const on = await h.call(B.SaveSettings, withExcel);
    expect(on).toMatchObject({ ok: true, value: { bots: [{ id: 'scout', liveExcel: true }, { id: 'scribe' }] } });
    expect(prepare).toHaveBeenCalledTimes(1);
    // An install ending tells the window, and the next read checks again instead of serving the cached status.
    const checks = h.deps.connections.mock.calls.length;
    h.deps.connections.mockResolvedValue(excel(true));
    h.contents.send.mockClear();
    changed!();
    expect(h.contents.send).toHaveBeenCalledWith(B.Event, { type: 'connections' });
    expect((await h.call(B.Snapshot, { roomId: 'ops' })).value.connections.excel).toEqual({ ready: true, detail: 'Excel' });
    expect(h.deps.connections.mock.calls.length).toBe(checks + 1);
    // Once Excel is ready, saving again (for example a rename) starts nothing and checks no connection again.
    await h.call(B.SaveSettings, { ...on.value, bots: on.value.bots.map((bot: HyperBotsSettings['bots'][number], i: number) => i === 0 ? { ...bot, name: 'Scout 2' } : bot) });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(h.deps.connections.mock.calls.length).toBe(checks + 1);
    h.unregister();
    expect(unsubscribe).toHaveBeenCalled();
  } finally { await h.hub.stop(); }
});

it('open returns the verified account\'s room with its connections; runtime refusals read clearly', async () => {
  const h = setup();
  const opened = await h.call(B.Open, {});
  expect(h.deps.connections).toHaveBeenCalledWith(A);
  expect(opened).toMatchObject({ ok: true, value: { roomId: 'ops', connections: CONNECTIONS, settings: hyperBotsWithDirectRooms(HYPER_BOTS_DEFAULT_SETTINGS), messages: [] } });
  expect(await h.call(B.Snapshot, { roomId: 'nope' })).toEqual({ ok: false, kind: 'state', message: 'Unknown room: nope' });
  expect(await h.call(B.Decide, { approvalId: MESSAGE, approved: true })).toMatchObject({ ok: false, kind: 'state' });
  vi.spyOn(h.runtimes[0]!, 'saveSettings').mockImplementationOnce(() => { throw new HyperBotsRuntimeError('invalid', 'Bot ids must be unique.'); });
  expect(await h.call(B.SaveSettings, HYPER_BOTS_DEFAULT_SETTINGS)).toEqual({ ok: false, kind: 'format', message: 'Bot ids must be unique.' });
  h.as(null);
  for (const channel of [B.Open, B.Snapshot, B.Post, B.Decide, B.SaveSettings, B.Models]) expect(await h.call(channel, channel === B.Snapshot ? { roomId: 'ops' } : channel === B.Open ? {} : undefined)).toMatchObject({ ok: false });
  expect(await h.call(B.Open, {})).toEqual({ ok: false, kind: 'state', message: 'Sign in to HyperTask to use Bots.' });
  await h.hub.stop();
});

it('forwards events only from the active account\'s runtime until unregistered', async () => {
  const h = setup();
  await h.call(B.Open, {});
  const [first] = h.runtimes;
  first!.events.emit('event', { type: 'settings' });
  expect(h.contents.send).toHaveBeenCalledWith(B.Event, { type: 'settings' });
  h.contents.isDestroyed.mockReturnValue(true);
  first!.events.emit('event', { type: 'settings' });
  expect(h.contents.send).toHaveBeenCalledTimes(1);
  h.contents.isDestroyed.mockReturnValue(false);
  h.as(B2);
  await h.call(B.Open, {});
  first!.events.emit('event', { type: 'settings' });
  expect(h.contents.send).toHaveBeenCalledTimes(1);
  h.runtimes[1]!.events.emit('event', { type: 'settings' });
  expect(h.contents.send).toHaveBeenCalledTimes(2);
  h.unregister();
  h.runtimes[1]!.events.emit('event', { type: 'settings' });
  expect(h.contents.send).toHaveBeenCalledTimes(2);
  expect(ipc.handlers.size).toBe(0);
  await h.hub.stop();
});

it('event-driven snapshots share one connection probe per account for a while; open always probes again', async () => {
  const h = setup();
  await h.call(B.Open, {});
  for (let i = 0; i < 3; i++) expect(await h.call(B.Snapshot, { roomId: 'ops' })).toMatchObject({ ok: true, value: { connections: CONNECTIONS } });
  expect(h.deps.connections).toHaveBeenCalledTimes(1);
  await h.call(B.Open, {});
  expect(h.deps.connections).toHaveBeenCalledTimes(2);
  h.as(B2);
  await h.call(B.Snapshot, { roomId: 'ops' });
  expect(h.deps.connections.mock.calls.map(c => c[0].userId)).toEqual(['1', '1', '2']);
  await h.hub.stop();
});

it('a window that throws while receiving an event does not reach the runtime', async () => {
  const h = setup();
  await h.call(B.Open, {});
  h.contents.send.mockImplementation(() => { throw new Error('Render frame was disposed'); });
  expect(() => h.runtimes[0]!.events.emit('event', { type: 'settings' })).not.toThrow();
  await h.hub.stop();
});

// Audits #4 and #5: account B can neither see nor approve A's pending Jira write, and A's write goes to A's Jira only.
it('audit #4/#5: another signed-in account cannot read or approve the first account\'s work, and the write uses the proposer\'s Jira', async () => {
  const h = setup();
  await h.call(B.Open, {});
  expect(await h.call(B.Post, { roomId: 'ops', clientMessageId: MESSAGE, text: '@scribe file the login bug' })).toMatchObject({ ok: true });
  let approvalId = '';
  await vi.waitFor(async () => {
    const snap = await h.call(B.Snapshot, { roomId: 'ops' });
    expect(snap.value.approvals[0]).toMatchObject({ status: 'pending', tool: 'jira_create_issue', destination: 'Jira project AAA at https://a.example as token' });
    approvalId = snap.value.approvals[0].id;
  });
  // B signs in on the same Windows profile and opens Bots: an empty room, and A's approval does not exist for B.
  h.as(B2);
  const seen = await h.call(B.Open, {});
  expect(seen).toMatchObject({ ok: true, value: { messages: [], approvals: [], runs: [] } });
  expect(await h.call(B.Decide, { approvalId, approved: true })).toMatchObject({ ok: false, kind: 'state', message: expect.stringContaining('Unknown approval') });
  expect(h.jiraFetch).not.toHaveBeenCalled();
  // A signs back in; the pending request is still A's, and approving it writes to A's project with A's token.
  h.as(A);
  expect(await h.call(B.Open, {})).toMatchObject({ ok: true, value: { approvals: [{ id: approvalId, status: 'pending' }] } });
  expect(await h.call(B.Decide, { approvalId, approved: true })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(h.jiraFetch).toHaveBeenCalledTimes(1));
  const [url, init] = h.jiraFetch.mock.calls[0]!;
  expect(url).toBe('https://a.example/rest/api/2/issue');
  expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok-1');
  expect(JSON.parse(String(init.body)).fields.project).toEqual({ key: 'AAA' });
  await h.hub.stop();
});

it('when HyperBots cannot start, every channel answers with the reason', async () => {
  const unregister = registerHyperBotsUnavailable('EACCES: state.json');
  for (const channel of [B.Open, B.Snapshot, B.Post, B.Decide, B.SaveSettings, B.Models]) {
    expect(await ipc.handlers.get(channel)!({}, {})).toEqual({ ok: false, kind: 'state', message: 'HyperBots could not start. EACCES: state.json' });
  }
  unregister();
  expect(ipc.handlers.size).toBe(0);
});

it('invalidates cached Outlook connections on presence change and prompts an immediate renderer refresh', async () => {
  let changed!: () => void; const off = vi.fn();
  const h = setup(listener => { changed = listener; return off; });
  try {
    await h.call(B.Open, {}); await h.call(B.Snapshot, { roomId: 'ops' }); expect(h.deps.connections).toHaveBeenCalledOnce();
    changed(); expect(h.contents.send).toHaveBeenCalledWith(B.Event, { type: 'settings' });
    await h.call(B.Snapshot, { roomId: 'ops' }); expect(h.deps.connections).toHaveBeenCalledTimes(2);
    h.unregister(); expect(off).toHaveBeenCalledOnce();
  } finally { await h.hub.stop(); }
});

it('serves a project files folder without any bot, so removing the first bot keeps the project Files panel working', async () => {
  const { HyperBotWorkspace } = await import('./HyperBotWorkspace');
  const project = '44444444-4444-4444-8444-444444444444';
  const hidden = '55555555-5555-4555-8555-555555555555';
  let workspace: InstanceType<typeof HyperBotWorkspace> | null = null;
  const hub = new HyperBotsHub({
    directory: dir, identity: async () => A,
    create: (_user, file) => {
      workspace = new HyperBotWorkspace(path.join(path.dirname(file), 'bot-files'));
      return new HyperBotsRuntime({ store: new HyperBotsStore(file), engine, defaultModel: async () => 'm', tools: new HyperBotsTools([]), workspace,
        resolveProject: async id => id === project ? { id, name: 'Website' } : null });
    },
  });
  const contents = { mainFrame: {}, isDestroyed: vi.fn(() => false), send: vi.fn() };
  const trustedWindows = new HyperTrustedWindows();
  trustedWindows.add({ webContents: contents, isDestroyed: () => false } as never);
  const unregister = registerHyperBotsIpc(trustedWindows, { hub, newsletter: { status: vi.fn(async () => null), save: vi.fn(async () => null) }, connections: vi.fn(async () => CONNECTIONS), models: vi.fn(async () => []) });
  const call = (channel: string, args?: unknown) => ipc.handlers.get(channel)!({ sender: contents, senderFrame: contents.mainFrame }, args);
  try {
    expect(await call(B.Open, {})).toMatchObject({ ok: true });
    for (const id of [project, hidden]) {
      workspace!.ensureScopeFilesDir({ kind: 'project', projectId: id });
      fs.writeFileSync(path.join(workspace!.scopeFilesDir({ kind: 'project', projectId: id }), 'plan.md'), '# Plan');
    }
    // A listing for a bot instance that is not the bot's current one (a deleted bot's replies) finds nothing.
    expect(await call(B.ListFiles, { botId: 'scout', botInstance: '66666666-6666-4666-8666-666666666666' })).toMatchObject({ ok: false, message: expect.stringMatching(/removed or changed/) });
    expect(await call(B.ListFiles, { botId: 'scout', projectId: project })).toEqual({ ok: true, value: [expect.objectContaining({ name: 'plan.md' })] });
    // The owner removes the first bot (the one the project page used to borrow).
    const settings = (await call(B.Open, {})).value.settings;
    expect(settings.bots[0].id).toBe('scout');
    expect(await call(B.SaveSettings, { ...settings, bots: settings.bots.slice(1), rooms: [{ id: 'solo', name: 'Solo', botIds: [settings.bots[1].id] }] })).toMatchObject({ ok: true });
    expect(await call(B.ListFiles, { botId: 'scout', projectId: project })).toMatchObject({ ok: false, message: expect.stringMatching(/bot folder is unavailable/) });

    expect(await call(B.ListProjectFiles, { projectId: project })).toEqual({ ok: true, value: [expect.objectContaining({ name: 'plan.md', size: 6 })] });
    // A project the owner cannot access stays closed, and the target is validated.
    expect(await call(B.ListProjectFiles, { projectId: hidden })).toMatchObject({ ok: false, message: expect.stringMatching(/no longer have access/) });
    expect(await call(B.DeleteProjectFile, { projectId: hidden, name: 'plan.md' })).toMatchObject({ ok: false });
    expect(await call(B.ListProjectFiles, { projectId: 'not-a-project' })).toMatchObject({ ok: false, kind: 'format' });
    expect(await call(B.DeleteProjectFile, { projectId: project, name: '../escape.md' })).toMatchObject({ ok: false, kind: 'format' });
    expect(await call(B.DeleteProjectFile, { projectId: project, name: 'plan.md', digest: 'f'.repeat(64) })).toMatchObject({ ok: false, message: expect.stringMatching(/removed or changed/) });
    expect(await call(B.DeleteProjectFile, { projectId: project, name: 'plan.md' })).toEqual({ ok: true, value: [] });
    expect(fs.existsSync(path.join(workspace!.scopeFilesDir({ kind: 'project', projectId: hidden }), 'plan.md'))).toBe(true);
  } finally { unregister(); await hub.stop(); }
});

it('reads a stored file for the preview with the same target, project and digest checks as open-file', async () => {
  const { HyperBotWorkspace } = await import('./HyperBotWorkspace');
  const { createHash } = await import('node:crypto');
  const project = '44444444-4444-4444-8444-444444444444';
  const hidden = '55555555-5555-4555-8555-555555555555';
  let workspace: InstanceType<typeof HyperBotWorkspace> | null = null;
  const hub = new HyperBotsHub({
    directory: dir, identity: async () => A,
    create: (_user, file) => {
      workspace = new HyperBotWorkspace(path.join(path.dirname(file), 'bot-files'));
      return new HyperBotsRuntime({ store: new HyperBotsStore(file), engine, defaultModel: async () => 'm', tools: new HyperBotsTools([]), workspace,
        resolveProject: async id => id === project ? { id, name: 'Website' } : null });
    },
  });
  const contents = { mainFrame: {}, isDestroyed: vi.fn(() => false), send: vi.fn() };
  const trustedWindows = new HyperTrustedWindows();
  trustedWindows.add({ webContents: contents, isDestroyed: () => false } as never);
  const unregister = registerHyperBotsIpc(trustedWindows, { hub, newsletter: { status: vi.fn(async () => null), save: vi.fn(async () => null) }, connections: vi.fn(async () => CONNECTIONS), models: vi.fn(async () => []) });
  const call = (channel: string, args?: unknown, from: object = { sender: contents, senderFrame: contents.mainFrame }) => ipc.handlers.get(channel)!(from, args);
  try {
    expect(await call(B.Open, {})).toMatchObject({ ok: true });
    const own = workspace!.ensureScopeFilesDir({ kind: 'bot', botId: 'scout' });
    fs.writeFileSync(path.join(own, 'report.csv'), 'a,b\n1,2\n');
    for (const id of [project, hidden]) fs.writeFileSync(path.join(workspace!.ensureScopeFilesDir({ kind: 'project', projectId: id }), 'plan.md'), '# Plan');
    const digest = createHash('sha256').update('a,b\n1,2\n').digest('hex');

    const read = await call(B.ReadFile, { botId: 'scout', name: 'report.csv', digest });
    expect(read).toMatchObject({ ok: true, value: { name: 'report.csv', size: 8 } });
    expect(new TextDecoder().decode(read.value.data)).toBe('a,b\n1,2\n');
    expect(await call(B.ReadFile, { botId: 'scout', name: 'plan.md', projectId: project })).toMatchObject({ ok: true, value: { name: 'plan.md', size: 6 } });

    // A file changed since the message, another project, unsafe names, extra fields and untrusted callers are refused.
    expect(await call(B.ReadFile, { botId: 'scout', name: 'report.csv', digest: 'f'.repeat(64) })).toMatchObject({ ok: false, message: expect.stringMatching(/removed or changed/) });
    expect(await call(B.ReadFile, { botId: 'scout', name: 'plan.md', projectId: hidden })).toMatchObject({ ok: false, message: expect.stringMatching(/no longer have access/) });
    expect(await call(B.ReadFile, { botId: 'scout', name: '../report.csv' })).toMatchObject({ ok: false, kind: 'format' });
    expect(await call(B.ReadFile, { botId: 'scout', name: 'report.csv', path: 'C:/report.csv' })).toMatchObject({ ok: false, kind: 'format' });
    expect(await call(B.ReadFile, { botId: 'scout', name: 'report.csv' }, { sender: contents, senderFrame: {} })).toMatchObject({ ok: false, message: 'Untrusted HyperBots caller refused.' });
    for (const channel of [B.LaunchFile, B.RevealFile]) {
      expect(await call(channel, { botId: 'scout', name: 'report.csv', digest: 'f'.repeat(64) })).toMatchObject({ ok: false, message: expect.stringMatching(/removed or changed/) });
      expect(await call(channel, { botId: 'scout', name: 'plan.md', projectId: hidden })).toMatchObject({ ok: false });
    }

    // Open in default app: a .csv opens in its app; a script (.js runs in Windows Script Host) is shown in its folder.
    fs.writeFileSync(path.join(own, 'run.js'), 'WScript.Echo(1)');
    expect(await call(B.LaunchFile, { botId: 'scout', name: 'report.csv', digest })).toMatchObject({ ok: true });
    expect(ipc.shell.openPath).toHaveBeenCalledWith(expect.stringMatching(/report\.csv$/));
    ipc.shell.openPath.mockClear();
    expect(await call(B.LaunchFile, { botId: 'scout', name: 'run.js' })).toMatchObject({ ok: true });
    expect(ipc.shell.openPath).not.toHaveBeenCalled();
    expect(ipc.shell.showItemInFolder).toHaveBeenCalledWith(expect.stringMatching(/run\.js$/));

    // Past the file size limit nothing is read.
    fs.writeFileSync(path.join(own, 'big.txt'), Buffer.alloc(16 * 1024 * 1024 + 1, 0x61));
    expect(await call(B.ReadFile, { botId: 'scout', name: 'big.txt' })).toMatchObject({ ok: false, message: expect.stringMatching(/size limit/) });
  } finally { unregister(); await hub.stop(); }
});
