import { ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { hyperTaskViewExtra } from '@shared/HyperTaskView';
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { tabsActions } from '@/features/tabs/tabs-store';
import { nameOrDefault } from '@/features/view/view-ext';
import { HyperDocumentPage } from '@/features/hyper-document/HyperDocumentPage';
import { HyperGeneralChildIcon, useHyperChildViews } from './HyperGeneralPage';
import { HyperProjectFilesSection } from './HyperProjectFilesSection';
import { useTr } from '@/i18n';

const hyperProjectChildText = (view: ViewPB) =>
  hyperTaskViewExtra(view)?.hyper_layout === 'gantt' ? 'hyperWorkspace.home.projectGantt'
    : view.layout === ViewLayoutPB.Board ? 'hyperWorkspace.home.projectKanban'
      : view.layout === ViewLayoutPB.Calendar ? 'hyperWorkspace.home.projectCalendar' : undefined;

// Same order a project is created in: tasks, timeline, then meetings.
const hyperProjectChildRank = (view: ViewPB) => hyperTaskViewExtra(view)?.hyper_layout === 'gantt' ? 1 : view.layout === ViewLayoutPB.Board ? 0 : view.layout === ViewLayoutPB.Calendar ? 2 : 3;

/** A project's task, timeline and calendar views, shown above the project's own page. */
export function HyperProjectViews({ views }: { views: ViewPB[] }) {
  const { tr } = useTr();
  if (views.length === 0) return null;
  const sorted = [...views].sort((a, b) => hyperProjectChildRank(a) - hyperProjectChildRank(b));
  return (
    <nav aria-label={tr('hyperWorkspace.home.projectViews')} className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2 border-b border-border px-4 py-3">
      {sorted.map(child => {
        const description = hyperProjectChildText(child);
        return (
          <Item key={child.id} variant="outline" size="sm" render={<button type="button" />} className="text-start hover:bg-muted" onClick={() => tabsActions.openView(child)}>
            <ItemMedia variant="icon"><HyperGeneralChildIcon view={child} /></ItemMedia>
            <ItemContent>
              <ItemTitle dir="auto">{nameOrDefault(child)}</ItemTitle>
              {description && <ItemDescription className="line-clamp-1">{tr(description)}</ItemDescription>}
            </ItemContent>
          </Item>
        );
      })}
    </nav>
  );
}

/**
 * A document page. Every document, including a project's root page, opens in the HyperDocument
 * editor; a project root also lists its task, timeline and calendar views above the page.
 */
export function HyperProjectPage({ view }: { view: ViewPB }) {
  const children = useHyperChildViews(view.id);
  // Local reads settle quickly; a blank frame avoids the views row popping in after the editor.
  if (children === null) return null;
  const views = children.filter(child => child.layout !== ViewLayoutPB.Document);
  return <HyperDocumentPage view={view} header={<><HyperProjectViews views={views} /><HyperProjectFilesSection projectId={view.id} projectName={view.name} /></>} />;
}
