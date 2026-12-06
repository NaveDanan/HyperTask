import { useTr } from '@/i18n';
import { useEffect, useState, type ReactNode } from 'react';
import { ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { CalendarDays, ChartGantt, FileText, MessageSquareText, SquareCheckBig, SquareKanban, Table2 } from 'lucide-react';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { cn } from '@/lib/utils';
import { nameOrDefault } from '../view/view-ext';
import { RawEmojiIcon, viewIcon } from '../view-header/ViewIcon';
import { useViewPluginNotifier, useViewScope } from '../view-header/view-scope';
import { DocumentBanner, deletePermanently, restorePage } from './DocumentBanner';
import type { PluginContext } from './registry';
import { hyperIsGeneralProject } from '@shared/HyperTaskView';
import { HyperGeneralPage } from '../hyper-home/HyperGeneralPage';
import { HyperProjectPage } from '../hyper-home/HyperProjectPage';

export const PLACEHOLDER_LINE = 'This page type opens in a later milestone of the Electron port.';

export function PlaceholderMessage({ icon, name, description }: { icon: ReactNode; name: string; description?: string }) {
  const { tr } = useTr();
  return (
    <Empty className="h-full">
      <EmptyHeader className="max-w-md">
        {icon && <EmptyMedia variant="icon">{icon}</EmptyMedia>}
        <EmptyTitle><bdi>{name}</bdi></EmptyTitle>
        <EmptyDescription>{description ?? tr('hyperView.unavailablePageType')}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** Default page chrome; user-content icons retain their existing renderer. */
export function HyperLayoutIcon({ layout, hyperLayout, className }: { layout: ViewLayoutPB; hyperLayout?: 'grid' | 'board' | 'calendar' | 'gantt'; className?: string }) {
  const Icon = hyperLayout === 'gantt' ? ChartGantt : layout === ViewLayoutPB.Grid ? Table2 : layout === ViewLayoutPB.Board ? SquareKanban : layout === ViewLayoutPB.Calendar ? CalendarDays : layout === ViewLayoutPB.Chat ? MessageSquareText : FileText;
  return <Icon className={cn('size-4 text-muted-foreground', className)} />;
}

/**
 * Placeholder for unfinished page types and retired Chat pages. It keeps the plugins'
 * delete handling: documents show the "in Trash" banner (restore / delete
 * permanently → onDeleted), databases close as soon as a trash notification carries an index.
 */
export function ViewPlaceholderPage({ view, context }: { view: ViewPB; context: PluginContext }) {
  const { tr } = useTr();
  const notifier = useViewPluginNotifier();
  const scope = useViewScope();
  const current = notifier?.view ?? view;
  const deleted = notifier?.isDeleted ?? null;
  const [bannerHidden, setBannerHidden] = useState(false);
  const isDatabase = view.layout === ViewLayoutPB.Grid || view.layout === ViewLayoutPB.Board || view.layout === ViewLayoutPB.Calendar;

  // DocumentBloc.moveToTrash: a new trash notification shows the banner again.
  useEffect(() => setBannerHidden(false), [deleted]);

  // DatabaseTabBarViewPlugin: closes immediately when the deleted view has an index.
  useEffect(() => {
    if (isDatabase && deleted && deleted.oneOfIndex.case === 'index') context.onDeleted?.(current, deleted.oneOfIndex.value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deleted, isDatabase]);

  const icon = viewIcon(current);
  const showBanner = view.layout === ViewLayoutPB.Document && deleted !== null && !bannerHidden;
  const deletedIndex = deleted?.oneOfIndex.case === 'index' ? deleted.oneOfIndex.value : undefined;
  const placeholder = <PlaceholderMessage
    icon={icon ? <span className="text-2xl"><RawEmojiIcon icon={icon} size={24} /></span> : <HyperLayoutIcon layout={current.layout} className="size-5" />}
    name={nameOrDefault(current)}
    description={view.layout === ViewLayoutPB.Chat ? tr('hyperView.retiredChat') : undefined}
  />;
  return (
    <div className="flex h-full flex-col">
      {showBanner && (
        <DocumentBanner
          viewName={nameOrDefault(view)}
          onRestore={() =>
            void restorePage(view).then((ok) => {
              if (ok) {
                setBannerHidden(true);
                scope?.notifier.setState({ isDeleted: null });
              }
            })
          }
          onDelete={() =>
            void deletePermanently(view).then((ok) => {
              if (ok) context.onDeleted?.(current, deletedIndex);
            })
          }
        />
      )}
      <div className="min-h-0 flex-1">
        {view.layout === ViewLayoutPB.Document && hyperIsGeneralProject(current) ? <HyperGeneralPage view={current} />
          : view.layout === ViewLayoutPB.Document ? <HyperProjectPage key={current.id} view={current} /> : placeholder}
      </div>
    </div>
  );
}

/** BlankPage (plugins/blank/blank.dart): an empty surface. */
export function BlankPage() {
  return <div className="h-full bg-background" />;
}

/** Fallback placeholder for local tools without a dedicated page. */
export function LocalToolPlaceholder({ title }: { title: string }) {
  return <PlaceholderMessage icon={title === 'Jira' ? <SquareCheckBig className="size-5 text-muted-foreground" /> : <FileText className="size-5 text-muted-foreground" />} name={title} />;
}
