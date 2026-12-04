import { useCallback, useEffect, useRef, useState } from 'react';
import { FolderOpen, RotateCw } from 'lucide-react';
import type { HyperBotFileInfo } from '@shared/HyperBotFiles';
import { Button } from '@/components/ui/button';
import { HyperBotFileCard } from './HyperBotFileCard';

export function HyperBotFilesView({ botId }: { botId: string }) {
  const [files, setFiles] = useState<HyperBotFileInfo[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [openError, setOpenError] = useState('');
  const [revision, setRevision] = useState(0);
  const request = useRef(0);
  const [opening, setOpening] = useState(false);
  const api = typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots;
  const refresh = useCallback(async () => {
    const id = ++request.current;
    try {
      const result = await api?.listFiles({ botId });
      if (id !== request.current) return;
      if (result?.ok) { setFiles(result.value); setLoadError(''); setRevision(current => current + 1); }
      else setLoadError(result?.message ?? 'The bot folder is unavailable.');
    } catch { if (id === request.current) setLoadError('The bot files could not be loaded.'); }
  }, [api, botId]);
  useEffect(() => { void refresh(); return () => { request.current++; }; }, [refresh]);
  const open = async () => {
    if (!api || opening) return;
    setOpening(true); setOpenError('');
    try {
      const result = await api.openFolder({ botId });
      if (!result.ok) setOpenError(result.message);
    } catch { setOpenError('The bot folder could not be opened.'); }
    finally { setOpening(false); }
  };
  return <div className="hb-files-view">
    <div className="hb-file-actions">
      <Button type="button" size="sm" variant="outline" disabled={opening} onClick={() => void open()}><FolderOpen aria-hidden="true" />Open bot folder</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => void refresh()}><RotateCw aria-hidden="true" />Refresh</Button>
    </div>
    {loadError && <p className="card__error" role="alert">{loadError}</p>}
    {openError && <p className="card__error" role="alert">{openError}</p>}
    {files === null && !loadError && <p className="panel-empty" role="status">Loading files…</p>}
    {files?.length === 0 && <p className="panel-empty">Uploads and files created by this bot will appear here.</p>}
    {!!files?.length && <ul className="hb-files-list">
      {files.map(file => <li key={revision + ':' + file.name}><HyperBotFileCard file={{ botId, ...file }} onDelete={setFiles} /></li>)}
    </ul>}
  </div>;
}
