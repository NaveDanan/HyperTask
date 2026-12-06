import { useI18nStore, useTr } from '@/i18n';
import { hyperAggregateProjects, hyperProjectColor, hyperProjectKey } from '@shared/HyperGeneralAggregation';
import { useHyperGeneralProjectViews } from '@/features/hyper-home/useHyperGeneralProjectViews';
import { HyperHomeProjectFilter } from '@/features/hyper-home/HyperHomeProjectFilter';
import { hyperMatchesProjectName, useHyperHomeProjectSelection, HYPER_GENERAL_UNASSIGNED_PROJECT } from '@/features/hyper-home/HyperHomeProjectSelection';
import { useHyperProjectCalendarEvents } from './calendar/useHyperProjectCalendarEvents';
import { hyperIsProjectCalendar, type HyperProjectCalendarData } from './calendar/HyperGeneralCalendarOverlay';
import { HyperProjectCalendarEventDialog } from './calendar/HyperProjectCalendarEventDialog';
import { hyperMentionText } from '@/features/hyper-people/hyperMentions';
import type { HyperOutlookEvent } from '@shared/api';
import { hyperIsGeneralCalendar } from '@/features/hyper-outlook/HyperGeneralCalendar';
import { hyperIsOutlook, hyperOutlookDraft, type HyperOutlookCalendarData } from '@/features/hyper-outlook/HyperOutlookData';
import { useHyperOutlookEvents } from '@/features/hyper-outlook/useHyperOutlookEvents';
import { hyperOutlookClient } from '@/features/hyper-outlook/hyper-outlook-client';
import { HyperOutlookEventDialog } from '@/features/hyper-outlook/HyperOutlookEventDialog';
import { HyperOutlookSaveTo } from '@/features/hyper-outlook/HyperOutlookSaveTo';
import { useHyperOutlookSendConfirm } from '@/features/hyper-outlook/HyperOutlookSendConfirm';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { addHours, format, setHours, startOfDay } from 'date-fns';
import { CalendarDays, CalendarX2, TriangleAlert } from 'lucide-react';
import { FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { EventCalendar, type EventCalendarClassNames, type EventCalendarRenderEventProps } from '@/components/reui/event-calendar/event-calendar';
import { EventCalendarContent } from '@/components/reui/event-calendar/event-calendar-content';
import type { CalendarView, EventCalendarOccurrence, EventCalendarProposedUpdate, EventCalendarRangeInfo } from '@/components/reui/event-calendar/event-calendar-types';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { TooltipProvider } from '@/components/ui/tooltip';
import { floatingSurfaceClass } from '@/components/app/menu-row';
import { showToast } from '@/ui';
import type { HyperDatabaseViewProps } from '../HyperDatabaseTypes';
import { HyperEmbeddedTitleButton, type HyperEmbeddedHeader } from './board/HyperToolbarControls';
import { HyperCalendarDragBridge } from './calendar/HyperCalendarDragBridge';
import { hyperCalendarRenderEvent } from './calendar/HyperCalendarEventContent';
import { HyperCalendarMoreContent } from './calendar/HyperCalendarMoreContent';
import { HyperCalendarToolbar } from './calendar/HyperCalendarToolbar';
import { HyperCalendarNoDatePopover } from './calendar/HyperCalendarNoDatePopover';
import { HyperCalendarOutlookControl, HyperCalendarSettingsControl } from './calendar/HyperCalendarToolbarControls';
import { HyperCalendarEventDialog } from './calendar/HyperCalendarEventDialog';
import { useHyperReminderRow } from '@/features/hyper-reminders/useHyperReminderRow';
import { hyperCalendarDate, hyperCalendarDraft, hyperCalendarError, type HyperCalendarDraft, type HyperCalendarEventData } from './calendar/HyperCalendarData';
import { useHyperCalendarEvents } from './calendar/useHyperCalendarEvents';

export interface HyperCalendarViewProps extends HyperDatabaseViewProps {
  embeddedHeader?: HyperEmbeddedHeader;
}

const HyperCalendarViews: CalendarView[] = ['month', 'week', 'day', 'agenda'];
// Composite the user-data tint onto an opaque token surface so month bars
// cover the underlying day borders while retaining ReUI's state recipe.
const HyperCalendarMonthChipClasses = [
  'data-[view=month]:bg-[color-mix(in_oklab,var(--ec-event-color)_15%,var(--color-background))]',
  'data-[view=month]:hover:bg-[color-mix(in_oklab,var(--ec-event-color)_25%,var(--color-background))]',
  'dark:data-[view=month]:bg-[color-mix(in_oklab,var(--ec-event-color)_20%,var(--color-background))]',
  'dark:data-[view=month]:hover:bg-[color-mix(in_oklab,var(--ec-event-color)_30%,var(--color-background))]',
  'data-[view=month]:data-selected:bg-[color-mix(in_oklab,var(--ec-event-color)_30%,var(--color-background))]',
  'dark:data-[view=month]:data-selected:bg-[color-mix(in_oklab,var(--ec-event-color)_30%,var(--color-background))]',
].join(' ');
const HyperCalendarClasses: EventCalendarClassNames = {
  viewSwitcherContent: `${floatingSurfaceClass} w-44`, viewShortcut: 'text-2xs',
  monthView: 'border-t-0 overflow-y-auto [--ec-month-bar-h:1.5rem]', monthBody: 'min-h-[36rem] shrink-0',
  monthHeader: 'h-8 shrink-0', monthDayHeader: 'text-xs font-medium',
  monthCell: 'data-weekend:bg-muted/50 data-outside:bg-muted/50 data-today:bg-primary/3 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
  monthDayNumber: 'rounded-sm text-xs font-normal tabular-nums group-data-outside/ec-cell:text-muted-foreground/50',
  monthCellFooter: 'order-first pt-1.5 pb-1', monthBarOverlay: 'top-8!',
  monthCellContent: 'pb-5', moreIndicator: 'absolute inset-x-1 bottom-1 h-4 py-0 text-2xs',
  event: `text-2xs data-[view=month]:py-0.5 data-[view=agenda]:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${HyperCalendarMonthChipClasses}`,
  timedChip: 'text-xs',
  timeGrid: '[--ec-hour-height:3rem]!', timeGutter: 'text-xs',
  morePopover: floatingSurfaceClass, agendaDayHeader: 'bg-muted/60', agendaItem: 'px-4 py-2.5 text-sm',
};
function HyperCalendarNoEvents() {
  const { tr } = useTr();
  return <Empty className="min-h-72"><EmptyHeader><EmptyMedia variant="icon"><CalendarX2 className="size-5" /></EmptyMedia><EmptyTitle>{tr('hyperDatabase.noEvents')}</EmptyTitle><EmptyDescription>{tr('hyperDatabase.noEventsHint')}</EmptyDescription></EmptyHeader></Empty>;
}

function HyperCalendarEmbeddedBanner({ header }: { header?: HyperEmbeddedHeader }) {
  if (!header) return null;
  return (
    <div className="flex h-11 shrink-0 items-center border-b border-border px-4">
      <TooltipProvider delay={100}>
        <HyperEmbeddedTitleButton header={header} />
      </TooltipProvider>
    </div>
  );
}

export function hyperCalendarEventMatchesQuery(
  event: { title: string; data?: HyperOutlookCalendarData },
  query: string,
): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  if (hyperMentionText(event.title).toLocaleLowerCase().includes(needle)) return true;
  if (hyperIsOutlook(event.data)) {
    const item = event.data.item;
    if (item.location?.toLocaleLowerCase().includes(needle)) return true;
    if (item.organizer?.toLocaleLowerCase().includes(needle)) return true;
  }
  return false;
}

