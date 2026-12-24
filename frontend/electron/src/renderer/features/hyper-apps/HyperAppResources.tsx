import { useContext, useEffect, useRef, useState } from 'react';
import { BookOpen, Download, FileText, FolderOpen, Image, Paperclip, Trash2, Upload, X } from 'lucide-react';
import { HyperAppContext } from './HyperAppSession';
import { useOffice } from './HyperAppOfficeControls';
import { HyperAppSources } from './HyperAppSources';
import { hyperAppIsTextType } from '@shared/HyperAppFileTypes';
import { hyperAppAccept, type HyperLocalFile } from './useHyperAppFiles';

function HyperAppFilePreview({ file, preview }: { file: HyperLocalFile; preview: (text: string) => React.ReactNode }) {
  const { t } = useOffice();
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [failed, fail] = useState(false);
  useEffect(() => {
    let live = true;
    const image = file.blob.type.startsWith('image/');
    const url = URL.createObjectURL(image ? file.blob : file.blob.slice(0, file.blob.size, 'application/octet-stream'));
    setUrl(url);
    if (hyperAppIsTextType(file.blob.type)) {
      void file.blob.slice(0, 200_000).text().then(content => { if (live) setText(content); })
        .catch(() => { if (live) fail(true); });
    }
    return () => { live = false; URL.revokeObjectURL(url); };
  }, [file]);
  return <div className="ha-file-preview">
    {failed && <p role="alert">{t('previewFailed')}</p>}
    {url && file.blob.type.startsWith('image/') && <img src={url} onError={() => fail(true)} alt={file.name} />}
    {text && <>{file.blob.size > 200_000 && <small>{t('clipText')}</small>}{preview(text)}</>}
    <a href={url || undefined} download={file.name}><Download />{t('download')} · <bdi>{file.name}</bdi></a>
  </div>;
}

function HyperImageThumbnail({ blob }: { blob: Blob }) {
  const [src, set] = useState('');
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    set(url);
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return src ? <img loading="lazy" decoding="async" className="ha-thumb" alt="" src={src} onError={() => set('')} /> : <Image />;
}

function HyperAppLibrary({ preview }: { preview: (text: string) => React.ReactNode }) {
  const { files } = useContext(HyperAppContext)!;
  const { t, n } = useOffice();
  const [selected, select] = useState('');
  const [removing, remove] = useState('');
  const [query, search] = useState('');
  const shown = files.files.filter(item => item.name.toLowerCase().includes(query.trim().toLowerCase()));
  const file = shown.find(item => item.id === selected);
  return <>
    <p>{t('uploadHint')}</p>
    {files.loading ? <p role="status">{t('loading')}</p> : files.failed ? <p role="alert">{t('readFailed')}</p> :
      files.files.length > 0 && <>
        <input type="search" value={query} aria-label={t('findFile')} placeholder={t('findFile')} onChange={e => search(e.target.value)} />
        <div className="ha-scroll">
          {shown.map(item => <div className="ha-line ha-row" key={item.id}>
            <button className="ha-source-item" aria-pressed={selected === item.id} onClick={() => {
              select(selected === item.id ? '' : item.id); remove('');
            }}>
              {item.blob.type.startsWith('image/') ? <HyperImageThumbnail blob={item.blob} /> : <FileText />}
              <bdi>{item.name}</bdi>
            </button>
            {removing === item.id ? <>
              <button disabled={files.working} className="text-destructive" onClick={() => void files.remove(item.id)}>{t('remove')}</button>
              <button aria-label={t('cancel')} onClick={() => remove('')}><X /></button>
            </> : <>
              <small dir="ltr">{n(Math.ceil(item.blob.size / 1024))} KB</small>
              <button disabled={files.working} aria-label={t('remove') + ' ' + item.name} onClick={() => remove(item.id)}><Trash2 /></button>
            </>}
          </div>)}
          {!shown.length && <p>{t('noMatch')}</p>}
        </div>
        {file && <HyperAppFilePreview key={file.id} file={file} preview={preview} />}
      </>}
  </>;
}

function HyperAppText({ text }: { text: string }) {
  const { program, data, change } = useContext(HyperAppContext)!;
  const { t } = useOffice();
  const [appended, set] = useState('');
  const targets = program.widgets.filter(widget => widget.name === 'HyperNote' || widget.name === 'HyperWriting');
  return <>
    <pre dir="auto">{text}</pre>
    {targets.length > 0 && <div className="ha-resource-bar">
      {targets.map(widget => <button key={widget.id} onClick={() => {
        const note = widget.name === 'HyperNote';
        const key = (note ? 'note:' : 'writing:') + widget.id;
        const draft = data[key] as { text: string; target: number } | undefined;
        const previous = note ? data[key] : draft?.text;
        const next = [previous, text].filter(Boolean).join('\n\n');
        change(key, note ? next : { target: draft?.target ?? 0, text: next });
        set(widget.id);
      }}>{t('append')} <bdi>{widget.title}</bdi></button>)}
      {appended && <span role="status">{t('appended')}</span>}
    </div>}
  </>;
}

const preview = (text: string) => <HyperAppText key={text.slice(0, 80)} text={text} />;

export function HyperAppResources({ title }: { title?: string }) {
  const { files, project: { project } } = useContext(HyperAppContext)!;
  const { t } = useOffice();
  const [panel, open] = useState<'local' | 'project' | 'knowledge' | undefined>(title ? 'local' : undefined);
  const picker = useRef<HTMLInputElement>(null);
  const buttons = [
    { id: 'local', icon: Paperclip, label: (title || t('files')) + (files.files.length ? ' · ' + files.files.length : '') },
    { id: 'project', icon: FolderOpen, label: t('projectFiles') },
    { id: 'knowledge', icon: BookOpen, label: t('knowledge') },
  ] as const;
  return <section className="ha-resources" aria-label={t('files')}>
    <div className="ha-resource-bar">
      {buttons.map(({ id, label, icon: Icon }) => (project || id === 'local') &&
        <button key={id} aria-expanded={panel === id} onClick={() => open(panel === id ? undefined : id)}>
          <Icon aria-hidden="true" />{label}
        </button>)}
      <input ref={picker} hidden type="file" multiple accept={hyperAppAccept} onChange={event => {
        const items = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        if (!items.length) return;
        open('local');
        void files.add(items);
      }} />
      <button className="ha-upload" disabled={files.loading || files.failed || files.working} onClick={() => picker.current?.click()}>
        <Upload aria-hidden="true" />{t('upload')}
      </button>
    </div>
    {files.error && <p role="alert">{t(files.error)}</p>}
    {panel === 'local' && <HyperAppLibrary preview={preview} />}
    {project && panel && panel !== 'local' && <HyperAppSources key={panel + project.id} project={project}
      knowledge={panel === 'knowledge'} preview={preview} />}
  </section>;
}
