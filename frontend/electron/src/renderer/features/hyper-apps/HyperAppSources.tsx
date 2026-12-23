import { useEffect, useState } from 'react';
import { Download, FileText, NotebookText, RefreshCw } from 'lucide-react';
import type { HyperBotFileInfo } from '@shared/HyperBotFiles';
import { hyperAccessibleProjectViews, hyperMapProjects } from '@shared/HyperGeneralAggregation';
import { hyperProjectForView } from '@shared/HyperGeneralProject';
import { hyperDocumentPlainText, readHyperDocument } from '@shared/HyperDocumentModel';
import { ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { DocumentEventGetDocumentData } from '@/backend/events/hyper-document';
import { unwrap } from '@/backend/dispatch';
import { hyperDatabaseBackend as backend } from '@/features/hyper-database/HyperDatabaseBackend';
import { useOffice } from './HyperAppOfficeControls';
import type { HyperAppProject } from './useHyperAppProjects';

async function checkView(id: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const result = await backend.views.getView(id);
  if (result.ok) return result.value;
}

// Limit lookups to the linked project and its ancestors, and reject a moved page
// until a fresh discovery includes its complete new ancestry.
export async function hyperProjectPages(projectId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const views = unwrap(await backend.allViews()).items;
  signal.throwIfAborted();
  const byId = new Map(views.map(view => [view.id, view]));
  const paths = new Set<ViewPB>();
  for (const page of views) {
    if (page.layout !== ViewLayoutPB.Document || hyperProjectForView(page, views, byId)?.id !== projectId) continue;
    for (let view: ViewPB | undefined = page; view && !paths.has(view); view = byId.get(view.parentViewId)) paths.add(view);
  }
  const allowed = await hyperAccessibleProjectViews([...paths], async id => {
    const fresh = await checkView(id, signal);
    return fresh?.parentViewId === byId.get(id)?.parentViewId ? fresh : undefined;
  });
  const valid = new Map(allowed.map(view => [view.id, view]));
  return allowed.filter(view => view.layout === ViewLayoutPB.Document &&
    hyperProjectForView(view, allowed, valid)?.id === projectId);
}

async function readKnowledge(projectId: string, signal: AbortSignal) {
  const pages = await hyperProjectPages(projectId, signal);
  // Search a bounded preview per page. Large projects still expose every page by name.
  const snippets = await hyperMapProjects(pages.slice(0, 32), async page => {
    signal.throwIfAborted();
    const result = await DocumentEventGetDocumentData({ documentId: page.id });
    if (!result.ok) return '';
    return hyperDocumentPlainText(readHyperDocument(result.value).payload, 4096);
  });
  const remaining = new Set((await hyperProjectPages(projectId, signal)).map(page => page.id));
  return pages.map(({ id, name }, index) => ({ id, name, snippet: snippets[index] ?? '' })).filter(page => remaining.has(page.id));
}

async function readPage(projectId: string, id: string, signal: AbortSignal) {
  const verify = async () => {
    if (!(await hyperProjectPages(projectId, signal)).some(page => page.id === id)) throw new Error('Unavailable page');
  };
  await verify();
  const result = unwrap(await DocumentEventGetDocumentData({ documentId: id }));
  await verify();
  return hyperDocumentPlainText(readHyperDocument(result).payload, 200_000);
}

type Source = { name: string; id: string; snippet: string } | HyperBotFileInfo;
export function HyperAppSources({ project, knowledge, preview }: {
  project: HyperAppProject; knowledge: boolean; preview: (text: string) => React.ReactNode;
}) {
  const { t } = useOffice();
  const [revision, reload] = useState(0);
  const [query, search] = useState('');
  const [selected, select] = useState<Source>();
  const [items, set] = useState<{ project: HyperAppProject; rows: Source[] }>();
  const [text, show] = useState<string>();
  const [error, fail] = useState(false);
  const [waiting, wait] = useState(false);
  const projectId = project.id;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    set(undefined); select(undefined); show(undefined); wait(false); fail(false);
    const load = async () => {
      if (knowledge) return readKnowledge(projectId, signal);
      const files = await window.hypertask.hyperBots.listProjectFiles({ projectId });
      if (!files.ok) throw new Error();
      return files.value;
    };
    void load().then(rows => { if (!signal.aborted) set({ project, rows }); })
      .catch(() => { if (!signal.aborted) fail(true); });
    return () => controller.abort();
  }, [project, projectId, knowledge, revision]);
  const rows = items?.project === project ? items.rows : undefined;
  useEffect(() => {
    if (!selected || !rows?.includes(selected)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const read = async () => {
      if ('id' in selected) return readPage(projectId, selected.id, signal);
      const result = await window.hypertask.hyperBots.openProjectFile({ projectId, name: selected.name });
      if (!result.ok) throw new Error();
      return result.value;
    };
    wait(true);
    void read().then(value => { if (!signal.aborted && value !== null) show(value); })
      .catch(() => {
        if (signal.aborted) return;
        // Access may have changed during the read. Discard earlier snippets until a fresh discovery.
        set(undefined); show(undefined); select(undefined); fail(true);
      }).finally(() => { if (!signal.aborted) wait(false); });
    return () => controller.abort();
  }, [selected, rows, projectId]);
  const visible = rows?.filter(item => [item.name, 'snippet' in item ? item.snippet : '']
    .some(value => value.toLowerCase().includes(query.trim().toLowerCase())));
  return <div className="ha-source">
    <div className="ha-row">
      <input type="search" value={query} placeholder={t(knowledge ? 'findPage' : 'findFile')} aria-label={t(knowledge ? 'findPage' : 'findFile')}
        onChange={event => { search(event.target.value); show(undefined); select(undefined); wait(false); }} />
      <button aria-label={t('refresh')} onClick={() => { reload(revision + 1); show(undefined); wait(false); }}><RefreshCw className={!rows && !error ? 'animate-spin' : undefined} /></button>
    </div>
    {error && <p role="alert">{t('sourceFailed')}</p>}
    {(!rows || waiting) && !error && <p role="status">{t('loading')}</p>}
    {visible?.length === 0 && <p>{t(query ? 'noMatch' : 'noSources')}</p>}
    <div className="ha-scroll">
      {visible?.map(item => <div className="ha-row ha-line" key={'id' in item ? item.id : item.name}>
        <button className="ha-source-item" aria-pressed={item === selected} disabled={waiting} onClick={() => {
          show(undefined); fail(false); select(item === selected ? undefined : item);
        }}>
          {'id' in item ? <NotebookText /> : <FileText />}
          <span><bdi>{item.name || t('untitled')}</bdi>
            {'snippet' in item && <small dir="auto">{item.snippet}</small>}</span>
        </button>
        {'size' in item && <button aria-label={t('download') + ' ' + item.name} onClick={async () => {
          try {
            const result = await window.hypertask.hyperBots.saveProjectFile({ projectId, name: item.name });
            if (!result.ok) fail(true);
          } catch { fail(true); }
        }}><Download /></button>}
      </div>)}
    </div>
    {rows && selected && rows.includes(selected) && text !== undefined && (text ? preview(text) : <p>{t('emptyPage')}</p>)}
  </div>;
}
