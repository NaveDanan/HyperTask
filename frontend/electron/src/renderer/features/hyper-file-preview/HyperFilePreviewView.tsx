// Ported from t3code (apps/web/src/components/files/AttachmentFilePreview.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Check, ChevronRight, Code2, Copy, Download, Eye, ExternalLink, FolderOpen, Table2, WrapText } from 'lucide-react';
import { toast } from 'sonner';
import { HYPER_BOT_PREVIEW_BYTES, type HyperBotFileBytes, type HyperBotFileTarget } from '@shared/HyperBotFiles';
import type { HyperBotsApi } from '@shared/HyperBots';
import type { IpcResult } from '@shared/api';
import { useI18nStore, useTr } from '@/i18n';
import { useAppearancePref } from '@/features/settings/appearance/font-families';
import HyperFilePreviewMarkdown from './HyperFilePreviewMarkdown';
import { HyperBotFileNameText } from '@/features/hyper-bots/HyperBotFileCard';
import { Button } from '@/components/ui/button';
import { HyperFilePreviewAction, HyperFilePreviewFailure, HyperFilePreviewLoading, HyperFilePreviewNotice } from './HyperFilePreviewChrome';
import { hyperDecodePreviewText, hyperFilePreviewDelimiter, hyperFilePreviewExtension, hyperFilePreviewKind } from './HyperFilePreviewKind';
import { HYPER_FILE_PREVIEW_RENDERERS } from './HyperFilePreviewRenderers';
import type { HyperFilePreviewTab } from './HyperFilePreviewStore';

const HyperFilePreviewSource = lazy(() => import('./HyperFilePreviewSource'));
const HyperFilePreviewTable = lazy(() => import('./HyperFilePreviewTable'));

/** Text shows whole: the source and table views are virtualised, and main sends at most 16 MB. */
export const HYPER_FILE_PREVIEW_TEXT_BYTES = HYPER_BOT_PREVIEW_BYTES;

export type HyperFilePreviewApi = Pick<HyperBotsApi, 'readFile' | 'saveFile' | 'launchFile' | 'revealFile'>;

export function hyperFilePreviewSize(size: number, locale: string) {
  const unit = size < 1024 ? 'B' : size < 1024 * 1024 ? 'KB' : 'MB';
  const value = unit === 'B' ? size : unit === 'KB' ? size / 1024 : size / (1024 * 1024);
  return new Intl.NumberFormat(locale, { maximumFractionDigits: unit === 'MB' ? 1 : 0, useGrouping: false }).format(value) + ' ' + unit;
}

/** A message from main reads as is; an i18n key (from older callers) is translated. */
const messageOf = (result: { message?: string }, tr: (key: string) => string, fallback: string) =>
  result.message ? (result.message.startsWith('hyperBots.') ? tr(result.message) : result.message) : tr(fallback);

