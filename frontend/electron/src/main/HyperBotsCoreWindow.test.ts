import { describe, expect, it } from 'vitest';
import { RepeatedViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { hyperWindowAnswer } from '@shared/HyperWindowBridgeHandler';
import type { HyperBotsCoreWindowAccess } from './HyperBotsCoreHost';
import {
  hyperCoreExec, hyperCoreFake, hyperCoreRefusal as refusal, hyperCoreView, hyperWindowFakeAccess, hyperWindowFakeDeps, ok, signal,
} from './HyperBotsCoreHost.test-support';
import { hyperBotsCoreWindowTools } from './HyperBotsCoreWindow';
import { HYPER_BOTS_MAX_RESULT } from './HyperBotsRuntime';

async function fixture(options: Parameters<typeof hyperWindowFakeAccess>[1] = {}) {
  const core = await hyperCoreFake(event => {
    if (event === 'GetAllViews') return ok(RepeatedViewPBSchema, { items: [hyperCoreView('page-c', 'Notes', { parentViewId: 'ws-1' })] });
    return undefined;
  });
  const window = hyperWindowFakeDeps();
  // The window access without IPC: the handler answers directly, and a refusal becomes the bridge's message.
  const { access, requests } = hyperWindowFakeAccess(window.deps, options);
  const tools = hyperBotsCoreWindowTools({ request: core.request, userKey: core.userKey, host: { window: access } });
  return { core, window, requests, tools, ...hyperCoreExec(tools) };
}

describe('window core tools', () => {
  it('lists tabs for the workspace the call runs in', async () => {
    const { exec } = await fixture();
    const { binding, result } = await exec('hypertask_list_tabs', {});
    expect(binding?.destination).toContain('HyperTask workspace');
    expect(result).toMatchObject({ currentTabId: '2', total: 3, offset: 0 });
    expect(result.items).toEqual([
      { tabId: '1', kind: 'tool', title: 'Home', pinned: true },
      { tabId: '2', kind: 'page', title: 'Plan', viewId: 'page-a', current: true },
      { tabId: '3', kind: 'page', title: 'Draft', viewId: 'page-b' },
    ]);
  });

  it('pages a long tab list by its serialized size', async () => {
    const { exec, window } = await fixture();
    window.state.tabs = Array.from({ length: 200 }, (_, i) => ({ key: i + 1, isPinned: false,
      plugin: { kind: 'view', id: 'page-' + i, view: hyperCoreView('page-' + i, 'א'.repeat(300)) } }));
    const seen: unknown[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { result } = await exec('hypertask_list_tabs', { offset });
      expect(JSON.stringify(result).length).toBeLessThan(HYPER_BOTS_MAX_RESULT);
      seen.push(...result.items as unknown[]);
      offset = result.nextOffset as number | undefined;
    }
    expect(seen).toHaveLength(200);
  });

  it('refuses an answer from a window in another workspace', async () => {
    const { exec, window } = await fixture();
    window.state.workspaceId = 'ws-2';
    await refusal(exec('hypertask_list_tabs', {}), /another workspace/);
  });

  it('opens only pages of the current workspace, in a new or the current tab, with a compact receipt', async () => {
    const { exec, window, tool } = await fixture();
    expect((await exec('hypertask_open_in_tab', { viewId: 'page-c', newTab: true })).result).toEqual({ opened: 'page-c', tabId: '13', openTabs: 4 });
    expect(window.state.tabs.at(-1)?.plugin.id).toBe('page-c');
    await refusal(exec('hypertask_open_in_tab', { viewId: 'page-zz' }), /No page with that ID/);
    expect(tool('hypertask_open_in_tab').summarize({ viewId: 'page-c' })).toBe('Open a page in the current tab');
    expect(() => tool('hypertask_open_in_tab').parse({ viewId: 'page-c', extra: 1 })).toThrow();
  });

  it('opens a page in a new tab instead of over a current tab with unsaved edits', async () => {
    const { exec, window } = await fixture();
    window.state.unsaved.add('tab:2');
    const { result } = await exec('hypertask_open_in_tab', { viewId: 'page-c' });
    expect(result).toMatchObject({ opened: 'page-c', note: expect.stringMatching(/new tab/) });
    expect(window.state.tabs.find(tab => tab.key === 2)?.plugin.id).toBe('page-a');
    expect(window.state.tabs.at(-1)?.plugin.id).toBe('page-c');
  });

  it('switches tabs by ID', async () => {
    const { exec, window } = await fixture();
    expect((await exec('hypertask_select_tab', { tabId: '3' })).result).toEqual({ selected: '3', title: 'Draft' });
    expect(window.state.currentIndex).toBe(2);
    await refusal(exec('hypertask_select_tab', { tabId: '42' }), /No open tab/);
  });

  it('closes a tab with an exact approval card, and refuses when the tab changed after approval', async () => {
    const { exec, tool, window } = await fixture();
    const close = tool('hypertask_close_tab');
    expect(close.summarize(close.parse({ tabId: '3' }))).toBe('Close a tab');
    const binding = await close.bind!(close.parse({ tabId: '3' }), signal);
    expect(binding.card).toEqual([{ label: 'Tab', value: '⁨Draft⁩' }, { label: 'Shows', value: 'Page' }]);
    // The tab was renamed: the approval no longer covers it.
    window.state.tabs = window.state.tabs.map(tab => tab.key === 3 ? { ...tab, plugin: { ...tab.plugin, view: hyperCoreView('page-b', 'Renamed') } as never } : tab);
    await refusal(close.run(close.parse({ tabId: '3' }), signal, binding.fingerprint), /changed since approval/);
    expect(window.state.tabs).toHaveLength(3);
    expect((await exec('hypertask_close_tab', { tabId: '3' })).result).toEqual({ closed: '3', title: 'Renamed', openTabs: 2 });
    expect(window.state.tabs).toHaveLength(2);
  });

  it('the window refuses a close when the tab was renamed after main’s last listing', async () => {
    let listed = 0;
    const { exec, window } = await fixture({ hold: () => {
      // Between run's listing and the close reaching the window, the owner renames the page.
      if (++listed === 3) {
        window.state.tabs = window.state.tabs.map(tab => tab.key === 2 ? { ...tab, plugin: { ...tab.plugin, view: hyperCoreView('page-a', 'Renamed since approval') } as never } : tab);
      }
    } });
    await refusal(exec('hypertask_close_tab', { tabId: '2' }), /window: changed/);
    expect(window.state.tabs.map(tab => tab.key)).toContain(2);
  });

  it('the window refuses a close when the workspace changed after main’s last listing', async () => {
    let listed = 0;
    const { exec, window } = await fixture({ hold: () => { if (++listed === 3) window.state.workspaceId = 'ws-2'; } });
    await refusal(exec('hypertask_close_tab', { tabId: '2' }), /another workspace/);
    expect(window.state.tabs.map(tab => tab.key)).toContain(2);
  });

  it('the window refuses a close when it was reloaded (a new session) after main’s last listing', async () => {
    let listed = 0;
    const { exec, window } = await fixture({ hold: () => { if (++listed === 3) window.state.sessionId = crypto.randomUUID(); } });
    await refusal(exec('hypertask_close_tab', { tabId: '2' }), /window: stale/);
    expect(window.state.tabs.map(tab => tab.key)).toContain(2);
  });

  it('never proposes closing a pinned tab or one with unsaved edits in any of its editors', async () => {
    const { tool, window } = await fixture();
    const close = tool('hypertask_close_tab');
    await refusal(close.bind!(close.parse({ tabId: '1' }), signal), /Pinned tabs/);
    window.state.unsaved.add('page-a');
    await refusal(close.bind!(close.parse({ tabId: '2' }), signal), /not saved yet/);
    window.state.unsaved.clear();
    // A side view with unsaved edits (kept mounted while hidden) and an editor registered in the tab count too.
    window.state.tabs = window.state.tabs.map(tab => tab.key === 3 ? { ...tab, secondary: { kind: 'view', id: 'side', view: hyperCoreView('side', 'Side') } } : tab);
    window.state.unsaved.add('side');
    await refusal(close.bind!(close.parse({ tabId: '3' }), signal), /not saved yet/);
    window.state.unsaved.clear();
    window.state.unsaved.add('tab:3');
    await refusal(close.bind!(close.parse({ tabId: '3' }), signal), /not saved yet/);
    expect(() => close.parse({ tabId: 'abc' })).toThrow();
  });

  it('pins and unpins tabs; an unchanged pin needs no window change', async () => {
    const { exec, window, requests } = await fixture();
    expect((await exec('hypertask_pin_tab', { tabId: '2', pinned: true })).result).toEqual({ tabId: '2', pinned: true });
    expect(window.state.tabs.find(tab => tab.key === 2)?.isPinned).toBe(true);
    requests.length = 0;
    expect((await exec('hypertask_pin_tab', { tabId: '1', pinned: true })).result).toEqual({ tabId: '1', pinned: true, unchanged: true });
    expect(requests).not.toContain('pin-tab');
  });

  it('lists colour themes and sets one with the change on the card', async () => {
    const { exec, tool, window } = await fixture();
    expect((await exec('hypertask_list_color_themes', {})).result).toMatchObject({ current: 'default', mode: 'light', total: 3 });
    const set = tool('hypertask_set_color_theme');
    expect(set.summarize(set.parse({ themeId: 'ocean' }))).toBe('Change the colour theme to ⁨ocean⁩');
    const binding = await set.bind!(set.parse({ themeId: 'ocean' }), signal);
    expect(binding.card).toEqual([{ label: 'Colour theme', value: '⁨Default⁩ → ⁨Ocean⁩' }, { label: 'Note', value: 'This theme has only dark colours.' }]);
    // The owner picked another theme meanwhile: the approval is refused.
    window.state.preference = 'grove';
    await refusal(set.run(set.parse({ themeId: 'ocean' }), signal, binding.fingerprint), /changed since approval/);
    window.state.preference = 'system';
    expect((await set.run(set.parse({ themeId: 'ocean' }), signal, binding.fingerprint) as Record<string, unknown>)).toMatchObject({ theme: 'ocean', current: 'ocean' });
    await refusal(exec('hypertask_set_color_theme', { themeId: 'nope' }), /No installed colour theme/);
  });

  it('refuses a re-imported theme with the same ID but another definition', async () => {
    const { tool, window } = await fixture();
    const base = window.deps.theme;
    let label = 'Grove', modes: ('light' | 'dark')[] = ['light', 'dark'];
    window.deps.theme = () => {
      const current = base();
      return { ...current, themes: current.themes.map(theme => theme.id === 'grove' ? { ...theme, label, modes } : theme) };
    };
    const set = tool('hypertask_set_color_theme');
    const args = set.parse({ themeId: 'grove' });
    const approved = await set.bind!(args, signal);
    label = 'Different theme'; modes = ['dark'];
    expect((await set.bind!(args, signal)).fingerprint).not.toBe(approved.fingerprint);
    await refusal(set.run(args, signal, approved.fingerprint), /changed since approval/);
    expect(window.state.preference).toBe('system');
  });

  it('the window refuses a theme replaced after main’s last read', async () => {
    const window = hyperWindowFakeDeps();
    const base = window.deps.theme;
    let label = 'Grove';
    window.deps.theme = () => ({ ...base(), themes: base().themes.map(theme => theme.id === 'grove' ? { ...theme, label } : theme) });
    const core = await hyperCoreFake(() => undefined);
    let reads = 0;
    const { access } = hyperWindowFakeAccess(window.deps, { hold: () => { if (++reads === 3) label = 'Re-imported'; } });
    const { exec } = hyperCoreExec(hyperBotsCoreWindowTools({ request: core.request, userKey: core.userKey, host: { window: access } }));
    await refusal(exec('hypertask_set_color_theme', { themeId: 'grove' }), /window: changed/);
    expect(window.state.preference).toBe('system');
  });

  it('refuses every tool when the window is not available', async () => {
    const core = await hyperCoreFake(() => undefined);
    const { exec } = hyperCoreExec(hyperBotsCoreWindowTools({ request: core.request, userKey: core.userKey }));
    await refusal(exec('hypertask_list_tabs', {}), /window is not available/);
  });

  it('a window access that answers for another account is refused by the window', async () => {
    const core = await hyperCoreFake(() => undefined);
    const window = hyperWindowFakeDeps();
    window.state.accountId = 'another-account';
    const access: HyperBotsCoreWindowAccess = {
      request: async (request, _signal, expect) => {
        const reply = await hyperWindowAnswer(request, window.deps, { guard: { ...expect, expiresAt: Date.now() + 1000 } });
        if (!reply.ok) throw new Error(`window: ${reply.code}`);
        return { workspaceId: reply.workspaceId, sessionId: reply.sessionId, value: reply.value as never };
      },
    };
    const { exec } = hyperCoreExec(hyperBotsCoreWindowTools({ request: core.request, userKey: core.userKey, host: { window: access } }));
    await expect(exec('hypertask_list_tabs', {})).rejects.toThrow(/window: stale/);
  });
});
