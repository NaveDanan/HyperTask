import { useI18nStore, useTr } from '@/i18n';
import { useId, useState } from 'react';
import { CalendarOff, CalendarRange, Check, ChevronDown, Mail, RefreshCw, Settings2 } from 'lucide-react';
import type { HyperOutlookStatus } from '@shared/api';
import {
  useEventCalendarSettings,
  useEventCalendarView,
  useEventCalendarViewConfig,
} from '@/components/reui/event-calendar/event-calendar';
import type { CalendarView } from '@/components/reui/event-calendar/event-calendar-types';
import { Button } from '@/components/ui/button';
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel } from '@/components/ui/dropdown-menu';
import { Field, FieldLabel } from '@/components/ui/field';
import { PopoverTitle } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { floatingSurfaceClass } from '@/components/app/menu-row';
import { openSettings } from '@/features/home/notifiers';
import { HyperMentionText } from '@/features/hyper-people/HyperMentionText';
import { hyperOutlookReasonText } from '@/features/hyper-outlook/HyperOutlookReason';
import { cn } from '@/lib/utils';
import { showToast } from '@/ui/toast';
import type { HyperDatabaseController } from '../../HyperDatabaseController';
import type { HyperField } from '../../HyperDatabaseTypes';
import { HyperExpandableDropdown, HyperExpandablePopover } from '../board/HyperToolbarControls';
import { hyperCalendarError } from './HyperCalendarData';

