import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle, ArrowUp, Blocks, Check, ChevronDown, Folder, Info, LoaderCircle, Paperclip, RefreshCw, Settings2,
  Sparkles, Square, Undo2, WandSparkles, Wrench,
} from 'lucide-react';
import type { HyperAppActivity } from '@shared/HyperApps';
import { HYPER_BOT_FILE_ACCEPT, type HyperBotUpload } from '@shared/HyperBotFiles';
import { HyperFileDropOverlay } from '@/components/HyperFileDropOverlay';
import { HyperUploadChips } from '@/components/HyperUploadChips';
import { readHyperAppUploads } from './HyperAppAttachments';
import { useHyperUnsavedGuard } from '@/features/tabs/HyperTabGuards';
import type { HyperAppProgram } from '@shared/HyperAppProgram';
import { hyperIsAppCode } from '@shared/HyperAppCode';
import { useTr } from '@/i18n';
import { openSettings } from '@/features/home/notifiers';
import { HyperAppLanguage, type HyperAppLocale } from './HyperAppLocale';
import { HyperAppEditor } from './HyperAppEditor';
import type { HyperSavedApp } from './HyperAppShelf';
import type { useHyperAppModels } from './HyperAppModels';
import type { useHyperAppProjects } from './useHyperAppProjects';

type History = HyperSavedApp['history'][number];
type Props = {
  app: HyperSavedApp; template: boolean; current?: HyperAppProgram; locale: HyperAppLocale;
  models: ReturnType<typeof useHyperAppModels>; project: ReturnType<typeof useHyperAppProjects>;
  pending: string; model: string; activity: HyperAppActivity[]; error: string;
  text: string; setText: (text: string) => void;
  queued?: string; updateQueued: (text: string) => void; queue: (uploads?: HyperBotUpload[]) => void;
  construction?: ReactNode;
  /** What the next request carries besides text (HyperTheatre focus and errors). */
  chips?: ReactNode;
  /** Changing this number moves focus to the prompt (after Point or Fix it). */
  promptFocus?: number;
  /** Set when a prompt cannot change this app: the intro and the note shown in place of the prompt. */
  closed?: { intro: string; note: string };
  continueBuild?: () => void;
  undo?: () => void; stop: () => void; build: (uploads?: HyperBotUpload[]) => Promise<boolean | undefined>; buildLocal: () => void;
  connect: (id: string) => void; revise: (program: HyperAppProgram) => boolean;
};

const phases = {
  inspect: 'inspect', edit: 'editDesign', validate: 'validate', repair: 'repair', finish: 'finish', generate: 'generate',
} satisfies Record<HyperAppActivity, string>;
export const hyperAppPhase = (step?: HyperAppActivity) => 'hyperApps.' + (step ? phases[step] : 'building');

function HyperAppProgress({ model, activity = [], duration, live }: Partial<History> & { live?: boolean }) {
  const { tr } = useTr();
  if (!live && !model && !activity.length) return null;
  return <div className="ha-build">
    {model && <small dir="auto">{model}</small>}
    {activity.length ? <details>
      <summary>
        {live ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : <Check aria-hidden="true" />}
        <span role={live ? 'status' : undefined}>
          {live ? tr(hyperAppPhase(activity.at(-1))) : tr('hyperApps.previewReady')}
        </span>
        {!!duration && <small>{duration}{tr('hyperApps.secondsUnit')}</small>}
        <ChevronDown className="ha-disclosure" aria-hidden="true" />
      </summary>
      <ol aria-label={tr('hyperApps.activity')}>
        {activity.map((step, index) => <li key={index}>{tr(hyperAppPhase(step))}</li>)}
      </ol>
    </details> : live ? <p className="ha-row" role="status">
      <LoaderCircle aria-hidden="true" className="animate-spin" />{tr('hyperApps.building')}
    </p> : null}
  </div>;
}

