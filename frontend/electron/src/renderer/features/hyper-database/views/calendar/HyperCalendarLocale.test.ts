import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { FieldPBSchema, FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldSettingsPBSchema } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import { DatabaseViewSettingPBSchema } from '@shared/protobuf/hyper-database2/setting_entities_pb';
import { RowMetaPBSchema } from '@shared/protobuf/hyper-database2/row_entities_pb';
import { ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { HyperOutlookClosed } from '@shared/HyperOutlookPresence';
import type { EventCalendarRangeInfo } from '@/components/reui/event-calendar/event-calendar-types';
import { setLocale, tr } from '@/i18n';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HyperDatabaseController } from '../../HyperDatabaseController';
import type { HyperCalendarEvent } from '../../HyperDatabaseTypes';
import { useHyperCalendarEvents } from './useHyperCalendarEvents';
import { HyperCalendarOutlookControl } from './HyperCalendarToolbarControls';
import { useHyperOutlookEvents } from '@/features/hyper-outlook/useHyperOutlookEvents';
import { HyperOutlookFixture } from '@/features/hyper-outlook/test/HyperOutlookFixture';

// Positional hooks whose memos honour their dependencies, so a missing locale dependency keeps the old label.
const hooks = vi.hoisted(() => ({ index: 0, values: [] as any[], effects: [] as any[], pending: [] as (() => void)[] }));
const client = vi.hoisted(() => ({ status: vi.fn(), subscribe: vi.fn(), stop: vi.fn() }));
vi.mock('@/ui', () => ({ showToast: vi.fn() }));
vi.mock('@/features/hyper-outlook/hyper-outlook-client', () => ({ hyperOutlookClient: client }));
vi.mock('zustand', async () => ({ ...await vi.importActual<typeof import('zustand')>('zustand'), useStore: (store: any) => store.getState() }));
vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>();
  const memo = (factory: () => unknown, deps: unknown[]) => {
    const i = hooks.index++, old = hooks.values[i];
    if (!old || deps.some((value, j) => !Object.is(value, old.deps[j]))) hooks.values[i] = { value: factory(), deps };
    return hooks.values[i].value;
  };
  return { ...react,
    useState: (initial: any) => { const i = hooks.index++; if (!(i in hooks.values)) hooks.values[i] = typeof initial === 'function' ? initial() : initial; return [hooks.values[i], (next: any) => { hooks.values[i] = typeof next === 'function' ? next(hooks.values[i]) : next; }]; },
    useId: () => 'hyper-calendar-locale',
    useRef: (initial: any) => hooks.values[hooks.index++] ??= { current: initial },
    useMemo: memo, useCallback: (callback: unknown, deps: unknown[]) => memo(() => callback, deps),
    useEffect: (effect: () => unknown, deps: unknown[]) => { const i = hooks.index++, old = hooks.effects[i]; if (!old || deps.some((value, j) => !Object.is(value, old.deps[j]))) hooks.pending.push(() => { old?.cleanup?.(); hooks.effects[i] = { deps, cleanup: effect() }; }); },
  };
});
vi.mock('@/i18n', async importOriginal => {
  const i18n = await importOriginal<typeof import('@/i18n')>();
  return { ...i18n, useTr: () => ({ tr: i18n.tr, plural: i18n.plural }),
    useI18nStore: Object.assign((selector: (state: ReturnType<typeof i18n.useI18nStore.getState>) => unknown) => selector(i18n.useI18nStore.getState()), i18n.useI18nStore) };
});

const range = { view: 'month', date: new Date('2026-11-15T00:00:00Z'), timeZone: 'UTC',
  activeRange: { start: new Date('2026-11-01T00:00:00Z'), end: new Date('2026-12-01T00:00:00Z') },
  range: { start: new Date('2026-11-01T00:00:00Z'), end: new Date('2026-12-01T00:00:00Z') } } as EventCalendarRangeInfo;
