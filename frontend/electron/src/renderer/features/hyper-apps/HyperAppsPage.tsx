import { hyperIsAppCode, hyperIsTheatreSource } from '@shared/HyperAppCode';
import type { HyperAppCapabilityEvent, HyperAppPanel } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { HYPER_APP_FILES_CHANGED } from '@shared/HyperAppCapabilities/HyperAppFilesContract';
import type { HyperBotUpload } from '@shared/HyperBotFiles';
import { HyperAppCodeRuntime } from './HyperAppCodeRuntime';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, LayoutGrid, Link2, LoaderCircle, Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import type { UserProfilePB } from '@shared/protobuf/hyper-user/user_profile_pb';
import { parseHyperApp, type HyperAppProgram } from '@shared/HyperAppProgram';
import { useI18nStore, useTr } from '@/i18n';
import { HyperAppLanguage, hyperAppCaptions, hyperAppCatalog, hyperDetectAppLanguage, type HyperAppLocale } from './HyperAppLocale';
import type { HyperAppActivity, HyperAppRequest } from '@shared/HyperApps';
import type { HyperAgentEvent, HyperAgentPlan } from '@shared/HyperAgent';
import { HyperAppComposer, hyperAppPhase } from './HyperAppComposer';
import { hyperConnectApp, hyperLocalApp } from './HyperLocalApp';
import { useHyperAppFiles } from './useHyperAppFiles';
import { useHomeStore } from '@/features/home/home-store';
import { useHyperUnsavedGuard } from '@/features/tabs/HyperTabGuards';
import { hyperReadShelf, hyperReviseAppData, type HyperSavedApp } from './HyperAppShelf';
import { useHyperAppProjects } from './useHyperAppProjects';
import { HyperAppRuntime } from './HyperAppRuntime';
import { hyperTemplates, hyperTemplateSource } from './HyperAppTemplates';
import { useHyperAppModels } from './HyperAppModels';
import { hyperAppPreviewStore } from './HyperAppPreviewStore';
import { HyperAppIcon } from './HyperAppIcons';
import { HyperAppConstructionPanel, type HyperAppConstructionFile } from './HyperAppConstructionPanel';
import { HyperTheatreStage } from '@/features/hyper-theatre/HyperTheatreStage';
import { HyperTheatreToolbar } from '@/features/hyper-theatre/HyperTheatreToolbar';
import { HyperTheatreChips } from '@/features/hyper-theatre/HyperTheatreChips';
import { HYPER_THEATRE_REVISES, hyperTheatreFocus, hyperTheatreRestyle, hyperTheatreStyle, type HyperTheatreFocus } from '@/features/hyper-theatre/HyperTheatreStudio';
import type { HyperTheatreWorldId } from '@shared/HyperTheatre/HyperTheatreContract';
import { HyperAppAccessPanel } from './capabilities/HyperAppAccessPanel';
import { hyperAppTakeOpen, useHyperAppOpenRequest } from './capabilities/HyperAppOpenRequest';
import { showToast } from '@/ui';
import { useWorkspaceStore } from '@/features/sidebar/stores/workspace-store';
import './HyperApps.css';
import './HyperAppOffice.css';
import './HyperAppResources.css';
import './HyperAppComposer.css';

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
  return <HyperAppWorkspace key={prefix} prefix={prefix} workspaceId={workspaceId} />;
}

