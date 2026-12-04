import { createHash, randomUUID } from 'node:crypto';
import { create, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperWindowAnswer, hyperWindowPageIds, type HyperWindowBridgeDeps, type HyperWindowTabState } from '@shared/HyperWindowBridgeHandler';
import type { HyperWindowRefusal } from '@shared/HyperWindowBridge';
import type { HyperBotsCoreWindowAccess } from './HyperBotsCoreHost';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import type { HyperBotsProjectRequest } from './HyperBotsProjectCore';
import { HyperBotsToolError, type HyperBotsTool } from './HyperBotsRuntime';
import { Status } from './core/protocol';

// Fakes shared by the tests of the core domains that use app services (HyperBotsCoreHost): a core that answers the
// identity and current-workspace events and records everything else, and the window side of the window bridge.

export const ok = <D extends DescMessage>(schema: D, value: MessageInitShape<D>) => ({ status: Status.Ok, payload: toBinary(schema, create(schema, value)) });
export const empty = () => ({ status: Status.Ok, payload: new Uint8Array() });
export const signal = new AbortController().signal;

/** The account key of hyperCoreFake's signed-in owner (as hyperBotsReadIdentity computes it). */
export const HYPER_CORE_FAKE_ACCOUNT = createHash('sha256').update(JSON.stringify([AuthTypePB.Server, '7', 'owner@example.com'])).digest('hex');

/** A core for one signed-in account. `handle` answers every other event; return undefined for an unexpected one. */
export async function hyperCoreFake(handle: (event: string, payload: Uint8Array) => { status: number; payload: Uint8Array } | undefined) {
  const state = { workspaceId: 'ws-1', events: [] as string[] };
  const request: HyperBotsProjectRequest = async (event, payload) => {
    state.events.push(event);
    if (event === 'GetUserProfile') return ok(UserProfilePBSchema, { id: 7n, email: 'owner@example.com', name: 'Owner', userAuthType: AuthTypePB.Server });
    if (event === 'GetCurrentWorkspaceSetting') return ok(WorkspaceLatestPBSchema, { workspaceId: state.workspaceId });
    const reply = handle(event, payload);
    if (!reply) throw new Error(`Unexpected event ${event}`);
    return reply;
  };
  const identity = (await hyperBotsReadIdentity(request))!;
  return { state, request, userKey: identity.key };
}

/** Parse, bind and run a tool as the runtime does, with the bound fingerprint. */
export function hyperCoreExec(tools: HyperBotsTool[]) {
  const tool = (name: string) => {
    const found = tools.find(item => item.name === name);
    if (!found) throw new Error(`No tool ${name}`);
    return found;
  };
  const exec = async (name: string, args: unknown) => {
    const found = tool(name), parsed = found.parse(args);
    const binding = found.bind ? await found.bind(parsed, signal) : null;
    return { binding, result: await found.run(parsed, signal, binding?.fingerprint) as Record<string, unknown> };
  };
  return { tool, exec };
}

export async function hyperCoreRefusal(promise: Promise<unknown>, pattern: RegExp) {
  const error = await promise.then(() => null, (e: unknown) => e);
  if (!(error instanceof HyperBotsToolError)) throw new Error(`Expected a refusal, got ${String(error)}`);
  if (error.kind === 'transport') throw new Error(`Expected a refusal, got a transport error: ${error.message}`);
  if (!pattern.test(error.message)) throw new Error(`Refusal “${error.message}” does not match ${pattern}`);
}

export const hyperCoreView = (id: string, name: string, extra: Record<string, unknown> = {}): ViewPB =>
  create(ViewPBSchema, { id, name, ...extra } as MessageInitShape<typeof ViewPBSchema>);