export function HyperAppComposer({ app, template, current, locale, models, project, pending, model, activity, error,
  text, setText, queued, updateQueued, queue, construction, chips, promptFocus, closed, continueBuild, undo, stop, build, buildLocal, connect, revise }: Props) {
  const { tr } = useTr();
  const t = (key: string) => tr('hyperApps.' + key);
  const [customizing, customize] = useState(false);
  const editorId = useId();
  const transcript = useRef<HTMLDivElement>(null);
  const prompt = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [uploads, setUploads] = useState<HyperBotUpload[]>([]);
  const [fileNotice, setFileNotice] = useState('');
  const [preparing, setPreparing] = useState(false);
  useHyperUnsavedGuard(preparing || uploads.length > 0);
  const reading = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const addFiles = async (files: File[]) => {
    if (reading.current) return;
    reading.current = true; setPreparing(true);
    try {
      const next = await readHyperAppUploads(uploads, files);
      if (mounted.current) { setUploads(next.files); setFileNotice(next.notice); }
    } finally { reading.current = false; if (mounted.current) setPreparing(false); }
  };
  const localAction = useRef<HTMLButtonElement>(null);
  const busy = !!pending;
  // Built-in components and local drafts only make widget apps, so a code app never offers them.
  const codeApp = !!current && hyperIsAppCode(current.source);
  const showEditor = customizing && !busy && !codeApp;
  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [pending, error, app.history, activity, showEditor]);
  useEffect(() => { if (!busy) prompt.current?.focus(); }, [busy]);
  useEffect(() => { if (promptFocus) prompt.current?.focus(); }, [promptFocus]);
  const send = () => {
    if (models.ready && text.trim() && !reading.current) {
      customize(false);
      const outgoing = uploads; setUploads([]); setFileNotice('');
      if (busy) { queue(outgoing); return; }
      void build(outgoing).then(success => { if (!success && mounted.current) setUploads(current => [...current, ...outgoing.filter(file=>!current.some(item=>item.name===file.name))]); });
    }
  };
  const settings = () => openSettings.emit('connections/ai');
  const unavailable = !models.ready && !models.loading;
  const hasDraft = !!text.trim();
  return <aside className="ha-chat" aria-label={t('builder')}>
    <HyperFileDropOverlay onFiles={files => void addFiles(files)} enabled={!preparing && !closed} />
    <input ref={picker} type="file" multiple hidden accept={HYPER_BOT_FILE_ACCEPT} onChange={event => {
      void addFiles(Array.from(event.target.files ?? [])); event.target.value = '';
    }} />
    <header className="ha-row ha-chat-heading">
      <h2 className="ha-row grow"><Sparkles />{t('builder')}</h2>
      {undo && <button type="button" aria-label={t('undoApp')} title={t('undoApp')} disabled={busy}
        onClick={undo}><Undo2 className="rtl:scale-x-[-1]" /></button>}
      {!closed && <>
        <button type="button" aria-label={t('reloadModels')} title={t('reloadModels')}
          disabled={busy || models.refreshing} onClick={models.refresh}>
          <RefreshCw className={models.refreshing ? 'animate-spin' : undefined} />
        </button>
        <button type="button" aria-label={t('settings')} title={t('settings')} onClick={settings}><Settings2 /></button>
      </>}
    </header>
    {showEditor ? <div className="ha-customize" id={editorId} onKeyDown={event => {
      if (event.key === 'Escape') { customize(false); prompt.current?.focus(); }
    }}>
      <HyperAppLanguage.Provider value={locale}>
        <HyperAppEditor key={locale + current?.source} program={current} linked={!!app.projectId} apply={revise} />
      </HyperAppLanguage.Provider>
    </div> : <div className="ha-thread" ref={transcript} role="log">
      {!app.history.length && !busy && <div className="ha-intro">
        <p>{closed?.intro ?? t(template ? 'templateIntro' : 'intro')}</p>
        {!template && !closed && <p className="ha-muted">{t('promptHint')}</p>}
      </div>}
      {app.history.map((entry, i) => <div className="ha-turn" key={i}>
        <p className="ha-bubble" dir="auto">{entry.request}</p>
        <HyperAppProgress {...entry} />
        <p dir="auto">{entry.answer}</p>
      </div>)}
      {busy && <><p className="ha-bubble" dir="auto">{pending}</p>
        <HyperAppProgress model={model} activity={activity} live />{construction}</>}
      {error && <p role="alert">{error}</p>}
      {continueBuild && <button type="button" className="ha-solid" onClick={continueBuild}>{t('continueBuild')}</button>}
    </div>}
    {project.error && <small role="alert">{project.error}</small>}
    <div className="ha-dock">
      {closed && <p className="ht-closed" role="note"><Info aria-hidden="true" /><span>{closed.note}</span></p>}
      {!closed && queued !== undefined && <div className="ha-queued">
        <label>{t('queuedFollowUp')}<textarea rows={2} value={queued} onChange={event=>updateQueued(event.target.value)} /></label>
        <button type="button" onClick={()=>updateQueued('')}>{t('removeQueued')}</button>
      </div>}
      {!closed && (models.failed || unavailable) && <div className="ha-unavailable">
        <AlertCircle aria-hidden="true" /><span>{models.failed ? t('catalogFailed') : models.privacy}</span>
        <button type="button" onClick={settings}>{t('settings')}</button>
      </div>}
      <div className="ha-context">
        <label className="ha-project"><Folder aria-hidden="true" />
          <select aria-label={t('chooseProject')} disabled={busy} value={app.projectId ?? ''}
            title={project.project?.name || t('chooseProject')} onChange={event => connect(event.target.value)}>
            <option value="">{t(app.projectId ? 'standalone' : 'useProject')}</option>
            {app.projectId && !project.project && <option value={app.projectId}>{t('unavailable')}</option>}
            {project.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {!codeApp && <>
          <button type="button" disabled={busy} aria-label={t('localEdit')} title={t('localEdit')} aria-controls={editorId}
            aria-expanded={showEditor} onClick={() => customize(!customizing)}>
            <Blocks aria-hidden="true" />{t('components')}
          </button>
          <button type="button" ref={localAction} title={t('localHint')} disabled={busy || !hasDraft}
            onClick={() => { customize(false); buildLocal(); }}>
            <WandSparkles aria-hidden="true" />{t(unavailable || error ? 'offlineRetry' : 'localDraft')}
          </button>
        </>}
      </div>
      {!closed && <>
      <div className="ha-composer">
        <HyperUploadChips files={uploads} disabled={preparing} remove={file => {
          if (reading.current) return;
          setUploads(uploads.filter(entry => entry !== file)); setFileNotice('');
        }} />
        {chips}
        {fileNotice && <small className="px-3 text-destructive" role="alert">{fileNotice}</small>}
        <textarea ref={prompt} dir="auto" rows={3} value={text} maxLength={4000}
          placeholder={t(template ? 'adapt' : app.source ? 'revise' : 'describe')} aria-label={t('describe')}
          title={t(!unavailable ? 'sendHint' : codeApp ? 'noModels' : 'localHint')}
          onChange={event => setText(event.target.value)}
          onPaste={event => {
            const files = Array.from(event.clipboardData.files);
            if (files.length) { event.preventDefault(); void addFiles(files); }
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (unavailable && hasDraft && !codeApp) localAction.current?.focus();
              else send();
            }
          }} />
        <div className="ha-composer-footer">
          <button type="button" aria-label={tr('hyperBots.composer.addFiles')} title={tr('hyperBots.composer.addFiles')}
            disabled={preparing} onClick={() => picker.current?.click()}><Paperclip aria-hidden="true" /></button>
          {models.picker}
          {busy ? <button className="ha-send ha-solid" aria-label={t('stop')} title={t('stop')} onClick={stop}>
            <Square fill="currentColor" /></button> :
            <button className="ha-send ha-solid" aria-label={t('send')} title={t('sendHint')}
              disabled={!hasDraft || !models.ready || preparing} onClick={send}><ArrowUp /></button>}
        </div>
      </div>
      <div className="ha-model-state" title={models.privacy}>
        <Info aria-hidden="true" />
        <span>{models.refreshing ? t('refreshingModels') : models.loading ? t('loading') :
          unavailable ? t('noModels') : models.privacy}</span>
        {models.transport.tools && <span className="ha-tool-status" title={t('tools')}><Wrench role="img" aria-label={t('tools')} /></span>}
      </div>
      </>}
    </div>
  </aside>;
}
