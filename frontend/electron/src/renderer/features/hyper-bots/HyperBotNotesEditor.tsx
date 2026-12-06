import { useTr } from '@/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { HYPER_BOT_NOTE_LENGTH, type HyperBotNotesContent, type HyperBotNotesView } from '@shared/HyperBotNotes';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

const contentOf = ({ memory, soul }: HyperBotNotesView) => ({ memory, soul });

export function HyperBotNotesEditor({ botId }: { botId: string }) {
  const { tr } = useTr();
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
      if (!result?.ok) { setError(result?.message ?? 'hyperBots.notes.unavailable'); return; }
      if (!force && latest.current.dirty) setStale(result.value.revision !== latest.current.revision);
      else accept(result.value);
    } catch { if (id === request.current) setError('hyperBots.notes.loadError'); }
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
      if (result.ok) { accept(result.value); setNotice(undo ? 'hyperBots.notes.undone' : 'hyperBots.common.saved'); }
      else setError(result.message);
    } catch { setError('hyperBots.notes.saveError'); }
    finally { setBusy(false); }
  };

  return <div className="hb-notes">
    {!view && !error && <p role="status" className="panel-empty">{tr('hyperBots.notes.loading')}</p>}
    {error && <p className="card__error" role="alert">{tr(error)}</p>}
    {notice && <p className="panel-empty" role="status">{tr(notice)}</p>}
    {stale && <p role="status" className="card__error">{tr('hyperBots.notes.stale')}</p>}
    {draft && <>
      <label><bdi dir="ltr">MEMORY.md</bdi><Textarea value={draft.memory} rows={6} maxLength={HYPER_BOT_NOTE_LENGTH} disabled={busy}
        onChange={event => setDraft({ ...draft, memory: event.target.value })} /></label>
      <label><bdi dir="ltr">SOUL.md</bdi><Textarea value={draft.soul} rows={5} maxLength={HYPER_BOT_NOTE_LENGTH} disabled={busy}
        onChange={event => setDraft({ ...draft, soul: event.target.value })} /></label>
      <div className="hb-file-actions">
        <Button type="button" size="sm" disabled={!dirty || stale || busy} onClick={() => void change(false)}>{tr('hyperBots.notes.save')}</Button>
        <Button type="button" size="sm" variant="outline" disabled={!view?.canUndo || dirty || stale || busy} onClick={() => void change(true)}><Undo2 className="hyper-mirror-icon" aria-hidden="true" />{tr('hyperBots.notes.undo')}</Button>
        {(stale || error) && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void load(true)}>{tr('hyperBots.notes.reload')}</Button>}
      </div>
    </>}
    {!draft && error && <Button type="button" size="sm" variant="ghost" onClick={() => void load(true)}>{tr('hyperBots.notes.reload')}</Button>}
  </div>;
}
