import { tr } from '@/i18n';
import {
  HYPER_BOT_FILE_BYTES, HYPER_BOT_IMAGE_BYTES, HYPER_BOT_IMAGE_COUNT, HYPER_BOT_UPLOAD_BYTES, HYPER_BOT_UPLOAD_COUNT,
  HyperBotFileName, hyperBotSupportsUpload, type HyperBotUpload,
} from '@shared/HyperBotFiles';

const imageName = (name: string) => /\.(?:png|jpe?g|gif|webp)$/i.test(name);

export async function readHyperPromptUploads(current: HyperBotUpload[], picked: File[]) {
  const files = [...current];
  const errors = new Set<string>();
  let total = current.reduce((sum, file) => sum + file.data.byteLength, 0);
  let images = current.filter(file => imageName(file.name)).length;
  let imageBytes = current.reduce((sum, file) => sum + (imageName(file.name) ? file.data.byteLength : 0), 0);
  for (const file of picked) {
    if (files.length >= HYPER_BOT_UPLOAD_COUNT) { errors.add(tr('hyperBots.composer.upload.count')); break; }
    if (/\.(?:doc|xls|ppt)$/i.test(file.name)) {
      errors.add(tr('hyperBots.composer.upload.office'));
      continue;
    }
    if (!HyperBotFileName.safeParse(file.name).success || !hyperBotSupportsUpload(file.name)) {
      errors.add(tr('hyperBots.composer.upload.format'));
      continue;
    }
    const image = imageName(file.name);
    if (!file.size || file.size > (image ? HYPER_BOT_IMAGE_BYTES : HYPER_BOT_FILE_BYTES)) {
      errors.add(tr('hyperBots.composer.upload.size'));
      continue;
    }
    if (total + file.size > HYPER_BOT_UPLOAD_BYTES) { errors.add(tr('hyperBots.composer.upload.total')); continue; }
    if (image && (images >= HYPER_BOT_IMAGE_COUNT || imageBytes + file.size > 12 * 1024 * 1024)) {
      errors.add(tr('hyperBots.composer.upload.images'));
      continue;
    }
    try {
      files.push({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) });
      total += file.size;
      if (image) { images++; imageBytes += file.size; }
    } catch { errors.add(tr('hyperBots.composer.upload.read')); }
  }
  return { files, notice: [...errors].join(' ') };
}
