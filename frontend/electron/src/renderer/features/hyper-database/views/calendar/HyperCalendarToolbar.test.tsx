import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
vi.mock('@/ui', () => ({ showToast: vi.fn() }));
import { EventCalendar } from '@/components/reui/event-calendar/event-calendar';
import { hyperCalendarEventMatchesQuery } from '../HyperCalendarView';
import { HyperCalendarToolbar } from './HyperCalendarToolbar';
import { HyperCalendarNoDatePopover } from './HyperCalendarNoDatePopover';
import { HyperCalendarOutlookControl } from './HyperCalendarToolbarControls';

function renderToolbar(ui: React.ReactNode) {
  return renderToStaticMarkup(
    <EventCalendar views={['month', 'week', 'day', 'agenda']} defaultView="month" events={[]}>
      {ui}
    </EventCalendar>,
  );
}

describe('HyperCalendarToolbar', () => {
  it('renders embedded Hyper-Calendar title with hover glow, Open calendar context, and compact single-row controls', () => {
    const html = renderToolbar(
      <HyperCalendarToolbar
        embeddedHeader={{
          title: 'Hyper-Calendar',
          icon: <span data-calendar-icon="true" />,
          openLabel: 'Open calendar',
          onOpen: vi.fn(),
        }}
        search=""
        onSearch={vi.fn()}
        outlook={
          <HyperCalendarOutlookControl
            status={{ available: true, email: 'user@example.com', userName: 'User', reason: '' }}
            error={null}
            refreshing={false}
            shown
            lastSyncedAt={null}
            onToggle={vi.fn()}
            onRefresh={vi.fn()}
          />
        }
        noDate={
          <HyperCalendarNoDatePopover
            rows={[{ rowId: 'r1', title: 'Backlog item' }, { rowId: 'r2', title: 'Follow up' }]}
            onSchedule={vi.fn()}
          />
        }
        settings={<button type="button" aria-label="Calendar settings" data-hyper-expandable="true" data-expanded="false" />}
        onCreate={vi.fn()}
        disabled={false}
      />,
    );

    expect(html).toContain('flex-nowrap');
    expect(html).toContain('data-hyper-embedded-title="true"');
    expect(html).toContain('data-hyper-open-label="Open calendar"');
    expect(html).toContain('aria-label="Hyper-Calendar — Open calendar"');
    expect(html).toContain('Hyper-Calendar');
    // Navigation stays visible in the same row.
    expect(html).toContain('data-slot="event-calendar-nav-today"');
    expect(html).toContain('data-slot="event-calendar-nav-prev"');
    expect(html).toContain('data-slot="event-calendar-nav-next"');
    expect(html).toContain('data-slot="event-calendar-title"');
    // Right-side controls start compact/collapsed, including adapted No date badge & Outlook active dot.
    expect(html).toContain('aria-label="Search events"');
    expect(html).toContain('aria-label="Outlook calendar"');
    expect(html).toContain('aria-label="Rows without a date (2)"');
    expect(html).toContain('data-hyper-collapsed-badge="true"');
    expect(html).toContain('data-hyper-active-dot="true"');
  });

  it('renders standalone calendar toolbar cleanly without embedded title', () => {
    const html = renderToolbar(
      <HyperCalendarToolbar
        search="planning"
        onSearch={vi.fn()}
        noDate={<HyperCalendarNoDatePopover rows={[]} onSchedule={vi.fn()} />}
        settings={null}
        onCreate={vi.fn()}
        disabled={false}
      />,
    );

    expect(html).not.toContain('data-hyper-embedded-title="true"');
    expect(html).toContain('data-hyper-expandable-search="true" data-expanded="true"');
    expect(html).toContain('value="planning"');
    expect(html).not.toContain('Rows without a date');
  });
});

describe('hyperCalendarEventMatchesQuery', () => {
  it('matches event title, mentions, and Outlook location/organizer case-insensitively', () => {
    const local = { title: 'Review @[Alice](mailto:alice@example.com) roadmap' };
    const outlook = {
      title: 'Design sync',
      data: {
        source: 'outlook' as const,
        item: {
          id: 'o1',
          subject: 'Design sync',
          start: '2026-12-01T10:00:00Z',
          end: '2026-12-01T11:00:00Z',
          allDay: false,
          location: 'Room Atlas',
          body: '',
          organizer: 'Dana',
          isOrganizer: false,
          responseStatus: 0,
          attendees: [],
          attendeeCount: 0,
          busyStatus: 0,
          isRecurring: false,
          recurrenceState: 0,
          isCancelled: false,
          isPrivate: false,
          joinUrl: null,
          lastModified: '',
          categories: [],
        },
      },
    };

    expect(hyperCalendarEventMatchesQuery(local, '')).toBe(true);
    expect(hyperCalendarEventMatchesQuery(local, 'alice')).toBe(true);
    expect(hyperCalendarEventMatchesQuery(local, 'unknown')).toBe(false);
    expect(hyperCalendarEventMatchesQuery(outlook, 'atlas')).toBe(true);
    expect(hyperCalendarEventMatchesQuery(outlook, 'dana')).toBe(true);
    expect(hyperCalendarEventMatchesQuery(outlook, 'other')).toBe(false);
  });
});
