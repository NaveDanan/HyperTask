import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import { hyperGeneralInitialData, hyperProjectForView, hyperProjectViews } from './HyperGeneralProject';
import { hyperIsGeneralProject } from './HyperTaskView';
import { DocumentDataPBSchema } from './protobuf/hyper-document/entities_pb';
import { ViewLayoutPB, ViewPBSchema } from './protobuf/hyper-folder/view_pb';
const view = (id: string, parentViewId: string, extra = {}) => create(ViewPBSchema, { id, parentViewId, name: id, layout: ViewLayoutPB.Document, oneOfExtra: { case: 'extra', value: JSON.stringify(extra) } });
describe('General project boundaries', () => {
  it('excludes marked and renamed aggregate pages, widgets and descendants from project targets', () => {
    const space = view('space', 'workspace', { is_space: true });
    const general = view('Renamed General', 'space', { hyper_general_project: true });
    const board = view('Hyper-Kanban', general.id, { hyper_general_kanban: true });
    const legacyCalendar = view('Renamed events', 'space', { hyper_general_calendar: true });
    const project = view('Release', 'space'), gantt = view('Schedule', project.id), child = view('notes', general.id);
    const items = [space, general, board, legacyCalendar, project, gantt, child];
    expect(hyperProjectViews(items).map(item => item.id)).toEqual(['Release']);
    expect(hyperProjectForView(gantt, items)?.id).toBe(project.id);
    expect(hyperProjectForView(child, items)).toBeUndefined();
    expect(hyperIsGeneralProject(general)).toBe(true);
    const cycle = [view('a', 'b'), view('b', 'a')]; expect(hyperProjectForView(cycle[0]!, cycle)).toBeUndefined();
  });
  it('seeds real document blocks with a heading and normal editable paragraphs', () => {
    const data = fromBinary(DocumentDataPBSchema, hyperGeneralInitialData());
    expect(data.blocks[data.pageId]?.ty).toBe('page');
    const ids = data.meta!.childrenMap[data.blocks[data.pageId]!.childrenId]!.children;
    expect(ids.map(id => data.blocks[id]!.ty)).toEqual(['heading', 'paragraph', 'paragraph', 'paragraph']);
    expect(Object.values(data.meta!.textMap).join(' ')).toContain('Hyper-Bot');
    expect(toBinary(DocumentDataPBSchema, data)).toEqual(hyperGeneralInitialData());
  });
});