export function HyperFilePreviewView({ tab, api, origin, onPatch }: {
  tab: HyperFilePreviewTab;
  api: HyperFilePreviewApi;
  /** Where the file lives, shown before its name (the bot's files, a project, memory or soul). */
  origin: string;
  onPatch: (patch: Pick<HyperFilePreviewTab, 'rendered' | 'wrap'>) => void;
}) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const target: HyperBotFileTarget = tab.target;
  const name = target.name;
  const kind = hyperFilePreviewKind({ name });
  const delimiter = hyperFilePreviewDelimiter({ name });
  const renderedMode = kind === 'markdown' ? 'markdown' : delimiter ? 'table' : null;
  const rendered = tab.rendered ?? true;
  const defaultWrap = useAppearancePref(prefs => prefs.wordWrap);
  const wrap = tab.wrap ?? defaultWrap;
  const [retry, setRetry] = useState(0);
  const [file, setFile] = useState<{ ok: true; value: HyperBotFileBytes } | { ok: false; message: string } | null>(null);
  const [busy, setBusy] = useState<'save' | 'launch' | 'reveal' | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFile(null);
    void api.readFile(target).then(
      result => { if (!cancelled) setFile(result.ok ? { ok: true, value: result.value } : { ok: false, message: messageOf(result, tr, 'hyperBots.preview.loadError') }); },
      () => { if (!cancelled) setFile({ ok: false, message: tr('hyperBots.preview.loadError') }); },
    );
    return () => { cancelled = true; };
    // A new revision (the same file opened again) or Try again reads the file afresh.
  }, [api, tab.id, tab.revision, target.digest, retry]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const textKind = kind === 'text' || kind === 'markdown';
  const data = file?.ok ? file.value.data : null;
  const content = useMemo(() => data && textKind ? hyperDecodePreviewText(data, HYPER_FILE_PREVIEW_TEXT_BYTES) : null, [data, textKind]);
  const size = file?.ok ? file.value.size : tab.size;
  const showsSource = !!content && !(renderedMode && rendered);

  const act = async (which: 'save' | 'launch' | 'reveal', run: () => Promise<IpcResult<unknown>>, fallback: string) => {
    if (busy) return;
    setBusy(which);
    try {
      const result = await run();
      if (!result.ok) toast.error(messageOf(result, tr, fallback));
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
    : !file.ok ? <HyperFilePreviewFailure message={file.message} onRetry={() => setRetry(value => value + 1)} />
    : textKind ? (!content ? <HyperFilePreviewLoading /> : <Suspense fallback={<HyperFilePreviewLoading />}>
      {delimiter && rendered ? <HyperFilePreviewTable text={content.text} delimiter={delimiter} label={label} positionKey={tab.id} />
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
        <Button type="button" size="sm" disabled={!!busy} onClick={launch}><ExternalLink aria-hidden="true" />{tr('hyperBots.preview.open')}</Button>
        <Button type="button" size="sm" variant="outline" disabled={!!busy} onClick={save}><Download aria-hidden="true" />{tr('hyperBots.preview.save')}</Button>
      </div>
    </div>;

  return <div className="hfp-file" data-preview-kind={kind}>
    <div className="hfp-subheader" data-surface-subheader>
      <div className="hfp-crumbs">
        <bdi className="hfp-crumbs__origin" dir="auto">{origin}</bdi>
        <ChevronRight className="hfp-crumbs__sep hyper-mirror-icon" aria-hidden="true" />
        <span className="hfp-crumbs__name" aria-current="page"><HyperBotFileNameText name={name} /></span>
        {size !== undefined && size > 0 && <bdi className="hfp-crumbs__size" dir="ltr">{hyperFilePreviewSize(size, locale)}</bdi>}
      </div>
      {renderedMode && <HyperFilePreviewAction
        label={rendered ? tr(renderedMode === 'markdown' ? 'hyperBots.preview.showMarkdownSource' : 'hyperBots.preview.showSource') : tr(renderedMode === 'markdown' ? 'hyperBots.preview.showRenderedMarkdown' : 'hyperBots.preview.showTable')}
        pressed={rendered} onPress={() => onPatch({ rendered: !rendered })}>
        {rendered ? <Code2 className="size-3.5" /> : renderedMode === 'table' ? <Table2 className="size-3.5" /> : <Eye className="size-3.5" />}
      </HyperFilePreviewAction>}
      {showsSource && <HyperFilePreviewAction label={wrap ? tr('hyperBots.preview.wrapOff') : tr('hyperBots.preview.wrapOn')} pressed={wrap} onPress={() => onPatch({ wrap: !wrap })}>
        <WrapText className="size-3.5" />
      </HyperFilePreviewAction>}
      {content && <HyperFilePreviewAction label={copied ? tr('hyperBots.preview.copied') : content.truncated ? tr('hyperBots.preview.copyPreview') : tr('hyperBots.preview.copy')} onPress={copy}>
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </HyperFilePreviewAction>}
      <HyperFilePreviewAction label={busy === 'save' ? tr('hyperBots.preview.saving') : tr('hyperBots.preview.save')} disabled={!!busy} onPress={save}><Download className="size-3.5" /></HyperFilePreviewAction>
      <HyperFilePreviewAction label={tr('hyperBots.preview.openDefault')} disabled={!!busy} onPress={launch}><ExternalLink className="size-3.5" /></HyperFilePreviewAction>
      <HyperFilePreviewAction label={tr('hyperBots.preview.reveal')} disabled={!!busy} onPress={reveal}><FolderOpen className="size-3.5" /></HyperFilePreviewAction>
    </div>
    {content?.truncated && <HyperFilePreviewNotice>{tr('hyperBots.preview.truncated', { namedArgs: { size: (size ?? 0).toLocaleString(locale) } })}</HyperFilePreviewNotice>}
    {body}
  </div>;
}
