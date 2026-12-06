// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { tr as translate, useI18nStore, useTr } from '@/i18n';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AlertCircle, Check, Code2, FileText, GitCompareArrows, Info, LayoutDashboard, LayoutTemplate, Lock, Type } from 'lucide-react';
import {
  HYPER_DOCUMENT_MODES,
  HYPER_DOCUMENT_TEMPLATES,
  hyperDocumentIsEmpty,
  hyperDocumentSetModeContent,
  hyperDocumentSwitchMode,
  type HyperDocumentMode,
  type HyperDocumentPayload,
  type HyperDocumentTemplate,
} from '@shared/HyperDocumentModel';
import { hyperProjectForView } from '@shared/HyperGeneralProject';
import type { ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { localToolPlugin } from '@/features/tabs/plugin';
import { tabsActions } from '@/features/tabs/tabs-store';
import { nameOrDefault } from '@/features/view/view-ext';
import { ViewBackendService } from '@/features/view/view-service';
import { listenView } from '@/features/view-header/view-listener';
import { isEditable as accessIsEditable, viewIsLocked, type PageAccessLevelState } from '@/features/view-header/page-access-level-store';
import { usePageAccessLevel } from '@/features/view-header/view-scope';
import { showToast } from '@/ui/toast';
import { HyperDocumentHtmlEditor } from './HyperDocumentHtmlEditor';
import { HyperDocumentInteractiveEditor, hyperDocumentStarterLinks, type HyperDocumentStarterLinks } from './HyperDocumentInteractiveEditor';
import { HyperDocumentMarkdownEditor } from './HyperDocumentMarkdownEditor';
import { HyperDocumentRichEditor } from './HyperDocumentRichEditor';
import { HyperDocumentSession, type HyperDocumentSessionSnapshot } from './HyperDocumentService';

const MODE_ICON: Record<HyperDocumentMode, typeof FileText> = {
  markdown: FileText,
  richtext: Type,
  html: Code2,
  interactive: LayoutDashboard,
};

/** Templates offered on an empty page; "Blank" is what the page already is. */
const STARTER_TEMPLATES = HYPER_DOCUMENT_TEMPLATES.filter(template => template.id !== 'blank');

export interface HyperDocumentProjectContext {
  projectId?: string;
  projectName?: string;
}

export interface HyperDocumentWorkspaceProps extends HyperDocumentProjectContext {
  snapshot: HyperDocumentSessionSnapshot;
  readOnly?: boolean;
  /** Why the page is read-only, shown next to the save status. */
  readOnlyLabel?: string;
  /** Replaces the page content (debounced autosave unless `immediate`). */
  onChange: (next: HyperDocumentPayload, options?: { immediate?: boolean }) => void;
  onRetry: () => void;
  /** Conflict resolution: save the owner's draft over the version saved elsewhere. */
  onKeepDraft?: () => void;
  /** Conflict resolution: discard the draft and show the version saved elsewhere. */
  onLoadOtherVersion?: () => void;
  onNavigateView?: (viewId: string) => void;
  /** Real views of the current project that interactive starters link to. */
  starterLinks?: HyperDocumentStarterLinks;
  onAskBot?: (prompt: string) => void;
  /** Rendered between the toolbar and the editor, e.g. a project's views. */
  header?: ReactNode;
}

function HyperDocumentSaveStatus({ snapshot, onRetry }: { snapshot: HyperDocumentSessionSnapshot; onRetry: () => void }) {
  const { tr } = useTr();
  if (snapshot.status === 'conflict') {
    return (
      <span className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
        <GitCompareArrows className="size-3.5" aria-hidden />
        <span>{tr('hyperDocument.notSaved')}</span>
      </span>
    );
  }
  if (snapshot.status === 'error') {
    return (
      <span role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
        <AlertCircle className="size-3.5" aria-hidden />
        <span className="max-w-64 truncate" title={snapshot.error ?? undefined}>{snapshot.error ?? tr('hyperDocument.couldNotSave')}</span>
        <Button type="button" size="xs" variant="outline" onClick={onRetry}>{tr('hyperDocument.retry')}</Button>
      </span>
    );
  }
  if (snapshot.status === 'saving' || snapshot.dirty) {
    return (
      <span aria-live="polite" className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Spinner className="size-3" aria-hidden />
        <span>{tr('hyperDocument.saving')}</span>
      </span>
    );
  }
  if (snapshot.status === 'saved') {
    return (
      <span aria-live="polite" className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Check className="size-3.5" aria-hidden />
        <span>{tr('hyperDocument.saved')}</span>
      </span>
    );
  }
  return null;
}

/** The editing surface of a document page: mode switcher, save status and the active editor. */
export function HyperDocumentWorkspace({
  snapshot,
  readOnly: readOnlyProp = false,
  readOnlyLabel,
  onChange,
  onRetry,
  onKeepDraft,
  onLoadOtherVersion,
  onNavigateView,
  starterLinks,
  onAskBot,
  projectId,
  projectName,
  header,
}: HyperDocumentWorkspaceProps) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const { payload } = snapshot;
  // A page saved by a newer HyperTask version is shown but never saved over.
  const readOnly = readOnlyProp || snapshot.unsupported === true;

  if (snapshot.status === 'loading') {
    return (
      <div className="flex h-full flex-col gap-3 p-6" aria-busy data-hyper-document-page="loading">
        <Skeleton className="h-8 w-80" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    );
  }

  if (snapshot.status === 'error' && snapshot.revision === 0) {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm" data-hyper-document-page="error">
        <AlertCircle className="size-5 text-destructive" aria-hidden />
        <p className="m-0 text-muted-foreground">{snapshot.error ?? tr('hyperDocument.couldNotOpenPage')}</p>
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>{tr('hyperDocument.tryAgain')}</Button>
      </div>
    );
  }

  const set = (next: HyperDocumentPayload, immediate = false) => onChange(next, { immediate });
  const applyTemplate = (template: HyperDocumentTemplate) => {
    const next = locale === 'he'
      ? hyperDocumentSetModeContent(template.payload, template.mode, tr('hyperDocument.templateContent.' + template.id))
      : { ...template.payload };
    set(next, true);
  };
  // Remount editors when the page is reloaded from outside (Hyper-Bot, sync) so their local state follows.
  const editorKey = `${payload.mode}:${snapshot.revision}`;

  let editor: ReactNode;
  switch (payload.mode) {
    case 'markdown':
      editor = (
        <HyperDocumentMarkdownEditor
          key={editorKey}
          value={payload.markdown}
          viewMode={payload.markdownView}
          readOnly={readOnly}
          onChange={markdown => set({ ...payload, markdown })}
          onViewModeChange={markdownView => set({ ...payload, markdownView }, true)}
          className="h-full"
        />
      );
      break;
    case 'richtext':
      editor = (
        <HyperDocumentRichEditor
          key={editorKey}
          value={payload.markdown}
          readOnly={readOnly}
          onChange={markdown => set({ ...payload, markdown })}
          onEditAsMarkdown={() => set({ ...payload, mode: 'markdown' }, true)}
          className="h-full"
        />
      );
      break;
    case 'html':
      editor = (
        <HyperDocumentHtmlEditor
          key={editorKey}
          value={payload.html}
          readOnly={readOnly}
          defaultViewMode={readOnly || payload.html.trim() ? 'preview' : 'split'}
          onChange={html => set({ ...payload, html })}
          className="h-full"
        />
      );
      break;
    case 'interactive':
      editor = (
        <HyperDocumentInteractiveEditor
          key={editorKey}
          value={payload.openui}
          readOnly={readOnly}
          projectId={projectId}
          projectName={projectName}
          onNavigateView={onNavigateView}
          starterLinks={starterLinks}
          onAskBot={onAskBot}
          onChange={openui => set({ ...payload, openui })}
          className="h-full"
        />
      );
      break;
  }

  const showTemplates = !readOnly && hyperDocumentIsEmpty(payload) && payload.mode !== 'interactive';

  return (
    <div className="flex h-full min-h-0 flex-col" data-hyper-document-page={payload.mode}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <ToggleGroup
          aria-label={tr('hyperDocument.pageType')}
          value={[payload.mode]}
          onValueChange={next => {
            const picked = next[0] as HyperDocumentMode | undefined;
            if (picked && picked !== payload.mode) set(hyperDocumentSwitchMode(payload, picked), true);
          }}
          disabled={readOnly}
          variant="outline"
          size="sm"
          spacing={0}
        >
          {HYPER_DOCUMENT_MODES.map(mode => {
            const Icon = MODE_ICON[mode];
            return (
              <ToggleGroupItem key={mode} value={mode} className="gap-1.5" title={tr(`hyperDocument.modes.${mode}.description`)}>
                <Icon className="size-3.5" aria-hidden />
                <span>{tr(`hyperDocument.modes.${mode}.label`)}</span>
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
        <div className="flex items-center gap-3">
          {readOnly && (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Lock className="size-3.5" aria-hidden />
              <span>{snapshot.unsupported && !readOnlyProp ? tr('hyperDocument.readOnly') : readOnlyLabel ?? tr('hyperDocument.locked')}</span>
            </span>
          )}
          <HyperDocumentSaveStatus snapshot={snapshot} onRetry={onRetry} />
        </div>
      </div>
      {snapshot.conflict && (
        <div role="alert" data-testid="hyper-doc-conflict" className="flex flex-wrap items-center gap-2 border-b border-border bg-amber-50 px-4 py-2 text-xs dark:bg-amber-950/30">
          <GitCompareArrows className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">
            {tr('hyperDocument.conflict')}
          </span>
          <Button type="button" size="xs" variant="outline" onClick={onKeepDraft} disabled={!onKeepDraft || readOnly}>{tr('hyperDocument.keepMyVersion')}</Button>
          <Button type="button" size="xs" variant="ghost" onClick={onLoadOtherVersion} disabled={!onLoadOtherVersion}>{tr('hyperDocument.loadOtherVersion')}</Button>
        </div>
      )}
      {snapshot.notice && (
        <div role="status" data-testid="hyper-doc-notice" className="flex items-center gap-2 border-b border-border px-4 py-1.5 text-xs text-muted-foreground">
          <Info className="size-3.5 shrink-0" aria-hidden />
          <span>{snapshot.notice}</span>
        </div>
      )}
      {header}
      {showTemplates && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2" role="group" aria-label={tr('hyperDocument.startFromTemplate')}>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <LayoutTemplate className="size-3.5" aria-hidden />
            {tr('hyperDocument.startFrom')}
          </span>
          {STARTER_TEMPLATES.map(template => (
            <Button key={template.id} type="button" size="xs" variant="outline" title={tr(`hyperDocument.templates.${template.id}.description`)} onClick={() => applyTemplate(template)}>
              {tr(`hyperDocument.templates.${template.id}.label`)}
            </Button>
          ))}
        </div>
      )}
      <div className={cn('min-h-0 flex-1 overflow-y-auto', payload.mode === 'richtext' ? 'px-6 py-6' : 'p-4')}>{editor}</div>
    </div>
  );
}

const idleSubscribe = () => () => undefined;

/** The live document session for one page: opens it, autosaves, reloads when Hyper-Bot edits it, and saves on close. */
export function useHyperDocumentSession(view: ViewPB): { session: HyperDocumentSession | null; snapshot: HyperDocumentSessionSnapshot | null } {
  const [session, setSession] = useState<HyperDocumentSession | null>(null);
  useEffect(() => {
    const next = new HyperDocumentSession(view);
    setSession(next);
    void next.start();
    // When the window closes: keep the draft on this device, then push the pending edit out. App quit also
    // flushes every open page through the main process handshake before the core stops.
    const flush = () => { next.preserveDraft(); void next.flush(); };
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      next.dispose();
    };
    // The session follows view updates itself; only a different page needs a new one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.id]);
  const read = () => session?.getSnapshot() ?? null;
  const snapshot = useSyncExternalStore(session?.subscribe ?? idleSubscribe, read, read);
  return { session, snapshot };
}

/** The project this page belongs to and its views, for interactive pages' live data and navigation. */
export function useHyperDocumentProject(view: ViewPB): HyperDocumentProjectContext & { views: ViewPB[] } {
  const [state, setState] = useState<HyperDocumentProjectContext & { views: ViewPB[] }>({ views: [] });
  useEffect(() => {
    let cancelled = false;
    const load = () => void ViewBackendService.getAllViews().then(result => {
      if (cancelled || !result.ok) return;
      const views = result.value.items;
      const self = views.find(item => item.id === view.id) ?? view;
      const project = hyperProjectForView(self, views);
      setState({ projectId: project?.id, projectName: project ? nameOrDefault(project) : undefined, views });
    }).catch(() => undefined);
    load();
    const stop = listenView(view.id, { onViewUpdated: load });
    return () => { cancelled = true; stop(); };
  }, [view]);
  return state;
}

/** Copies a prompt for Hyper-Bot and opens it; the owner reviews and sends it from the composer. */
async function askHyperBot(prompt: string) {
  let copied = false;
  try {
    await navigator.clipboard.writeText(prompt);
    copied = true;
  } catch {
    copied = false;
  }
  tabsActions.openPlugin(localToolPlugin('bots'));
  showToast({
    type: copied ? 'success' : 'warning',
    message: copied ? translate('hyperDocument.promptCopied') : translate('hyperDocument.askBotToUpdate'),
  });
}

/**
 * Whether the page opens read-only: when it is locked, or when the owner's share access does not allow editing
 * (a read-only recipient). Outside a view scope only the lock applies; while access loads, the view's lock bit does.
 */
export function hyperDocumentAccess(view: ViewPB, access: PageAccessLevelState | null): { readOnly: boolean; locked: boolean } {
  const locked = access && !access.isLoadingLockStatus ? access.isLocked : viewIsLocked(view);
  return { locked, readOnly: locked || (access ? !accessIsEditable(access) : false) };
}

/**
 * HyperDocument page: a project document that can be written as Markdown (plain or preview),
 * Rich Text, HTML (sandboxed preview) or an interactive OpenUI page. Content is stored in the
 * document's own backend data, so Hyper-Bot edits appear live and other clients keep the plain text.
 */
export function HyperDocumentPage({ view, header }: { view: ViewPB; header?: ReactNode }) {
  const { tr } = useTr();
  const { session, snapshot } = useHyperDocumentSession(view);
  const project = useHyperDocumentProject(view);
  const onChange = useCallback((next: HyperDocumentPayload, options?: { immediate?: boolean }) => session?.update(next, options), [session]);
  const onRetry = useCallback(() => {
    if (!session) return;
    if (session.getSnapshot().revision === 0) void session.start();
    else void session.flush();
  }, [session]);
  const byId = useMemo(() => new Map(project.views.map(item => [item.id, item])), [project.views]);
  // Starters link the project's real board, timeline, calendar and pages, never placeholder ids.
  const starterLinks = useMemo(() => hyperDocumentStarterLinks(project.views, project.projectId, view.id), [project.views, project.projectId, view.id]);
  const onNavigateView = useCallback((viewId: string) => {
    const target = byId.get(viewId);
    if (target) tabsActions.openView(target);
    else showToast({ type: 'warning', message: tr('hyperDocument.viewUnavailable') });
  }, [byId]);
  // Page lock and share access (a read-only recipient gets a read-only editor); outside a view scope only the lock applies.
  const { readOnly, locked } = hyperDocumentAccess(view, usePageAccessLevel());
  const onKeepDraft = useCallback(() => { void session?.keepDraft(); }, [session]);
  const onLoadOtherVersion = useCallback(() => session?.loadOtherVersion(), [session]);

  return (
    <HyperDocumentWorkspace
      snapshot={snapshot ?? { status: 'loading', payload: HYPER_DOCUMENT_TEMPLATES[0]!.payload, dirty: false, error: null, revision: 0 }}
      readOnly={readOnly}
      readOnlyLabel={locked ? tr('hyperDocument.locked') : tr('hyperDocument.viewOnly')}
      onChange={onChange}
      onRetry={onRetry}
      onKeepDraft={onKeepDraft}
      onLoadOtherVersion={onLoadOtherVersion}
      onNavigateView={onNavigateView}
      starterLinks={starterLinks}
      onAskBot={prompt => void askHyperBot(prompt)}
      projectId={project.projectId}
      projectName={project.projectName}
      header={header}
    />
  );
}