/** The window side of the bridge, over in-memory tabs and theme state, signed in as hyperCoreFake's owner. */
export function hyperWindowFakeDeps(workspaceId = 'ws-1') {
  const state = {
    workspaceId, accountId: HYPER_CORE_FAKE_ACCOUNT, sessionId: randomUUID() as string, now: () => Date.now(),
    tabs: [
      { key: 1, plugin: { kind: 'localTool', id: 'local-tool:home', type: 'blank', toolId: 'home', title: 'Home' }, isPinned: true },
      { key: 2, plugin: { kind: 'view', id: 'page-a', type: 'document', view: hyperCoreView('page-a', 'Plan') }, isPinned: false },
      { key: 3, plugin: { kind: 'view', id: 'page-b', type: 'document', view: hyperCoreView('page-b', 'Draft') }, isPinned: false },
    ] as unknown as HyperWindowTabState[],
    currentIndex: 1,
    unsaved: new Set<string>(),
    preference: 'system', halves: null as { light?: string; dark?: string } | null, mode: 'light' as 'light' | 'dark' | 'system',
    views: new Map([['page-c', hyperCoreView('page-c', 'Notes')]]),
  };
  const deps: HyperWindowBridgeDeps = {
    workspaceId: () => state.workspaceId,
    accountId: () => state.accountId,
    sessionId: () => state.sessionId,
    now: () => state.now(),
    tabs: () => ({ tabs: state.tabs, currentIndex: state.currentIndex }),
    getView: async id => state.views.get(id) ?? null,
    openView: (opened, newTab) => {
      const plugin = { kind: 'view', id: opened.id, type: 'document', view: opened } as unknown as HyperWindowTabState['plugin'];
      const existing = state.tabs.findIndex(tab => tab.plugin.id === opened.id);
      if (existing >= 0) { state.currentIndex = existing; return; }
      if (newTab) { state.tabs = [...state.tabs, { key: 10 + state.tabs.length, plugin, isPinned: false }]; state.currentIndex = state.tabs.length - 1; }
      else state.tabs = state.tabs.map((tab, index) => index === state.currentIndex ? { ...tab, plugin } : tab);
    },
    selectTab: index => { state.currentIndex = index; },
    closeTab: pluginId => { state.tabs = state.tabs.filter(tab => tab.plugin.id !== pluginId); state.currentIndex = Math.min(state.currentIndex, state.tabs.length - 1); },
    togglePin: pluginId => { state.tabs = state.tabs.map(tab => tab.plugin.id === pluginId ? { ...tab, isPinned: !tab.isPinned } : tab); },
    // Any page shown in the tab (its page, a row page, its side view) or the tab's own key ('tab:<key>') can be unsaved.
    unsaved: tab => [...hyperWindowPageIds(tab.plugin), ...hyperWindowPageIds(tab.secondary), `tab:${tab.key}`].some(id => state.unsaved.has(id)),
    theme: () => ({ preference: state.preference, halves: state.halves, mode: state.mode, themes: [
      { id: 'grove', label: 'Grove', modes: ['light', 'dark'], builtIn: true }, { id: 'ocean', label: 'Ocean', modes: ['dark'], builtIn: true },
    ] }),
    setTheme: async id => { state.preference = id === 'default' ? 'system' : id; state.halves = null; },
  };
  return { state, deps };
}

/**
 * Main's window access without IPC (as HyperWindowBridge sends it): the guard carries the expectation and an expiry,
 * the handler answers directly, and a refusal becomes the bridge's 'window: <code>' message. `hold` runs between the
 * request leaving main and the window answering.
 */
export function hyperWindowFakeAccess(deps: HyperWindowBridgeDeps, options: { hold?: () => Promise<void> | void; timeoutMs?: number } = {}) {
  const requests: string[] = [];
  const access: HyperBotsCoreWindowAccess = {
    request: async (request, _signal, expect) => {
      requests.push(request.type);
      const guard = { ...expect, expiresAt: Date.now() + (options.timeoutMs ?? 8_000) };
      await options.hold?.();
      const reply = await hyperWindowAnswer(request, deps, { guard });
      if (reply.workspaceId !== expect.workspaceId) throw new HyperBotsToolError('refused', 'The HyperTask window shows another workspace.');
      if (!reply.ok) throw new HyperBotsToolError('refused', `window: ${reply.code satisfies HyperWindowRefusal}`);
      return { workspaceId: reply.workspaceId, sessionId: reply.sessionId, value: reply.value as never };
    },
  };
  return { access, requests };
}
