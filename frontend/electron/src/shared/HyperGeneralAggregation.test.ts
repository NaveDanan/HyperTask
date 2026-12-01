import { create } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import { ViewLayoutPB, ViewPBSchema } from './protobuf/hyper-folder/view_pb';
import { hyperAccessibleProjectViews, hyperAggregateProjects, hyperAggregateSources, hyperMapProjects } from './HyperGeneralAggregation';

const view = (id: string, parentViewId: string, layout = ViewLayoutPB.Document, extra?: string) => create(ViewPBSchema, { id, parentViewId, name: id, layout, ...(extra ? { oneOfExtra: { case: 'extra', value: extra } } : {}) });
const space = view('space', 'workspace', ViewLayoutPB.Document, '{"is_space":true}');
const general = view('general', space.id, ViewLayoutPB.Document, '{"hyper_general_project":true}');
const project = view('Release', space.id);
const calendar = view('calendar', project.id, ViewLayoutPB.Calendar);
const board = view('board', project.id, ViewLayoutPB.Board);
const gantt = view('gantt', project.id, ViewLayoutPB.Grid, '{"hyper_layout":"gantt"}');
const all = [space, general, project, calendar, board, gantt, view('general-calendar', general.id, ViewLayoutPB.Calendar, '{"hyper_general_calendar":true}'), view('general-board', general.id, ViewLayoutPB.Board, '{"hyper_general_kanban":true}')];

describe('General project sources', () => {
  it('collects every calendar and Kanban/Gantt under a project while excluding renamed General and descendants', () => {
    expect(hyperAggregateSources(all, 'calendar').map(source => source.view.id)).toEqual([calendar.id]);
    expect(hyperAggregateSources(all, 'tasks').map(source => source.view.id)).toEqual([board.id, gantt.id]);
    expect(hyperAggregateSources(all, 'calendar')[0]?.project.name).toBe('Release');
    expect(hyperAggregateProjects(all).map(view => view.id)).toEqual(['Release']);
  });
  it('excludes locked projects and inaccessible ancestors, and accepts only views present in the filtered live folder index', async () => {
    const locked = create(ViewPBSchema, { ...project, oneOfIsLocked: { case: 'isLocked', value: true } });
    expect(hyperAggregateSources(all.map(view => view.id === project.id ? locked : view), 'calendar')).toEqual([]);
    const accessible = await hyperAccessibleProjectViews(all, async id => id === project.id ? undefined : all.find(view => view.id === id));
    expect(hyperAggregateSources(accessible, 'calendar')).toEqual([]);
    // GetAllViews removes trash; it must never be recovered by traversing stale childViews.
    const noCalendar = all.filter(view => view.id !== calendar.id);
    expect(hyperAggregateSources(noCalendar, 'calendar')).toEqual([]);
  });
  it('bounds concurrent project reads and preserves result order', async () => {
    let active = 0, maximum = 0;
    const result = await hyperMapProjects(Array.from({ length: 30 }, (_, i) => i), async i => { maximum = Math.max(maximum, ++active); await Promise.resolve(); active--; return i; });
    expect(maximum).toBeLessThanOrEqual(4); expect(result).toEqual(Array.from({ length: 30 }, (_, i) => i));
  });
});
