import { describe, expect, it } from 'vitest';
import { hyperHasUnsavedEdits, hyperRegisterEditorGuard, hyperRegisterUnsavedGuard, hyperTabHasUnsavedEdits } from '../tabs/HyperTabGuards';
import { hyperWindowAnswer, hyperWindowThemes, type HyperWindowBridgeDeps, type HyperWindowTabState } from '@shared/HyperWindowBridgeHandler';

const SESSION = '0f6a1b2c-3d4e-4f50-8a61-72b3c4d5e6f7';
const guard = (over: Record<string, unknown> = {}) => ({ accountId: 'acct', workspaceId: 'ws-1', sessionId: SESSION, expiresAt: Date.now() + 60_000, ...over });

function deps(over: Partial<HyperWindowBridgeDeps> = {}): HyperWindowBridgeDeps {
  return {
    workspaceId: () => 'ws-1', accountId: () => 'acct', sessionId: () => SESSION, now: () => Date.now(),
    tabs: () => ({ tabs: [{ key: 4, plugin: { kind: 'trash', id: 'TrashStack', type: 'trash' } as never, isPinned: false }], currentIndex: 0 }),
    getView: async () => null, openView: () => {}, selectTab: () => {}, closeTab: () => {}, togglePin: () => {},
    unsaved: () => false,
    theme: () => ({ preference: 'grove', halves: { dark: 'ocean' }, mode: 'system', themes: [{ id: 'grove', label: 'Grove', modes: ['light', 'dark'], builtIn: true }, { id: 'bad id!', label: 'x', modes: [], builtIn: false }] }),
    setTheme: async () => {},
    ...over,
  };
}

describe('tab unsaved-edit guards', () => {
  it('reports a page with unsaved edits while its guard is registered; a failing guard counts as unsaved', () => {
    const stop = hyperRegisterUnsavedGuard(id => id === 'page-1');
    expect(hyperHasUnsavedEdits('page-1')).toBe(true);
    expect(hyperHasUnsavedEdits('page-2', undefined)).toBe(false);
    stop();
    expect(hyperHasUnsavedEdits('page-1')).toBe(false);
    const stopFailing = hyperRegisterUnsavedGuard(() => { throw new Error('boom'); });
    expect(hyperHasUnsavedEdits('page-2')).toBe(true);
    stopFailing();
  });

  it('counts every editor registered in a tab, whatever page it edits, and only for that tab', () => {
    let dirty = true;
    const stop = hyperRegisterEditorGuard({ tabKey: 5, pageId: 'calendar-view', dirty: () => dirty });
    expect(hyperTabHasUnsavedEdits(5)).toBe(true);
    expect(hyperTabHasUnsavedEdits(6, 'other-page')).toBe(false);
    // Its page counts too, wherever the page shows.
    expect(hyperHasUnsavedEdits('calendar-view')).toBe(true);
    dirty = false;
    expect(hyperTabHasUnsavedEdits(5)).toBe(false);
    stop();
    // An editor outside any tab with no page counts for every tab; one with a page only for that page.
    const stopLoose = hyperRegisterEditorGuard({ dirty: () => true });
    expect(hyperTabHasUnsavedEdits(9)).toBe(true);
    stopLoose();
    const stopPage = hyperRegisterEditorGuard({ pageId: 'p', dirty: () => true });
    expect(hyperTabHasUnsavedEdits(9)).toBe(false);
    expect(hyperTabHasUnsavedEdits(9, 'p')).toBe(true);
    stopPage();
    const stopFailing = hyperRegisterEditorGuard({ tabKey: 5, dirty: () => { throw new Error('boom'); } });
    expect(hyperTabHasUnsavedEdits(5)).toBe(true);
    stopFailing();
  });
});

describe('window bridge handler', () => {
  it('describes the theme state, skipping theme IDs it cannot name', () => {
    const themes = hyperWindowThemes(deps());
    expect(themes).toMatchObject({ current: 'grove', halves: { dark: 'ocean' }, mode: 'system' });
    expect(themes.themes.map(theme => theme.id)).toEqual(['default', 'grove']);
    expect(themes.state).toBe(JSON.stringify(['grove', { dark: 'ocean' }]));
  });

  it('refuses while signed out and never closes the last tab', async () => {
    expect(await hyperWindowAnswer({ type: 'tabs' }, deps({ workspaceId: () => '' }), { guard: guard() })).toEqual({ ok: false, workspaceId: '', sessionId: SESSION, code: 'unavailable' });
    expect(await hyperWindowAnswer({ type: 'close-tab', tabId: '4', pluginId: 'TrashStack', title: 'Trash', kind: 'trash' }, deps(), { guard: guard() }))
      .toEqual({ ok: false, workspaceId: 'ws-1', sessionId: SESSION, code: 'last-tab' });
    expect(await hyperWindowAnswer({ type: 'tabs' }, deps(), { guard: guard() })).toEqual({ ok: true, workspaceId: 'ws-1', sessionId: SESSION,
      value: { tabs: [{ tabId: '4', pluginId: 'TrashStack', kind: 'trash', title: 'Trash', pinned: false, current: true }] } });
  });

  it('turns a failing window action into a refusal instead of throwing', async () => {
    const answer = await hyperWindowAnswer({ type: 'set-theme', themeId: 'grove', expect: JSON.stringify(['grove', { dark: 'ocean' }]), theme: { label: 'Grove', modes: ['light', 'dark'], builtIn: true } },
      deps({ setTheme: async () => { throw new Error('storage'); } }), { guard: guard() });
    expect(answer).toEqual({ ok: false, workspaceId: 'ws-1', sessionId: SESSION, code: 'unavailable' });
  });

  it('checks the guard again after waiting for the page, right before it changes the tabs', async () => {
    let switched = false;
    const opened: string[] = [];
    const answer = await hyperWindowAnswer({ type: 'open-tab', viewId: 'page-c', newTab: true }, deps({
      workspaceId: () => switched ? 'ws-2' : 'ws-1',
      getView: async id => { switched = true; return { id, name: 'Notes' } as never; },
      openView: view => { opened.push(view.id); },
    }), { guard: guard() });
    expect(answer).toMatchObject({ ok: false, code: 'stale' });
    expect(opened).toEqual([]);
  });

  it('opens over the current tab only when nothing in it is unsaved', async () => {
    const tabs: HyperWindowTabState[] = [{ key: 1, plugin: { kind: 'view', id: 'cal', view: { id: 'cal', name: 'Calendar' } }, isPinned: false }];
    const opened: [string, boolean][] = [];
    const window = (unsaved: boolean) => deps({ tabs: () => ({ tabs, currentIndex: 0 }), unsaved: () => unsaved,
      getView: async id => ({ id, name: 'Other' }) as never, openView: (view, newTab) => { opened.push([view.id, newTab]); } });
    expect(await hyperWindowAnswer({ type: 'open-tab', viewId: 'other', newTab: false }, window(true), { guard: guard() })).toMatchObject({ ok: true, value: { keptCurrent: true } });
    await hyperWindowAnswer({ type: 'open-tab', viewId: 'other', newTab: false }, window(false), { guard: guard() });
    expect(opened).toEqual([['other', true], ['other', false]]);
  });
});
