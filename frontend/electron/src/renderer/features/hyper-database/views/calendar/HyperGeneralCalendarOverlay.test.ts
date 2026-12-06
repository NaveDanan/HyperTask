import { create, toBinary } from '@bufbuild/protobuf';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { DatabaseNotification as N } from '@shared/protobuf/hyper-database2/notification_pb';
import { DatabasePBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { FieldPBSchema, FieldType, RepeatedFieldPBSchema } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { DatabaseViewSettingPBSchema } from '@shared/protobuf/hyper-database2/setting_entities_pb';
import { RepeatedGroupPBSchema } from '@shared/protobuf/hyper-database2/group_pb';
import { RepeatedCalendarEventPBSchema } from '@shared/protobuf/hyper-database2/calendar_entities_pb';
import { CellPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { DateCellDataPBSchema } from '@shared/protobuf/hyper-database2/date_entities_pb';
import { SubscribeObjectSchema } from '@shared/protobuf/hyper-notification/subject_pb';
import { hyperProjectColor } from '@shared/HyperGeneralAggregation';
import { hyperCalendarColor } from './HyperCalendarData';
import { HyperGeneralCalendarOverlay, hyperProjectCalendarDisplayEvents, type HyperProjectCalendarItem } from './HyperGeneralCalendarOverlay';
import { tr } from '@/i18n';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { hyperDatabaseBackend } from '../../HyperDatabaseBackend';
import { hyperMatchesProjectName } from '@/features/hyper-home/HyperHomeProjectSelection';

const project = create(ViewPBSchema, { id: 'release', parentViewId: 'space', name: 'פרויקט השקה' });
const calendar = create(ViewPBSchema, { id: 'calendar', parentViewId: project.id, layout: ViewLayoutPB.Calendar });
const general = create(ViewPBSchema, { id: 'general', parentViewId: 'space', oneOfExtra: { case: 'extra', value: '{"hyper_general_project":true}' } });
const generalCalendar = create(ViewPBSchema, { id: 'general-calendar', parentViewId: general.id, layout: ViewLayoutPB.Calendar });
const primaryField = create(FieldPBSchema, { id: 'name', name: 'Name', isPrimary: true, fieldType: FieldType.RichText });
const dateField = create(FieldPBSchema, { id: 'date', name: 'Date', fieldType: FieldType.DateTime });
const start = BigInt(Date.parse('2026-12-10T08:00:00Z') / 1000);
const end = start + 3600n;
let title: string, events: HyperProjectCalendarItem[], overlay: HyperGeneralCalendarOverlay;
let listener: Parameters<typeof hyperDatabaseBackend.subscribe>[0];
let calls: string[];
const ok = <T>(value: T) => Promise.resolve({ ok: true as const, value });
beforeEach(() => {
  vi.useFakeTimers(); title = 'פגישת שחרור'; events = []; calls = [];
  const backend = { ...hyperDatabaseBackend,
    subscribe: vi.fn(handler => { listener = handler; return () => {}; }),
    views: { ...hyperDatabaseBackend.views, getView: vi.fn(async () => ({ ok: true as const, value: calendar })) },
    DatabaseEventGetDatabase: vi.fn(async ({ value = '' }: { value?: string }) => { calls.push(value); return { ok: true as const, value: create(DatabasePBSchema, { id: 'calendar-db', fields: [{ fieldId: dateField.id }, { fieldId: primaryField.id }], rows: [{ id: 'row' }, { id: 'outside' }] }) }; }),
    DatabaseEventGetFields: vi.fn(() => ok(create(RepeatedFieldPBSchema, { items: [dateField, primaryField] }))),
    DatabaseEventGetDatabaseSetting: vi.fn(() => ok(create(DatabaseViewSettingPBSchema, { layoutSetting: { oneOfCalendar: { case: 'calendar', value: { fieldId: 'date' } } } }))),
    DatabaseEventGetGroups: vi.fn(() => ok(create(RepeatedGroupPBSchema))),
    DatabaseEventGetAllCalendarEvents: vi.fn(() => ok(create(RepeatedCalendarEventPBSchema, { items: [{ rowMeta: { id: 'row' }, title, dateFieldId: 'date', oneOfTimestamp: { case: 'timestamp', value: start } }, { rowMeta: { id: 'outside' }, title: 'Other month', dateFieldId: 'date', oneOfTimestamp: { case: 'timestamp', value: start + 90n * 86400n } }] }))),
    DatabaseEventGetCell: vi.fn(({ rowId, fieldId }: { rowId?: string; fieldId?: string }) => ok(create(CellPBSchema, { data: fieldId === primaryField.id ? new TextEncoder().encode(title) : toBinary(DateCellDataPBSchema, create(DateCellDataPBSchema, { oneOfTimestamp: { case: 'timestamp', value: rowId === 'outside' ? start + 90n * 86400n : start }, oneOfEndTimestamp: { case: 'endTimestamp', value: end }, includeTime: true, isRange: rowId !== 'outside' })) }))),
  };
  overlay = new HyperGeneralCalendarOverlay('Asia/Jerusalem', result => { events = result; }, backend);
  overlay.start(); overlay.setSources([project, calendar, general, generalCalendar]); overlay.setRange(start - 86400n, end + 86400n);
});
afterEach(() => { overlay.dispose(); vi.useRealTimers(); });

it('reads project calendars in the visible range, excludes General and labels native chips for project filtering', async () => {
  await vi.advanceTimersByTimeAsync(200);
  expect(calls).toEqual(['calendar']);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ title: 'פגישת שחרור', color: hyperCalendarColor(hyperProjectColor(project.name)), readOnly: true, data: { source: 'project', rowId: 'row', viewId: 'calendar', projectName: project.name, projectId: 'release' } });
  expect(hyperMatchesProjectName(project.name, new Set([project.name.toLocaleLowerCase()]))).toBe(true);
  expect(hyperMatchesProjectName(project.name, new Set(['other']))).toBe(false);
  expect(hyperMatchesProjectName(undefined, new Set(['other']))).toBe(false);
});
it('debounces real row/cell notifications, keeps prior chips while loading and ignores read notifications', async () => {
  await vi.advanceTimersByTimeAsync(200);
  title = 'Updated in project';
  for (let i = 0; i < 20; i++) listener(create(SubscribeObjectSchema, { source: 'Database', ty: N.DidUpdateCell, id: 'row:date' }));
  expect(events[0]?.title).toBe('פגישת שחרור');
  await vi.advanceTimersByTimeAsync(200);
  expect(events[0]?.title).toBe(title); expect(calls).toHaveLength(2);
  listener(create(SubscribeObjectSchema, { source: 'Database', ty: N.DidFetchRow, id: 'row' }));
  await vi.advanceTimersByTimeAsync(200); expect(calls).toHaveLength(2);
});
it('deduplicates linked calendar views and removes locked or no longer accessible sources immediately', async () => {
  overlay.setSources([project, calendar, create(ViewPBSchema, { ...calendar, id: 'linked-calendar' })]);
  await vi.advanceTimersByTimeAsync(200); expect(events).toHaveLength(1);
  overlay.setSources([create(ViewPBSchema, { ...project, oneOfIsLocked: { case: 'isLocked', value: true } }), calendar]);
  expect(events).toEqual([]);
  overlay.setSources([]); await vi.advanceTimersByTimeAsync(200); expect(events).toEqual([]);
});
it('caches an untitled row with its raw empty title and picks the fallback in the current language when shown', async () => {
  title = '';
  await vi.advanceTimersByTimeAsync(200);
  expect(events[0]?.title).toBe('');
  const hebrew = await withHyperTestLocale('he', () => hyperProjectCalendarDisplayEvents(events, tr('hyperDatabase.untitled')));
  expect(hebrew[0]?.title).toBe(await withHyperTestLocale('he', () => tr('hyperDatabase.untitled')));
  expect(hebrew[0]?.title).not.toBe('Untitled');
  expect(hyperProjectCalendarDisplayEvents(events, tr('hyperDatabase.untitled'))[0]?.title).toBe('Untitled');
});
