import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowLeft, ArrowUp, FileCheck2, Users, Grid2X2, Flag, PenLine, Presentation, BookOpen, Box, ChartNoAxesCombined, CircleCheckBig,
  Clock3, Coffee, Heart, LayoutGrid, Leaf, Link2, LoaderCircle, Moon, Music, Pencil, Plane, Plus,
  Sparkles, Square, Sun, Target, Trash2, Wallet, Zap,
} from 'lucide-react';
import type { UserProfilePB } from '@shared/protobuf/hyper-user/user_profile_pb';
import { parseHyperApp, type HyperAppInfo, type HyperAppProgram } from '@shared/HyperAppProgram';
import { useTr } from '@/i18n';
import { useHomeStore } from '@/features/home/home-store';
import { useHyperUnsavedGuard } from '@/features/tabs/HyperTabGuards';
import { hyperReadShelf, hyperReviseAppData, type HyperSavedApp } from './HyperAppShelf';
import { useHyperAppProjects } from './useHyperAppProjects';
import { HyperAppRuntime } from './HyperAppRuntime';
import { hyperTemplates, hyperTemplateSource } from './HyperAppTemplates';
import { useHyperAppModels } from './HyperAppModels';
import './HyperApps.css';
import './HyperAppOffice.css';

const icons = { sun: Sun, moon: Moon, pulse: Activity, book: BookOpen, leaf: Leaf, bolt: Zap, chart: ChartNoAxesCombined,
  wallet: Wallet, check: CircleCheckBig, clock: Clock3, coffee: Coffee, target: Target, plane: Plane, music: Music, heart: Heart, box: Box,
  doc: FileCheck2, users: Users, grid: Grid2X2, flag: Flag, pen: PenLine, meeting: Presentation };

function HyperAppIcon({ icon, color }: Pick<HyperAppInfo, 'icon' | 'color'>) {
  const Icon = icons[icon];
  return <span className="ha-icon" data-color={color}><Icon strokeWidth={1.8} /></span>;
}

