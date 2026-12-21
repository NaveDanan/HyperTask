import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowLeft, ArrowUp, FileCheck2, Users, Grid2X2, Flag, PenLine, Presentation, BookOpen, Box, ChartNoAxesCombined, CircleCheckBig,
  Clock3, Coffee, Heart, LayoutGrid, Leaf, Link2, LoaderCircle, Moon, Music, Pencil, Plane, Plus,
  Sparkles, Square, Sun, Target, Trash2, Wallet, Zap,
} from 'lucide-react';
import type { UserProfilePB } from '@shared/protobuf/hyper-user/user_profile_pb';
import { parseHyperApp, type HyperAppInfo, type HyperAppProgram } from '@shared/HyperAppProgram';
import { useI18nStore, useTr } from '@/i18n';
import { HyperAppLanguage, hyperAppCaptions, hyperDetectAppLanguage, type HyperAppLocale } from './HyperAppLocale';
import { HyperAppEditor } from './HyperAppEditor';
import { hyperConnectApp, hyperLocalApp } from './HyperLocalApp';
import { useHyperAppFiles } from './useHyperAppFiles';
import { useHomeStore } from '@/features/home/home-store';
import { useHyperUnsavedGuard } from '@/features/tabs/HyperTabGuards';
import { hyperReadShelf, hyperReviseAppData, type HyperSavedApp } from './HyperAppShelf';
import { useHyperAppProjects } from './useHyperAppProjects';
import { HyperAppRuntime } from './HyperAppRuntime';
import { hyperTemplates, hyperTemplateSource } from './HyperAppTemplates';
import { useHyperAppModels } from './HyperAppModels';
import './HyperApps.css';
import './HyperAppOffice.css';
import './HyperAppResources.css';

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
  const visible = apps.map(item => {
    const original = parseHyperApp(item.source);
    return { item, original, program: item.locale ? hyperAppCaptions(original, item.locale) : original };
  }).filter(({ program, original }) => [program.name, original.name]
    .some(name => name.toLocaleLowerCase().includes(query.toLocaleLowerCase())));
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
    {active ? <HyperAppStudio scope={prefix + active.app.id} initial={active.app} template={active.template} home={home} persist={persist} /> :
      <HyperAppLauncher apps={shelf.apps} open={app => select({ app })}
        create={(source = '') => select({ app: { id: crypto.randomUUID(), createdAt: Date.now(), source, data: {}, history: [] }, template: !!source })} />}
  </div>;
}

