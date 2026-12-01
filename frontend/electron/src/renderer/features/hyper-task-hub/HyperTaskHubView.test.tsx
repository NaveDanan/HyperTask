import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HyperHubSnapshot } from '@shared/HyperTaskHub';
import { HyperHubEmptyFixture, HyperHubM1Fixture, HyperHubNothingConnectedFixture } from '@shared/HyperTaskHub.fixtures';
import { HyperSourceStatusBar } from './HyperSourceStatusBar';
import { hyperHubInDays, hyperHubNextWorkdayMorning } from './HyperTaskHubFormat';
import { hyperHubBoardColumns, HyperTaskHubFiltersBar, HyperTaskHubView, type HyperTaskHubViewProps } from './HyperTaskHubView';

const noop = () => {};

it('snoozes to 09:00 on the local workday across a time zone and daylight saving boundary', () => {
  const now = Date.parse('2026-03-27T00:30:00Z');
  expect(hyperHubNextWorkdayMorning(now, [1, 2, 3, 4, 5], 'America/New_York')).toBe('2026-03-27T13:00:00.000Z');
  expect(hyperHubInDays(Date.parse('2026-03-06T23:30:00Z'), 7, 'America/New_York')).toBe('2026-03-13T13:00:00.000Z');
});
function render(snapshot: HyperHubSnapshot | null, props: Partial<HyperTaskHubViewProps> = {}) {
  return renderToStaticMarkup(<HyperTaskHubView snapshot={snapshot} loading={false} error={null} refreshing={false}
    nowMs={Date.parse(HyperHubM1Fixture.asOf.iso)} view="board" onViewChange={noop}
    onRefresh={noop} onRetry={noop} onFeedback={noop} onOpenSource={noop} onSetup={noop} {...props} />);
}

describe('hyperHubBoardColumns', () => {
  it('orders Next by the ranked Focus order, pinned first, and keeps ranks under a text search', () => {
    const { columns, ranks } = hyperHubBoardColumns(HyperHubM1Fixture, undefined, '');
    const next = columns.find(column => column.id === 'ready')!;
    expect(next.taskIds[0]).toBe(HyperHubM1Fixture.tasks.find(task => task.pinned)!.id);
    expect(next.taskIds.map(id => ranks.get(id))).toEqual(next.taskIds.map((_, index) => index + 1));
    const searched = hyperHubBoardColumns(HyperHubM1Fixture, undefined, 'staging');
    const only = searched.columns.find(column => column.id === 'ready')!.taskIds;
    expect(only).toHaveLength(1);
    expect(searched.ranks.get(only[0])).toBe(ranks.get(only[0]));
  });
});

