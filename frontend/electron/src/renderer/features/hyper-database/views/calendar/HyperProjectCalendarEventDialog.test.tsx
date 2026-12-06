import { create } from '@bufbuild/protobuf';
import { expect, it, vi } from 'vitest';
import { FieldPBSchema, FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldSettingsPBSchema } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import type { EventCalendarOccurrence } from '@/components/reui/event-calendar/event-calendar-types';
import { HyperDatabaseController } from '../../HyperDatabaseController';
import type { HyperCell } from '../../HyperDatabaseTypes';
import { useHyperDatabase } from '../../useHyperDatabase';
import { HyperProjectCalendarEventDialog } from './HyperProjectCalendarEventDialog';
import type { HyperCalendarDraft } from './HyperCalendarData';
import type { HyperProjectCalendarData } from './HyperGeneralCalendarOverlay';

const hooks = vi.hoisted(() => ({ draft: null as HyperCalendarDraft | null, effect: undefined as (() => void) | undefined }));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: () => [hooks.draft, (draft: HyperCalendarDraft) => { hooks.draft = draft; }],
  useEffect: (effect: () => void) => { hooks.effect = effect; },
}));
vi.mock('../../useHyperDatabase', () => ({ useHyperDatabase: vi.fn() }));
vi.mock('@/ui', () => ({ showToast: vi.fn() }));
vi.mock('./HyperCalendarEventDialog', () => ({ HyperCalendarEventDialog: () => null }));

it.each([
  { name: 'missing', cell: undefined, readOnly: true },
  { name: 'errored', cell: { kind: 'text', text: '', display: '', error: 'Read failed' } as const, readOnly: true },
  { name: 'loaded', cell: { kind: 'text', text: 'Planning', display: 'Planning' } as const, readOnly: false },
])('sets readOnly to $readOnly with a $name title cell and a loaded date', async ({ cell, readOnly }) => {
  const viewId = 'calendar', rowId = 'row', dateFieldId = 'date';
  const instant = new Date('2026-11-15T10:00:00Z');
  const end = new Date('2026-11-15T11:00:00Z');
  const occurrence: EventCalendarOccurrence<HyperProjectCalendarData> = {
    key: rowId, eventId: rowId, start: instant, end, allDay: false, isRecurring: false,
    event: { id: rowId, title: 'Planning', start: instant, end, data: { source: 'project', rowId, dateFieldId, viewId, databaseId: 'db', projectId: 'project', projectName: 'Project' } },
  };
  const controller = new HyperDatabaseController(viewId);
  const fields = [
    create(FieldPBSchema, { id: 'title', name: 'Title', fieldType: FieldType.RichText, isPrimary: true }),
    create(FieldPBSchema, { id: dateFieldId, name: 'Date', fieldType: FieldType.DateTime }),
  ].map(proto => ({ id: proto.id, name: proto.name, type: proto.fieldType, isPrimary: proto.isPrimary, settings: create(FieldSettingsPBSchema), options: [], proto }));
  controller.store.setState({ status: 'ready', fields, rowIds: [rowId] });
  const date: HyperCell = { kind: 'date', timestamp: BigInt(instant.getTime() / 1000), endTimestamp: null, includeTime: true, isRange: false, reminderId: '', display: '' };
  vi.spyOn(controller, 'scanRows').mockResolvedValue({ [rowId]: { [dateFieldId]: date, ...(cell && { title: cell }) } });
  vi.mocked(useHyperDatabase).mockReturnValue({ controller, state: controller.state });
  hooks.draft = null;
  try {
    HyperProjectCalendarEventDialog({ occurrence, timeZone: 'UTC', onClose: vi.fn(), onSaved: vi.fn() });
    hooks.effect?.();
    await Promise.resolve();
    expect(hooks.draft).toMatchObject({ rowId, readOnly });
  } finally { controller.dispose(); }
});

// These tests use a small React harness and call the component or hook directly.
vi.mock('@/i18n', async (importOriginal) => {
  const i18n = await importOriginal<typeof import('@/i18n')>();
  return {
    ...i18n,
    useTr: () => ({ tr: i18n.tr, plural: i18n.plural }),
  };
});
