import { useTr } from '@/i18n';
import { isValidElement, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import {
  EventCalendarNavNext,
  EventCalendarNavPrev,
  EventCalendarNavToday,
  EventCalendarTitle,
  EventCalendarToolbar,
} from '@/components/reui/event-calendar/event-calendar-nav';
import {
  HyperEmbeddedTitleButton,
  HyperExpandableSearch,
  type HyperEmbeddedHeader,
} from '../board/HyperToolbarControls';
import { HyperCalendarNoDatePopover } from './HyperCalendarNoDatePopover';
import { HyperCalendarShortcuts } from './HyperCalendarShortcuts';
import { HyperCalendarNoDateControl, HyperCalendarViewControl } from './HyperCalendarToolbarControls';

export interface HyperCalendarToolbarProps {
  noDate: ReactNode;
  settings: ReactNode;
  outlook?: ReactNode;
  projects?: ReactNode;
  onCreate: () => void;
  disabled: boolean;
  embeddedHeader?: HyperEmbeddedHeader;
  search?: string;
  onSearch?: (value: string) => void;
}

export function HyperCalendarToolbar({
  noDate,
  settings,
  outlook,
  projects,
  onCreate,
  disabled,
  embeddedHeader,
  search,
  onSearch,
}: HyperCalendarToolbarProps) {
  const { tr } = useTr();
  // Keep HyperCalendarView passing HyperCalendarNoDatePopover directly for test compatibility while rendering the compact expandable trigger.
  const renderedNoDate =
    isValidElement<{ rows: Array<{ rowId: string; title: string }>; onSchedule: (rowId: string) => void }>(noDate) &&
    noDate.type === HyperCalendarNoDatePopover ? (
      <HyperCalendarNoDateControl rows={noDate.props.rows} onSchedule={noDate.props.onSchedule} />
    ) : (
      noDate
    );

  return (
    <TooltipProvider delay={100}>
      <HyperCalendarShortcuts />
      <EventCalendarToolbar className="h-11 shrink-0 flex-nowrap items-center gap-1.5 border-b border-border px-4">
        {embeddedHeader ? (
          <>
            <HyperEmbeddedTitleButton header={embeddedHeader} />
            <div aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border" />
          </>
        ) : null}
        <div className="flex min-w-0 items-center gap-1">
          <EventCalendarNavToday className="h-7 shrink-0 px-2 text-xs" />
          <div className="flex shrink-0 items-center">
            <EventCalendarNavPrev tooltip={tr('hyperDatabase.previous')} className="size-7" />
            <EventCalendarNavNext tooltip={tr('hyperDatabase.next')} className="size-7" />
          </div>
          <EventCalendarTitle className="ms-1 min-w-0 truncate text-sm font-semibold" />
        </div>
        <div className="ms-auto flex shrink-0 items-center gap-1">
          {onSearch ? (
            <HyperExpandableSearch
              value={search ?? ''}
              onChange={onSearch}
              placeholder={tr('hyperDatabase.searchEvents')}
              ariaLabel={tr('hyperDatabase.searchEvents')}
              tooltip={tr('hyperDatabase.searchEvents')}
            />
          ) : null}
          {projects}
          {outlook}
          <HyperCalendarViewControl />
          {renderedNoDate}
          {settings}
          <Button size="sm" aria-label={tr('hyperDatabase.newEvent')} onClick={onCreate} disabled={disabled} className="ms-1">
            <Plus className="size-4" />
            {tr('hyperDatabase.new')}
          </Button>
        </div>
      </EventCalendarToolbar>
    </TooltipProvider>
  );
}
