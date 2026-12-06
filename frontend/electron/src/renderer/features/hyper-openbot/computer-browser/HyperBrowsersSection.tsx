// Adapted from OpenBot settings/browsers and lib/recorder queries/mutations.
// Copyright (c) 2026 CopilotKit. MIT.
import { useEffect, useState } from 'react';
import { HyperRecorder } from './HyperRecorder';
import { Button } from '@/components/ui/button';
import { hyperOpenBotRequest } from '../transport';
import { useTr, useI18nStore } from '@/i18n';
interface HyperConnection { id: string; label: string; recording: boolean; lastUsedAt: string | null }
export default function HyperBrowsersSection({path, embedded = false}: {path?:string; embedded?:boolean}) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const match=path ? /^\/settings\/browsers\/([^/?#]+)/.exec(path) : null;
  const [selected,setSelected]=useState<string|undefined>(()=>{try{return match?decodeURIComponent(match[1]):undefined;}catch{return undefined;}});

  const [rows, setRows] = useState<HyperConnection[]>(); const [error, setError] = useState('');
  const [target, setTarget] = useState<HyperConnection>(); const [busy, setBusy] = useState(false);
  async function read() { const value = await hyperOpenBotRequest<{ connections: HyperConnection[] }>('/api/recorder/connections'); setRows(value.connections); }
  useEffect(() => { let active = true; let timer: ReturnType<typeof setTimeout>;
    async function poll() { try { const value = await hyperOpenBotRequest<{ connections: HyperConnection[] }>('/api/recorder/connections'); if (active) { setRows(value.connections); setError(''); } } catch { if (active) setError(tr('hyperOpenBot.browser.listFailed')); } finally { if (active) timer = setTimeout(() => void poll(), 10000); } }
    void poll(); return () => { active = false; clearTimeout(timer); };
  }, []);
  async function revoke() { if (!target) return; setBusy(true); try { await hyperOpenBotRequest(`/api/recorder/connections/${encodeURIComponent(target.id)}`, 'DELETE'); await read(); setTarget(undefined); } catch { setError(tr('hyperOpenBot.browser.disconnectFailed')); } finally { setBusy(false); } }
  return <section className={embedded ? 'flex flex-col gap-4' : 'mx-auto flex w-full max-w-3xl flex-col gap-4 p-6'}><h2 className="text-lg font-semibold">{tr('hyperOpenBot.browser.connectedBrowsers')}</h2>
    {error && <p role="alert" className="text-destructive">{error}</p>}{!rows && !error && <p role="status">{tr('hyperOpenBot.browser.loadingBrowsers')}</p>}
    {rows?.length === 0 && <p>{tr('hyperOpenBot.browser.noBrowsersConnected')}</p>}
    {rows?.filter(row=>!selected||row.id===selected).map(row => <div key={row.id} className="flex items-center gap-3 rounded-lg border p-4"><span className="flex-1">{row.label || tr('hyperOpenBot.browser.browser')}<span className="block text-xs text-muted-foreground">{row.recording ? tr('hyperOpenBot.browser.recordingNow') : row.lastUsedAt ? tr('hyperOpenBot.browser.lastUsed', { namedArgs: { date: new Date(row.lastUsedAt).toLocaleString(locale) } }) : tr('hyperOpenBot.browser.notUsedYet')}</span></span><Button variant="outline" onClick={() => setTarget(row)}>{tr('hyperOpenBot.browser.disconnectEllipsis')}</Button></div>)}
    {selected && <><Button variant="outline" onClick={()=>setSelected(undefined)}>{tr('hyperOpenBot.browser.backToBrowsers')}</Button>{rows&&!rows.some(row=>row.id===selected)&&<p>{tr('hyperOpenBot.browser.browserDisconnected')}</p>}</>}<HyperRecorder />
    {target && <div role="alertdialog" aria-label={tr('hyperOpenBot.browser.disconnectBrowser')} className="rounded-lg border p-4"><p>{tr('hyperOpenBot.browser.disconnectDescription', { namedArgs: { browser: target.label || tr('hyperOpenBot.browser.thisBrowser') } })}</p><Button variant="outline" disabled={busy} onClick={() => setTarget(undefined)}>{tr('hyperOpenBot.browser.cancel')}</Button><Button disabled={busy} onClick={() => void revoke()}>{tr('hyperOpenBot.browser.disconnect')}</Button></div>}
  </section>;
}
