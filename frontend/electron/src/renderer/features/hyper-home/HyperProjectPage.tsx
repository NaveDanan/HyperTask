import { useEffect, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { hyperTaskViewExtra } from '@shared/HyperTaskView';
import { DocumentEventGetDocumentText } from '@/backend/events/hyper-document';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { tabsActions } from '@/features/tabs/tabs-store';
import { nameOrDefault } from '@/features/view/view-ext';
import { RawEmojiIcon, viewIcon } from '@/features/view-header/ViewIcon';
import { hyperTextDirection } from '@/features/hyper-people/hyperMentions';
import { HyperGeneralChildIcon, useHyperChildViews } from './HyperGeneralPage';

const hyperProjectChildText = (view: ViewPB) =>
  hyperTaskViewExtra(view)?.hyper_layout === 'gantt' ? 'Tasks on a timeline. They also appear in General.'
    : view.layout === ViewLayoutPB.Board ? 'Tasks by status. They also appear in General.'
      : view.layout === ViewLayoutPB.Calendar ? 'Meetings and events. They also appear in General.' : undefined;

// Same order a project is created in: tasks, timeline, then meetings.
const hyperProjectChildRank = (view: ViewPB) => hyperTaskViewExtra(view)?.hyper_layout === 'gantt' ? 1 : view.layout === ViewLayoutPB.Board ? 0 : view.layout === ViewLayoutPB.Calendar ? 2 : 3;

/** The page's plain text, or null while it loads. */
function useHyperDocumentText(documentId: string): string | null {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setText(null);
    void DocumentEventGetDocumentText({ documentId }).then(result => { if (!cancelled) setText(result.ok ? result.value.text.trim() : ''); }).catch(() => { if (!cancelled) setText(''); });
    return () => { cancelled = true; };
  }, [documentId]);
  return text;
}

/**
 * A project page is a document, which the Electron port cannot edit yet. Show its
 * description and views natively. Other documents keep the placeholder.
 */
export function HyperProjectPage({ view, fallback }: { view: ViewPB; fallback: ReactNode }) {
  const icon = viewIcon(view);
  const text = useHyperDocumentText(view.id);
  const children = useHyperChildViews(view.id);
  // Local reads settle quickly; a blank frame avoids flashing the placeholder first.
  if (children === null) return null;
  if (!children.some(child => child.layout !== ViewLayoutPB.Document)) return fallback;
  const views = [...children].sort((a, b) => hyperProjectChildRank(a) - hyperProjectChildRank(b));
  const name = nameOrDefault(view);
  const paragraphs = (text ?? '').split(/\n+/).map(line => line.trim()).filter(Boolean);
  return (
    <div className="h-full overflow-y-auto">
      <article className="mx-auto flex max-w-2xl flex-col gap-8 px-10 py-12">
        <header dir={hyperTextDirection(name)} className="flex flex-col items-start gap-4">
          {icon && <RawEmojiIcon icon={icon} size={40} />}
          <h1 className="text-3xl font-semibold tracking-tight">{name}</h1>
        </header>
        {text === null
          ? <div className="flex flex-col gap-2" aria-hidden><Skeleton className="h-4 w-4/5" /><Skeleton className="h-4 w-3/5" /></div>
          : paragraphs.length > 0 && <section className="flex flex-col gap-3">
            {paragraphs.map((line, index) => <p key={index} dir="auto" className="text-start leading-relaxed text-muted-foreground">{line}</p>)}
          </section>}
        {views.length > 0 && (
          <ItemGroup className="gap-2">
            {views.map(child => {
              const description = hyperProjectChildText(child);
              return (
                <Item key={child.id} variant="outline" render={<button type="button" />} className="text-left hover:bg-muted" onClick={() => tabsActions.openView(child)}>
                  <ItemMedia variant="icon"><HyperGeneralChildIcon view={child} /></ItemMedia>
                  <ItemContent>
                    <ItemTitle>{nameOrDefault(child)}</ItemTitle>
                    {description && <ItemDescription>{description}</ItemDescription>}
                  </ItemContent>
                  <ItemActions><ChevronRight className="size-4 text-muted-foreground" /></ItemActions>
                </Item>
              );
            })}
          </ItemGroup>
        )}
      </article>
    </div>
  );
}
