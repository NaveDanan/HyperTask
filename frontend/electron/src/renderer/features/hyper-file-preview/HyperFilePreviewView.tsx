// Ported from t3code (apps/web/src/components/files/AttachmentFilePreview.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Check, ChevronRight, Code2, Copy, Download, Eye, ExternalLink, FolderOpen, FolderTree, RefreshCw, Table2, WrapText } from 'lucide-react';
import { toast } from 'sonner';
import { HYPER_BOT_FILE_GONE, HYPER_BOT_PREVIEW_BYTES, hyperBotLaunchesCopy, type HyperBotFileBytes, type HyperBotFileTarget } from '@shared/HyperBotFiles';
import type { HyperBotsApi } from '@shared/HyperBots';
import type { IpcResult } from '@shared/api';
import { useI18nStore, useTr } from '@/i18n';
import { useAppearancePref } from '@/features/settings/appearance/font-families';
import { cn } from '@/lib/utils';
import HyperFilePreviewMarkdown from './HyperFilePreviewMarkdown';
import { HyperBotFileNameText } from '@/features/hyper-bots/HyperBotFileCard';
import { Button } from '@/components/ui/button';
import { HyperFilePreviewAction, HyperFilePreviewFailure, HyperFilePreviewLoading, HyperFilePreviewNotice } from './HyperFilePreviewChrome';
import { hyperDecodePreviewText, hyperFilePreviewDelimiter, hyperFilePreviewExtension, hyperFilePreviewKind } from './HyperFilePreviewKind';
import type { HyperFilePreviewEntry, HyperFilePreviewFiles } from './HyperFilePreviewFiles';
import { HyperFilePreviewFolderMenu } from './HyperFilePreviewFolderMenu';
import { HYPER_FILE_PREVIEW_RENDERERS } from './HyperFilePreviewRenderers';
import HyperFilePreviewHtml, { hyperFilePreviewIsHtml } from './HyperFilePreviewHtml';
import type { HyperFilePreviewTab } from './HyperFilePreviewStore';

const HyperFilePreviewSource = lazy(() => import('./HyperFilePreviewSource'));
const HyperFilePreviewTable = lazy(() => import('./HyperFilePreviewTable'));

/** Text shows whole: the source and table views are virtualised, and main sends at most 16 MB. */
export const HYPER_FILE_PREVIEW_TEXT_BYTES = HYPER_BOT_PREVIEW_BYTES;

/** The toggle's label while rendered (go to source) and while showing source (go back). */
const HYPER_FILE_PREVIEW_TOGGLE = {
  markdown: ['hyperBots.preview.showMarkdownSource', 'hyperBots.preview.showRenderedMarkdown'],
  html: ['hyperBots.preview.showHtmlSource', 'hyperBots.preview.showRenderedHtml'],
  table: ['hyperBots.preview.showSource', 'hyperBots.preview.showTable'],
} as const;

export type HyperFilePreviewApi = Pick<HyperBotsApi, 'readFile' | 'saveFile' | 'launchFile' | 'revealFile'>;

export function hyperFilePreviewSize(size: number, locale: string) {
  const unit = size < 1024 ? 'B' : size < 1024 * 1024 ? 'KB' : 'MB';
  const value = unit === 'B' ? size : unit === 'KB' ? size / 1024 : size / (1024 * 1024);
  return new Intl.NumberFormat(locale, { maximumFractionDigits: unit === 'MB' ? 1 : 0, useGrouping: false }).format(value) + ' ' + unit;
}

/** Main's file errors, shown in the owner's language. */
const MAIN_MESSAGES: Readonly<Record<string, string>> = {
  [HYPER_BOT_FILE_GONE]: 'hyperBots.preview.gone',
  'This file is too large to preview.': 'hyperBots.preview.tooLarge',
  'This file exceeds the size limit.': 'hyperBots.preview.overLimit',
  'The file changed while it was being read.': 'hyperBots.preview.changing',
  'The signed-in account changed.': 'hyperBots.preview.accountChanged',
  'Choose a destination outside the managed bot folders.': 'hyperBots.preview.saveOutside',
  'This bot folder is unavailable.': 'hyperBots.preview.botUnavailable',
  'This project is unavailable, or you no longer have access to it.': 'hyperBots.preview.projectUnavailable',
  'Project files are unavailable.': 'hyperBots.preview.projectFilesUnavailable',
  'The operating system could not open this item.': 'hyperBots.preview.systemOpen',
  'The bot folder contains an unsafe path or link.': 'hyperBots.preview.unsafePath',
};