/** Compact icon-only calendar view switcher that expands on click to show the active view name and menu. */
export function HyperCalendarViewControl() {
  const { tr } = useTr();
  const { view, dayCount, availableViews, setView } = useEventCalendarView();
  const settings = useEventCalendarSettings();
  const viewConfig = useEventCalendarViewConfig();
  const [open, setOpen] = useState(false);

  const viewLabel = (target: CalendarView) =>
    target === 'days' ? settings.i18n.viewNames.days(dayCount) : settings.i18n.viewNames[target];

  const selectView = (next: CalendarView, opts?: { dayCount?: number }) => {
    setOpen(false);
    setView(next, opts);
  };

  const currentLabel = viewLabel(view);

  return (
    <HyperExpandableDropdown
      icon={<CalendarRange className="size-4" />}
      label={currentLabel}
      ariaLabel={settings.i18n.labels.selectView}
      tooltip={tr('hyperDatabase.viewLabel', { namedArgs: { view: currentLabel } })}
      active={view !== 'month'}
      open={open}
      onOpenChange={setOpen}
      trailing={<ChevronDown className="size-3.5 opacity-60" />}
      contentClassName={cn('min-w-44', viewConfig.classNames?.viewSwitcherContent)}
    >
      <DropdownMenuGroup>
        <DropdownMenuLabel className={cn('font-normal text-muted-foreground', viewConfig.classNames?.viewSwitcherLabel)}>
          {settings.i18n.labels.selectView}
        </DropdownMenuLabel>
        {availableViews.map(item =>
          item === 'days' ? (
            viewConfig.dayCountPresets.map(count => {
              const active = view === 'days' && dayCount === count;
              return (
                <DropdownMenuItem
                  key={`days-${count}`}
                  data-active={active || undefined}
                  onClick={() => selectView('days', { dayCount: count })}
                >
                  <Check aria-hidden="true" className={cn('size-3.5', active ? 'opacity-100' : 'opacity-0')} />
                  <span>{settings.i18n.viewNames.days(count)}</span>
                  {viewConfig.enableShortcuts ? (
                    <kbd className={cn('ms-auto inline-flex size-5 shrink-0 items-center justify-center rounded-sm border font-sans text-xs text-muted-foreground', viewConfig.classNames?.viewShortcut)}>
                      {count}
                    </kbd>
                  ) : null}
                </DropdownMenuItem>
              );
            })
          ) : (
            <DropdownMenuItem
              key={item}
              data-active={view === item || undefined}
              onClick={() => selectView(item)}
            >
              <Check aria-hidden="true" className={cn('size-3.5', view === item ? 'opacity-100' : 'opacity-0')} />
              <span>{viewLabel(item)}</span>
              {viewConfig.enableShortcuts ? (
                <kbd className={cn('ms-auto inline-flex size-5 shrink-0 items-center justify-center rounded-sm border font-sans text-xs text-muted-foreground', viewConfig.classNames?.viewShortcut)}>
                  {settings.i18n.labels.viewShortcuts[item]}
                </kbd>
              ) : null}
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuGroup>
    </HyperExpandableDropdown>
  );
}

/** Compact icon-only undated rows trigger with count badge; expands to "No date" and opens the scheduling popover. */
export function HyperCalendarNoDateControl({
  rows,
  onSchedule,
}: {
  rows: Array<{ rowId: string; title: string }>;
  onSchedule: (rowId: string) => void;
}) {
  const { tr } = useTr();
  const [open, setOpen] = useState(false);
  if (!rows.length) return null;

  return (
    <HyperExpandablePopover
      icon={<CalendarOff className="size-4" />}
      label={tr('hyperDatabase.noDate')}
      ariaLabel={tr('hyperDatabase.undatedRowsCount', { namedArgs: { count: rows.length } })}
      tooltip={tr('hyperDatabase.withoutDateCount', { namedArgs: { count: rows.length } })}
      badge={rows.length}
      open={open}
      onOpenChange={setOpen}
      contentClassName={`${floatingSurfaceClass} w-80 gap-0 p-0`}
    >
      <div className="border-b border-border px-4 py-3">
        <PopoverTitle>{tr('hyperDatabase.undatedRows')}</PopoverTitle>
        <p className="mt-1 text-xs text-muted-foreground">{tr('hyperDatabase.scheduleRow')}</p>
      </div>
      <ScrollArea className="max-h-80 **:data-[slot=scroll-area-viewport]:max-h-80">
        <div className="flex flex-col p-1">
          {rows.map(row => (
            <Button
              key={row.rowId}
              variant="ghost"
              className="h-auto min-h-8 justify-start px-3 py-2 text-start"
              onClick={() => {
                setOpen(false);
                onSchedule(row.rowId);
              }}
            >
              <CalendarOff className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">
                <HyperMentionText value={row.title} />
              </span>
            </Button>
          ))}
        </div>
      </ScrollArea>
    </HyperExpandablePopover>
  );
}

export interface HyperCalendarSettingsControlProps {
  controller: HyperDatabaseController;
  dateFields: HyperField[];
  dateFieldId: string;
  colorFields: HyperField[];
  colorFieldId: string;
  onColorByChange: (id: string) => void;
  showWeekends: boolean;
  firstDayOfWeek: number;
}

/** Compact icon-only calendar settings trigger that expands to "Settings" while its popover is open. */
export function HyperCalendarSettingsControl(props: HyperCalendarSettingsControlProps) {
  const { tr } = useTr();
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  const write = async (patch: Parameters<HyperDatabaseController['updateCalendarSettings']>[0]) => {
    setBusy(true);
    try {
      await props.controller.updateCalendarSettings(patch);
    } catch (error) {
      showToast({ type: 'error', message: hyperCalendarError(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <HyperExpandablePopover
      icon={<Settings2 className="size-4" />}
      label={tr('hyperDatabase.settings')}
      ariaLabel={tr('hyperDatabase.calendarSettings')}
      tooltip={tr('hyperDatabase.calendarSettings')}
      active={!props.showWeekends || Boolean(props.colorFieldId)}
      open={open}
      onOpenChange={setOpen}
      contentClassName={`${floatingSurfaceClass} w-80 gap-4 p-4`}
    >
      <PopoverTitle>{tr('hyperDatabase.calendarSettings')}</PopoverTitle>
      <Field>
        <FieldLabel htmlFor={`${id}-date`}>{tr('hyperDatabase.dateField')}</FieldLabel>
        <Select
          value={props.dateFieldId}
          onValueChange={value => {
            if (value) void write({ fieldId: value });
          }}
          disabled={busy}
          items={props.dateFields.map(field => ({ value: field.id, label: field.name }))}
        >
          <SelectTrigger id={`${id}-date`} size="sm" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={floatingSurfaceClass}>
            {props.dateFields.map(field => (
              <SelectItem key={field.id} value={field.id}>
                {field.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-color`}>{tr('hyperDatabase.colourBy')}</FieldLabel>
        <Select
          value={props.colorFieldId}
          onValueChange={value => props.onColorByChange(value ?? '')}
          items={[{ value: '', label: tr('hyperDatabase.none') }, ...props.colorFields.map(field => ({ value: field.id, label: field.name }))]}
        >
          <SelectTrigger id={`${id}-color`} size="sm" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={floatingSurfaceClass}>
            <SelectItem value="">{tr('hyperDatabase.none')}</SelectItem>
            {props.colorFields.map(field => (
              <SelectItem key={field.id} value={field.id}>
                {field.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field orientation="horizontal">
        <FieldLabel htmlFor={`${id}-weekends`}>{tr('hyperDatabase.showWeekends')}</FieldLabel>
        <Switch
          id={`${id}-weekends`}
          checked={props.showWeekends}
          disabled={busy}
          onCheckedChange={checked => void write({ showWeekends: checked })}
        />
      </Field>
      <Field>
        <FieldLabel id={`${id}-week-start`}>{tr('hyperDatabase.weekStartsOn')}</FieldLabel>
        <ToggleGroup
          aria-labelledby={`${id}-week-start`}
          value={[String(props.firstDayOfWeek)]}
          onValueChange={value => {
            if (value[0]) void write({ firstDayOfWeek: Number(value[0]) });
          }}
          variant="outline"
          size="sm"
          disabled={busy}
        >
          <ToggleGroupItem value="0">{tr('hyperDatabase.sundayShort')}</ToggleGroupItem>
          <ToggleGroupItem value="1">{tr('hyperDatabase.mondayShort')}</ToggleGroupItem>
        </ToggleGroup>
      </Field>
    </HyperExpandablePopover>
  );
}

export interface HyperCalendarOutlookControlProps {
  status: HyperOutlookStatus | null;
  error: string | null;
  refreshing: boolean;
  shown: boolean;
  lastSyncedAt: Date | null;
  onToggle: (value: boolean) => void;
  onRefresh: () => void;
}

/** Compact icon-only Outlook trigger that expands to "Outlook" and opens visibility/refresh/connection controls. */
export function HyperCalendarOutlookControl({
  status,
  error: rawError,
  refreshing,
  shown,
  lastSyncedAt,
  onToggle,
  onRefresh,
}: HyperCalendarOutlookControlProps) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const [open, setOpen] = useState(false);
  // Outlook state keeps stable English reasons; show them in the current language.
  const error = rawError && hyperOutlookReasonText(rawError, tr);
  const loading = shown && refreshing && !lastSyncedAt && !error;
  const accountLabel = loading
    ? tr('hyperDatabase.outlookLoading')
    : status?.available
      ? status.userName || status.email || tr('hyperDatabase.outlookConnected')
      : status
        ? (status.reason && hyperOutlookReasonText(status.reason, tr)) || tr('hyperDatabase.outlookUnavailable')
        : tr('hyperDatabase.outlookConnecting');
  const tooltip = error || (shown ? `Outlook · ${accountLabel}` : tr('hyperDatabase.outlookHidden'));

  return (
    <HyperExpandablePopover
      icon={<Mail className="size-4" />}
      label="Outlook"
      ariaLabel={tr('hyperDatabase.outlookCalendar')}
      tooltip={tooltip}
      active={shown || Boolean(error)}
      open={open}
      onOpenChange={setOpen}
      contentClassName={`${floatingSurfaceClass} w-72 gap-3 p-3`}
    >
      <div className="space-y-0.5">
        <PopoverTitle>{tr('hyperDatabase.outlookCalendar')}</PopoverTitle>
        <p className="truncate text-xs text-muted-foreground">{accountLabel}</p>
      </div>
      {error ? <p className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">{error}</p> : null}
      <label className="flex items-center justify-between gap-3 text-sm">
        <span>{tr('hyperDatabase.showOutlookEvents')}</span>
        <Switch size="sm" checked={shown} onCheckedChange={onToggle} />
      </label>
      <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
        <Button variant="outline" size="sm" disabled={refreshing} onClick={onRefresh}>
          <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
          {tr('hyperDatabase.refresh')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setOpen(false);
            openSettings.emit('connections/outlook');
          }}
        >
          {tr('hyperDatabase.manage')}
        </Button>
      </div>
      {lastSyncedAt ? (
        <p className="text-2xs text-muted-foreground tabular-nums">
          {tr('hyperDatabase.lastSynced')} {lastSyncedAt.toLocaleTimeString(locale)}
        </p>
      ) : null}
    </HyperExpandablePopover>
  );
}