function HyperAppWorkspace({ prefix, workspaceId }: { prefix: string; workspaceId: string }) {
  const { tr } = useTr();
  const [shelf, setShelf] = useState(() => hyperReadShelf(prefix));
  const [failed, setFailed] = useState(false);
  const [active, select] = useState<{ app: HyperSavedApp; template?: boolean }>();
  const studioDirty = useRef(false);
  const opening = useHyperAppOpenRequest();
  // Opened from outside the page (an app's notification): only this workspace's apps, never over unsaved work.
  useEffect(() => {
    if (!opening) return;
    const request = hyperAppTakeOpen();
    if (!request || active?.app.id === request.appId) return;
    if (request.workspaceId !== workspaceId) {
      // Opening it would mean leaving this workspace: say where it is instead.
      const name = useWorkspaceStore.getState().workspaces.find(item => item.workspaceId === request.workspaceId)?.name;
      showToast({ type: 'warning', message: name ? tr('hyperApps.access.otherWorkspace', { namedArgs: { workspace: name } }) : tr('hyperApps.access.otherWorkspaceUnnamed') });
      return;
    }
    if (active && studioDirty.current) { showToast({ type: 'error', message: tr('hyperApps.access.openBlocked') }); return; }
    const found = hyperReadShelf(prefix).apps.find(item => item.id === request.appId);
    if (!found) { showToast({ type: 'warning', message: tr('hyperApps.access.removed') }); return; }
    select({ app: found });
  }, [opening]);
  function persist(app: HyperSavedApp, remove = false) {
    try {
      if (remove) localStorage.removeItem(prefix + app.id);
      else localStorage.setItem(prefix + app.id, JSON.stringify(app));
      setFailed(false);
      return true;
    } catch { setFailed(true); return false; }
  }
  function home() { select(undefined); setFailed(false); setShelf(hyperReadShelf(prefix)); }
  return <div className="hyper-apps" data-hyper-drop-zone>
    {(failed || shelf.failed) && <div role="alert">{tr(failed ? 'hyperApps.storageFailed' : 'hyperApps.readFailed')}</div>}
    {active ? <HyperAppStudio key={active.app.id} scope={prefix + active.app.id} workspaceId={workspaceId} initial={active.app} template={active.template} home={home} persist={persist}
      dirty={value => { studioDirty.current = value; }} /> :
      <HyperAppLauncher apps={shelf.apps} open={app => select({ app })}
        create={(source = '') => select({ app: { id: crypto.randomUUID(), createdAt: Date.now(), source, data: {}, history: [] }, template: !!source })} />}
  </div>;
}

