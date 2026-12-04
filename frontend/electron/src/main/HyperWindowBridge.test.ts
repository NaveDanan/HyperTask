import { describe, expect, it, vi } from 'vitest';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { HyperWindowChannel, hyperWindowAccountKey, type HyperWindowCancel, type HyperWindowEnvelope } from '@shared/HyperWindowBridge';
import { hyperWindowAnswer, type HyperWindowBridgeDeps } from '@shared/HyperWindowBridgeHandler';
import { HYPER_CORE_FAKE_ACCOUNT, hyperCoreFake, hyperCoreRefusal as refusal, hyperWindowFakeDeps, signal } from './HyperBotsCoreHost.test-support';
import { HyperBotsToolError } from './HyperBotsRuntime';
import { HyperWindowBridge } from './HyperWindowBridge';

// The window bridge end to end: main's HyperWindowBridge sends a request over a fake IPC to the window's handler
// (the module DesktopHomeScreen wires to the live tabs and theme stores), which answers through the reply channel.

function wire(deps: HyperWindowBridgeDeps, options: { replyAs?: number; timeoutMs?: number; drop?: boolean; hold?: boolean } = {}) {
  let reply: ((event: { sender: { id: number } }, raw: unknown) => unknown) | undefined;
  const sent: HyperWindowEnvelope[] = [];
  const cancelled = new Set<string>();
  const held: (() => Promise<void>)[] = [];
  const answer = (envelope: HyperWindowEnvelope) => hyperWindowAnswer(envelope.request, deps, { guard: envelope.guard, cancelled: () => cancelled.has(envelope.requestId) })
    .then(result => { reply!({ sender: { id: options.replyAs ?? 7 } }, { requestId: envelope.requestId, reply: result }); return result; });
  const target = {
    id: 7, isDestroyed: () => false,
    send: (channel: string, payload: unknown) => {
      expect(channel).toBe(HyperWindowChannel.Request);
      if ((payload as HyperWindowCancel).cancel) { cancelled.add((payload as HyperWindowCancel).requestId); return; }
      const envelope = payload as HyperWindowEnvelope;
      sent.push(envelope);
      if (options.drop) return;
      // A held request reaches the window only when the test delivers it (a slow or busy window).
      if (options.hold) held.push(async () => { await answer(envelope); });
      else void answer(envelope);
    },
  };
  const ipc = { handle: vi.fn((channel: string, listener: typeof reply) => { expect(channel).toBe(HyperWindowChannel.Reply); reply = listener; }) };
  const bridge = new HyperWindowBridge(() => target, ipc, options.timeoutMs ?? 2_000);
  return { bridge, sent, held, cancelled, reply: () => reply! };
}
const expect1 = (sessionId?: string) => ({ accountId: HYPER_CORE_FAKE_ACCOUNT, workspaceId: 'ws-1', ...(sessionId && { sessionId }) });

