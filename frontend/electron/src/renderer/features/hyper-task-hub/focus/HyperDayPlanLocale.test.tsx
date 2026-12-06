import { beforeEach, expect, it, vi } from 'vitest';
import { setLocale } from '@/i18n';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { EventCalendar } from '@/components/reui/event-calendar/event-calendar';
import { HyperDayPlan } from './HyperDayPlan';

// Positional memos that honour their dependencies, so a missing locale dependency keeps the old label.
const hooks = vi.hoisted(() => ({ index: 0, values: [] as any[] }));
vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>();
  return { ...react, useMemo: (factory: () => unknown, deps: unknown[]) => {
    const i = hooks.index++, old = hooks.values[i];
    if (!old || deps.some((value, j) => !Object.is(value, old.deps[j]))) hooks.values[i] = { value: factory(), deps };
    return hooks.values[i].value;
  } };
});
vi.mock('@/i18n', async importOriginal => {
  const i18n = await importOriginal<typeof import('@/i18n')>();
  return { ...i18n, useTr: () => ({ tr: i18n.tr, plural: i18n.plural }),
    useI18nStore: Object.assign((selector: (state: ReturnType<typeof i18n.useI18nStore.getState>) => unknown) => selector(i18n.useI18nStore.getState()), i18n.useI18nStore) };
});

function find(tree: any, predicate: (element: any) => boolean): any {
  if (!tree || typeof tree !== 'object') return null;
  if (Array.isArray(tree)) { for (const child of tree) { const result = find(child, predicate); if (result) return result; } return null; }
  return predicate(tree) ? tree : find(tree.props?.children, predicate);
}
const interval = { start: { iso: '2026-12-07T09:00:00Z' }, end: { iso: '2026-12-07T10:00:00Z' } };
const snapshot = { settings: { zone: 'UTC', hours: { start: '08:00', end: '17:00' } }, day: null } as any;
const today = { coverage: 'complete', blocks: [], unscheduled: [], capacity: { freeMinutes: 60, plannedMinutes: 0, unplacedMinutes: 0, provisional: false, text: '' },
  agenda: [{ id: 'private', private: true, availability: 'busy', title: 'Secret review', isMeeting: true, allDay: false, interval },
    { id: 'untitled', private: false, availability: 'busy', title: '', isMeeting: false, allDay: false, interval }] } as any;
beforeEach(() => { hooks.index = 0; hooks.values = []; });

it('relabels private and untitled agenda blocks after a language switch', async () => {
  const titles = () => {
    hooks.index = 0;
    const tree = HyperDayPlan({ snapshot, today, nowMs: Date.parse('2026-12-07T08:00:00Z'), onReschedule: vi.fn(), onDeclare: vi.fn() });
    return find(tree, element => element.type === EventCalendar).props.events.map((event: { title: string }) => event.title);
  };
  await withHyperTestLocale('en-US', async () => {
    expect(titles()).toEqual(['Busy', 'Busy']);
    await setLocale('he');
    const hebrew = titles();
    expect(hebrew).not.toContain('Busy');
    expect(hebrew).not.toContain('Secret review');
    expect(hebrew[0]).toBe(hebrew[1]);
  });
});
