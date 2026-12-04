// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { create } from '@bufbuild/protobuf';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FieldPBSchema, FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldSettingsPBSchema } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import { ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { hyperWindowAnswer } from '@shared/HyperWindowBridgeHandler';
import { HyperDatabaseController } from '../../HyperDatabaseController';
import type { HyperField } from '../../HyperDatabaseTypes';
import { HyperTabKeyContext } from '@/features/tabs/HyperTabGuards';
import { tabsActions, useTabsStore } from '@/features/tabs/tabs-store';
import { hyperWindowBridgeDeps } from '@/features/hyper-window/HyperWindowBridge';
import { HyperCalendarEventDialog } from './HyperCalendarEventDialog';

// A Calendar's new-event dialog in a tab: while it is open with a draft, a bot neither closes the tab nor opens another
// page over it (the dialog registers its draft for the tab it renders in).

vi.mock('@/theme/appearance-store', () => ({ appearanceModeOf: () => 'system', readThemeHalvesRaw: () => ({}), themeActions: {}, useAppearanceStore: { getState: () => ({ themePreference: 'system', libraryThemes: [] }) } }));
vi.mock('@/backend/events', async original => ({
  ...await original<typeof import('@/backend/events')>(),
  FolderEventSetLatestView: async () => ({ ok: true, value: undefined }),
  FolderEventGetViewAncestors: async () => ({ ok: false, error: new Error('none') }),
}));
vi.mock('@/startup/kv', () => ({ KVKeys: {}, KeyValueStorage: { get: () => null, getJson: () => ({}), set: async () => {}, remove: async () => {} } }));
vi.mock('@/ui', () => ({ showToast: vi.fn() }));
// Shown only for saved events; its reminder protocol is not part of this test.
vi.mock('@/features/hyper-reminders/HyperReminderButton', () => ({ HyperReminderButton: () => null }));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
});

const field = (id: string, type: FieldType, isPrimary = false): HyperField => ({ id, name: id, type, isPrimary, options: [], settings: create(FieldSettingsPBSchema), proto: create(FieldPBSchema, { id, name: id, fieldType: type, isPrimary }) });
const SESSION = '0f6a1b2c-3d4e-4f50-8a61-72b3c4d5e6f7';
const guard = () => ({ accountId: 'acct', workspaceId: 'workspace', sessionId: SESSION, expiresAt: Date.now() + 60_000 });

describe('calendar event draft guard', () => {
  it('keeps a tab with a new, unsaved calendar event from being closed or replaced by a bot', async () => {
    const calendar = create(ViewPBSchema, { id: 'calendar-view', name: 'Calendar', layout: ViewLayoutPB.Calendar });
    const other = create(ViewPBSchema, { id: 'other', name: 'Other' });
    tabsActions.reset();
    tabsActions.openViewInNewTab(create(ViewPBSchema, { id: 'notes', name: 'Notes' }));
    tabsActions.openViewInNewTab(calendar);
    const tab = useTabsStore.getState().tabs.at(-1)!;
    const controller = new HyperDatabaseController(calendar.id);
    const fields = [field('title', FieldType.RichText, true), field('date', FieldType.DateTime)];
    controller.store.setState({ status: 'ready', fields, rowIds: [] });
    const createRow = vi.spyOn(controller, 'createRow');
    const updateCell = vi.spyOn(controller, 'updateCell');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted = { root, container };
    await act(async () => root.render(
      <HyperTabKeyContext.Provider value={tab.key}>
        <HyperCalendarEventDialog initial={{ title: '', allDay: true, startDate: '2026-11-16', endDate: '2026-11-16', startTime: '09:00', endTime: '10:00', isRange: false, optionId: '' }}
          controller={controller} dateField={fields[1]} primaryField={fields[0]} timeZone="UTC" onClose={vi.fn()} onSaved={vi.fn()} />
      </HyperTabKeyContext.Provider>,
    ));

    const deps = hyperWindowBridgeDeps('workspace', { accountId: () => 'acct', sessionId: SESSION });
    deps.getView = async id => id === other.id ? other : null;
    const close = () => hyperWindowAnswer({ type: 'close-tab', tabId: String(tab.key), pluginId: calendar.id, title: 'Calendar', kind: 'page' }, deps, { guard: guard() });
    expect(await close()).toMatchObject({ ok: false, code: 'unsaved' });
    expect((await hyperWindowAnswer({ type: 'tabs' }, deps, { guard: guard() }) as { value: { tabs: { tabId: string; unsaved?: boolean }[] } }).value.tabs
      .find(item => item.tabId === String(tab.key))).toMatchObject({ unsaved: true });
    // Opening a page "in the current tab" goes to a new tab: the dialog's tab keeps showing the calendar.
    expect(await hyperWindowAnswer({ type: 'open-tab', viewId: other.id, newTab: false }, deps, { guard: guard() })).toMatchObject({ ok: true, value: { keptCurrent: true } });
    expect(useTabsStore.getState().tabs.find(item => item.key === tab.key)?.plugin.id).toBe(calendar.id);
    expect(createRow).not.toHaveBeenCalled();
    expect(updateCell).not.toHaveBeenCalled();

    // Once the dialog is gone (saved or cancelled), the tab can be closed.
    act(() => root.unmount());
    mounted = null;
    container.remove();
    expect(await close()).toMatchObject({ ok: true });
    expect(useTabsStore.getState().tabs.some(item => item.key === tab.key)).toBe(false);
    controller.dispose();
  });
});
