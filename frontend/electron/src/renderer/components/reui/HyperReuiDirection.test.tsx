// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { horizontalListSortingStrategy } from '@dnd-kit/sortable';
import { expect, it, vi } from 'vitest';
import { missingHyperTranslationKeys, withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HyperRendererDirectionProvider } from '@/i18n/HyperRendererLocale';
import { EventCalendar, useEventCalendarNavigation } from './event-calendar/event-calendar';
import { EventCalendarNav, EventCalendarNavNext, EventCalendarNavPrev } from './event-calendar/event-calendar-nav';
import { Gantt, useGanttSettings } from './gantt/gantt';
import { useHyperDataGridI18n } from './data-grid/data-grid-i18n';
import { hyperRtlHorizontalSortingStrategy } from './HyperReuiDragDirection';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

function CalendarDate() {
  const { date } = useEventCalendarNavigation();
  return <time dateTime={date.toISOString()} />;
}

function LocalizedLabels() {
  const { i18n, locale } = useGanttSettings();
  const { labels } = useHyperDataGridI18n();
  return <output lang={locale?.code}>{i18n.labels.scales.quarter} · {labels.pinColumnStart}</output>;
}

it('keeps previous and next tied to chronological navigation in Hebrew', async () => {
  await withHyperTestLocale('he', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      await act(async () => root.render(
        <HyperRendererDirectionProvider>
          <EventCalendar defaultDate={new Date('2026-06-16T12:00:00Z')} defaultView="month" timeZone="UTC">
            <EventCalendarNav><EventCalendarNavPrev /><EventCalendarNavNext /></EventCalendarNav>
            <CalendarDate />
          </EventCalendar>
        </HyperRendererDirectionProvider>,
      ));
      expect(document.documentElement.dir).toBe('rtl');
      const previous = host.querySelector<HTMLButtonElement>('button[aria-label="הקודם"]')!;
      const next = host.querySelector<HTMLButtonElement>('button[aria-label="הבא"]')!;
      expect(previous.querySelector('svg')?.classList.contains('hyper-mirror-icon')).toBe(true);
      expect(next.querySelector('svg')?.classList.contains('hyper-mirror-icon')).toBe(true);
      const month = () => host.querySelector('time')?.getAttribute('datetime')?.slice(0, 7);
      await act(async () => previous.click());
      expect(month()).toBe('2026-05');
      await act(async () => next.click());
      expect(month()).toBe('2026-06');
    } finally {
      await act(async () => root.unmount());
    }
  });
});

it('uses Hebrew Gantt labels and pins the grid start to the right', async () => {
  await withHyperTestLocale('he', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      expect(missingHyperTranslationKeys(['hyperReui.calendar.previous', 'hyperReui.gantt.quarter', 'hyperReui.grid.pinColumnStart'])).toEqual([]);
      await act(async () => root.render(<Gantt><LocalizedLabels /></Gantt>));
      expect(host.querySelector('output')?.lang).toBe('he');
      expect(host.textContent).toBe('רבעון · הצמדה לימין');
    } finally {
      await act(async () => root.unmount());
    }
  });
});

it('moves columns by their measured widths and gap when an RTL grid reorders them', () => {
  const rect = (left: number, width: number) => ({ left, right: left + width, width, height: 30, top: 0, bottom: 30 });
  const ltr = [rect(0, 90), rect(100, 120)];
  const rtl = [rect(130, 90), rect(0, 120)];
  const base = { activeIndex: 0, overIndex: 1, activeNodeRect: null };
  for (const index of [0, 1]) {
    const leftToRight = horizontalListSortingStrategy({ ...base, rects: ltr, index });
    const rightToLeft = hyperRtlHorizontalSortingStrategy({ ...base, rects: rtl, index });
    expect(rightToLeft?.x).toBe(-leftToRight!.x);
  }
});
