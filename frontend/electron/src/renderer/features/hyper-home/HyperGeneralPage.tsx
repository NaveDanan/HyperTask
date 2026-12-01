import { useEffect, useState } from 'react';
import { BotMessageSquare, CalendarDays, ChartGantt, ChevronRight, FileText, SquareKanban, Table2 } from 'lucide-react';
import { HYPER_GENERAL_DESCRIPTION, hyperGeneralKind } from '@shared/HyperGeneralProject';
import { ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item';
import { localToolPlugin } from '@/features/tabs/plugin';
import { tabsActions } from '@/features/tabs/tabs-store';
import { nameOrDefault, viewExtra } from '@/features/view/view-ext';
import { ViewBackendService } from '@/features/view/view-service';
import { RawEmojiIcon, viewIcon } from '@/features/view-header/ViewIcon';
import { listenView } from '@/features/view-header/view-listener';

function HyperGeneralChildIcon({ view }: { view: ViewPB }) {
  const Icon = viewExtra(view)?.hyper_layout === 'gantt' ? ChartGantt : view.layout === ViewLayoutPB.Board ? SquareKanban : view.layout === ViewLayoutPB.Calendar ? CalendarDays : view.layout === ViewLayoutPB.Grid ? Table2 : FileText;
  return <Icon className="text-muted-foreground" />;
}

const hyperGeneralWidgetText = { kanban: 'Tasks from every project, by status.', calendar: 'Meetings and events from every project.' } as const;
// Same order as Home: the board, then the calendar, then anything the owner added.
const hyperGeneralRank = (view: ViewPB) => ({ kanban: 0, calendar: 1 } as Record<string, number>)[hyperGeneralKind(view) ?? ''] ?? 2;

/** Pages inside General, refreshed when its children change. */
function useHyperGeneralChildren(generalId: string): ViewPB[] {
  const [children, setChildren] = useState<ViewPB[]>([]);
  useEffect(() => {
    let cancelled = false;
    const load = () => void ViewBackendService.getAllViews().then(result => {
      if (!cancelled && result.ok) setChildren(result.value.items.filter(view => view.parentViewId === generalId).sort((a, b) => hyperGeneralRank(a) - hyperGeneralRank(b)));
    }).catch(() => {});
    load();
    const stop = listenView(generalId, { onViewChildViewsUpdated: load });
    return () => { cancelled = true; stop(); };
  }, [generalId]);
  return children;
}

/** General is a document page, which the Electron port cannot edit yet; show its description and widgets natively. */
export function HyperGeneralPage({ view }: { view: ViewPB }) {
  const icon = viewIcon(view);
  const children = useHyperGeneralChildren(view.id);
  return (
    <div className="h-full overflow-y-auto">
      <article className="mx-auto flex max-w-2xl flex-col gap-8 px-10 py-12">
        <header className="flex flex-col gap-4">
          {icon && <RawEmojiIcon icon={icon} size={40} />}
          <h1 className="text-3xl font-semibold tracking-tight">{nameOrDefault(view)}</h1>
        </header>
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">{HYPER_GENERAL_DESCRIPTION.heading}</h2>
          {HYPER_GENERAL_DESCRIPTION.paragraphs.map(text => <p key={text} className="leading-relaxed text-muted-foreground">{text}</p>)}
        </section>
        {children.length > 0 && (
          <ItemGroup className="gap-2">
            {children.map(child => {
              const kind = hyperGeneralKind(child);
              return (
                <Item key={child.id} variant="outline" render={<button type="button" />} className="text-left hover:bg-muted" onClick={() => tabsActions.openView(child)}>
                  <ItemMedia variant="icon"><HyperGeneralChildIcon view={child} /></ItemMedia>
                  <ItemContent>
                    <ItemTitle>{nameOrDefault(child)}</ItemTitle>
                    {(kind === 'kanban' || kind === 'calendar') && <ItemDescription>{hyperGeneralWidgetText[kind]}</ItemDescription>}
                  </ItemContent>
                  <ItemActions><ChevronRight className="size-4 text-muted-foreground" /></ItemActions>
                </Item>
              );
            })}
            <Item variant="outline" render={<button type="button" />} className="text-left hover:bg-muted" onClick={() => tabsActions.openPlugin(localToolPlugin('bots'))}>
              <ItemMedia variant="icon"><BotMessageSquare className="text-muted-foreground" /></ItemMedia>
              <ItemContent>
                <ItemTitle>Distribute with Hyper-Bot</ItemTitle>
                <ItemDescription>Move tasks, meetings and emails into projects.</ItemDescription>
              </ItemContent>
              <ItemActions><ChevronRight className="size-4 text-muted-foreground" /></ItemActions>
            </Item>
          </ItemGroup>
        )}
      </article>
    </div>
  );
}
