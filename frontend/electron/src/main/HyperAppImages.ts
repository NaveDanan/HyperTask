import { nativeImage } from 'electron';
import type { HyperBotUpload } from '@shared/HyperBotFiles';

/** Model copies only: originals remain untouched for the app library and its sandbox check. */
export function hyperAppModelImage(file: HyperBotUpload, fallback: string) {
  try {
    if (!nativeImage?.createFromBuffer) return fallback;
    let image = nativeImage.createFromBuffer(Buffer.from(file.data));
    if (image.isEmpty()) return fallback;
    const size = image.getSize();
    if (size.width > 1024 || size.height > 1024) {
      const ratio = 1024 / Math.max(size.width, size.height);
      image = image.resize({ width: Math.max(1, Math.round(size.width * ratio)), height: Math.max(1, Math.round(size.height * ratio)), quality: 'best' });
    }
    const bitmap = image.toBitmap();
    let alpha = false;
    for (let at = 3; at < bitmap.length; at += 4) if (bitmap[at] !== 255) { alpha = true; break; }
    const bytes = alpha ? image.toPNG() : image.toJPEG(80);
    return `data:image/${alpha ? 'png' : 'jpeg'};base64,${bytes.toString('base64')}`;
  } catch { return fallback; }
}
