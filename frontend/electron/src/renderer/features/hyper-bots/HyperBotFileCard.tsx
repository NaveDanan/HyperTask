import { useEffect, useState } from 'react';
import { Download, ExternalLink, Trash2 } from 'lucide-react';
import type { HyperBotArtifact, HyperBotFileInfo, HyperBotFileTarget } from '@shared/HyperBotFiles';
import type { IpcResult } from '@shared/api';
import { Button } from '@/components/ui/button';
import { HyperFileTypeIcon } from '@/components/HyperFileTypeIcon';

const sizeLabel = (size: number) => size < 1024 ? size + ' B' : size < 1024 * 1024
  ? Math.round(size / 1024) + ' KB' : (size / (1024 * 1024)).toFixed(1) + ' MB';

/** Isolates a right-to-left base name so the extension stays at the end, as file managers show it. */
export function HyperBotFileNameText({ name }: { name: string }) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return <bdi dir="auto" title={name}>{name}</bdi>;
  return <bdi dir="ltr" title={name}><bdi dir="auto">{name.slice(0, dot)}</bdi>{name.slice(dot)}</bdi>;
}

export function HyperBotFileCard({ file, onDelete }: { file: HyperBotFileTarget & Pick<HyperBotArtifact, 'size' | 'label' | 'sheet' | 'range'> & { projectName?: string }; onDelete?: (files: HyperBotFileInfo[]) => void }) {
  const [working, setWorking] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const api = typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots;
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
    } catch { setError('The file action could not be completed.'); }
    finally { setWorking(false); }
  };
  return <div className="hb-file-card">
    <div className="hb-file-row">
      <HyperFileTypeIcon name={file.name} size={17} variant="inline" className="hb-file-icon" />
      <div className="hb-file-label">
        {file.label ? <bdi dir="auto" title={file.name}>{file.label}</bdi> : <HyperBotFileNameText name={file.name} />}
        <span>{file.label && <><HyperBotFileNameText name={file.name} /> · </>}{sizeLabel(file.size)}
          {file.projectName && <> · <bdi dir="auto">{file.projectName}</bdi></>}
          {file.sheet && <> · <bdi dir="auto">{file.sheet}</bdi></>}{file.range && <> · <bdi dir="ltr">{file.range}</bdi></>}
        </span>
      </div>
      {api && <div className="hb-file-actions">
        {confirm && onDelete ? <>
          <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>Keep</Button>
          <Button size="sm" variant="destructive" disabled={working} onClick={() => void act(() => api.deleteFile(target), onDelete)}>Delete file</Button>
        </> : <>
          <Button size="sm" variant="ghost" disabled={working} aria-label={'Download ' + file.name} onClick={() => void act(() => api.saveFile(target), setSaved)}><Download aria-hidden="true" />Download</Button>
          <Button size="sm" variant="ghost" disabled={working} aria-label={(preview === null ? 'Open ' : 'Close preview of ') + file.name}
            onClick={() => preview === null ? void act(() => api.openFile(target), setPreview) : setPreview(null)}><ExternalLink aria-hidden="true" />{preview === null ? 'Open' : 'Close'}</Button>
          {onDelete && <Button size="icon-sm" variant="ghost" disabled={working} aria-label={'Delete ' + file.name} onClick={() => setConfirm(true)}><Trash2 aria-hidden="true" /></Button>}
        </>}
      </div>}
    </div>
    {error && <p className="card__error" role="alert">{error}</p>}
    {saved && <p className="panel-empty" role="status">Saved.</p>}
    {preview !== null && <pre className="hb-file-preview" tabIndex={0} aria-label={'Preview of ' + file.name}>{preview || '(Empty file)'}</pre>}
  </div>;
}
