// Ported from t3code (apps/web/src/components/media/MediaActions.tsx, mediaContent.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTr } from '@/i18n';

/** The image as PNG: Chromium's clipboard takes no other image type, so anything else (SVG too) is drawn to a canvas. */
export async function hyperFilePreviewImagePng(image: Blob): Promise<Blob> {
  if (image.type === 'image/png') return image;
  const url = URL.createObjectURL(image);
  try {
    const element = new Image();
    element.src = url;
    await element.decode();
    const { naturalWidth: width, naturalHeight: height } = element;
    if (width <= 0 || height <= 0 || width * height > 64_000_000) throw new Error('The image has no usable size.');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No canvas to convert the image.');
    context.drawImage(element, 0, 0);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(png => png ? resolve(png) : reject(new Error('The image could not be converted to PNG.')), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Copy an image to the clipboard; `copied` reads true for two seconds after it works, and a failure shows a toast. */
export function useHyperFilePreviewImageCopy(image: Blob) {
  const { tr } = useTr();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('No image clipboard.');
      // The write starts inside the click; the conversion may finish after it.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': hyperFilePreviewImagePng(image) })]);
      setCopied(true);
    } catch {
      toast.error(tr('hyperBots.preview.copyImageError'));
    }
  };
  return { copied, copy: () => void copy() };
}
