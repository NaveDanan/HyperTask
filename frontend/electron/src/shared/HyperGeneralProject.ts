import { create, toBinary } from '@bufbuild/protobuf';
import { DocumentDataPBSchema, type BlockPB } from './protobuf/hyper-document/entities_pb';
import { ViewLayoutPB, type ViewPB } from './protobuf/hyper-folder/view_pb';
import { hyperIsGeneralCalendar, hyperIsGeneralKanban, hyperIsGeneralProject, hyperTaskViewExtra } from './HyperTaskView';

type HyperGeneralWidgetKind = 'kanban' | 'calendar';
type HyperGeneralKind = 'project' | HyperGeneralWidgetKind;
export function hyperGeneralKind(view: Pick<ViewPB, 'layout' | 'oneOfExtra'>): HyperGeneralKind | undefined {
  if (view.layout === ViewLayoutPB.Document && hyperIsGeneralProject(view)) return 'project';
  if (view.layout === ViewLayoutPB.Board && hyperIsGeneralKanban(view)) return 'kanban';
  if (view.layout === ViewLayoutPB.Calendar && hyperIsGeneralCalendar(view)) return 'calendar';
}

export function hyperGeneralWidgetKey(kind: HyperGeneralWidgetKind, workspaceId: string) {
  return `${kind === 'kanban' ? 'hyperGeneralKanbanViewId' : 'hyperGeneralCalendarViewId'}:${workspaceId}`;
}

export function hyperFindGeneralWidget(views: readonly ViewPB[], kind: HyperGeneralWidgetKind, cachedId: string | null) {
  const valid = (view: ViewPB) => hyperGeneralKind(view) === kind;
  return views.find(view => view.id === cachedId && valid(view)) ?? views.find(valid);
}

/** General's page text: seeded into the document and rendered by the General page. */
export const HYPER_GENERAL_DESCRIPTION = {
  heading: 'All projects in one place',
  paragraphs: [
    'General shows the tasks and meetings of every project together. Hyper-Kanban and Hyper-Event live here.',
    'From here, assign and distribute tasks and meetings to dedicated projects. Each project keeps its own tasks, Gantt chart and calendar meetings.',
    'Hyper-Bot can do the sorting for you with the Hyper Distribute from General skill.',
  ],
} as const;

/** Document protobuf accepted by CreateView; seed only when creating the marked page. */
export function hyperGeneralInitialData(): Uint8Array {
  const page = 'hyper-general-page', children = 'hyper-general-children';
  const content = [['heading', HYPER_GENERAL_DESCRIPTION.heading], ...HYPER_GENERAL_DESCRIPTION.paragraphs.map(text => ['paragraph', text])];
  const blocks: Record<string, Omit<BlockPB, '$typeName'>> = { [page]: { id: page, ty: 'page', data: '{}', parentId: '', childrenId: children, oneOfExternalId: { case: undefined }, oneOfExternalType: { case: undefined } } };
  const textMap: Record<string, string> = {};
  content.forEach(([ty, text], index) => {
    const id = `hyper-general-${index}`, textId = `${id}-text`;
    blocks[id] = { id, ty, data: JSON.stringify(ty === 'heading' ? { level: 2 } : {}), parentId: page, childrenId: `${id}-children`, oneOfExternalId: { case: 'externalId', value: textId }, oneOfExternalType: { case: 'externalType', value: 'text' } };
    textMap[textId] = JSON.stringify([{ insert: text }]);
  });
  return toBinary(DocumentDataPBSchema, create(DocumentDataPBSchema, { pageId: page, blocks, meta: { childrenMap: { [children]: { children: content.map((_, index) => `hyper-general-${index}`) } }, textMap } }));
}

/** The root page inside a space is a project; General and every descendant are aggregate views. */
export function hyperProjectForView(view: ViewPB, views: readonly ViewPB[], byId: ReadonlyMap<string, ViewPB> = new Map(views.map(item => [item.id, item]))): ViewPB | undefined {
  let current = view;
  const seen = new Set<string>();
  while (!seen.has(current.id)) {
    seen.add(current.id);
    if (current.parentViewId === current.id || hyperIsGeneralProject(current) || hyperIsGeneralKanban(current) || hyperIsGeneralCalendar(current)) return undefined;
    const parent = byId.get(current.parentViewId);
    if (!parent || !parent.parentViewId || parent.parentViewId === parent.id || hyperTaskViewExtra(parent)?.is_space === true) return current;
    current = parent;
  }
}
export function hyperProjectViews(views: readonly ViewPB[]): ViewPB[] {
  const byId = new Map(views.map(view => [view.id, view]));
  return views.filter(view => !!view.parentViewId && hyperTaskViewExtra(view)?.is_space !== true && hyperProjectForView(view, views, byId)?.id === view.id);
}
