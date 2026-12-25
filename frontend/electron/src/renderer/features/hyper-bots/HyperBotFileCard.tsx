import { useI18nStore, useTr } from '@/i18n';
import { useEffect, useState } from 'react';
import { Download, ExternalLink, Trash2 } from 'lucide-react';
import type { HyperBotArtifact, HyperBotFileInfo, HyperBotFileTarget } from '@shared/HyperBotFiles';
import type { IpcResult } from '@shared/api';
import { Button } from '@/components/ui/button';
import { HyperFileTypeIcon } from '@/components/HyperFileTypeIcon';
import { textDirection } from '@/lib/HyperTextDirection';
import { hyperBotFilesChanged, hyperBotPreviewTarget, useHyperBotPreview } from './HyperBotPreview';

function sizeLabel(size: number, locale: string) {
  const unit = size < 1024 ? 'byte' : size < 1024 * 1024 ? 'kilobyte' : 'megabyte';
  const value = unit === 'byte' ? size : unit === 'kilobyte' ? size / 1024 : size / (1024 * 1024);
  const digits = unit === 'megabyte' ? 1 : 0;
  const number = new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false });
  const suffix = unit === 'byte' ? 'B' : unit === 'kilobyte' ? 'KB' : 'MB';
  return number.format(value) + ' ' + suffix;
}

/** Isolates a right-to-left base name so the extension stays at the end, as file managers show it. */
export function HyperBotFileNameText({ name }: { name: string }) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return <bdi dir="auto" title={name}>{name}</bdi>;
  return <bdi dir="ltr" title={name}><bdi dir="auto">{name.slice(0, dot)}</bdi>{name.slice(dot)}</bdi>;
}

export function HyperBotFileCard({ file, onDelete }: { file: HyperBotFileTarget & Pick<HyperBotArtifact, 'size' | 'label' | 'sheet' | 'range'> & { projectName?: string }; onDelete?: (files: HyperBotFileInfo[]) => void }) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const [working, setWorking] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const api = typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots;
  // In a Hyper-Bot conversation Open shows the file in the preview panel beside the chat.
  const openPreview = useHyperBotPreview();
  const showPreview = openPreview ? () => openPreview(hyperBotPreviewTarget(file), { size: file.size, ...(file.label && { label: file.label }) }) : null;
  // A project file lives in that project's files folder; without projectId main would look in the bot folder.
  const target = { botId: file.botId, name: file.name, ...(file.digest && { digest: file.digest }), ...(file.botInstance && { botInstance: file.botInstance }), ...(file.projectId && { projectId: file.projectId }) };
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 4000);
    return () => clearTimeout(timer);
  }, [saved]);
  const act = async <T,>(run: () => Promise<IpcResult<T>>, take?: (value: T) => void) => {
    if (working) return;
    setWorking(true); setError(''); setSaved(false);
    try {
      const result = await run();
      if (result.ok) take?.(result.value);
      else setError(result.message);
    } catch { setError('hyperBots.files.actionError'); }
    finally { setWorking(false); }
  };
  const direction = textDirection(file.label || file.name) === 'rtl' ? 'rtl' : undefined;
  return <div className="hb-file-card" dir={direction}>
    <div className="hb-file-row">
      <HyperFileTypeIcon name={file.name} size={15} variant="inline" className="hb-file-icon" />
      <div className="hb-file-label">
        {showPreview ? <button type="button" className="hb-file-name-link" onClick={showPreview}>{file.label ? <bdi dir="auto" title={file.name}>{file.label}</bdi> : <HyperBotFileNameText name={file.name} />}</button>
          : file.label ? <bdi dir="auto" title={file.name}>{file.label}</bdi> : <HyperBotFileNameText name={file.name} />}
        <span>{file.label && <><HyperBotFileNameText name={file.name} /> · </>}<bdi dir="ltr">{sizeLabel(file.size, locale)}</bdi>
          {file.projectName && <> · <bdi dir="auto">{file.projectName}</bdi></>}
          {file.sheet && <> · <bdi dir="auto">{file.sheet}</bdi></>}{file.range && <> · <bdi dir="ltr">{file.range}</bdi></>}
        </span>
      </div>
      {api && <div className="hb-file-actions">
        {confirm && onDelete ? <>
          <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>{tr('hyperBots.common.keep')}</Button>
          <Button size="sm" variant="destructive" disabled={working} onClick={() => void act(() => api.deleteFile(target), files => { hyperBotFilesChanged(); onDelete(files); })}>{tr('hyperBots.files.deleteFile')}</Button>
        </> : <>
          <Button size="sm" variant="ghost" className="hb-file-action-btn" disabled={working} aria-label={tr('hyperBots.files.downloadNamed', { namedArgs: { name: file.name } })} onClick={() => void act(() => api.saveFile(target), setSaved)}><Download size={13} aria-hidden="true" /><span>{tr('hyperBots.files.download')}</span></Button>
          <Button size="sm" variant="ghost" className="hb-file-action-btn" disabled={working} aria-label={preview === null ? tr('hyperBots.files.openNamed', { namedArgs: { name: file.name } }) : tr('hyperBots.files.closePreview', { namedArgs: { name: file.name } })}
            onClick={() => showPreview ? showPreview() : preview === null ? void act(() => api.openFile(target), setPreview) : setPreview(null)}><ExternalLink size={13} aria-hidden="true" /><span>{preview === null ? tr('hyperBots.files.open') : tr('hyperBots.common.close')}</span></Button>
          {onDelete && <Button size="icon-sm" variant="ghost" className="hb-file-action-btn" disabled={working} aria-label={tr('hyperBots.files.deleteNamed', { namedArgs: { name: file.name } })} onClick={() => setConfirm(true)}><Trash2 size={13} aria-hidden="true" /></Button>}
        </>}
      </div>}
    </div>
    {error && <p className="card__error" dir="auto" role="alert">{tr(error)}</p>}
    {saved && <p className="panel-empty" role="status">{tr('hyperBots.common.saved')}</p>}
    {preview !== null && <pre className="hb-file-preview" dir="auto" tabIndex={0} aria-label={tr('hyperBots.files.previewOf', { namedArgs: { name: file.name } })}>{preview || tr('hyperBots.files.emptyPreview')}</pre>}
  </div>;
}
