import { useEffect, useState } from 'react';
import { File, X } from 'lucide-react';
import type { HyperBotUpload } from '@shared/HyperBotFiles';
import { useTr } from '@/i18n';
import './HyperUploadChips.css';

function HyperUploadChip({ file, remove, disabled }: { file: HyperBotUpload; remove: () => void; disabled?: boolean }) {
  const { tr } = useTr();
  const [preview, setPreview] = useState('');
  useEffect(() => {
    const ext = /\.(png|jpe?g|gif|webp)$/i.exec(file.name)?.[1].toLowerCase();
    if (!ext) { setPreview(''); return; }
    const url = URL.createObjectURL(new Blob([new Uint8Array(file.data)], { type: 'image/' + (ext === 'jpg' ? 'jpeg' : ext) }));
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <div className="hyper-upload-chip" title={file.name}>
    {preview ? <img src={preview} alt="" /> : <File aria-hidden="true" />}
    <span><bdi>{file.name}</bdi><small dir="ltr">{Math.max(1, Math.ceil(file.data.byteLength / 1024))} KB</small></span>
    <button type="button" onClick={remove} disabled={disabled}
      aria-label={tr('hyperBots.composer.remove', { namedArgs: { name: file.name } })}><X aria-hidden="true" /></button>
  </div>;
}

// Staged uploads are replaced, never mutated, so object identity is a stable chip key.
const chipIds = new WeakMap<HyperBotUpload, number>();
let nextChipId = 0;
const chipId = (file: HyperBotUpload) => {
  let id = chipIds.get(file);
  if (id === undefined) chipIds.set(file, id = ++nextChipId);
  return id;
};

export function HyperUploadChips({ files, remove, disabled }: { files: HyperBotUpload[]; remove: (file: HyperBotUpload) => void; disabled?: boolean }) {
  const { tr } = useTr();
  return files.length > 0 && <div className="hyper-upload-chips" role="group" aria-label={tr('hyperBots.composer.files')}>
    {files.map(file => <HyperUploadChip key={chipId(file)} file={file} remove={() => remove(file)} disabled={disabled} />)}
  </div>;
}
