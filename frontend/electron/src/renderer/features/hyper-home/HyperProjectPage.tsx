import { useCallback, useEffect, useState } from 'react';
import { ContactRound, FileText, MessageSquareText } from 'lucide-react';
import { ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { hyperTaskViewExtra } from '@shared/HyperTaskView';
import { FolderEventGetView } from '@/backend/events';
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { tabsActions } from '@/features/tabs/tabs-store';
import { nameOrDefault } from '@/features/view/view-ext';
import { HyperDocumentPage } from '@/features/hyper-document/HyperDocumentPage';
import { HyperContactsView } from '@/features/hyper-contacts/HyperContactsView';
import { HyperProjectChatView } from '@/features/hyper-project-chat/HyperProjectChatView';
import {
  fetchHyperProjectContacts,
  useHyperProjectTabRequestStore,
  type HyperProjectHubTab,
} from '@/features/hyper-project-chat/HyperProjectChatStore';
import { sectionsActions } from '@/features/sidebar/stores/sections-store';
import { sidebarSpace } from '@/features/sidebar/stores/space-store';
import { useWorkspaceStore } from '@/features/sidebar/stores/workspace-store';
import { showToast } from '@/ui/toast';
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
 * A dedicated project hub page with Overview, Contacts, and Chat tabs.
 * The Overview tab preserves the HyperDocument editor, child views, and Hyper-Bot project files.
 */
export function HyperProjectPage({ view }: { view: ViewPB }) {
  const { tr } = useTr();
  const children = useHyperChildViews(view.id);
  const storeWsId = useWorkspaceStore((s) => s.currentWorkspace?.workspaceId ?? '');
  const wsId = storeWsId || sectionsActions.workspaceId || sidebarSpace.actions.workspaceId || '';
  const tabRequest = useHyperProjectTabRequestStore((s) => s.requests[view.id]);
  const [activeTab, setActiveTab] = useState<HyperProjectHubTab>('overview');
  const [contactCount, setContactCount] = useState<number | null>(null);
  const [prefillMention, setPrefillMention] = useState<string | null>(null);

  useEffect(() => {
    if (tabRequest) {
      setActiveTab(tabRequest.tab);
      if (tabRequest.tab !== 'chat') setPrefillMention(null);
    }
  }, [tabRequest]);

  useEffect(() => {
    if (!wsId) return;
    let alive = true;
    void fetchHyperProjectContacts(wsId, view.id).then((contacts) => {
      if (alive) setContactCount(contacts.length);
    });
    return () => { alive = false; };
  }, [wsId, view.id]);

  const openTask = useCallback(async (viewId: string, rowId: string) => {
    const localChild = children?.find((c) => c.id === viewId);
    if (localChild) {
      tabsActions.openView(localChild, { rowId });
      return;
    }
    const result = await FolderEventGetView({ value: viewId });
    if (result.ok) {
      tabsActions.openView(result.value, { rowId });
      return;
    }
    showToast({ message: tr('hyperProjectChat.hub.taskNotFound') });
  }, [children, tr]);

  const handleScheduleCall = useCallback((contact: { name: string; email: string }) => {
    const calendarView = children?.find((c) => c.layout === ViewLayoutPB.Calendar);
    if (calendarView) {
      tabsActions.openView(calendarView);
      return;
    }
    if (contact.email) {
      const subject = encodeURIComponent(nameOrDefault(view));
      const to = encodeURIComponent(contact.email);
      void window.hypertask?.shell?.openExternal?.(`https://outlook.office.com/calendar/0/deeplink/compose?to=${to}&subject=${subject}`).catch(() => {});
    }
  }, [children, view]);

  // Local reads settle quickly; a blank frame avoids the views row popping in after the editor.
  if (children === null) return null;
  const views = children.filter(child => child.layout !== ViewLayoutPB.Document);
  const projectName = nameOrDefault(view);

  return (
    <Tabs
      value={activeTab}
      onValueChange={(next) => {
        const tab = next as HyperProjectHubTab;
        setActiveTab(tab);
        if (tab !== 'chat') setPrefillMention(null);
      }}
      className="flex h-full min-h-0 flex-col gap-0"
    >
      <div className="shrink-0 border-b border-border bg-background px-4">
        <TabsList variant="line" aria-label={tr('hyperProjectChat.hub.tabsLabel')} className="h-10 gap-2 rounded-none p-0">
          <TabsTrigger value="overview" className="h-10 flex-none gap-1.5 px-2">
            <FileText className="size-4" />
            <span>{tr('hyperProjectChat.hub.overview')}</span>
          </TabsTrigger>
          <TabsTrigger value="contacts" className="h-10 flex-none gap-1.5 px-2">
            <ContactRound className="size-4" />
            <span>
              {contactCount !== null && contactCount > 0
                ? tr('hyperProjectChat.hub.contactsCount', { namedArgs: { count: contactCount } })
                : tr('hyperProjectChat.hub.contacts')}
            </span>
          </TabsTrigger>
          <TabsTrigger value="chat" className="h-10 flex-none gap-1.5 px-2">
            <MessageSquareText className="size-4" />
            <span>{tr('hyperProjectChat.hub.chat')}</span>
          </TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="overview" className="min-h-0 flex-1 overflow-hidden">
        <HyperDocumentPage
          view={view}
          header={
            <>
              <HyperProjectViews views={views} />
              <HyperProjectFilesSection projectId={view.id} projectName={view.name} />
            </>
          }
        />
      </TabsContent>

      <TabsContent value="contacts" className="min-h-0 flex-1 overflow-hidden">
        <HyperContactsView
          workspaceId={wsId}
          projectId={view.id}
          projectName={projectName}
          onCountChange={setContactCount}
          onMessageContact={(contact) => {
            setPrefillMention(contact.name);
            setActiveTab('chat');
          }}
          onScheduleCall={handleScheduleCall}
          onOpenTask={(viewId, rowId) => void openTask(viewId, rowId)}
        />
      </TabsContent>

      <TabsContent value="chat" className="min-h-0 flex-1 overflow-hidden">
        <HyperProjectChatView
          workspaceId={wsId}
          projectId={view.id}
          projectName={projectName}
          prefillMention={prefillMention}
          onOpenTask={({ viewId, rowId }) => void openTask(viewId, rowId)}
          onOpenContacts={() => {
            setPrefillMention(null);
            setActiveTab('contacts');
          }}
        />
      </TabsContent>
    </Tabs>
  );
}