describe('HyperTaskHubView', () => {
  it('renders the five Board columns with every non-dismissed fixture task', () => {
    const html = render(HyperHubM1Fixture);
    for (const id of ['review', 'ready', 'doing', 'waiting', 'done']) expect(html).toContain(`data-hyper-hub-column="${id}"`);
    for (const task of HyperHubM1Fixture.tasks.filter(task => task.state !== 'dismissed')) expect(html).toContain(task.title);
    expect(html).not.toContain('Retire the old screenshot checklist');
  });

  it('shows a merged Jira issue and its mirror as one card with both sources', () => {
    const html = render(HyperHubM1Fixture);
    expect(html.match(/>אישור migration של טבלת הלקוחות<\/p>/g)).toHaveLength(1);
    expect(html).toContain('ENG-317');
    expect(html).toContain('+1');
    expect(html).toContain('Jira: <bdi>In Progress</bdi>');
  });

  it('marks user content for bidirectional text and labels estimates and overdue dates', () => {
    const html = render(HyperHubM1Fixture);
    expect(html).toContain('dir="auto"');
    expect(html).toContain('~45 min');
    expect(html).toContain('Overdue');
  });

  it('offers a "Why?" score on ranked cards outside Triage', () => {
    const html = render(HyperHubM1Fixture);
    const migration = HyperHubM1Fixture.ranking.find(ranked => ranked.taskId === HyperHubM1Fixture.tasks[0].id)!;
    expect(html).toContain(`Score ${(migration.scoreCents / 100).toFixed(2)}`);
    expect(html).not.toContain('Why is Confirm RTL examples with Design ranked here');
  });

  it('shows each source status chip, including partial, stale and failed sources', () => {
    const html = render(HyperHubM1Fixture);
    expect(html).toContain('Jira · Engineering');
    expect(html).toContain('partial');
    expect(html).toContain('stale');
    expect(html).toContain('failed');
  });

  it('merges source chips, expandable search, source filter, view tabs and actions into one header row', () => {
    const html = render(HyperHubM1Fixture);
    const headerMatch = html.match(/<header[^>]*data-hyper-task-hub-header[^>]*>[\s\S]*?<\/header>/);
    expect(headerMatch).not.toBeNull();
    const header = headerMatch![0];
    expect(header).toContain('Task Hub');
    expect(header).toContain('aria-label="Sources"');
    expect(header).toContain('data-hyper-task-hub-filters');
    expect(header).toContain('aria-label="Search tasks"');
    expect(header).toContain('aria-expanded="false"');
    expect(header).toContain('All sources');
    expect(header).toContain('aria-label="Task Hub view"');
    for (const label of ['Focus', 'Board', 'Meetings', 'Matrix', 'Timeline']) expect(header).toContain(label);
    expect(header).toContain('Refresh');
    expect(header).toContain('Task Hub settings');
  });

  it('keeps search expanded with dir="auto" and a clear button when a query is active, and reflects selected source filter', () => {
    const html = renderToStaticMarkup(
      <HyperTaskHubFiltersBar
        snapshot={HyperHubM1Fixture}
        filters={{ query: 'staging', connectionId: HyperHubM1Fixture.sources[0].connectionId }}
        onFilters={noop}
      />,
    );
    expect(html).toContain('placeholder="Search tasks"');
    expect(html).toContain('dir="auto"');
    expect(html).toContain('value="staging"');
    expect(html).toContain('aria-label="Clear search"');
    expect(html).toContain(HyperHubM1Fixture.sources[0].label);
    expect(html).not.toContain('All sources');
  });

  it('omits the source filter dropdown when only one configured source exists', () => {
    const singleSourceSnapshot: HyperHubSnapshot = {
      ...HyperHubM1Fixture,
      sources: [HyperHubM1Fixture.sources[0]],
    };
    const html = renderToStaticMarkup(
      <HyperTaskHubFiltersBar snapshot={singleSourceSnapshot} filters={{ query: '', connectionId: null }} onFilters={noop} />,
    );
    expect(html).toContain('aria-label="Search tasks"');
    expect(html).not.toContain('All sources');
  });

  it('renders compact source status chips with full accessible labels and responsive classes', () => {
    const nowMs = Date.parse(HyperHubM1Fixture.asOf.iso);
    const html = renderToStaticMarkup(<HyperSourceStatusBar sources={HyperHubM1Fixture.sources} nowMs={nowMs} compact />);
    expect(html).toContain('aria-label="Sources"');
    expect(html).toContain('Jira · Engineering: just now');
    expect(html).toContain('@max-7xl:sr-only');
    expect(html).toContain('@max-5xl:sr-only');
  });

  it('asks for setup when nothing is connected', () => {
    const html = render(HyperHubNothingConnectedFixture);
    expect(html).toContain('Set up Task Hub');
    expect(html).not.toContain('data-hyper-hub-board');
  });

  it('keeps empty columns when a connected source has no tasks', () => {
    const html = render(HyperHubEmptyFixture);
    expect(html).toContain('data-hyper-hub-board');
    expect(html).toContain('Nothing to triage');
  });

  it('shows loading and load errors before the first snapshot', () => {
    expect(render(null, { loading: true })).toContain('aria-busy="true"');
    const failed = render(null, { error: 'Main process unavailable' });
    expect(failed).toContain('Task Hub could not be loaded');
    expect(failed).toContain('Main process unavailable');
  });
});