function HyperAppStudio({ scope, initial, template, home, persist }: {
  scope: string; initial: HyperSavedApp; template?: boolean; home: () => void; persist: (app: HyperSavedApp, remove?: boolean) => boolean;
}) {
  const { tr } = useTr();
  const [saved, setSaved] = useState(template ? { ...initial, source: '' } : initial);
  const [app, setApp] = useState(initial);
  const [editing, edit] = useState(!!template || !initial.source);
  const files = useHyperAppFiles(scope, editing, !!initial.source && !template);
  const desktop = useI18nStore(s => s.locale);
  const [local, setLocal] = useState(true);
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
  const design = preview ?? current;
  const locale = app.locale ?? hyperDetectAppLanguage(design
    ? [design.name, design.subtitle, ...design.widgets.map(widget => widget.title)].join(' ') : text, desktop);
  const program = useMemo(() => design && hyperAppCaptions(design, locale), [design, locale]);
  const busy = !!pending;
  const models = useHyperAppModels(busy, !local && editing);
  useHyperUnsavedGuard(busy || app !== saved || !!text || files.dirty || files.working);

  function abort() {
    const id = run.current;
    run.current = undefined;
    if (id) void window.hypertask.hyperApps.cancel(id).catch(() => {});
  }
  useEffect(() => abort, []);
  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [pending, error, editing, app.history]);

  function revise(next: HyperAppProgram, request?: string, onDevice = local) {
    const data = current ? hyperReviseAppData(app.data, current, next) : app.data;
    if (!data) return false;
    const answer = [onDevice && tr('hyperApps.localDraft'), next.name, next.subtitle].filter(Boolean).join(' · ');
    setApp({ ...app, data, source: next.source,
      history: request ? [...app.history, { request, answer }].slice(-20) : app.history });
    setError('');
    return true;
  }
  function connect(projectId: string) {
    try {
      const next = current && hyperConnectApp(current, !!projectId, locale);
      setApp({ ...app, source: next?.source ?? '', projectId: projectId || undefined });
      setError('');
    } catch { setError(tr('hyperApps.checkFields')); }
  }
  function buildLocal() {
    const request = text.trim();
    if (!request || busy) return;
    try {
      const next = hyperLocalApp(request, locale, !!app.projectId, current);
      if (next.source === current?.source) return setError(tr('hyperApps.unchanged'));
      if (!revise(next, request, true)) return setError(tr('hyperApps.logConflict'));
      setText('');
    } catch { setError(tr('hyperApps.checkFields')); }
  }
  async function build() {
    if (local) return buildLocal();
    const request = text.trim();
    if (!request || run.current || !models.ready) return;
    const api = window.hypertask.hyperApps;
    const id = crypto.randomUUID();
    run.current = id;
    setText(''); setError(''); setPending(request); setRepairing(false);
    let off: (() => void) | undefined;
    try {
      off = api.onProgress(update => {
        if (update.id !== run.current) return;
        setRepairing(update.repairing);
        try {
          const next = parseHyperApp(update.source, true);
          // A header alone would replace the loader (or the last usable preview) with an empty app.
          if (next.widgets.length) setPreview(previous => previous?.source === next.source ? previous : next);
        } catch { /* Hold the last complete widget while the next one streams. */ }
      });
      const result = await api.build({ request, id, transport: models.transport, linked: !!app.projectId, previous: app.source || undefined,
        locale: app.locale });
      if (run.current !== id) return;
      if (!result.ok) throw new Error(tr('hyperSettings.models.buildFailed'));
      const next = parseHyperApp(result.value);
      if (!revise(next, request)) throw new Error(tr('hyperApps.logConflict'));
    } catch (reason) {
      if (run.current === id) { setText(request); setError((reason as Error).message); }
    } finally {
      off?.();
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
    files.reset();
    if (!saved.source) return home();
    setApp(saved); edit(false); setText(''); setError(''); setPending(''); setPreview(undefined);
  }
  const phase = tr(repairing ? 'hyperApps.repair' : 'hyperApps.building');
  return <div className="ha-studio" data-color={program?.color ?? 'ocean'} inert={files.working}>
    <header className="ha-row ha-toolbar">
      <button onClick={editing ? cancel : home}><ArrowLeft className="rtl:rotate-180" />{editing && saved.source ? tr('hyperApps.cancel') : tr('hyperWorkspace.sidebar.apps')}</button>
      <span className="grow" />
      {!deleting && <select aria-label={tr('hyperApps.language')} disabled={busy} value={app.locale ?? ''}
        onChange={event => {
          const next = { ...app, locale: (event.target.value || undefined) as HyperAppLocale | undefined };
          setApp(next);
          if (!editing && persist(next)) setSaved(next);
        }}>
        <option value="">{tr('hyperApps.autoLanguage')} · {locale === 'he' ? 'עברית' : 'English'}</option>
        <option value="he">עברית</option><option value="en-US">English</option>
      </select>}
      {editing ? <>
        <span className="ha-muted">{tr('hyperApps.local')}</span>
        <button className="ha-solid" disabled={busy || !app.source} onClick={async () => {
          if (await files.save({ commit: () => persist(app), rollback: () => persist(saved, !saved.source) })) {
            setSaved(app); edit(false); setText(''); setError('');
          }
        }}>{tr('hyperApps.saveApp')}</button>
      </> : deleting ? <>
        <strong>{tr('hyperApps.confirm')}</strong>
        <button onClick={() => confirmDelete(false)}>{tr('hyperApps.cancel')}</button>
        <button className="text-destructive" disabled={files.loading || files.failed} onClick={async () => {
          if (await files.clear({ commit: () => persist(app, true), rollback: () => persist(saved) })) home();
        }}>{tr('hyperApps.delete')}</button>
      </> : <>
        <button aria-label={tr('hyperApps.delete')} onClick={() => confirmDelete(true)}><Trash2 /></button>
        <button onClick={() => edit(true)}><Pencil />{tr('hyperApps.editApp')}</button>
      </>}
    </header>
    <div className="ha-body">
      {editing && <aside className="ha-chat">
        <h2 className="ha-row"><Sparkles />{tr('hyperApps.builder')}</h2>
        <div className="ha-mode">
          <button disabled={busy} aria-pressed={local} onClick={() => setLocal(true)}>{tr('hyperApps.offline')}</button>
          <button disabled={busy} aria-pressed={!local} onClick={() => setLocal(false)}>{tr('hyperApps.model')}</button>
        </div>
        <div className="ha-thread" ref={transcript} role="log">
          <p>{tr(template && !saved.source ? 'hyperApps.templateIntro' : 'hyperApps.intro')}</p>
          {app.history.map(({ request, answer }, i) => <div key={i}>
            <p className="ha-bubble" dir="auto">{request}</p><p dir="auto">{answer}</p>
          </div>)}
          {busy && <><p className="ha-bubble" dir="auto">{pending}</p><p className="ha-row" role="status"><LoaderCircle aria-hidden="true" className="animate-spin" />{phase}</p></>}
          {error && <p role="alert">{error}</p>}
          {error && !local && text && <button onClick={() => { setLocal(true); buildLocal(); }}>{tr('hyperApps.offlineRetry')}</button>}
        </div>
        {!busy && <details className="ha-customize">
          <summary>{tr('hyperApps.localEdit')}</summary>
          <HyperAppLanguage.Provider value={locale}>
            <HyperAppEditor key={locale + current?.source} program={current} linked={!!app.projectId} apply={revise} />
          </HyperAppLanguage.Provider>
        </details>}
        <label className="ha-row"><Link2 />
          <select className="grow" aria-label={tr('hyperApps.chooseProject')} disabled={busy} value={app.projectId ?? ''}
            onChange={e => connect(e.target.value)}>
            <option value="">{tr('hyperApps.standalone')}</option>
            {app.projectId && !project.project && <option value={app.projectId}>{tr('hyperApps.unavailable')}</option>}
            {project.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {project.error && <small role="alert">{project.error}</small>}
        <div className="ha-composer">
          <textarea autoFocus dir="auto" rows={3} value={text} maxLength={4000} disabled={busy}
            placeholder={tr(template && !saved.source ? 'hyperApps.adapt' : app.source ? 'hyperApps.revise' : 'hyperApps.describe')} aria-label={tr('hyperApps.describe')}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void build(); } }} />
          <div className="ha-row justify-end">
            {!local && models.picker}
            {busy ? <button aria-label={tr('hyperApps.stop')} onClick={() => {
              abort(); setText(pending); setPending(''); setPreview(undefined);
            }}><Square /></button> :
              <button className="ha-solid" aria-label={tr('hyperApps.send')} disabled={!text.trim() || (!local && !models.ready)} onClick={build}><ArrowUp /></button>}
          </div>
        </div>
        <small className="ha-muted">{local ? tr('hyperApps.offlineHint') : models.privacy}</small>
      </aside>}
      <main className="ha-preview" aria-busy={busy} lang={locale} dir={locale === 'he' ? 'rtl' : 'ltr'}>
        {program ? <div className="ha-product">
          <header className="ha-row">
            <HyperAppIcon {...program} />
            <div><h1 dir="auto">{program.name}</h1><p dir="auto">{program.subtitle}</p></div>
          </header>
          <HyperAppLanguage.Provider value={locale}>
            <HyperAppRuntime key={preview ? 'preview' : program.source} program={program} session={{ project, files, data: preview ? {} : app.data, change }} streaming={busy} />
          </HyperAppLanguage.Provider>
        </div> : <div className="ha-placeholder">
          {busy ? <LoaderCircle className="animate-spin" /> : <LayoutGrid />}
          <h2>{busy ? phase : tr('hyperApps.preview')}</h2>
          <p>{tr('hyperApps.previewHint')}</p>
        </div>}
      </main>
    </div>
  </div>;
}