/** The i18n key for a failure: a known message from main, a key, or else the action's own message. */
export const hyperFilePreviewMessageKey = (result: { message?: string }, fallback: string) => {
  const message = result.message ?? '';
  return MAIN_MESSAGES[message] ?? (message.startsWith('hyperBots.') ? message : fallback);
};

type HyperFilePreviewRead = { ok: true; value: HyperBotFileBytes; target: HyperBotFileTarget; changed: boolean } | { ok: false; messageKey: string };

/**
 * Reads the tab's file. A chat card opens the file as it was when the reply was written (its digest); once the bot has
 * changed it in place, the current file is read instead and marked changed, so it still previews, saves and opens.
 */
async function readPreview(api: HyperFilePreviewApi, target: HyperBotFileTarget): Promise<HyperFilePreviewRead> {
  const fail = (result: { message?: string }) => ({ ok: false as const, messageKey: hyperFilePreviewMessageKey(result, 'hyperBots.preview.loadError') });
  const first = await api.readFile(target);
  if (first.ok) return { ok: true, value: first.value, target, changed: false };
  if (!target.digest || first.message !== HYPER_BOT_FILE_GONE) return fail(first);
  const { digest: _digest, ...current } = target;
  const second = await api.readFile(current);
  if (!second.ok) return fail(second);
  // The actions keep to the version on show: if the bot changes the file again, they refuse instead of taking that.
  return { ok: true, value: second.value, target: { ...current, digest: await hyperFilePreviewDigest(second.value.data) }, changed: true };
}

/** The SHA-256 of a file's bytes, as main addresses a version of a file. */
async function hyperFilePreviewDigest(data: Uint8Array) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>));
  return [...hash].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

const sameTarget = (a: HyperBotFileTarget, b: HyperBotFileTarget) => JSON.stringify(a) === JSON.stringify(b);

const sameBytes = (a: Uint8Array, b: Uint8Array) => {
  if (a.byteLength !== b.byteLength) return false;
  for (let index = 0; index < a.byteLength; index++) if (a[index] !== b[index]) return false;
  return true;
};