function HyperAppStudio({ scope, workspaceId, initial, template, home, persist, dirty: reportDirty }: {
  scope: string; workspaceId: string; initial: HyperSavedApp; template?: boolean; home: () => void; persist: (app: HyperSavedApp, remove?: boolean) => boolean;
  dirty: (value: boolean) => void;
}) {
  const { tr } = useTr();
  const [saved, setSaved] = useState(template ? { ...initial, source: '' } : initial);
  const [app, setApp] = useState(initial);
  const [editing, edit] = useState(!!template || !initial.source);
  const files = useHyperAppFiles(scope, editing, !!initial.source && !template);
  const desktop = useI18nStore(s => s.locale);
  const [undo, remember] = useState<{ before: HyperSavedApp; request?: string; files: typeof files.files }>();
  const [deleting, confirmDelete] = useState(false);
  const removing = useRef(false);
  const [text, setText] = useState('');
  const [pending, setPending] = useState('');
  const [queued, setQueued] = useState<{ request: string; uploads: HyperBotUpload[] }>();
  type BuildFiles = Pick<HyperAppRequest, 'uploads' | 'assets'>;
  const [continuation, setContinuation] = useState<{ request: string; source: string } & BuildFiles>();
  const activeFiles = useRef<BuildFiles>({});
  const latestDraft = useRef<string | undefined>(undefined);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<HyperAppProgram>();
  const [activity, report] = useState<HyperAppActivity[]>([]);
  const [constructionFiles, setConstructionFiles] = useState<HyperAppConstructionFile[]>([]);
  const [startedAt, setStartedAt] = useState(0);
  const [agentEvents, setAgentEvents] = useState<HyperAgentEvent[]>([]);
  const [buildPlan,setBuildPlan]=useState<HyperAgentPlan>();
  const [model, setModel] = useState('');
  // HyperTheatre: Point (focus), Fix it (errors) and the prompt focus request they share.
  const [picking, setPicking] = useState(false);
  const [focus, setFocus] = useState<HyperTheatreFocus>();
  const [fixErrors, setFixErrors] = useState<string[]>();
  const [promptFocus, setPromptFocus] = useState(0);
  const run = useRef<string | undefined>(undefined);
  const pane = useRef<HTMLElement>(null);
  const draft = useRef(hyperAppPreviewStore(initial.data));
  const project = useHyperAppProjects(app.projectId);
  const current = useMemo(() => app.source ? parseHyperApp(app.source) : undefined, [app.source]);
  const design = preview ?? current;
  const locale = app.locale ?? hyperDetectAppLanguage(design
    ? [design.name, design.subtitle, ...design.widgets.map(widget => widget.title)].join(' ') : text, desktop);
  const program = useMemo(() => design && hyperAppCaptions(design, locale), [design, locale]);
  const busy = !!pending;
  // The app builder cannot change a version 3 app until the theatre director lands; the prompt explains instead,
  // and no model catalog is asked for.
  const closed = !HYPER_THEATRE_REVISES && !!current && hyperIsTheatreSource(current.source);
  const models = useHyperAppModels(busy, editing && !closed);
  // Capability state (docs/HYPER_CAPABILITIES.md) of a version 3 app: held by main while the app is edited,
  // made the app's on Save app, dropped on Cancel, removed with the app.
  const capabilities = hyperIsTheatreSource(app.source) || hyperIsTheatreSource(saved.source);
  const capabilitiesRef = useRef(capabilities); capabilitiesRef.current = capabilities;
  const [capabilityDirty, setCapabilityDirty] = useState(false);
  // Counts the edits Save app or Cancel ended, so a draft call from an ended edit is told apart from a new one.
  const [draftRound, setDraftRound] = useState(0);
  // Counts Cancels: the app's frame starts again, so nothing it held from the dropped edit is shown or written back.
  const [reloads, setReloads] = useState(0);
  // Save app kept the code and files but not the rest (records, answers): Cancel would drop those, so it says so once first.
  const halfSaved = useRef(false);
  const [warned, setWarned] = useState(false);
  // While Save app runs, Cancel and a second Save wait: either could end the edit halfway through.
  const [saving, setSaving] = useState(false);
  const [access, showAccess] = useState(false);
  const capability = window.hypertask.hyperApps.capability;
  const lifecycle = async (op: 'commit' | 'discard' | 'forget') => {
    if (!capability || !capabilitiesRef.current) return true;
    const result = await capability({ op, appId: initial.id, workspaceId }).catch(() => undefined);
    return result?.ok === true;
  };
  // Delete offers to save the app's files first when the files capability lists any (docs/HYPER_CAPABILITIES.md).
  const [filesFirst, setFilesFirst] = useState(false);
  const [filesFailed, setFilesFailed] = useState(false);
  const [filesSaved, setFilesSaved] = useState(false);
  // The app keeps running during Delete: a file it adds after (or while) Save files first copies makes "all saved" untrue.
  const filesRevision = useRef(0);
  useEffect(() => {
    setFilesFirst(false); setFilesFailed(false); setFilesSaved(false);
    if (!deleting || !capability || !capabilitiesRef.current) return;
    let live = true;
    void capability({ op: 'panel', appId: initial.id, workspaceId }).then(result => {
      if (live && result.ok) setFilesFirst((result.value as HyperAppPanel).sections.some(section => section.capability === 'files' && section.rows.length > 0));
    }, () => {});
    return () => { live = false; };
  }, [deleting]);
  useEffect(() => window.hypertask.hyperApps.onCapability?.((event: HyperAppCapabilityEvent) => {
    if (event.type === 'dirty' && event.appId === initial.id) setCapabilityDirty(event.value);
    if (event.type === 'event' && event.event === HYPER_APP_FILES_CHANGED) { filesRevision.current++; setFilesSaved(false); }
  }), [initial.id]);
  // Leaving the app without Save app drops what its draft held (main also does this when the window goes away).
  useEffect(() => () => { void lifecycle('discard'); }, []);
  const unsaved = busy || app !== saved || !!text || files.dirty || files.working || capabilityDirty;
  useHyperUnsavedGuard(unsaved);
  useEffect(() => { reportDirty(unsaved || editing); }, [unsaved, editing]);

  function abort() {
    const id = run.current;
    run.current = undefined;
    if (id) void window.hypertask.hyperApps.cancel(id).catch(() => {});
  }
  useEffect(() => abort, []);
  function revise(next: HyperAppProgram, request?: string, details?: {
    model: string; activity: HyperAppActivity[]; duration: number;
  }) {
    const data = current && !hyperIsAppCode(next.source) ? hyperReviseAppData(app.data, current, next) : app.data;
    if (!data) return false;
    const answer = [next.name, next.subtitle].filter(Boolean).join(' · ');
    const turn = request && { request, answer, ...details, model: details?.model ?? tr('hyperApps.localDraft') };
    remember({ before: app, request, files: files.files });
    setApp({ ...app, data, source: next.source,
      history: turn ? [...app.history, turn].slice(-20) : app.history });
    setError('');
    return true;
  }

  function restore() {
    if (!undo || busy || undo.files !== files.files) return;
    setApp(undo.before);
    setText(text || undo.request || '');
    remember(undefined);
    setError('');
  }

  function connect(projectId: string) {
    try {
      const next = current && (hyperIsAppCode(current.source) ? current : hyperConnectApp(current, !!projectId, locale));
      remember({ before: app, files: files.files });
      setApp({ ...app, source: next?.source ?? '', projectId: projectId || undefined });
      setError('');
    } catch { setError(tr('hyperApps.checkFields')); }
  }
  function buildLocal() {
    const request = text.trim();
    // A local draft is a widget app and would replace a code app.
    if (!request || busy || (current && hyperIsAppCode(current.source))) return;
    try {
      const next = hyperLocalApp(request, locale, !!app.projectId, current);
      if (next.source === current?.source) return setError(tr('hyperApps.unchanged'));
      if (!revise(next, request)) return setError(tr('hyperApps.logConflict'));
      setText('');
    } catch { setError(tr('hyperApps.checkFields')); }
  }
  async function build(uploads?: HyperBotUpload[], followUp?: string, previous?: string, stagedAssets?: HyperAppRequest['assets']) {
    const request = (followUp ?? text).trim();
    if (!request || run.current || !models.ready || closed) return;
    const api = window.hypertask.hyperApps;
    const id = crypto.randomUUID();
    run.current = id;
    activeFiles.current = { uploads, assets: stagedAssets };
    latestDraft.current = previous ?? app.source;
    setContinuation(undefined);
    draft.current = hyperAppPreviewStore(app.data);
    const started = performance.now();
    const events: HyperAppActivity[] = [];
    setText(''); setError(''); setPending(request); setModel(models.identity); report([]);
    setConstructionFiles([]); setAgentEvents([]); setBuildPlan(undefined); setStartedAt(Date.now());
    let off: (() => void) | undefined;
    try {
      const assets = stagedAssets ?? (uploads?.length ? await files.stageUploads(uploads) : undefined);
      if (run.current !== id) return;
      activeFiles.current = { uploads, assets };
      off = api.onProgress(update => {
        if (update.id !== run.current) return;
        if(update.event)setAgentEvents(previous=>[...previous.slice(-49),update.event!]);
        if(update.event?.kind==='plan.updated'){const plan=update.event.plan;setBuildPlan(previous=>!previous||plan.updatedAt>=previous.updatedAt?plan:previous);}
        if(update.activity==='edit' && update.detail && /^[\w/-]+\.(?:html|css|js|json|txt|tsx|ts)$/.test(update.detail)) {
          const path=update.detail;
          let content:string|undefined;
          try { content=update.source?JSON.parse(update.source).files?.[path]:undefined; } catch { /* A file row can arrive before a valid document. */ }
          setConstructionFiles(previous=>[...previous.filter(file=>file.path!==path),{path,content,bytes:content!==undefined?new TextEncoder().encode(content).length:undefined}]);
        }
        const step = update.activity ?? (update.repairing ? 'repair' : update.source ? 'generate' : undefined);
        if (step && step !== events.at(-1)) {
          events.push(step);
          if (events.length > 32) events.shift();
          report([...events]);
        }
        if (!update.source) return;
        try {
          const next = parseHyperApp(update.source, true);
          // A header alone would replace the loader (or the last usable preview) with an empty app.
          if (next.widgets.length || hyperIsAppCode(next.source)) { latestDraft.current = next.source; setPreview(previous => previous?.source === next.source ? previous : next); }
        } catch { /* Hold the last complete widget while the next one streams. */ }
      });
      const input = { request, id, transport: models.transport, linked: !!app.projectId, previous: previous || app.source || undefined,
        locale, uploads, assets, history: app.history.slice(-5).map(turn=>turn.request), focus, errors: fixErrors?.length ? fixErrors : undefined,
        viewport: pane.current ? { width: pane.current.clientWidth, height: pane.current.clientHeight } : undefined };
      const result = api.buildRun ? await api.buildRun(input) : await api.build(input);
      if (run.current !== id) return;
      if (!result.ok) throw new Error(result.message || tr('hyperSettings.models.buildFailed'));
      const detailed = typeof result.value === 'string' ? undefined : result.value;
      const source = typeof result.value === 'string' ? result.value : result.value.app;
      if (detailed?.canContinue && (detailed.draft || source)) setContinuation({ request, source: detailed.draft || source!, uploads, assets });
      if (!source) {
        if (detailed?.draft) { const next = parseHyperApp(detailed.draft); latestDraft.current = next.source; setPreview(next); }
        setError(tr('hyperApps.buildIncomplete')); return;
      }
      const next = parseHyperApp(source);
      if (!revise(next, request, { model: models.identity, activity: events,
        duration: Math.round((performance.now() - started) / 100) / 10 })) throw new Error(tr('hyperApps.logConflict'));
      setPreview(undefined); setFocus(undefined); setFixErrors(undefined);
      if (detailed?.incomplete) setError(tr('hyperApps.buildIncomplete'));
      return true;
    } catch (reason) {
      if (run.current === id) { setText(request); setError((reason as Error).message === 'duplicateFile' ? tr('hyperApps.duplicateFile') : (reason as Error).message); }
    } finally {
      off?.();
      if (run.current === id) { run.current = undefined; activeFiles.current = {}; setPending(''); }
    }
  }
  useEffect(() => {
    if (busy || run.current || !queued?.request.trim()) return;
    const next = queued; setQueued(undefined);
    void build(next.uploads, next.request, latestDraft.current);
  }, [busy, queued]);

  function change(key: string, value: unknown) {
    // Once Delete is confirmed, the app's frame cannot write the app back while it is being removed.
    if (removing.current) return false;
    remember(undefined);
    const next = { ...app, data: { ...app.data, [key]: value } };
    setApp(next);
    if (!editing) {
      if (!persist(next)) return false;
      setSaved(next);
    }
    return true;
  }
  function cancel() {
    if (halfSaved.current && !warned) { setWarned(true); setError(tr('hyperApps.cancelDrops')); return; }
    halfSaved.current = false; setWarned(false);
    abort(); setDraftRound(round => round + 1); setReloads(count => count + 1);
    void lifecycle('discard').then(() => setCapabilityDirty(false));
    files.reset(); remember(undefined); setPicking(false); setFocus(undefined); setFixErrors(undefined);
    if (!saved.source) return home();
    setApp(saved); edit(false); setText(''); setError(''); setPending(''); setPreview(undefined);
  }
  const phase = tr(hyperAppPhase(activity.at(-1)));
  const theatre = !!program && hyperIsTheatreSource(program.source);
  // World and hue edit the app being edited, never a streaming or unfinished draft.
  const styling = theatre && editing && !busy && !preview && !!current && hyperIsTheatreSource(current.source);
  const style = useMemo(() => styling ? hyperTheatreStyle(app.source) : undefined, [styling, app.source]);
  function restyle(change: { world?: HyperTheatreWorldId; hue?: number | null }) {
    if (!styling) return;
    try { if (!revise(parseHyperApp(hyperTheatreRestyle(app.source, change)))) setError(tr('hyperApps.logConflict')); }
    catch { setError(tr('hyperApps.checkFields')); }
  }
  function fix(errors: string[]) {
    edit(true); setPicking(false); setFixErrors(errors);
    // The request is written in the app's language; the person reads and can change it before sending.
    const request = hyperAppCatalog(locale).tr('hyperApps.theatre.fixRequest', { namedArgs: { message: errors[0] ?? '' } });
    setText(text.trim() ? text : request);
    setPromptFocus(value => value + 1);
  }
  return <div className="ha-studio" data-color={program?.color ?? 'ocean'} inert={files.working}>
    <header className="ha-row ha-toolbar">
      <button disabled={editing && saving} onClick={editing ? cancel : home}><ArrowLeft className="rtl:rotate-180" />{editing && saved.source ? tr('hyperApps.cancel') : tr('hyperWorkspace.sidebar.apps')}</button>
      <span className="grow" />
      {!deleting && <select aria-label={tr('hyperApps.language')} disabled={busy} value={app.locale ?? ''}
        onChange={event => {
          remember(undefined);
          const next = { ...app, locale: (event.target.value || undefined) as HyperAppLocale | undefined };
          setApp(next);
          if (!editing && persist(next)) setSaved(next);
        }}>
        <option value="">{tr('hyperApps.autoLanguage')} · {locale === 'he' ? 'עברית' : 'English'}</option>
        <option value="he">עברית</option><option value="en-US">English</option>
      </select>}
      {editing ? <>
        <span className="ha-muted">{tr('hyperApps.local')}</span>
        {/* Answers given while editing can be changed here too, before Save app. */}
        {capabilities && capability && <button onClick={() => showAccess(true)}><ShieldCheck />{tr('hyperApps.access.button')}</button>}
        <button className="ha-solid" disabled={busy || saving || !app.source} onClick={async () => {
          setSaving(true);
          try { if (await files.save({ commit: () => persist(app), rollback: () => persist(saved, !saved.source) })) {
            setSaved(app);
            // The shelf holds the app now; its capability state follows. If that fails, stay in edit mode so Save retries.
            setDraftRound(round => round + 1);
            if (!await lifecycle('commit')) { halfSaved.current = true; setWarned(false); setCapabilityDirty(true); setError(tr('hyperApps.storageFailed')); return; }
            halfSaved.current = false; setWarned(false);
            setCapabilityDirty(false);
            edit(false); remember(undefined); setText(''); setError(''); setPreview(undefined); setContinuation(undefined);
            setPicking(false); setFocus(undefined); setFixErrors(undefined);
          } } finally { setSaving(false); }
        }}>{tr('hyperApps.saveApp')}</button>
      </> : deleting ? <>
        <strong>{tr('hyperApps.confirm')}</strong>
        <button onClick={() => confirmDelete(false)}>{tr('hyperApps.cancel')}</button>
        {filesFirst && <button onClick={async () => {
          setFilesFailed(false); setFilesSaved(false);
          const revision = filesRevision.current;
          // A save that skipped or lost files answers an error: say so, since Delete would lose them. A closed
          // folder picker says nothing; a full save says so, so the person knows Delete is safe now.
          const result = await capability?.({ op: 'act', appId: initial.id, workspaceId, capability: 'files', row: '*', action: 'saveAll' }).catch(() => undefined);
          setFilesFailed(!result?.ok && result?.error !== 'cancelled');
          setFilesSaved(!!result?.ok && revision === filesRevision.current);
        }}>{tr('hyperApps.access.saveFilesFirst')}</button>}
        {filesFailed && <span role="alert" className="text-destructive">{tr('hyperApps.access.saveFilesFailed')}</span>}
        {filesSaved && <span role="status">{tr('hyperApps.access.saveFilesDone')}</span>}
        <button className="text-destructive" disabled={files.loading || files.failed} onClick={async () => {
          // Leave first, so the app's frame is gone and cannot write the deleted app back; main finishes the cleanup
          // (an interrupted one resumes at the next start).
          removing.current = true;
          if (await files.clear({ commit: () => persist(app, true), rollback: () => persist(saved) })) { void lifecycle('forget'); home(); }
          else removing.current = false;
        }}>{tr('hyperApps.delete')}</button>
      </> : <>
        {capabilities && capability && <button onClick={() => showAccess(true)}><ShieldCheck />{tr('hyperApps.access.button')}</button>}
        <button aria-label={tr('hyperApps.delete')} onClick={() => confirmDelete(true)}><Trash2 /></button>
        <button onClick={() => edit(true)}><Pencil />{tr('hyperApps.editApp')}</button>
      </>}
    </header>
    <div className="ha-body">
      {editing && <HyperAppComposer app={app} current={current} locale={locale} template={!!template && !saved.source}
        models={models} project={project} pending={pending} model={model} activity={activity} error={error}
        text={text} setText={setText} connect={connect} revise={revise} build={build} buildLocal={buildLocal}
        queued={queued?.request} updateQueued={request => setQueued(previous => request.trim() && previous ? { ...previous, request } : undefined)}
        queue={uploads => { if (!text.trim()) return; setQueued(previous => ({ request: [previous?.request, text.trim()].filter(Boolean).join('\n'), uploads: [...(previous?.uploads ?? []), ...(uploads ?? [])] })); setText(''); }}
        chips={<HyperTheatreChips focus={focus} errors={fixErrors} disabled={busy}
          removeFocus={() => { setFocus(undefined); setPromptFocus(value => value + 1); }}
          removeErrors={() => { setFixErrors(undefined); setPromptFocus(value => value + 1); }} />}
        promptFocus={promptFocus}
        closed={closed ? { intro: tr('hyperApps.theatre.styleIntro'), note: tr('hyperApps.theatre.reviseSoon') } : undefined}
        construction={<HyperAppConstructionPanel activity={activity} files={constructionFiles} started={startedAt} events={agentEvents} plan={buildPlan}/>}
        continueBuild={continuation && !busy ? () => void build(continuation.uploads, continuation.request, continuation.source, continuation.assets) : undefined}
        undo={undo && undo.files === files.files ? restore : undefined}
        stop={() => {
          abort(); setText(pending); setPending(''); setError(tr('hyperApps.buildStopped'));
          if (latestDraft.current) setContinuation({ request: pending, source: latestDraft.current, ...activeFiles.current });
          activeFiles.current = {};
        }} />}
      <main ref={pane} className="ha-preview" aria-busy={busy} lang={locale} dir={locale === 'he' ? 'rtl' : 'ltr'}>
        {program ? <div className="ha-product" data-code={hyperIsAppCode(program.source) || undefined}>
          {!hyperIsAppCode(program.source) && <header className="ha-row">
            <HyperAppIcon {...program} />
            <div><h1 dir="auto">{program.name}</h1><p dir="auto">{program.subtitle}</p></div>
          </header>}
          <HyperAppLanguage.Provider value={locale}>
            {theatre ? <HyperTheatreStage key={reloads} app={{ id: initial.id, name: program.name, workspaceId, mode: busy || preview ? 'preview' : editing ? 'draft' : 'saved', draft: draftRound }} streaming={busy} writable={!busy && !preview} source={program.source} locale={locale}
              session={{ project, files, data: busy || preview ? draft.current.data : app.data, change }}
              picking={picking && styling} onPickEnd={() => setPicking(false)}
              onPicked={picked => { setFocus(hyperTheatreFocus(picked)); setPicking(false); setPromptFocus(value => value + 1); }}
              onFix={HYPER_THEATRE_REVISES && !busy && !preview ? fix : undefined}
              toolbar={style && <HyperTheatreToolbar style={style} picking={picking}
                onWorld={world => restyle({ world })} onHue={hue => restyle({ hue })} onPick={HYPER_THEATRE_REVISES ? setPicking : undefined} />} />
            : hyperIsAppCode(program.source) ? <HyperAppCodeRuntime key={reloads} streaming={busy} writable={!busy && !preview} source={program.source} locale={locale} session={{ project, files, data: busy || preview ? draft.current.data : app.data, change }}
              app={{ id: initial.id, name: program.name, workspaceId, mode: busy || preview ? 'preview' : editing ? 'draft' : 'saved', draft: draftRound }} /> : <HyperAppRuntime key={preview ? 'preview' : program.source} program={program} session={{ project, files, data: busy || preview ? draft.current.data : app.data, change: busy || preview ? draft.current.change : change }} streaming={busy} />}
          </HyperAppLanguage.Provider>
        </div> : <div className="ha-placeholder">
          {busy ? <LoaderCircle className="animate-spin" /> : <LayoutGrid />}
          <h2>{busy ? phase : tr('hyperApps.preview')}</h2>
          <p>{tr('hyperApps.previewHint')}</p>
        </div>}
      </main>
    </div>
    {access && <HyperAppAccessPanel appId={initial.id} workspaceId={workspaceId} appName={program?.name ?? ''} linked={!!app.projectId} close={() => showAccess(false)} />}
  </div>;
}