function render<T>(work: () => T): T { hooks.index = 0; const result = work(); for (const effect of hooks.pending.splice(0)) effect(); return result; }
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function find(tree: any, predicate: (element: any) => boolean): any {
  if (!tree || typeof tree !== 'object') return null;
  if (Array.isArray(tree)) { for (const child of tree) { const result = find(child, predicate); if (result) return result; } return null; }
  return predicate(tree) ? tree : find(tree.props?.children, predicate);
}
beforeEach(() => { hooks.index = 0; hooks.values = []; hooks.effects = []; hooks.pending = []; vi.clearAllMocks(); });
afterEach(() => { for (const effect of hooks.effects) effect?.cleanup?.(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('relabels untitled calendar events and unscheduled rows after a language switch', async () => {
  const controller = new HyperDatabaseController('calendar');
  const date = create(FieldPBSchema, { id: 'date', name: 'Date', fieldType: FieldType.DateTime });
  const title = create(FieldPBSchema, { id: 'title', name: 'Name', fieldType: FieldType.RichText, isPrimary: true });
  controller.store.setState({ status: 'ready', rowIds: ['row', 'undated'],
    fields: [{ id: 'date', name: 'Date', type: FieldType.DateTime, isPrimary: false, settings: create(FieldSettingsPBSchema), options: [], proto: date },
      { id: 'title', name: 'Name', type: FieldType.RichText, isPrimary: true, settings: create(FieldSettingsPBSchema), options: [], proto: title }],
    settings: create(DatabaseViewSettingPBSchema, { layoutSetting: { oneOfCalendar: { case: 'calendar', value: { fieldId: 'date' } } } }) });
  vi.spyOn(controller, 'scanRows').mockResolvedValue({ undated: { date: { kind: 'date', timestamp: null, endTimestamp: null, isRange: false, includeTime: false, reminderId: '', display: '' }, title: { kind: 'text', text: '', display: '' } } });
  const untitled: HyperCalendarEvent = { rowId: 'row', title: ' ', dateFieldId: 'date', timestamp: 1794787200n, endTimestamp: null, includeTime: false, meta: create(RowMetaPBSchema, { id: 'row' }) };
  vi.spyOn(controller, 'getCalendarEvents').mockResolvedValue([untitled]);
  const work = () => useHyperCalendarEvents({ controller, state: controller.state, view: create(ViewPBSchema, { id: 'calendar' }) }, 'UTC');
  try {
    await withHyperTestLocale('en-US', async () => {
      render(work).onRangeChange(range); render(work); await settle();
      expect(render(work).events[0]?.title).toBe('Untitled');
      expect(render(work).noDateRows).toEqual([{ rowId: 'undated', title: 'Untitled' }]);
      await setLocale('he');
      expect(render(work).events[0]?.title).toBe('ללא כותרת');
      expect(render(work).noDateRows[0]?.title).toBe('ללא כותרת');
    });
  } finally { controller.dispose(); }
});

it('relabels private and untitled Outlook items after a language switch', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
  vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible', documentElement: {} }));
  client.status.mockResolvedValue({ available: true, userName: 'Me', email: 'me@example.invalid' });
  client.subscribe.mockImplementation((_range, receive) => { receive([{ ...HyperOutlookFixture, id: 'private', isPrivate: true, subject: 'Busy' }, { ...HyperOutlookFixture, id: 'blank', subject: '' }]); return client.stop; });
  const work = () => useHyperOutlookEvents('general', true, 'UTC');
  await withHyperTestLocale('en-US', async () => {
    render(work).onRangeChange(range); render(work); await settle();
    expect(render(work).events.map(event => event.title)).toEqual(['Busy', 'Untitled']);
    await setLocale('he');
    expect(render(work).events.map(event => event.title)).toEqual([tr('hyperOutlook.data.busy'), tr('hyperOutlook.data.untitled')]);
    expect(render(work).events[0].title).not.toBe('Busy');
  });
});

it('keeps the Outlook closed reason stable and shows it in the current language', async () => {
  const status = { available: false, userName: '', email: '', reason: HyperOutlookClosed };
  const work = () => HyperCalendarOutlookControl({ status, error: HyperOutlookClosed, refreshing: false, shown: true, lastSyncedAt: null, onToggle: vi.fn(), onRefresh: vi.fn() });
  await withHyperTestLocale('en-US', async () => {
    let tree = render(work);
    expect(tree.props.tooltip).toBe(HyperOutlookClosed);
    await setLocale('he');
    tree = render(work);
    const closed = tr('hyperOutlook.useHyperOutlookEvents.outlookClosed');
    expect(closed).not.toBe(HyperOutlookClosed);
    expect(tree.props.tooltip).toBe(closed);
    expect(find(tree, element => element.type === 'p' && element.props.children === closed)).toBeTruthy();
    expect(find(tree, element => element.type === 'p' && element.props.children === HyperOutlookClosed)).toBeNull();
  });
});