function HyperAppLauncher({ apps, open, create }: {
  apps: HyperSavedApp[]; open: (item: HyperSavedApp) => void; create: (source?: string) => void;
}) {
  const { tr } = useTr();
  const [query, setQuery] = useState('');
  const visible = apps.map(item => ({ item, program: parseHyperApp(item.source) }))
    .filter(({ program }) => program.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return <div className="ha-home">
    <div className="ha-sky" aria-hidden="true" />
    <div className="ha-shelf">
      <header className="ha-row">
        <h1 className="grow">{tr('hyperWorkspace.sidebar.apps')}</h1>
        {apps.length > 5 && <input type="search" aria-label={tr('hyperApps.find')} placeholder={tr('hyperApps.find')} value={query} onChange={e => setQuery(e.target.value)} />}
      </header>
      <div className="ha-grid">
        {visible.map(({ item, program }) => <button key={item.id} onClick={() => open(item)} title={program.subtitle}>
          <HyperAppIcon {...program} /><span>{item.projectId && <Link2 className="inline me-1" />}<bdi>{program.name}</bdi></span>
        </button>)}
        <button onClick={() => create()}><span className="ha-icon ha-add"><Plus /></span><span>{tr('hyperApps.create')}</span></button>
      </div>
      <div className="ha-templates">
        <h2>{tr('hyperApps.templates')}</h2>
        <div>{hyperTemplates.map(template => <button className="ha-row" key={template.id}
          aria-label={tr('hyperApps.' + template.id)} onClick={() => create(hyperTemplateSource(template, tr))}>
          <HyperAppIcon {...template} /><span><strong>{tr('hyperApps.' + template.id)}</strong>
            <small>{tr('hyperApps.' + template.id + 'Hint')}</small></span>
        </button>)}</div>
      </div>
    </div>
  </div>;
}

export function HyperAppsPage({ userProfile }: { userProfile?: UserProfilePB | null }) {
  const { tr } = useTr();
  const workspaceId = useHomeStore(s => s.workspaceSetting?.workspaceId);
  const prefix = 'hypertask.apps.v1.' + JSON.stringify([userProfile?.userAuthType, userProfile?.id.toString(), workspaceId]) + '.';
  if (!userProfile || !workspaceId) return <p role="status" className="p-6">{tr('hyperApps.loading')}</p>;
  return <HyperAppWorkspace key={prefix} prefix={prefix} />;
}

function HyperAppWorkspace({ prefix }: { prefix: string }) {
  const { tr } = useTr();
  const [shelf, setShelf] = useState(() => hyperReadShelf(prefix));
  const [failed, setFailed] = useState(false);
  const [active, select] = useState<{ app: HyperSavedApp; template?: boolean }>();
  function persist(app: HyperSavedApp, remove = false) {
    try {
      if (remove) localStorage.removeItem(prefix + app.id);
      else localStorage.setItem(prefix + app.id, JSON.stringify(app));
      setFailed(false);
      return true;
    } catch { setFailed(true); return false; }
  }
  function home() { select(undefined); setFailed(false); setShelf(hyperReadShelf(prefix)); }
  return <div className="hyper-apps">
    {(failed || shelf.failed) && <div role="alert">{tr(failed ? 'hyperApps.storageFailed' : 'hyperApps.readFailed')}</div>}
    {active ? <HyperAppStudio initial={active.app} template={active.template} home={home} persist={persist} /> :
      <HyperAppLauncher apps={shelf.apps} open={app => select({ app })}
        create={(source = '') => select({ app: { id: crypto.randomUUID(), createdAt: Date.now(), source, data: {}, history: [] }, template: !!source })} />}
  </div>;
}

function HyperAppStudio({ initial, template, home, persist }: {
  initial: HyperSavedApp; template?: boolean; home: () => void; persist: (app: HyperSavedApp, remove?: boolean) => boolean;
}) {
  const { tr } = useTr();
  const [saved, setSaved] = useState(template ? { ...initial, source: '' } : initial);
  const [app, setApp] = useState(initial);
  const [editing, edit] = useState(!!template || !initial.source);
  const [deleting, confirmDelete] = useState(false);
  const [text, setText] = useState('');
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<HyperAppProgram>();
  const [repairing, setRepairing] = useState(false);
  const run = useRef<string | undefined>(undefined);
  const transcript = useRef<HTMLDivElement>(null);
  const project = useHyperAppProjects(app.projectId);
  const current = useMemo(() => app.source ? parseHyperApp(app.source) : undefined, [app.source]);
  const program = preview ?? current;
  const needsBuild = !!program && program.widgets.some(w => w.name === 'HyperProject') !== !!app.projectId;
  const busy = !!pending;
  const models = useHyperAppModels(busy);
  useHyperUnsavedGuard(busy || app !== saved || !!text);

  function abort() {
    const id = run.current;
    run.current = undefined;
    if (id) void window.hypertask.hyperApps.cancel(id).catch(() => {});
  }
  useEffect(() => abort, []);
  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [pending, error, editing, app.history]);

  async function build() {
    const request = text.trim();
    if (!request || run.current || !models.ready) return;
    const api = window.hypertask.hyperApps;
    const id = crypto.randomUUID();
    run.current = id;
    setText(''); setError(''); setPending(request); setRepairing(false);
    const off = api.onProgress(update => {
      if (update.id !== run.current) return;
      setRepairing(update.repairing);
      try { setPreview(parseHyperApp(update.source, true)); } catch { /* Hold the last complete widget while the next one streams. */ }
    });
    try {
      const result = await api.build({ request, id, transport: models.transport, linked: !!app.projectId, previous: app.source || undefined });
      if (run.current !== id) return;
      if (!result.ok) throw new Error(models.transport.kind === 'endpoint' ? tr('hyperSettings.models.buildFailed') : result.message);
      const next = parseHyperApp(result.value);
      const data = current ? hyperReviseAppData(app.data, current, next) : app.data;
      if (!data) throw new Error(tr('hyperApps.logConflict'));
      const answer = next.name + ' · ' + next.subtitle;
      setApp({ ...app, data, source: next.source, history: [...app.history, { request, answer }].slice(-20) });
    } catch (reason) {
      if (run.current === id) { setText(request); setError((reason as Error).message); }
    } finally {
      off();
      if (run.current === id) { run.current = undefined; setPending(''); setPreview(undefined); }
    }
  }

  function change(key: string, value: unknown) {
    const next = { ...app, data: { ...app.data, [key]: value } };
    setApp(next);
    if (!editing && persist(next)) setSaved(next);
  }
  function cancel() {
    abort();
    if (!saved.source) return home();
    setApp(saved); edit(false); setText(''); setError(''); setPending(''); setPreview(undefined);
  }
  const phase = tr(repairing ? 'hyperApps.repair' : 'hyperApps.building');
  return <div className="ha-studio" data-color={program?.color ?? 'ocean'}>
    <header className="ha-row ha-toolbar">
      <button onClick={editing ? cancel : home}><ArrowLeft className="rtl:rotate-180" />{editing && saved.source ? tr('hyperApps.cancel') : tr('hyperWorkspace.sidebar.apps')}</button>
      <span className="grow" />
      {editing ? <>
        <span className="ha-muted">{tr('hyperApps.local')}</span>
        <button className="ha-solid" disabled={busy || !app.source || needsBuild} onClick={() => {
          if (persist(app)) { setSaved(app); edit(false); setText(''); setError(''); }
        }}>{tr('hyperApps.saveApp')}</button>
      </> : deleting ? <>
        <strong>{tr('hyperApps.confirm')}</strong>
        <button onClick={() => confirmDelete(false)}>{tr('hyperApps.cancel')}</button>
        <button className="text-destructive" onClick={() => { if (persist(app, true)) home(); }}>{tr('hyperApps.delete')}</button>
      </> : <>
        <button aria-label={tr('hyperApps.delete')} onClick={() => confirmDelete(true)}><Trash2 /></button>
        <button onClick={() => edit(true)}><Pencil />{tr('hyperApps.editApp')}</button>
      </>}
    </header>
    <div className="ha-body">
      {editing && <aside className="ha-chat">
        <h2 className="ha-row"><Sparkles />{tr('hyperApps.builder')}</h2>
        <div className="ha-thread" ref={transcript} role="log">
          <p>{tr(template && !saved.source ? 'hyperApps.templateIntro' : 'hyperApps.intro')}</p>
          {app.history.map(({ request, answer }, i) => <div key={i}>
            <p className="ha-bubble" dir="auto">{request}</p><p dir="auto">{answer}</p>
          </div>)}
          {busy && <><p className="ha-bubble" dir="auto">{pending}</p><p className="ha-row"><LoaderCircle className="animate-spin" />{phase}</p></>}
          {error && <p role="alert">{error}</p>}
        </div>
        <label className="ha-row"><Link2 />
          <select className="grow" aria-label={tr('hyperApps.chooseProject')} disabled={busy} value={app.projectId ?? ''}
            onChange={e => setApp({ ...app, projectId: e.target.value || undefined })}>
            <option value="">{tr('hyperApps.standalone')}</option>
            {app.projectId && !project.project && <option value={app.projectId}>{tr('hyperApps.unavailable')}</option>}
            {project.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {needsBuild && !busy && <small>{tr('hyperApps.rebuild')}</small>}
        {project.error && <small role="alert">{project.error}</small>}
        <div className="ha-composer">
          <textarea autoFocus dir="auto" rows={3} value={text} maxLength={4000} disabled={busy}
            placeholder={tr(template && !saved.source ? 'hyperApps.adapt' : app.source ? 'hyperApps.revise' : 'hyperApps.describe')} aria-label={tr('hyperApps.describe')}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void build(); } }} />
          <div className="ha-row">
            {models.picker}
            {busy ? <button aria-label={tr('hyperApps.stop')} onClick={() => {
              abort(); setText(pending); setPending(''); setPreview(undefined);
            }}><Square /></button> :
              <button className="ha-solid" aria-label={tr('hyperApps.send')} disabled={!text.trim() || !models.ready} onClick={build}><ArrowUp /></button>}
          </div>
        </div>
        <small className="ha-muted">{models.privacy}</small>
      </aside>}
      <main className="ha-preview">
        {program ? <div className="ha-product">
          <header className="ha-row">
            <HyperAppIcon {...program} />
            <div><h1 dir="auto">{program.name}</h1><p dir="auto">{program.subtitle}</p></div>
          </header>
          <HyperAppRuntime key={program.source} program={program} session={{ project, data: preview ? {} : app.data, change }} streaming={busy} />
        </div> : <div className="ha-placeholder">
          {busy ? <LoaderCircle className="animate-spin" /> : <LayoutGrid />}
          <h2>{busy ? phase : tr('hyperApps.preview')}</h2>
          <p>{tr('hyperApps.previewHint')}</p>
        </div>}
      </main>
    </div>
  </div>;
}
