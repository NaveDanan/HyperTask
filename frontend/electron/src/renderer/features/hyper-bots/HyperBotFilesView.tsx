import { useCallback, useEffect, useState } from 'react';
import { FolderOpen, RotateCw } from 'lucide-react';
import type { HyperBotFileInfo } from '@shared/HyperBotFiles';
import { Button } from '@/components/ui/button';
import { HyperBotFileCard } from './HyperBotFileCard';

export function HyperBotFilesView({ botId }: { botId: string }) {
  const [files, setFiles] = useState<HyperBotFileInfo[] | null>(null);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState(false);
  const api = typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots;
  const refresh = useCallback(async () => {
    try {
      const result = await api?.listFiles({ botId });
      if (result?.ok) { setFiles(result.value); setError(''); }
      else setError(result?.message ?? 'The bot folder is unavailable.');
    } catch { setError('The bot files could not be loaded.'); }
  }, [api, botId]);
  useEffect(() => { void refresh(); }, [refresh]);
  const open = async () => {
    if (!api || opening) return;
    setOpening(true); setError('');
    try {
      const result = await api.openFolder({ botId });
      if (!result.ok) setError(result.message);
    } catch { setError('The bot folder could not be opened.'); }
    finally { setOpening(false); }
  };
  return <div className="hb-files-view">
    <div className="hb-file-actions">
      <Button type="button" size="sm" variant="outline" disabled={opening} onClick={() => void open()}><FolderOpen aria-hidden="true" />Open bot folder</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => void refresh()}><RotateCw aria-hidden="true" />Refresh</Button>
    </div>
    {error && <p className="card__error" role="alert">{error}</p>}
    {files === null && !error && <p className="panel-empty" role="status">Loading files…</p>}
    {files?.length === 0 && <p className="panel-empty">Uploads and files created by this bot will appear here.</p>}
    {!!files?.length && <ul className="hb-files-list">
      {files.map(file => <li key={file.name}><HyperBotFileCard file={{ botId, ...file }} onDelete={setFiles} /></li>)}
    </ul>}
  </div>;
}