function HyperCalendarViewContent(props: HyperCalendarViewProps) {
  const { tr } = useTr();
  const { controller, state, embeddedHeader } = props;
  const locale = useI18nStore(store => store.locale);
  const [timeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const [search, setSearch] = useState('');
  const calendar = useHyperCalendarEvents(props, timeZone);
  const general = hyperIsGeneralCalendar(state.view ?? props.view);
  const element = useRef<HTMLDivElement>(null);
  const visible = useCallback(() => Boolean(element.current?.getClientRects().length), []);
  const outlook = useHyperOutlookEvents(props.view.id, general, timeZone, visible);
  const projectViews = useHyperGeneralProjectViews(general, state.viewId);
  const projectCalendar = useHyperProjectCalendarEvents(general, projectViews, timeZone, state.databaseId);
  const projectSelection = useHyperHomeProjectSelection((state.view ?? props.view).parentViewId || state.viewId);
  const [projectOccurrence, setProjectOccurrence] = useState<EventCalendarOccurrence<HyperProjectCalendarData> | null>(null);
  useEffect(() => {
    if (projectOccurrence && !projectViews.some(view => view.id === projectOccurrence.event.data?.viewId)) { setProjectOccurrence(null); setSelectedKey(null); }
  }, [projectViews, projectOccurrence]);
  const projectOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const event of projectCalendar.events) {
      const key = hyperProjectKey(event.data!.projectName);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const projects = new Map(hyperAggregateProjects(projectViews).map(project => {
      const key = hyperProjectKey(project.name);
      return [key, { key, name: project.name, count: counts.get(key) ?? 0, color: hyperProjectColor(project.name) }] as const;
    }));
    return [...projects.values(),
      { key: HYPER_GENERAL_UNASSIGNED_PROJECT, name: tr('hyperDatabase.noProject'), count: calendar.events.length + outlook.events.length, unassigned: true }];
  }, [projectViews, projectCalendar.events, calendar.events.length, outlook.events.length, locale]);
  const send = useHyperOutlookSendConfirm();
  const [outlookItem, setOutlookItem] = useState<HyperOutlookEvent | null>(null);
  const [saveTo, setSaveTo] = useState<'outlook' | 'calendar'>('outlook');
  const pendingOutlook = useRef(new Set<string>());
  const events = useMemo(() => {
    const combined = [...calendar.events, ...outlook.events, ...projectCalendar.events].filter(event => !general || hyperMatchesProjectName(hyperIsProjectCalendar(event.data) ? event.data.projectName : undefined, projectSelection.selectedProjects));
    return search.trim() ? combined.filter(event => hyperCalendarEventMatchesQuery(event, search)) : combined;
  }, [calendar.events, outlook.events, projectCalendar.events, general, projectSelection.selectedProjects, search]);
  const onRangeChange = useCallback((info: EventCalendarRangeInfo) => { calendar.onRangeChange(info); outlook.onRangeChange(info); projectCalendar.onRangeChange(info); }, [calendar.onRangeChange, outlook.onRangeChange, projectCalendar.onRangeChange]);
  const onEventUpdate = (update: EventCalendarProposedUpdate<HyperOutlookCalendarData>) => {
    if (hyperIsProjectCalendar(update.event.data)) return false;
    if (!hyperIsOutlook(update.event.data)) return calendar.onEventUpdate(update as EventCalendarProposedUpdate<HyperCalendarEventData>);
    const item = update.event.data.item;
    if (update.event.readOnly || pendingOutlook.current.has(item.id)) return false;
    pendingOutlook.current.add(item.id);
    void (async () => {
      if (item.attendeeCount && !await send.confirm(item.attendeeCount, 'update')) return;
      await hyperOutlookClient.update({ id: item.id, expectedLastModified: item.lastModified, send: item.attendeeCount > 0, patch: {
        start: update.allDay ? format(update.start, 'yyyy-MM-dd') : new Date(update.start.getTime()).toISOString(), end: update.allDay ? format(update.end, 'yyyy-MM-dd') : new Date(update.end.getTime()).toISOString(), allDay: update.allDay,
      } });
      showToast({ type: 'success', message: tr('hyperDatabase.outlookEventUpdated') });
    })().catch(error => showToast({ type: 'error', message: hyperCalendarError(error) })).finally(() => { pendingOutlook.current.delete(item.id); outlook.refresh(); });
    return false;
  };
  const renderEvent = useCallback((event: EventCalendarRenderEventProps<HyperOutlookCalendarData>) => hyperCalendarRenderEvent(event, timeZone), [timeZone]);
  const [draft, setDraft] = useState<HyperCalendarDraft | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [addingField, setAddingField] = useState(false);
  const selection = useMemo(() => ({ eventKeys: selectedKey ? [selectedKey] : [], slot: null }), [selectedKey]);
  const close = () => { setProjectOccurrence(null); setDraft(null); setOutlookItem(null); setSelectedKey(null); };
  const create = (initial: HyperCalendarDraft) => { setSelectedKey(null); setOutlookItem(null); setSaveTo('outlook'); setDraft(initial); };
  // The shared cache lists Outlook items with an opaque handle; the editor needs the full item (M5 E6).
  // Protected items arrive as anonymous Busy spans without a handle and never open.
  const openOutlook = async (key: string, listed: HyperOutlookEvent) => {
    if (!listed.occurrenceHandle && listed.isPrivate) return;
    setSelectedKey(key);
    try {
      // Eligibility can change between listing and opening, so only the resolved item decides Prep.
      const item = await hyperOutlookClient.resolve(listed);
      setOutlookItem(item);
      setDraft(hyperOutlookDraft(item, timeZone));
    } catch (error) {
      setSelectedKey(null);
      showToast({ type: 'error', message: hyperCalendarError(error) });
    }
  };
  const destination = (value: 'outlook' | 'calendar', current: HyperCalendarDraft) => <HyperOutlookSaveTo value={value} onChange={value => { setDraft(current); setSaveTo(value); }} />;
  const openRow = async (rowId: string, occurrence?: EventCalendarOccurrence<HyperCalendarEventData>) => {
    if (!calendar.dateField) return;
    try {
      const loaded = await controller.scanRows([rowId], [calendar.dateField.id, ...(calendar.primaryField ? [calendar.primaryField.id] : []), ...(calendar.colorField ? [calendar.colorField.id] : [])]);
      const cells = loaded[rowId];
      const date = cells?.[calendar.dateField.id];
      const start = date?.kind === 'date' && date.timestamp !== null ? hyperCalendarDate(date.timestamp, timeZone) : setHours(startOfDay(new Date()), 9);
      const initial = hyperCalendarDraft(start, undefined, date?.kind !== 'date' || !date.includeTime, timeZone);
      const end = date?.kind === 'date' && date.endTimestamp !== null ? hyperCalendarDate(date.endTimestamp, timeZone) : addHours(start, 1);
      const color = calendar.colorField ? cells?.[calendar.colorField.id] : undefined;
      setSelectedKey(occurrence?.key ?? null);
      // The raw title cell seeds the draft; the localized "Untitled" stays a placeholder and is never saved.
      setDraft({ ...initial, rowId, title: (calendar.primaryField ? cells?.[calendar.primaryField.id]?.display : occurrence?.event.title) ?? '',
        isRange: date?.kind === 'date' && date.isRange, endDate: format(end, 'yyyy-MM-dd'), endTime: format(end, 'HH:mm'),
        optionId: color?.kind === 'singleSelect' ? color.selected[0]?.id ?? '' : '', readOnly: Boolean(!date || date.error || (calendar.primaryField && (!cells?.[calendar.primaryField.id] || cells[calendar.primaryField.id].error)) || (calendar.colorField && (!color || color.error))) });
    } catch (error) { showToast({ type: 'error', message: hyperCalendarError(error) }); }
  };
  useHyperReminderRow(props.openRow, state.status === 'ready' && Boolean(calendar.dateField), state.rowIds, rowId => {
    setOutlookItem(null);
    void openRow(rowId);
  });
  const retry = async () => {
    try { await controller.refresh(); calendar.refetch(); }
    catch (error) { showToast({ type: 'error', message: hyperCalendarError(error) }); }
  };
  const addDateField = async () => {
    setAddingField(true);
    try { const field = await controller.createField('Date', FieldType.DateTime); await controller.updateCalendarSettings({ fieldId: field.id }); }
    catch (error) { showToast({ type: 'error', message: hyperCalendarError(error) }); }
    finally { setAddingField(false); }
  };
  if (state.status === 'error' || calendar.error) return <div className="flex h-full min-h-0 flex-col bg-background"><HyperCalendarEmbeddedBanner header={embeddedHeader} /><Empty className="min-h-0 flex-1"><EmptyHeader><EmptyMedia variant="icon"><TriangleAlert className="size-5" /></EmptyMedia><EmptyTitle>{tr('hyperDatabase.loadCalendarError')}</EmptyTitle><EmptyDescription>{state.error || calendar.error}</EmptyDescription></EmptyHeader><EmptyContent><Button variant="outline" onClick={() => void retry()}>{tr('hyperDatabase.retry')}</Button></EmptyContent></Empty></div>;
  if (state.status === 'ready' && !calendar.dateField && !general) return <div className="flex h-full min-h-0 flex-col bg-background"><HyperCalendarEmbeddedBanner header={embeddedHeader} /><Empty className="min-h-0 flex-1"><EmptyHeader><EmptyMedia variant="icon"><CalendarDays className="size-5" /></EmptyMedia><EmptyTitle>{tr('hyperDatabase.noDateProperty')}</EmptyTitle><EmptyDescription>{tr('hyperDatabase.addDateHint')}</EmptyDescription></EmptyHeader><EmptyContent><Button variant="outline" onClick={() => void addDateField()} disabled={addingField}>{addingField ? tr('hyperDatabase.adding') : tr('hyperDatabase.addDateProperty')}</Button></EmptyContent></Empty></div>;
  return <div ref={element} data-hyper-calendar className="flex h-full min-h-0 flex-col bg-background">
    <EventCalendar<HyperOutlookCalendarData> i18n={{ functions: { formatEventLabel: (title, time) => hyperMentionText(title) + (time ? ", " + time : ""), formatEventAriaLabel: (title, time, continues) => hyperMentionText(title) + ", " + time + (continues ? ', ' + tr('hyperReui.calendar.continues') : '') } }} className="min-h-0 flex-1" views={HyperCalendarViews} defaultView="month" events={events} onEventsChange={() => calendar.refetch()}
      timeZone={timeZone} weekStartsOn={calendar.setting?.firstDayOfWeek === 1 ? 1 : 0} viewSettings={{ weekends: calendar.setting?.showWeekends ?? true }}
      fixedWeeks snapDuration={15} slotDuration={60} scrollToHour={7} maxEventsPerCell={2} showDayAddButton nowIndicator enableShortcuts
      navButtonVariant="ghost" navButtonSize="sm" interactions={{ drag: true, resize: true, selectSlot: true }} eventTooltip={false}
      loading={calendar.loading} classNames={HyperCalendarClasses} todayClassName="border-b-0!" renderEvent={renderEvent} renderAgendaEvent={renderEvent} selection={selection} onRangeChange={onRangeChange} onEventUpdate={onEventUpdate} onDragBlocked={occurrence => { if (hyperIsProjectCalendar(occurrence.event.data)) showToast({ message: tr('hyperDatabase.editProjectEventHint') }); else if (hyperIsOutlook(occurrence.event.data)) showToast({ type: 'error', message: tr('hyperDatabase.readOnlyOutlookEvent') }); }}
      renderMoreContent={({ day, close }) => <HyperCalendarMoreContent day={day} close={close} />} renderNoEvents={HyperCalendarNoEvents} onEventClick={(occurrence, event) => { event.preventDefault(); if (hyperIsProjectCalendar(occurrence.event.data)) { setSelectedKey(occurrence.key); setProjectOccurrence(occurrence as EventCalendarOccurrence<HyperProjectCalendarData>); } else if (hyperIsOutlook(occurrence.event.data)) { void openOutlook(occurrence.key, occurrence.event.data.item); } else void openRow(occurrence.eventId, occurrence as EventCalendarOccurrence<HyperCalendarEventData>); }}
      onSlotClick={slot => { create(hyperCalendarDraft(slot.date, slot.end, slot.allDay, timeZone)); }}
      onSelectSlot={slot => { create(hyperCalendarDraft(slot.start, slot.end, slot.allDay, timeZone)); }}>
      <HyperCalendarToolbar
        embeddedHeader={embeddedHeader}
        search={search}
        onSearch={setSearch}
        disabled={calendar.loading || !calendar.dateField}
        onCreate={() => { create(hyperCalendarDraft(setHours(startOfDay(new Date()), 9), undefined, true, timeZone)); }}
        outlook={general && <HyperCalendarOutlookControl status={outlook.status} error={outlook.error} refreshing={outlook.refreshing} shown={outlook.shown} lastSyncedAt={outlook.lastSyncedAt} onToggle={outlook.toggle} onRefresh={outlook.refresh} />}
        projects={general && <><HyperHomeProjectFilter projects={projectOptions} selectedProjects={projectSelection.selectedProjects} onToggleProject={projectSelection.toggleProject} onSelectAllProjects={projectSelection.selectAllProjects} />{projectCalendar.error && <Button variant="ghost" size="icon-sm" aria-label={projectCalendar.error} title={projectCalendar.error} onClick={projectCalendar.refresh}><TriangleAlert className="size-4 text-destructive" /></Button>}</>}
        noDate={<HyperCalendarNoDatePopover rows={calendar.noDateRows} onSchedule={rowId => void openRow(rowId)} />}
        settings={calendar.dateField && <HyperCalendarSettingsControl controller={controller} dateFieldId={calendar.dateField.id} dateFields={calendar.dateFields} colorFieldId={calendar.colorField?.id ?? ''} colorFields={calendar.colorFields} onColorByChange={calendar.changeColorBy} showWeekends={calendar.setting?.showWeekends ?? true} firstDayOfWeek={calendar.setting?.firstDayOfWeek === 1 ? 1 : 0} />} />
      <HyperCalendarDragBridge onEventUpdate={onEventUpdate} /><EventCalendarContent />
    </EventCalendar>
    {draft && calendar.dateField && (!general || draft.rowId || saveTo === 'calendar') && !outlookItem && <HyperCalendarEventDialog key={draft.rowId} saveTo={general && !draft.rowId ? draft => destination('calendar', draft) : undefined} initial={draft} controller={controller} dateField={calendar.dateField} primaryField={calendar.primaryField} colorField={calendar.colorField} timeZone={timeZone} onClose={close} onSaved={calendar.refetch} />}
    {general && draft && (outlookItem || (!draft.rowId && saveTo === 'outlook')) && <HyperOutlookEventDialog initial={draft} item={outlookItem ?? undefined} timeZone={timeZone} onClose={close} onSaved={outlook.refresh} onItemChange={outlook.replace} confirmSend={send.confirm} saveTo={draft => destination('outlook', draft)} />}
    {projectOccurrence && <HyperProjectCalendarEventDialog occurrence={projectOccurrence} timeZone={timeZone} onClose={close} onSaved={projectCalendar.refresh} />}
    {send.dialog}
  </div>;
}

export function HyperCalendarView(props: HyperCalendarViewProps) {
  return <HyperCalendarViewContent key={props.view.id} {...props} />;
}
