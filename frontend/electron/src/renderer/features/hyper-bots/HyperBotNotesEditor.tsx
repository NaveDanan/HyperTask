import { useCallback, useEffect, useRef, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { HYPER_BOT_NOTE_LENGTH, type HyperBotNotesContent, type HyperBotNotesView } from '@shared/HyperBotNotes';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

const contentOf = ({ memory, soul }: HyperBotNotesView) => ({ memory, soul });

export function HyperBotNotesEditor({ botId }: { botId: string }) {
  const [view, setView] = useState<HyperBotNotesView>();
  const [draft, setDraft] = useState<HyperBotNotesContent>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [notice, setNotice] = useState('');
  const dirty = Boolean(draft && view && (draft.soul !== view.soul || draft.memory !== view.memory));
  const latest = useRef({ dirty, busy, revision: view?.revision });
  latest.current = { dirty, busy, revision: view?.revision };
  const request = useRef(0);
  const api = typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots;
  const accept = (value: HyperBotNotesView) => {
    setView(value); setDraft(contentOf(value)); setError(''); setStale(false);
  };
  const load = useCallback(async (force = false) => {
    const id = ++request.current;
    try {
      const result = await api?.notes({ botId });
      if (id !== request.current) return;
      if (!result?.ok) { setError(result?.message ?? 'Memory & Soul is unavailable.'); return; }
      if (!force && latest.current.dirty) setStale(result.value.revision !== latest.current.revision);
      else accept(result.value);
    } catch { if (id === request.current) setError('Memory & Soul could not be loaded.'); }
  }, [api, botId]);
  useEffect(() => {
    void load();
    const off = api?.onEvent?.(event => {
      if ((event.type === 'memory' || event.type === 'personalization') && event.botId === botId && !latest.current.busy) void load();
    });
    return () => { request.current++; off?.(); };
  }, [api, botId, load]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const change = async (undo: boolean) => {
    if (!api || !view || !draft || busy) return;
    request.current++;
    setBusy(true); setError(''); setNotice('');
    const target = { botId, revision: view.revision };
    try {
      const result = await (undo ? api.undoNotes(target) : api.saveNotes({ ...target, content: draft }));
      if (result.ok) { accept(result.value); setNotice(undo ? 'Last update undone.' : 'Saved.'); }
      else setError(result.message);
    } catch { setError('Memory & Soul could not be saved.'); }
    finally { setBusy(false); }
  };

  return <div className="hb-notes">
    {!view && !error && <p role="status" className="panel-empty">Loading Memory &amp; Soul…</p>}
    {error && <p className="card__error" role="alert">{error}</p>}
    {notice && <p className="panel-empty" role="status">{notice}</p>}
    {stale && <p role="status" className="card__error">The files changed while you were editing. Reload before saving.</p>}
    {draft && <>
      <label>MEMORY.md<Textarea value={draft.memory} rows={6} maxLength={HYPER_BOT_NOTE_LENGTH} disabled={busy}
        onChange={event => setDraft({ ...draft, memory: event.target.value })} /></label>
      <label>SOUL.md<Textarea value={draft.soul} rows={5} maxLength={HYPER_BOT_NOTE_LENGTH} disabled={busy}
        onChange={event => setDraft({ ...draft, soul: event.target.value })} /></label>
      <div className="hb-file-actions">
        <Button type="button" size="sm" disabled={!dirty || stale || busy} onClick={() => void change(false)}>Save changes</Button>
        <Button type="button" size="sm" variant="outline" disabled={!view?.canUndo || dirty || stale || busy} onClick={() => void change(true)}><Undo2 aria-hidden="true" />Undo last update</Button>
        {(stale || error) && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void load(true)}>Reload files</Button>}
      </div>
    </>}
    {!draft && error && <Button type="button" size="sm" variant="ghost" onClick={() => void load(true)}>Reload files</Button>}
  </div>;
}
