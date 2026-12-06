// Adapted from OpenBot lib/recorder queries/mutations and settings/browsers. Copyright (c) 2026 CopilotKit. MIT.
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { hyperOpenBotRequest } from '../transport';
import { findRecorderHere, sendConnectCode, sendRecorderPage, askConnectWait, connectRefusalSentence, CONFIRM_WINDOW_MS, type RecorderHere } from './HyperRecorderBridge';
import { useTr, useI18nStore } from '@/i18n';
export type HyperRecordingsPage = { recordings: { id: string; title: string | null; recordedAt: string; ended: string; reason: string | null }[]; nextCursor: string | null; unavailable?: string };
export const hyperReadRecordings = (cursor = '') => hyperOpenBotRequest<HyperRecordingsPage>(`/api/recorder/recordings${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
/** Refresh a loaded cursor chain atomically. A failed page must not erase later cached rows. */
export async function hyperRefreshRecordings(previous: HyperRecordingsPage[]): Promise<HyperRecordingsPage[]> {
  const loaded: HyperRecordingsPage[] = []; let cursor = '';
  for (let index = 0; index < Math.max(1, previous.length); index++) {
    const page = await hyperReadRecordings(cursor);
    if (page.unavailable) return [...loaded, { ...(previous[index] ?? page), unavailable: page.unavailable }, ...previous.slice(index + 1)];
    loaded.push(page); if (!page.nextCursor) break; cursor = page.nextCursor;
  }
  return loaded;
}
class HyperRecorderConnectRefusal extends Error {}
export async function hyperConnectRecorder(id: string) {
  const { code } = await hyperOpenBotRequest<{ code: string }>('/api/recorder/connect-codes', 'POST', { via: 'web' });
  const answer = await sendConnectCode(id, code);
  if (!answer.ok) throw new HyperRecorderConnectRefusal(connectRefusalSentence(answer.error, answer.retryAfterMs));
  return answer;
}
export function HyperRecorder() {
  const { tr, plural } = useTr();
  const locale = useI18nStore(state => state.locale);
  const [here, setHere] = useState<RecorderHere>(); const [title, setTitle] = useState(''); const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false);
  const [pages, setPages] = useState<HyperRecordingsPage[]>([]); const pagesRef = useRef(pages); pagesRef.current = pages;
  const revision = useRef(0);
  const readingHistory = useRef(false);
  const waiting = useRef<{ id: string; since: number } | null>(null);
  async function refreshHere() { const data = await hyperOpenBotRequest<{ extensionIds: string[] }>('/api/recorder/connections'); setHere(await findRecorderHere(data.extensionIds)); }
  useEffect(() => { let live = true; let timer: ReturnType<typeof setTimeout>;
    async function poll() { try {
      const data = await hyperOpenBotRequest<{ extensionIds: string[] }>('/api/recorder/connections'); const next = await findRecorderHere(data.extensionIds); if (!live) return; setHere(next);
      if (waiting.current) { const pending = waiting.current; const status = await askConnectWait(pending.id); if (!live) return; if (next.kind === 'connected') { waiting.current = null; setNotice(tr('hyperOpenBot.browser.browserConnected')); } else if (['cancelled', 'closed', 'none'].includes(status) || Date.now() - pending.since >= CONFIRM_WINDOW_MS) { waiting.current = null; setNotice(tr('hyperOpenBot.browser.connectionExpired')); } }
    } catch { if (live) setError(tr('hyperOpenBot.browser.recorderStatusFailed')); } finally { if (live) timer = setTimeout(() => void poll(), 2000); } }
    void poll(); return () => { live = false; clearTimeout(timer); };
  }, []);
  useEffect(() => { let live = true; let timer: ReturnType<typeof setTimeout>; async function poll() { const version = revision.current; try { if (readingHistory.current) return; const loaded = await hyperRefreshRecordings(pagesRef.current); if (live && version === revision.current) setPages(loaded); } catch { if (live && version === revision.current) setError(tr('hyperOpenBot.browser.recordingsFailed')); } finally { if (live) timer = setTimeout(() => void poll(), 10000); } } void poll(); return () => { live = false; clearTimeout(timer); }; }, []);
  async function act(action: () => Promise<unknown>) { if (busy) return; setBusy(true); setError(''); try { await action(); await refreshHere(); } catch (error) { setError(error instanceof HyperRecorderConnectRefusal ? error.message : tr('hyperOpenBot.browser.recorderRequestFailed')); } finally { setBusy(false); } }
  const connected = here?.kind === 'connected' ? here : undefined; const recording = connected?.state.phase === 'recording'; const last = pages.at(-1);
  const historyUnavailable = pages.some(page => page.unavailable);
  return <section className="space-y-3 rounded-lg border p-4"><h3 className="font-semibold">{tr('hyperOpenBot.browser.recorder')}</h3>{error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}{!here && <p>{tr('hyperOpenBot.browser.findingRecorder')}</p>}
    {here?.kind === 'unreachable' && <p>{tr('hyperOpenBot.browser.extensionUnavailable')}</p>}
    {here?.kind === 'absent' && <Button variant="outline" onClick={() => void window.hypertask.shell.openExternal(here.page)}>{tr('hyperOpenBot.browser.addRecorderInBrowser')}</Button>}
    {here?.kind === 'older' && <p>{tr('hyperOpenBot.browser.updateRecorder')}</p>}
    {here?.kind === 'unconnected' && <Button disabled={busy} onClick={() => void act(async () => { const since = Date.now(); const answer = await hyperConnectRecorder(here.id); if (answer.awaitingConfirmation) { waiting.current = { id: here.id, since }; setNotice(tr('hyperOpenBot.browser.confirmRecorder')); } })}>{tr('hyperOpenBot.browser.connectThisBrowser')}</Button>}
    {connected && <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void act(async () => { const answer = await sendRecorderPage(connected.id, recording ? { type: 'openbot.stop' } : { type: 'openbot.record', title: title.trim(), narrate: false }); if (!answer) throw new Error(tr('hyperOpenBot.browser.recorderUnresponsive')); if (!answer.ok) throw new Error(answer.error); }); }}><Input aria-label={tr('hyperOpenBot.browser.recorderTaskTitle')} maxLength={200} disabled={recording || busy} value={title} onChange={e => setTitle(e.target.value)} /><Button type="submit" disabled={busy || (!recording && !title.trim()) || ['starting', 'stopping'].includes(connected.state.phase)}>{recording ? tr('hyperOpenBot.browser.stopRecording') : tr('hyperOpenBot.browser.recordThisBrowser')}</Button><span>{tr(`hyperOpenBot.browser.phase.${connected.state.phase}`)} · {plural('hyperOpenBot.browser.actionsCountPlural', connected.state.actions, { namedArgs: { count: new Intl.NumberFormat(locale).format(connected.state.actions) } })}</span></form>}
    <h4>{tr('hyperOpenBot.browser.yourRecordings')}</h4>{pages.length === 0 && <p>{tr('hyperOpenBot.browser.loadingRecordings')}</p>}{pages.length > 0 && pages.every(page => !page.recordings.length) && !historyUnavailable && <p>{tr('hyperOpenBot.browser.noRecordingsYet')}</p>}{pages.flatMap(page => page.recordings).filter((row, index, all) => all.findIndex(other => other.id === row.id) === index).map(row => <article key={row.id} className="border-b py-2"><p dir="auto">{row.title || tr('hyperOpenBot.browser.untitledRecording')}</p><p>{new Date(row.recordedAt).toLocaleString(locale)} · {row.ended}</p>{row.reason && <p dir="auto">{row.reason}</p>}</article>)}{historyUnavailable && <p role="alert">{tr('hyperOpenBot.browser.historyUnavailable')}</p>}
    <Button variant="outline" disabled={busy} onClick={() => void act(async () => {
      if (readingHistory.current) return;
      readingHistory.current = true; const version = ++revision.current;
      try {
        const previous = pagesRef.current, tail = previous.at(-1);
        const next = previous.some(page => page.unavailable) || !tail?.nextCursor ? await hyperRefreshRecordings(previous) : [...previous, await hyperReadRecordings(tail.nextCursor)];
        if (version === revision.current) setPages(next);
      } finally { readingHistory.current = false; }
    })}>{historyUnavailable ? tr('hyperOpenBot.browser.retryRecordingHistory') : last?.nextCursor ? tr('hyperOpenBot.browser.showMoreRecordings') : tr('hyperOpenBot.browser.refreshRecordings')}</Button>
  </section>;
}
