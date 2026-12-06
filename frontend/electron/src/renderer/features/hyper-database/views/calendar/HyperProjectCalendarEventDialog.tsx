import { useTr } from '@/i18n';
import { format } from 'date-fns';
import { useEffect, useState } from 'react';
import { FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import type { EventCalendarOccurrence } from '@/components/reui/event-calendar/event-calendar-types';
import { useHyperDatabase } from '../../useHyperDatabase';
import { showToast } from '@/ui';
import { HyperCalendarEventDialog } from './HyperCalendarEventDialog';
import { hyperCalendarDate, hyperCalendarDraft, hyperCalendarError, type HyperCalendarDraft } from './HyperCalendarData';
import type { HyperProjectCalendarData } from './HyperGeneralCalendarOverlay';

/** Open the incumbent editor against the source controller; no General row exists. */
export function HyperProjectCalendarEventDialog({ occurrence, timeZone, onClose, onSaved }: {
  occurrence: EventCalendarOccurrence<HyperProjectCalendarData>; timeZone: string; onClose: () => void; onSaved: () => void;
}) {
  const { tr } = useTr();
  const data = occurrence.event.data!;
  const { controller, state } = useHyperDatabase(data.viewId);
  const [draft, setDraft] = useState<HyperCalendarDraft | null>(null);
  const dateField = state.fields.find(field => field.id === data.dateFieldId && field.type === FieldType.DateTime);
  const primaryField = state.fields.find(field => field.isPrimary && field.type === FieldType.RichText);
  useEffect(() => {
    if (state.status === 'error') { showToast({ type: 'error', message: state.error ?? tr('hyperDatabase.projectCalendarUnavailable') }); onClose(); return; }
    if (state.status !== 'ready') return;
    if (!dateField || state.view?.oneOfIsLocked.value || !state.rowIds.includes(data.rowId)) { showToast({ type: 'error', message: tr('hyperDatabase.projectEventNoLongerAvailable') }); onClose(); return; }
    let active = true;
    void controller.scanRows([data.rowId], [dateField.id, ...(primaryField ? [primaryField.id] : [])]).then(cells => {
      if (!active) return;
      const row = cells[data.rowId];
      const date = row?.[dateField.id];
      const title = primaryField ? row?.[primaryField.id] : undefined;
      const start = date?.kind === 'date' && date.timestamp !== null ? hyperCalendarDate(date.timestamp, timeZone) : occurrence.start;
      const end = date?.kind === 'date' && date.endTimestamp !== null ? hyperCalendarDate(date.endTimestamp, timeZone) : occurrence.end;
      setDraft({ ...hyperCalendarDraft(start, undefined, date?.kind === 'date' ? !date.includeTime : occurrence.allDay, timeZone), rowId: data.rowId,
        isRange: date?.kind === 'date' && date.isRange, endDate: format(end, 'yyyy-MM-dd'), endTime: format(end, 'HH:mm'),
        title: title?.error ? occurrence.event.title : title?.display ?? occurrence.event.title,
        readOnly: date?.kind !== 'date' || !!date.error || !!(primaryField && (!title || title.error)) });
    }).catch(error => { if (active) { showToast({ type: 'error', message: hyperCalendarError(error) }); onClose(); } });
    return () => { active = false; };
  }, [controller, state.status, state.view, state.rowIds, dateField, primaryField, data.rowId, occurrence, timeZone, onClose]);
  return draft && dateField ? <HyperCalendarEventDialog source={tr('hyperDatabase.projectEventSource', { namedArgs: { project: data.projectName } })} initial={draft} controller={controller} dateField={dateField} primaryField={primaryField} timeZone={timeZone} onClose={onClose} onSaved={onSaved} /> : null;
}
