import { tr as translate } from '@/i18n';
import { hyperAggregateSources, hyperMapProjects, hyperProjectColor } from '@shared/HyperGeneralAggregation';
import type { ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { DatabaseNotification as N } from '@shared/protobuf/hyper-database2/notification_pb';
import type { SubscribeObject } from '@shared/protobuf/hyper-notification/subject_pb';
import { FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import type { CalendarEvent } from '@/components/reui/event-calendar/event-calendar-types';
import { HyperDatabaseController } from '../../HyperDatabaseController';
import { hyperDatabaseBackend, type HyperDatabaseBackend } from '../../HyperDatabaseBackend';
import { hyperCalendarColor, hyperCalendarMapEvent, type HyperCalendarEventData } from './HyperCalendarData';

export interface HyperProjectCalendarData extends HyperCalendarEventData {
  source: 'project'; databaseId: string; viewId: string; projectId: string; projectName: string;
}
export const hyperIsProjectCalendar = (data?: HyperCalendarEventData | { source: string }): data is HyperProjectCalendarData => !!data && 'source' in data && data.source === 'project';
export type HyperProjectCalendarItem = CalendarEvent<HyperProjectCalendarData>;
interface HyperProjectCalendarCache { events: HyperProjectCalendarItem[]; ids: Set<string>; databaseId: string; range: string }

/** Cached events keep the row's raw title (empty when untitled); the shown fallback follows the current language. */
export const hyperProjectCalendarDisplayEvents = (events: readonly HyperProjectCalendarItem[], untitled: string): HyperProjectCalendarItem[] =>
  events.map(event => event.title ? event : { ...event, title: untitled });

/** Live range projection over native calendars. No rows are copied or written here. */
export class HyperGeneralCalendarOverlay {
  private sources: ReturnType<typeof hyperAggregateSources> = [];
  private cache = new Map<string, HyperProjectCalendarCache>();
  private dirty = new Set<string>();
  private range?: { start: bigint; end: bigint };
  private timer?: ReturnType<typeof setTimeout>;
  private stop?: () => void;
  private version = 0;
  private running = false;
  private again = false;
  private disposed = false;
  constructor(private readonly timeZone: string, private readonly changed: (events: HyperProjectCalendarItem[], error: string | null) => void,
    private readonly backend: HyperDatabaseBackend = hyperDatabaseBackend) {}
  start() { this.disposed = false; this.stop = this.backend.subscribe(subject => this.notify(subject)); }
  dispose() { this.disposed = true; this.version++; clearTimeout(this.timer); this.stop?.(); this.cache.clear(); }
  setSources(views: readonly ViewPB[]) {
    this.sources = hyperAggregateSources(views, 'calendar');
    const live = new Set(this.sources.map(source => source.view.id));
    for (const id of this.cache.keys()) if (!live.has(id)) this.cache.delete(id);
    this.sources.forEach(source => this.dirty.add(source.view.id));
    this.version++; this.publish(); this.schedule();
  }
  setRange(start: bigint, end: bigint) {
    if (this.range?.start === start && this.range.end === end) return;
    this.range = { start, end }; this.version++; this.schedule();
  }
  refresh() { this.sources.forEach(source => this.dirty.add(source.view.id)); this.version++; this.schedule(); }
  private publish(error: string | null = null) {
    const events = this.sources.flatMap(source => this.cache.get(source.view.id)?.events ?? []);
    // Linked calendar views of one database show a row just once.
    this.changed([...new Map(events.map(event => [event.id, event])).values()], error);
  }
  notify(subject: SubscribeObject) {
    if (subject.source !== 'Database' || [N.DidFetchRow, N.DidUpdateDatabaseSyncUpdate, N.DidUpdateDatabaseSnapshotState].includes(subject.ty)) return;
    const rowId = subject.id.includes(':') ? subject.id.slice(0, subject.id.lastIndexOf(':')) : subject.id;
    for (const source of this.sources) {
      const cache = this.cache.get(source.view.id);
      if (!cache || source.view.id === subject.id || cache.ids.has(subject.id) || cache.ids.has(rowId)) this.dirty.add(source.view.id);
    }
    if (this.dirty.size) { this.version++; this.schedule(); }
  }
  private schedule() { clearTimeout(this.timer); this.timer = setTimeout(() => void this.read(), 150); }
  async read() {
    if (!this.range || this.disposed) return;
    if (this.running) { this.again = true; return; }
    this.running = true;
    const version = this.version, range = this.range;
    const rangeKey = range.start + ':' + range.end;
    let failed = false;
    try {
      // A linked view of the same database/date field is deduplicated after reading.
      const sources = this.sources.filter(source => this.dirty.has(source.view.id) || this.cache.get(source.view.id)?.range !== rangeKey);
      for (const source of sources) this.dirty.delete(source.view.id);
      const updates = await hyperMapProjects(sources, async ({ view, project }) => {
        const controller = new HyperDatabaseController(view.id, this.backend, { batchSize: 50, concurrency: 4, maxCachedCells: 20000 });
        try {
          await controller.refresh();
          const state = controller.state;
          if (state.status !== 'ready' || state.view?.oneOfIsLocked.value) throw new Error(translate('hyperDatabase.calendarUnavailable'));
          const field = state.fields.find(field => field.id === state.settings?.layoutSetting?.oneOfCalendar.value?.fieldId && field.type === FieldType.DateTime) ?? state.fields.find(field => field.type === FieldType.DateTime);
          if (!field) return { id: view.id, value: { events: [], ids: new Set<string>(), databaseId: state.databaseId, range: rangeKey } };
          // Core exposes no range endpoint, nor range end/includeTime in its event list.
          // Read Date cells with bounded concurrency, then retain/map only visible overlaps.
          const cells = await controller.scanRows(state.rowIds, [field.id], () => !this.disposed && version === this.version);
          const primary = state.fields.find(field => field.isPrimary && field.type === FieldType.RichText);
          const visible = state.rowIds.flatMap(rowId => {
            const date = cells[rowId]?.[field.id];
            if (date?.kind !== 'date' || date.timestamp === null || date.error) return [];
            const event = hyperCalendarMapEvent({ rowId, dateFieldId: field.id, title: '', timestamp: date.timestamp,
              endTimestamp: date.isRange ? date.endTimestamp : null, includeTime: date.includeTime, meta: state.rows[rowId]!.meta }, date, undefined, this.timeZone);
            return event.start.getTime() < Number(range.end) * 1000 && event.end.getTime() > Number(range.start) * 1000 ? [{ rowId, event }] : [];
          });
          // Hydrate titles only for visible events; also works before the source
          // calendar has ever been opened/configured by the renderer.
          const titles = primary ? await controller.scanRows(visible.map(row => row.rowId), [primary.id], () => !this.disposed && version === this.version) : {};
          const events: HyperProjectCalendarItem[] = visible.map(({ rowId, event }) => {
            return { ...event, id: 'project:' + state.databaseId + ':' + field.id + ':' + rowId, title: (primary ? titles[rowId]?.[primary.id]?.display.trim() : '') || '', color: hyperCalendarColor(hyperProjectColor(project.name)), readOnly: true,
              data: { source: 'project', databaseId: state.databaseId, rowId, dateFieldId: field.id, viewId: view.id, projectId: project.id, projectName: project.name } };
          });
          return { id: view.id, value: { events, databaseId: state.databaseId, ids: new Set([state.databaseId, ...state.rowIds, ...state.fields.map(field => field.id)]), range: rangeKey } };
        } catch { failed = true; return { id: view.id, value: undefined }; }
        finally { controller.dispose(); }
      });
      if (this.disposed || version !== this.version) { sources.forEach(source => this.dirty.add(source.view.id)); this.again = true; return; }
      for (const update of updates) { if (update.value) this.cache.set(update.id, update.value); else this.cache.delete(update.id); }
      this.publish(failed ? translate('hyperDatabase.projectCalendarsLoadError') : null);
    } finally { this.running = false; if (this.again && !this.disposed) { this.again = false; this.schedule(); } }
  }
}
