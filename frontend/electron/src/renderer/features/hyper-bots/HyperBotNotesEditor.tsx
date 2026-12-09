import { useTr } from '@/i18n';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Plus, Undo2 } from 'lucide-react';
import {
  HYPER_BOT_BRAIN_INDEX, HYPER_BOT_BRAIN_KINDS, HYPER_BOT_NOTE_LENGTH, HyperBotBrainArea,
  type HyperBotBrainKind, type HyperBotNotesView,
} from '@shared/HyperBotNotes';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

/** "- [Title](memory/work.md): summary" lines of an index, by area path. */
function indexEntries(index: string) {
  const entries = new Map<string, { title: string; summary: string }>();
  for (const line of index.split(/\r?\n/u)) {
    const match = /^- \[([^\]\r\n]{1,80})\]\(((?:memory|soul)\/[a-z0-9-]+\.md)\)(?:\s*[:—–-]\s*(.*))?$/u.exec(line.trimEnd());
    if (match) entries.set(match[2]!, { title: match[1]!.trim(), summary: (match[3] ?? '').trim() });
  }
  return entries;
}
const titleOf = (area: string) => { const words = area.replace(/-/gu, ' '); return words.charAt(0).toUpperCase() + words.slice(1); };

/**
 * The bot's brain, as files in its Files library: MEMORY.md and SOUL.md are indexes that point to the area files in the
 * memory and soul folders. The owner edits one file at a time; drafts of other files are kept while switching.
 */
