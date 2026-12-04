import { create } from '@bufbuild/protobuf';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CellPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { CalendarEventPBSchema, RepeatedCalendarEventPBSchema } from '@shared/protobuf/hyper-database2/calendar_entities_pb';
import { DatabasePBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { FieldPBSchema, FieldType, RepeatedFieldPBSchema } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { RowMetaPBSchema } from '@shared/protobuf/hyper-database2/row_entities_pb';
import { RepeatedViewPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { hyperOpenUiValidate } from '@shared/HyperOpenUiSpec';
import {
  HYPER_DOCUMENT_INTERACTIVE_STARTERS,
  hyperDocumentStarterLinks,
  HyperDocumentInteractiveEditor,
} from './HyperDocumentInteractiveEditor';
import { createHyperDocumentProjectToolProvider } from './HyperDocumentProjectTools';

const utf8 = (text: string) => new TextEncoder().encode(text);

describe('HyperDocumentInteractiveEditor & Project Tools', () => {
  it.each(HYPER_DOCUMENT_INTERACTIVE_STARTERS)(
    'starter template "$title" passes OpenUI document validation and renders cleanly',
    starter => {
      const code = starter.buildCode('Website Redesign');
      const validation = hyperOpenUiValidate(code, 'document');
      expect(validation).toEqual({ valid: true, errors: [], incomplete: false });

      const html = renderToStaticMarkup(
        <HyperDocumentInteractiveEditor
          value={code}
          onChange={vi.fn()}
          projectId="proj-1"
          projectName="Website Redesign"
          onNavigateView={vi.fn()}
          onAskBot={vi.fn()}
        />,
      );
      expect(html).toContain('data-hyper-document-interactive');
      expect(html).toContain('Valid OpenUI');
      expect(html).toContain('data-hyper-openui="document"');
      expect(html).toContain('Generate / Edit with Hyper-Bot');
      expect(html).toContain('Website Redesign');
    },
  );

  it('renders starter chooser cards when empty and validation alert when source is invalid', () => {
    const emptyHtml = renderToStaticMarkup(
      <HyperDocumentInteractiveEditor value="" onChange={vi.fn()} onAskBot={vi.fn()} />,
    );
    expect(emptyHtml).toContain('Build an interactive OpenUI page');
    expect(emptyHtml).toContain('Project Dashboard');
    expect(emptyHtml).toContain('Project Homepage');
    expect(emptyHtml).toContain('Status &amp; Metrics');
    expect(emptyHtml).toContain('Interactive Form / Intake');

    const invalidHtml = renderToStaticMarkup(
      <HyperDocumentInteractiveEditor value='root = MissingComp("bad")' onChange={vi.fn()} />,
    );
    expect(invalidHtml).toContain('Cannot render interactive page');
    expect(invalidHtml).toContain('MissingComp');
  });

  it('counts every task in the totals and honors a requested limit above 100', async () => {
    const project = create(ViewPBSchema, { id: 'proj-1', parentViewId: 'space-1', name: 'Apollo', layout: ViewLayoutPB.Document });
    const board = create(ViewPBSchema, { id: 'board-1', parentViewId: 'proj-1', name: 'Board', layout: ViewLayoutPB.Board });
    const rows = Array.from({ length: 101 }, (_, i) => create(RowMetaPBSchema, { id: `r-${i}` }));
    const title = create(FieldPBSchema, { id: 'f-title', name: 'Task', fieldType: FieldType.RichText, isPrimary: true });
    const provider = createHyperDocumentProjectToolProvider('proj-1', {
      getAllViews: async () => ({ ok: true, value: create(RepeatedViewPBSchema, { items: [project, board] }) }),
      getDatabase: async () => ({ ok: true, value: create(DatabasePBSchema, { id: 'db-1', rows }) }),
      getFields: async () => ({ ok: true, value: create(RepeatedFieldPBSchema, { items: [title] }) }),
      getCell: async ({ rowId, fieldId }) => ({ ok: true, value: create(CellPBSchema, { rowId, fieldId, data: utf8(`Task ${rowId}`) }) }),
      getAllCalendarEvents: async () => ({ ok: true, value: create(RepeatedCalendarEventPBSchema, { items: [] }) }),
    });
    const all = await provider.project_tasks!({ limit: 200 }) as { tasks: unknown[]; total: number; open: number; truncated?: boolean };
    expect(all.total).toBe(101);
    expect(all.open).toBe(101);
    expect(all.tasks).toHaveLength(101);
    expect(all.truncated).toBeUndefined();
    const few = await provider.project_tasks!({ limit: 10 }) as { tasks: unknown[]; total: number };
    expect(few.tasks).toHaveLength(10);
    expect(few.total).toBe(101);
    const summary = await provider.project_summary!({}) as { tasks: { total: number } };
    expect(summary.tasks.total).toBe(101);
  });

  it('returns project views, tasks, events, and summary from read-only toolProvider and degrades safely when empty', async () => {
    const emptyProvider = createHyperDocumentProjectToolProvider(undefined);
    expect(await emptyProvider.project_views!({})).toEqual({ views: [] });
    expect(await emptyProvider.project_tasks!({})).toEqual({ tasks: [], total: 0, open: 0, completed: 0, overdue: 0 });
    expect(await emptyProvider.project_events!({})).toEqual({ events: [], total: 0 });
    expect(await emptyProvider.project_summary!({})).toMatchObject({ projectId: null, childViewsCount: 0 });

    const now = new Date('2026-12-04T10:00:00.000Z');
    const futureTs = BigInt(Math.floor(new Date('2026-12-10T14:00:00.000Z').getTime() / 1000));
    const pastTs = BigInt(Math.floor(new Date('2026-11-01T14:00:00.000Z').getTime() / 1000));

    const projectView = create(ViewPBSchema, { id: 'proj-1', parentViewId: 'space-1', name: 'Apollo', layout: ViewLayoutPB.Document });
    const boardView = create(ViewPBSchema, { id: 'board-1', parentViewId: 'proj-1', name: 'Sprint Board', layout: ViewLayoutPB.Board });
    const calView = create(ViewPBSchema, { id: 'cal-1', parentViewId: 'proj-1', name: 'Milestones', layout: ViewLayoutPB.Calendar });
    const docView = create(ViewPBSchema, { id: 'doc-1', parentViewId: 'proj-1', name: 'Spec', layout: ViewLayoutPB.Document });

    const titleField = create(FieldPBSchema, { id: 'f-title', name: 'Task', fieldType: FieldType.RichText, isPrimary: true });
    const row1 = create(RowMetaPBSchema, { id: 'r-1' });
    const row2 = create(RowMetaPBSchema, { id: 'r-2' });

    const provider = createHyperDocumentProjectToolProvider('proj-1', {
      now: () => now,
      getAllViews: async () => ({
        ok: true,
        value: create(RepeatedViewPBSchema, { items: [projectView, boardView, calView, docView] }),
      }),
      getDatabase: async () => ({
        ok: true,
        value: create(DatabasePBSchema, { id: 'db-1', rows: [row1, row2] }),
      }),
      getFields: async () => ({
        ok: true,
        value: create(RepeatedFieldPBSchema, { items: [titleField] }),
      }),
      getCell: async ({ rowId, fieldId }) => ({
        ok: true,
        value: create(CellPBSchema, {
          rowId,
          fieldId,
          data: utf8(rowId === 'r-1' ? 'Build dashboard' : 'Ship release'),
        }),
      }),
      getAllCalendarEvents: async () => ({
        ok: true,
        value: create(RepeatedCalendarEventPBSchema, {
          items: [
            create(CalendarEventPBSchema, {
              rowMeta: create(RowMetaPBSchema, { id: 'ev-1' }),
              title: 'Launch Review',
              dateFieldId: 'f-date',
              oneOfTimestamp: { case: 'timestamp', value: futureTs },
            }),
            create(CalendarEventPBSchema, {
              rowMeta: create(RowMetaPBSchema, { id: 'ev-past' }),
              title: 'Kickoff',
              dateFieldId: 'f-date',
              oneOfTimestamp: { case: 'timestamp', value: pastTs },
            }),
          ],
        }),
      }),
    });

    const viewsResult = await provider.project_views!({}) as { views: Array<{ id: string; layout: string }> };
    expect(viewsResult.views.map(v => `${v.id}:${v.layout}`)).toEqual(['board-1:board', 'cal-1:calendar', 'doc-1:document']);

    const tasksResult = await provider.project_tasks!({}) as { tasks: Array<{ title: string }>; total: number; open: number };
    expect(tasksResult.total).toBe(2);
    expect(tasksResult.open).toBe(2);
    expect(tasksResult.tasks.map(t => t.title)).toEqual(['Build dashboard', 'Ship release']);

    const upcoming = await provider.project_events!({}) as { events: Array<{ title: string }>; total: number };
    expect(upcoming.total).toBe(1);
    expect(upcoming.events[0]?.title).toBe('Launch Review');

    const summary = await provider.project_summary!({}) as { title: string; childViewsCount: number; upcomingEventsCount: number; tasks: { total: number } };
    expect(summary).toMatchObject({
      title: 'Apollo',
      childViewsCount: 3,
      upcomingEventsCount: 1,
      tasks: { total: 2 },
    });
  });
});

describe('Interactive page starters link real project views', () => {
  const extra = (value: Record<string, unknown>) => ({ case: 'extra' as const, value: JSON.stringify(value) });
  const views = [
    create(ViewPBSchema, { id: 'proj-1', parentViewId: 'space-1', name: 'Apollo', layout: ViewLayoutPB.Document }),
    create(ViewPBSchema, { id: 'home-doc', parentViewId: 'proj-1', name: 'Homepage', layout: ViewLayoutPB.Document }),
    create(ViewPBSchema, { id: 'spec-doc', parentViewId: 'proj-1', name: 'Spec "v2"', layout: ViewLayoutPB.Document }),
    create(ViewPBSchema, { id: 'board-7', parentViewId: 'proj-1', name: 'Sprint Board', layout: ViewLayoutPB.Board }),
    create(ViewPBSchema, { id: 'gantt-3', parentViewId: 'proj-1', name: 'Roadmap', layout: ViewLayoutPB.Grid, oneOfExtra: extra({ hyper_layout: 'gantt' }) }),
    create(ViewPBSchema, { id: 'cal-2', parentViewId: 'proj-1', name: 'Meetings', layout: ViewLayoutPB.Calendar }),
    create(ViewPBSchema, { id: 'other-board', parentViewId: 'proj-9', name: 'Elsewhere', layout: ViewLayoutPB.Board }),
    create(ViewPBSchema, { id: 'proj-9', parentViewId: 'space-1', name: 'Other', layout: ViewLayoutPB.Document }),
  ];

  it('finds the board, timeline, calendar and another page of the current project only', () => {
    expect(hyperDocumentStarterLinks(views, 'proj-1', 'home-doc')).toEqual({
      board: { id: 'board-7', name: 'Sprint Board' },
      timeline: { id: 'gantt-3', name: 'Roadmap' },
      calendar: { id: 'cal-2', name: 'Meetings' },
      page: { id: 'spec-doc', name: 'Spec "v2"' },
    });
    expect(hyperDocumentStarterLinks(views, 'proj-9', 'proj-9')).toEqual({ board: { id: 'other-board', name: 'Elsewhere' } });
    expect(hyperDocumentStarterLinks(views, undefined, 'home-doc')).toEqual({});
  });

  it.each(HYPER_DOCUMENT_INTERACTIVE_STARTERS)('"$title" uses only real view ids, and still validates with or without them', starter => {
    const linked = starter.buildCode('Apollo', hyperDocumentStarterLinks(views, 'proj-1', 'home-doc'));
    const unlinked = starter.buildCode('Apollo', {});
    for (const code of [linked, unlinked, starter.buildCode()]) {
      expect(code).not.toMatch(/-view-id/);
      expect(hyperOpenUiValidate(code, 'document')).toEqual({ valid: true, errors: [], incomplete: false });
    }
    const targets = [...linked.matchAll(/@NavigateView\("([^"]+)"/g)].map(match => match[1]);
    for (const id of targets) expect(['board-7', 'gantt-3', 'cal-2', 'spec-doc']).toContain(id);
    expect(unlinked).not.toContain('@NavigateView');
    if (starter.id === 'dashboard') expect(targets).toEqual(['board-7', 'gantt-3']);
    if (starter.id === 'homepage') {
      expect(targets.sort()).toEqual(['board-7', 'cal-2', 'gantt-3', 'spec-doc']);
      expect(linked).toContain('Spec \\"v2\\"');
    }
  });
});