describe('window bridge round trip', () => {
  it('lists tabs with their kind, title, pin and current state, and the window’s workspace and session', async () => {
    const { deps, state } = hyperWindowFakeDeps();
    const { bridge, sent } = wire(deps);
    const answer = await bridge.request({ type: 'tabs' }, signal, expect1());
    expect(answer).toMatchObject({ workspaceId: 'ws-1', sessionId: state.sessionId });
    expect(answer.value.tabs).toEqual([
      { tabId: '1', pluginId: 'local-tool:home', kind: 'tool', title: 'Home', pinned: true, current: false },
      { tabId: '2', pluginId: 'page-a', kind: 'page', title: 'Plan', viewId: 'page-a', pinned: false, current: true },
      { tabId: '3', pluginId: 'page-b', kind: 'page', title: 'Draft', viewId: 'page-b', pinned: false, current: false },
    ]);
    expect(sent[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[0].guard).toMatchObject({ accountId: HYPER_CORE_FAKE_ACCOUNT, workspaceId: 'ws-1' });
    expect(sent[0].guard.expiresAt).toBeGreaterThan(Date.now());
  });

  it('opens, selects, pins and closes tabs in the window', async () => {
    const { deps, state } = hyperWindowFakeDeps();
    const { bridge } = wire(deps);
    const session = expect1(state.sessionId);
    expect((await bridge.request({ type: 'open-tab', viewId: 'page-c', newTab: true }, signal, session)).value.tabs.at(-1)).toMatchObject({ viewId: 'page-c', current: true });
    await bridge.request({ type: 'select-tab', tabId: '3', pluginId: 'page-b' }, signal, session);
    expect(state.currentIndex).toBe(2);
    await bridge.request({ type: 'pin-tab', tabId: '3', pluginId: 'page-b', title: 'Draft', kind: 'page', pinned: true }, signal, session);
    expect(state.tabs.find(tab => tab.key === 3)?.isPinned).toBe(true);
    await bridge.request({ type: 'close-tab', tabId: '2', pluginId: 'page-a', title: 'Plan', kind: 'page' }, signal, session);
    expect(state.tabs.map(tab => tab.plugin.id)).not.toContain('page-a');
  });

  it('never closes a tab with unsaved edits, a pinned tab, or a tab that now shows another page or title', async () => {
    const { deps, state } = hyperWindowFakeDeps();
    const { bridge } = wire(deps);
    const session = expect1(state.sessionId);
    state.unsaved.add('page-b');
    expect((await bridge.request({ type: 'tabs' }, signal, session)).value.tabs[2]).toMatchObject({ unsaved: true });
    await refusal(bridge.request({ type: 'close-tab', tabId: '3', pluginId: 'page-b', title: 'Draft', kind: 'page' }, signal, session), /not saved/);
    await refusal(bridge.request({ type: 'close-tab', tabId: '1', pluginId: 'local-tool:home', title: 'Home', kind: 'tool' }, signal, session), /Pinned/);
    await refusal(bridge.request({ type: 'close-tab', tabId: '2', pluginId: 'page-b', title: 'Plan', kind: 'page' }, signal, session), /changed since approval/);
    await refusal(bridge.request({ type: 'close-tab', tabId: '2', pluginId: 'page-a', title: 'Old title', kind: 'page' }, signal, session), /changed since approval/);
    await refusal(bridge.request({ type: 'open-tab', viewId: 'gone', newTab: false }, signal, session), /no longer there/);
    expect(state.tabs).toHaveLength(3);
  });

  it('sets a theme only when the stored theme and the theme’s definition are the ones the approval saw', async () => {
    const { deps, state } = hyperWindowFakeDeps();
    const { bridge } = wire(deps);
    const session = expect1(state.sessionId);
    const themes = (await bridge.request({ type: 'themes' }, signal, session)).value;
    expect(themes).toMatchObject({ current: 'default', mode: 'light', themes: [{ id: 'default' }, { id: 'grove' }, { id: 'ocean', modes: ['dark'] }] });
    const grove = { label: 'Grove', modes: ['light', 'dark'] as ('light' | 'dark')[], builtIn: true };
    state.preference = 'ocean';
    await refusal(bridge.request({ type: 'set-theme', themeId: 'grove', expect: themes.state, theme: grove }, signal, session), /changed since approval/);
    state.preference = 'system';
    await refusal(bridge.request({ type: 'set-theme', themeId: 'missing', expect: themes.state, theme: grove }, signal, session), /no longer there/);
    await refusal(bridge.request({ type: 'set-theme', themeId: 'grove', expect: themes.state, theme: { ...grove, label: 'Other' } }, signal, session), /changed since approval/);
    expect((await bridge.request({ type: 'set-theme', themeId: 'grove', expect: themes.state, theme: grove }, signal, session)).value.current).toBe('grove');
    expect(state.preference).toBe('grove');
  });

  it('accepts a reply only from the window it asked, and times out or cancels otherwise', async () => {
    const { deps } = hyperWindowFakeDeps();
    await refusal(wire(deps, { replyAs: 99, timeoutMs: 50 }).bridge.request({ type: 'tabs' }, signal, expect1()), /not ready/);
    await refusal(wire(deps, { drop: true, timeoutMs: 50 }).bridge.request({ type: 'tabs' }, signal, expect1()), /not ready/);
    const controller = new AbortController();
    const pending = wire(deps, { drop: true }).bridge.request({ type: 'tabs' }, controller.signal, expect1());
    controller.abort();
    await refusal(pending, /cancelled/);
  });

  it('a change delivered after main timed out is refused by the window, and main reports an unknown outcome', async () => {
    const { deps, state } = hyperWindowFakeDeps();
    const { bridge, held, cancelled, sent } = wire(deps, { hold: true, timeoutMs: 20 });
    const error = await bridge.request({ type: 'close-tab', tabId: '2', pluginId: 'page-a', title: 'Plan', kind: 'page' }, signal, expect1(state.sessionId)).catch(e => e);
    expect(error).toBeInstanceOf(HyperBotsToolError);
    expect(error).toMatchObject({ kind: 'transport', message: expect.stringMatching(/may or may not/) });
    expect(cancelled.has(sent[0].requestId)).toBe(true);
    await held[0]();
    expect(state.tabs.map(tab => tab.key)).toContain(2);
  });

  it('the window refuses a change after its expiry even without the cancel, and a cancelled change before it', async () => {
    const { deps, state } = hyperWindowFakeDeps();
    const close = { type: 'close-tab', tabId: '2', pluginId: 'page-a', title: 'Plan', kind: 'page' } as const;
    const guard = { ...expect1(state.sessionId), expiresAt: Date.now() + 60_000 };
    state.now = () => Date.now() + 120_000;
    expect(await hyperWindowAnswer(close, deps, { guard })).toMatchObject({ ok: false, code: 'stale' });
    state.now = () => Date.now();
    expect(await hyperWindowAnswer(close, deps, { guard, cancelled: () => true })).toMatchObject({ ok: false, code: 'stale' });
    expect(state.tabs).toHaveLength(3);
  });

  it('a cancel while the window is between checks stops the change (abort after dispatch is an unknown outcome)', async () => {
    const { deps, state } = hyperWindowFakeDeps();
    let release!: () => void;
    const parked = new Promise<void>(resolve => { release = resolve; });
    deps.getView = async id => { await parked; return state.views.get(id) ?? null; };
    const { bridge } = wire(deps);
    const controller = new AbortController();
    const pending = bridge.request({ type: 'open-tab', viewId: 'page-c', newTab: true }, controller.signal, expect1(state.sessionId));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'transport' });
    release();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(state.tabs.map(tab => tab.plugin.id)).not.toContain('page-c');
  });

  it('the window refuses a request for another account, workspace or window session, and a change without a session', async () => {
    const { deps, state } = hyperWindowFakeDeps();
    const close = { type: 'close-tab', tabId: '2', pluginId: 'page-a', title: 'Plan', kind: 'page' } as const;
    const guard = { ...expect1(state.sessionId), expiresAt: Date.now() + 60_000 };
    expect(await hyperWindowAnswer(close, deps, { guard: { ...guard, accountId: 'someone-else' } })).toMatchObject({ code: 'stale' });
    expect(await hyperWindowAnswer(close, deps, { guard: { ...guard, workspaceId: 'ws-2' } })).toMatchObject({ code: 'stale' });
    expect(await hyperWindowAnswer(close, deps, { guard: { ...guard, sessionId: crypto.randomUUID() } })).toMatchObject({ code: 'stale' });
    expect(await hyperWindowAnswer(close, deps, { guard: { ...guard, sessionId: undefined } })).toMatchObject({ code: 'stale' });
    // While the window does not know its account yet, nothing is answered.
    state.accountId = '';
    expect(await hyperWindowAnswer({ type: 'tabs' }, deps, { guard })).toMatchObject({ code: 'stale' });
    expect(state.tabs).toHaveLength(3);
  });

  it('main refuses an answer from a window that shows another workspace', async () => {
    const { deps, state } = hyperWindowFakeDeps();
    state.workspaceId = 'ws-2';
    await refusal(wire(deps).bridge.request({ type: 'tabs' }, signal, expect1()), /another workspace/);
  });

  it('ignores replies with an unknown request id or a malformed body; the window refuses malformed requests', async () => {
    const { deps } = hyperWindowFakeDeps();
    const { bridge, reply } = wire(deps, { drop: true, timeoutMs: 50 });
    const pending = bridge.request({ type: 'tabs' }, signal, expect1());
    reply()({ sender: { id: 7 } }, { requestId: crypto.randomUUID(), reply: { ok: true, workspaceId: 'ws-1', sessionId: crypto.randomUUID(), value: { tabs: [] } } });
    reply()({ sender: { id: 7 } }, 'junk');
    await refusal(pending, /not ready/);
    const guard = { ...expect1(), expiresAt: Date.now() + 1000 };
    expect(await hyperWindowAnswer({ type: 'close-tab', tabId: 'x' }, deps, { guard })).toMatchObject({ ok: false, workspaceId: 'ws-1', code: 'invalid' });
    expect(await hyperWindowAnswer({ type: 'tabs' }, deps, { guard: { junk: true } })).toMatchObject({ ok: false, code: 'invalid' });
    await expect(bridge.request({ type: 'nope' } as never, signal, expect1())).rejects.toThrow();
  });

  it('refuses when no window is open', async () => {
    const bridge = new HyperWindowBridge(() => null, { handle: () => {} });
    await refusal(bridge.request({ type: 'tabs' }, signal, expect1()), /not ready/);
  });

  it('the window derives the same account key as the bots runtime', async () => {
    const key = await hyperWindowAccountKey({ userAuthType: AuthTypePB.Server, id: 7n, email: 'owner@example.com' });
    // hyperCoreFake's owner, as hyperBotsReadIdentity computes the key.
    expect(key).toBe((await hyperCoreFake(() => undefined)).userKey);
    expect(key).toBe(HYPER_CORE_FAKE_ACCOUNT);
  });
});
