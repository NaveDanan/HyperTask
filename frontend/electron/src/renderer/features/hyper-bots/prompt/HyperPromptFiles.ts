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
    if (files.length >= HYPER_BOT_UPLOAD_COUNT) { errors.add('Attach up to four files.'); break; }
    if (/\.(?:doc|xls|ppt)$/i.test(file.name)) {
      errors.add('Save legacy Office files as .docx, .xlsx, or .pptx first.');
      continue;
    }
    if (!HyperBotFileName.safeParse(file.name).success || !hyperBotSupportsUpload(file.name)) {
      errors.add('Choose a supported image, PDF, Word, Excel, PowerPoint, or UTF-8 text file.');
      continue;
    }
    const image = imageName(file.name);
    if (!file.size || file.size > (image ? HYPER_BOT_IMAGE_BYTES : HYPER_BOT_FILE_BYTES)) {
      errors.add('Choose nonempty files up to 16 MB or images up to 5 MB.');
      continue;
    }
    if (total + file.size > HYPER_BOT_UPLOAD_BYTES) { errors.add('Attachments can total up to 24 MB.'); continue; }
    if (image && (images >= HYPER_BOT_IMAGE_COUNT || imageBytes + file.size > 12 * 1024 * 1024)) {
      errors.add('Attach up to three images totaling 12 MB.');
      continue;
    }
    try {
      files.push({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) });
      total += file.size;
      if (image) { images++; imageBytes += file.size; }
    } catch { errors.add('A file could not be read.'); }
  }
  return { files, notice: [...errors].join(' ') };
}