export function HyperBotNotesEditor({ botId }: { botId: string }) {
  const { tr } = useTr();
  const [view, setView] = useState<HyperBotNotesView>();
  const [selected, setSelected] = useState<string>(HYPER_BOT_BRAIN_INDEX.memory);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [notice, setNotice] = useState('');
  const [adding, setAdding] = useState<HyperBotBrainKind>();
  const [areaName, setAreaName] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const editorId = useId();
  const file = view?.files.find(entry => entry.path === selected);
  const text = drafts[selected] ?? file?.content ?? '';
  const dirtyPaths = useMemo(() => Object.keys(drafts).filter(path => drafts[path] !== view?.files.find(entry => entry.path === path)?.content), [drafts, view]);
  const dirty = dirtyPaths.includes(selected);
  const latest = useRef({ dirty: dirtyPaths.length > 0, busy, revision: view?.revision, view, drafts, dirtyPaths });
  latest.current = { dirty: dirtyPaths.length > 0, busy, revision: view?.revision, view, drafts, dirtyPaths };
  const request = useRef(0);
  const reloadAfter = useRef(false);
  const api = typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots;
  const accept = (value: HyperBotNotesView, keep?: Record<string, string>) => {
    setView(value); setDrafts(keep ?? {}); setError(''); setStale(false);
    setSelected(current => value.files.some(entry => entry.path === current) ? current : HYPER_BOT_BRAIN_INDEX.memory);
  };
  const load = useCallback(async (force = false) => {
    const id = ++request.current;
    try {
      const result = await api?.notes({ botId });
      if (id !== request.current) return;
      if (!result?.ok) { setError(result?.message ?? 'hyperBots.notes.unavailable'); return; }
      // Drafts of files that did not change on disk stay (only those that really differ from the file); Save then works
      // against the new revision. Without `force`, a change to a file being edited asks for a reload; a reload drops only
      // the drafts of files that changed.
      const { view: shown, drafts: kept, dirtyPaths: editing } = latest.current;
      const content = (files: HyperBotNotesView['files'] | undefined, path: string) => files?.find(entry => entry.path === path)?.content;
      const unchanged = editing.filter(path => content(shown?.files, path) === content(result.value.files, path));
      if (!force && unchanged.length < editing.length) { setStale(true); return; }
      accept(result.value, Object.fromEntries(unchanged.map(path => [path, kept[path]!])));
    } catch { if (id === request.current) setError('hyperBots.notes.loadError'); }
  }, [api, botId]);
  useEffect(() => {
    void load();
    const off = api?.onEvent?.(event => {
      if ((event.type !== 'memory' && event.type !== 'personalization') || event.botId !== botId) return;
      // A change while a save runs is read once the save is done.
      if (latest.current.busy) reloadAfter.current = true;
      else void load();
    });
    return () => { request.current++; off?.(); };
  }, [api, botId, load]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => { setConfirmRemove(false); }, [selected]);

  /** Runs one change; the other files' drafts stay when the change leaves them as they were. */
  const change = async (run: (revision: string) => ReturnType<NonNullable<typeof api>['notes']>, done: string, committed: string | null, select?: string) => {
    if (!api || !view || busy) return false;
    request.current++;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await run(view.revision);
      if (!result.ok) { setError(result.message); return false; }
      const kept = committed !== null ? Object.fromEntries(Object.entries(drafts).filter(([path, draft]) => path !== committed &&
        draft !== result.value.files.find(entry => entry.path === path)?.content && result.value.files.some(entry => entry.path === path))) : undefined;
      accept(result.value, kept);
      if (select) setSelected(select);
      setNotice(done);
      return true;
    } catch { setError('hyperBots.notes.saveError'); return false; }
    finally {
      setBusy(false);
      if (reloadAfter.current) { reloadAfter.current = false; void load(); }
    }
  };
  const info = useMemo(() => {
    const parts = selected.split('/');
    if (parts.length === 1) return { kind: selected === HYPER_BOT_BRAIN_INDEX.soul ? 'soul' as const : 'memory' as const };
    const kind = parts[0] as HyperBotBrainKind;
    const entry = indexEntries(view?.files.find(row => row.path === HYPER_BOT_BRAIN_INDEX[kind])?.content ?? '').get(selected);
    return { kind, area: parts[1]!.slice(0, -3), entry };
  }, [selected, view]);
  const areaValid = HyperBotBrainArea.safeParse(areaName).success;
  const areaPath = adding ? adding + '/' + areaName + '.md' : '';
  const areaTaken = Boolean(adding && view?.files.some(entry => entry.path === areaPath));

  return <div className="hb-notes">
    <p className="hb-notes__intro">{tr('hyperBots.notes.intro')}</p>
    {!view && !error && <p role="status" className="panel-empty">{tr('hyperBots.notes.loading')}</p>}
    {error && <p className="card__error" role="alert">{tr(error)}</p>}
    {notice && <p className="panel-empty" role="status">{tr(notice)}</p>}
    {stale && <p role="status" className="card__error">{tr('hyperBots.notes.stale')}</p>}
    {view && <>
      {HYPER_BOT_BRAIN_KINDS.map(kind => <div key={kind} className="hb-notes__group" role="group" aria-label={tr('hyperBots.notes.' + kind)}>
        <span className="hb-notes__label">{tr('hyperBots.notes.' + kind)}</span>
        <div className="hb-notes__chips">
          {view.files.filter(entry => entry.path === HYPER_BOT_BRAIN_INDEX[kind] || entry.path.startsWith(kind + '/')).map(entry => {
            const name = entry.path.includes('/') ? entry.path.slice(kind.length + 1) : entry.path;
            return <button key={entry.path} type="button" className={cn('hb-notes__chip', !entry.path.includes('/') && 'is-index')} aria-pressed={selected === entry.path}
              aria-controls={editorId} disabled={busy} onClick={() => setSelected(entry.path)}>
              <bdi dir="ltr">{name}</bdi>{dirtyPaths.includes(entry.path) && <span className="hb-notes__dirty" aria-label={tr('hyperBots.notes.unsaved')} />}
            </button>;
          })}
          <button type="button" className="hb-notes__chip is-add" disabled={busy} aria-expanded={adding === kind}
            onClick={() => { setAdding(adding === kind ? undefined : kind); setAreaName(''); }}><Plus aria-hidden="true" />{tr('hyperBots.notes.newArea')}</button>
        </div>
      </div>)}
      {adding && <form className="hb-notes__new" onSubmit={event => {
        event.preventDefault();
        if (!areaValid || areaTaken) return;
        void change(revision => api!.saveNotes({ botId, revision, path: areaPath, content: '# ' + titleOf(areaName) + '\n' }), 'hyperBots.notes.created', areaPath, areaPath)
          .then(ok => { if (ok) { setAdding(undefined); setAreaName(''); } });
      }}>
        <label>{tr('hyperBots.notes.areaName', { namedArgs: { folder: adding } })}
          <Input value={areaName} dir="ltr" maxLength={40} autoFocus disabled={busy} placeholder={adding === 'soul' ? 'words-he' : 'work'}
            aria-invalid={Boolean(areaName) && (!areaValid || areaTaken)} onChange={event => setAreaName(event.target.value.toLowerCase().replace(/[\s_]+/gu, '-'))} />
        </label>
        <p className="hb-notes__hint">{areaTaken ? tr('hyperBots.notes.areaTaken') : tr('hyperBots.notes.areaHelp')}</p>
        <div className="hb-file-actions">
          <Button type="submit" size="sm" disabled={busy || !areaValid || areaTaken}>{tr('hyperBots.notes.create')}</Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setAdding(undefined)}>{tr('button.cancel')}</Button>
        </div>
      </form>}
      <label htmlFor={editorId}>
        <span className="hb-notes__file"><bdi dir="ltr">{selected}</bdi>{info.entry?.title && <span className="hb-notes__title">{info.entry.title}</span>}</span>
        <span className="hb-notes__hint">{info.area ? info.entry?.summary || tr('hyperBots.notes.areaHint') : tr('hyperBots.notes.indexHint', { namedArgs: { folder: info.kind } })}</span>
      </label>
      <Textarea id={editorId} value={text} rows={10} maxLength={HYPER_BOT_NOTE_LENGTH} disabled={busy || !file}
        onChange={event => setDrafts(current => ({ ...current, [selected]: event.target.value }))} />
      <div className="hb-file-actions">
        <Button type="button" size="sm" disabled={!dirty || stale || busy}
          onClick={() => void change(revision => api!.saveNotes({ botId, revision, path: selected, content: text }), 'hyperBots.common.saved', selected)}>{tr('hyperBots.notes.save')}</Button>
        {confirmRemove ? <>
          <span className="hb-notes__hint">{info.area ? tr('hyperBots.notes.confirmDelete', { namedArgs: { path: selected } }) : tr('hyperBots.notes.confirmRebuild', { namedArgs: { path: selected } })}</span>
          <Button type="button" size="sm" variant="destructive" disabled={busy}
            onClick={() => void change(revision => api!.removeNote({ botId, revision, path: selected }), info.area ? 'hyperBots.notes.deleted' : 'hyperBots.notes.rebuilt', selected,
              info.area ? HYPER_BOT_BRAIN_INDEX[info.kind] : undefined)}>{info.area ? tr('hyperBots.notes.delete') : tr('hyperBots.notes.rebuild')}</Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmRemove(false)}>{tr('hyperBots.common.keep')}</Button>
        </> : <Button type="button" size="sm" variant="ghost" disabled={busy || stale || dirty || !file} onClick={() => setConfirmRemove(true)}>
          {info.area ? tr('hyperBots.notes.delete') : tr('hyperBots.notes.rebuild')}</Button>}
        <Button type="button" size="sm" variant="outline" disabled={!view.canUndo || dirtyPaths.length > 0 || stale || busy}
          onClick={() => void change(revision => api!.undoNotes({ botId, revision }), 'hyperBots.notes.undone', null)}><Undo2 className="hyper-mirror-icon" aria-hidden="true" />{tr('hyperBots.notes.undo')}</Button>
        {(stale || error) && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void load(true)}>{tr('hyperBots.notes.reload')}</Button>}
      </div>
    </>}
    {!view && error && <Button type="button" size="sm" variant="ghost" onClick={() => void load(true)}>{tr('hyperBots.notes.reload')}</Button>}
  </div>;
}
