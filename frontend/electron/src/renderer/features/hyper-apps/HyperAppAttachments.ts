import { tr } from '@/i18n';
import { HYPER_APP_UPLOAD_COUNT } from '@shared/HyperAppUploads';
import { HYPER_BOT_FILE_BYTES, HYPER_BOT_UPLOAD_BYTES, HyperBotFileName, hyperBotSupportsUpload, type HyperBotUpload } from '@shared/HyperBotFiles';

export async function readHyperAppUploads(current: HyperBotUpload[], incoming: File[]) {
  const files = [...current], errors = new Set<string>();
  let total = files.reduce((sum, file) => sum + file.data.byteLength, 0);
  const names = new Set(files.map(file => file.name.toLowerCase()));
  for (const file of incoming) {
    if (/\.heic$/i.test(file.name)) { errors.add(tr('hyperApps.heicUnsupported')); continue; }
    if (files.length >= HYPER_APP_UPLOAD_COUNT) { errors.add(tr('hyperApps.attachmentCount')); break; }
    if (!HyperBotFileName.safeParse(file.name).success || !hyperBotSupportsUpload(file.name) || !file.size || file.size > HYPER_BOT_FILE_BYTES) { errors.add(tr('hyperApps.unsupportedFile')); continue; }
    if (names.has(file.name.toLowerCase())) { errors.add(tr('hyperApps.duplicateFile')); continue; }
    if (total + file.size > HYPER_BOT_UPLOAD_BYTES) { errors.add(tr('hyperApps.attachmentTotal')); continue; }
    try {
      files.push({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) }); total += file.size; names.add(file.name.toLowerCase());
    } catch { errors.add(tr('hyperApps.readFailed')); }
  }
  return { files, notice: [...errors].join(' ') };
}