export function HyperFilePreviewView({ tab, api, origin, onPatch, refreshKey, files, onOpenEntry, explorer }: {
  tab: HyperFilePreviewTab;
  /** Changes when the bot may have changed files, so the file is read again. */
  refreshKey?: string;
  api: HyperFilePreviewApi;
  /** Where the file lives, shown before its name (the bot's files, a project, memory or soul). */
  origin: string;
  onPatch: (patch: Pick<HyperFilePreviewTab, 'rendered' | 'wrap'>) => void;
  /** The conversation's files: the folder breadcrumb lists the files beside this one. */
  files?: HyperFilePreviewFiles;
  onOpenEntry?: (entry: HyperFilePreviewEntry) => void;
  /** Shows or hides the file list beside the file. */
  explorer?: { open: boolean; onToggle: () => void };
}) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const name = tab.target.name;
  const kind = hyperFilePreviewKind({ name });
  const delimiter = hyperFilePreviewDelimiter({ name });
  const renderedMode = kind === 'markdown' ? 'markdown' : hyperFilePreviewIsHtml(name) ? 'html' : delimiter ? 'table' : null;
  // A restored HTML tab waits in source view: its page runs only once the owner opens the file or shows it.
  const rendered = renderedMode === 'html' && tab.restored ? false : tab.rendered ?? true;
  const defaultWrap = useAppearancePref(prefs => prefs.wordWrap);
  const wrap = tab.wrap ?? defaultWrap;
  const [retry, setRetry] = useState(0);
  const [file, setFile] = useState<HyperFilePreviewRead | null>(null);
  const [reading, setReading] = useState(false);
  // The tab and revision the last read finished for: a page runs only from the bytes asked for, never the ones shown before.
  const [readFor, setReadFor] = useState<string | null>(null);
  const revisionKey = `${tab.id}:${tab.revision}`;
  const [busy, setBusy] = useState<'save' | 'launch' | 'reveal' | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // A file on show stays while it is read again, so a refresh neither flashes nor loses the place in it.
    setFile(current => current?.ok ? current : null);
    setReading(true);
    void readPreview(api, tab.target).then(
      next => {
        if (cancelled) return;
        setReadFor(revisionKey);
        setFile(current => {
          if (!current?.ok || !next.ok || !sameBytes(current.value.data, next.value.data)) return next;
          // Unchanged bytes keep the view as it is; the actions still take the latest target.
          return current.changed === next.changed && sameTarget(current.target, next.target) ? current : { ...next, value: current.value };
        });
      },
      () => { if (!cancelled) { setReadFor(revisionKey); setFile({ ok: false, messageKey: 'hyperBots.preview.loadError' }); } },
    ).finally(() => { if (!cancelled) setReading(false); });
    return () => { cancelled = true; };
    // A new revision (the same file opened again), a change by the bot, Refresh or Try again reads the file afresh.
  }, [api, tab.id, tab.revision, tab.target.digest, retry, refreshKey]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const textKind = kind === 'text' || kind === 'markdown';
  const data = file?.ok ? file.value.data : null;
  const content = useMemo(() => data && textKind ? hyperDecodePreviewText(data, HYPER_FILE_PREVIEW_TEXT_BYTES) : null, [data, textKind]);
  const size = file?.ok ? file.value.size : tab.size;
  // The header actions act on the file that is shown: the current one once it has changed since the reply.
  const target = file?.ok ? file.target : tab.target;
  const showsSource = !!content && !(renderedMode && rendered);
  // A rendered page shows the whole file; Copy would take only the part the source view shows, so it waits for that view.
  const htmlCut = renderedMode === 'html' && rendered && !!content?.truncated;

  const act = async (which: 'save' | 'launch' | 'reveal', run: () => Promise<IpcResult<unknown>>, fallback: string) => {
    if (busy) return;
    setBusy(which);
    try {
      const result = await run();
      if (!result.ok) toast.error(tr(hyperFilePreviewMessageKey(result, fallback)));
    } catch { toast.error(tr(fallback)); }
    finally { setBusy(null); }
  };
  const save = () => void act('save', () => api.saveFile(target), 'hyperBots.preview.saveError');
  const launch = () => void act('launch', () => api.launchFile(target), 'hyperBots.preview.openError');
  const reveal = () => void act('reveal', () => api.revealFile(target), 'hyperBots.preview.revealError');
  const copy = () => {
    if (!content) return;
    void navigator.clipboard.writeText(content.text).then(() => setCopied(true), () => toast.error(tr('hyperBots.preview.copyError')));
  };

  const extension = hyperFilePreviewExtension(name);
  const Renderer = HYPER_FILE_PREVIEW_RENDERERS[kind];
  const label = tr('hyperBots.preview.contentOf', { namedArgs: { name } });
  const body = file === null ? <HyperFilePreviewLoading />
    : !file.ok ? <HyperFilePreviewFailure message={tr(file.messageKey)} onRetry={() => setRetry(value => value + 1)} />
    : textKind ? (!content ? <HyperFilePreviewLoading /> : <Suspense fallback={<HyperFilePreviewLoading />}>
      {renderedMode === 'html' && rendered ? (readFor === revisionKey ? <HyperFilePreviewHtml data={file.value.data} name={name} /> : <HyperFilePreviewLoading />)
        : delimiter && rendered ? <HyperFilePreviewTable text={content.text} delimiter={delimiter} label={label} positionKey={tab.id} />
        : kind === 'markdown' && rendered ? <HyperFilePreviewMarkdown text={content.text} label={label} positionKey={tab.id} />
        : <HyperFilePreviewSource name={name} text={content.text} wrap={wrap} label={label} positionKey={tab.id} />}
    </Suspense>)
    : Renderer ? <Suspense fallback={<HyperFilePreviewLoading />}><Renderer data={file.value.data} name={name} size={file.value.size} positionKey={tab.id} /></Suspense>
    : <div className="hfp-center hfp-fallback">
      <p className="text-sm font-medium">{tr('hyperBots.preview.noPreview')}</p>
      <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">{extension
        ? tr('hyperBots.preview.noPreviewHelpNamed', { namedArgs: { extension } })
        : tr('hyperBots.preview.noPreviewHelp')}</p>
      <div className="flex gap-2">
        {/* Types that do not open as a copy only show in their folder (a rule in main), so the button says so. */}
        {hyperBotLaunchesCopy(name)
          ? <Button type="button" size="sm" disabled={!!busy} onClick={launch}><ExternalLink aria-hidden="true" />{tr('hyperBots.preview.openDefault')}</Button>
          : <Button type="button" size="sm" disabled={!!busy} onClick={reveal}><FolderOpen aria-hidden="true" />{tr('hyperBots.preview.reveal')}</Button>}
        <Button type="button" size="sm" variant="outline" disabled={!!busy} onClick={save}><Download aria-hidden="true" />{tr('hyperBots.preview.save')}</Button>
      </div>
    </div>;

  return <div className="hfp-file" data-preview-kind={kind}>
    <div className="hfp-file__top">
      <div className="hfp-subheader" data-surface-subheader>
        <div className="hfp-crumbs">
          <bdi className="hfp-crumbs__origin" dir="auto">{origin}</bdi>
          {files && onOpenEntry && files.covers(tab.target)
            ? <HyperFilePreviewFolderMenu files={files} folder={origin} target={target} onOpen={onOpenEntry} />
            : <ChevronRight className="hfp-crumbs__sep hyper-mirror-icon" aria-hidden="true" />}
          <span className="hfp-crumbs__name" aria-current="page"><HyperBotFileNameText name={name} /></span>
          {size !== undefined && size > 0 && <bdi className="hfp-crumbs__size" dir="ltr">{hyperFilePreviewSize(size, locale)}</bdi>}
        </div>
        {renderedMode && <HyperFilePreviewAction
          label={tr(HYPER_FILE_PREVIEW_TOGGLE[renderedMode][rendered ? 0 : 1])}
          pressed={rendered} onPress={() => onPatch({ rendered: !rendered })}>
          {rendered ? <Code2 className="size-3.5" /> : renderedMode === 'table' ? <Table2 className="size-3.5" /> : <Eye className="size-3.5" />}
        </HyperFilePreviewAction>}
        {showsSource && <HyperFilePreviewAction label={wrap ? tr('hyperBots.preview.wrapOff') : tr('hyperBots.preview.wrapOn')} pressed={wrap} onPress={() => onPatch({ wrap: !wrap })}>
          <WrapText className="size-3.5" />
        </HyperFilePreviewAction>}
        {content && !htmlCut && <HyperFilePreviewAction label={copied ? tr('hyperBots.preview.copied') : content.truncated ? tr('hyperBots.preview.copyPreview') : tr('hyperBots.preview.copy')} onPress={copy}>
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </HyperFilePreviewAction>}
        <HyperFilePreviewAction label={tr('hyperBots.preview.refresh')} disabled={reading} onPress={() => setRetry(value => value + 1)}>
          <RefreshCw className={cn('size-3.5', reading && file !== null && 'animate-spin')} />
        </HyperFilePreviewAction>
        <HyperFilePreviewAction label={busy === 'save' ? tr('hyperBots.preview.saving') : tr('hyperBots.preview.save')} disabled={!!busy} onPress={save}><Download className="size-3.5" /></HyperFilePreviewAction>
        {/* Scripts, code and other types only show in their folder, which Show in folder already does. */}
        {hyperBotLaunchesCopy(name) && <HyperFilePreviewAction label={tr('hyperBots.preview.openDefault')} disabled={!!busy} onPress={launch}><ExternalLink className="size-3.5" /></HyperFilePreviewAction>}
        <HyperFilePreviewAction label={tr('hyperBots.preview.reveal')} disabled={!!busy} onPress={reveal}><FolderOpen className="size-3.5" /></HyperFilePreviewAction>
        {explorer && <HyperFilePreviewAction label={explorer.open ? tr('hyperBots.preview.hideExplorer') : tr('hyperBots.preview.showExplorer')} pressed={explorer.open} onPress={explorer.onToggle}>
          <FolderTree className="size-3.5" />
        </HyperFilePreviewAction>}
      </div>
      {file?.ok && file.changed && <HyperFilePreviewNotice>{tr('hyperBots.preview.changedSinceReply')}</HyperFilePreviewNotice>}
      {content?.truncated && !(renderedMode === 'html' && rendered) && <HyperFilePreviewNotice>{tr('hyperBots.preview.truncated', { namedArgs: { size: (size ?? 0).toLocaleString(locale) } })}</HyperFilePreviewNotice>}
    </div>
    <div className="hfp-file__body">{body}</div>
  </div>;
}
