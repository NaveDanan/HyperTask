import { useRef, useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import { HYPER_SIGNATURE_IMAGES, HYPER_SIGNATURE_PICTURE_BYTES, type HyperSignatureImage, type HyperSignatureLogo } from '@shared/HyperOutlookSignatures';
import { useTr } from '@/i18n';
import { Button } from '@/components/ui/button';

/** Decode locally and re-encode the pixels only. The file path and EXIF data never leave the editor. */
export async function hyperSignaturePicture(file: File): Promise<HyperSignatureLogo> {
  if (!file.size || file.size > 8 * 1024 * 1024) throw Error('Invalid picture size');
  const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const mime = bytes.join(',') === '137,80,78,71,13,10,26,10' ? 'image/png'
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg' : undefined;
  if (!mime || (file.type && file.type !== mime)) throw Error('Invalid picture format');
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = bitmap;
    if (!width || !height || width * height > 16_000_000 || Math.max(width, height) > 8192) throw Error('Invalid picture dimensions');
    const canvas = document.createElement('canvas');
    for (let scale = Math.min(1, 1200 / width, 800 / height); scale > 0.01; scale *= 0.75) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d');
      if (!context) break;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL(mime, 0.88).split(',')[1];
      if (data && data.length * 0.75 <= HYPER_SIGNATURE_PICTURE_BYTES) {
        return { mime, data, width: Math.min(320, canvas.width) };
      }
    }
    throw Error('Picture could not be resized');
  } finally { bitmap.close(); }
}

type Props = {
  disabled: boolean;
  images: HyperSignatureImage[];
  onChange(images: HyperSignatureImage[]): void;
  onProcessing(value: boolean): void;
  cursor(): number;
};

export function HyperSignatureImages({ disabled, images, onChange, onProcessing, cursor }: Props) {
  const { tr } = useTr();
  const input = useRef<HTMLInputElement>(null);
  const target = useRef<number | undefined>(undefined);
  const [invalid, setInvalid] = useState(false);
  function choose(index?: number) {
    target.current = index;
    input.current?.click();
  }
  function update(index: number, next: HyperSignatureImage) {
    onChange(images.map((image, i) => i === index ? next : image));
  }
  async function load(file: File) {
    onProcessing(true);
    setInvalid(false);
    try {
      const index = target.current;
      const offset = cursor();
      const logo = await hyperSignaturePicture(file);
      if (index === undefined) onChange([...images, { offset, logo }]);
      else {
        const current = images[index]!;
        update(index, { offset: current.offset, logo: { ...logo, width: current.logo.width ?? logo.width } });
      }
    } catch { setInvalid(true); }
    finally { onProcessing(false); }
  }
  return <div className="flex min-w-0 flex-col gap-2">
    <input hidden ref={input} type="file" accept="image/jpeg,image/png" disabled={disabled} onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void load(file);
    }} />
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" disabled={disabled || images.length >= HYPER_SIGNATURE_IMAGES}
        onClick={() => choose()}><ImagePlus />{tr('hyperSettings.signatures.addImage')}</Button>
      <span className="min-w-32 flex-1 text-xs text-muted-foreground">{tr('hyperSettings.signatures.imageHelp')}</span>
    </div>
    {invalid && <p role="alert" className="text-xs text-destructive">{tr('hyperSettings.signatures.invalidImage')}</p>}
    {images.map(({ logo, ...placement }, index) => {
      const number = ' ' + (index + 1);
      const label = tr('hyperSettings.signatures.logo') + number;
      return <div key={index} role="group" aria-label={label} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
        <img className="h-10 w-14 rounded-sm bg-white object-contain" alt={label} src={'data:' + logo.mime + ';base64,' + logo.data} />
        <label className="flex min-w-32 flex-1 flex-col gap-1 text-xs">
          <span>{tr('hyperSettings.signatures.width')} <bdi>{logo.width ? logo.width + ' px' : tr('hyperSettings.signatures.original')}</bdi></span>
          <input type="range" min="1" max="600" className="w-full accent-primary" disabled={disabled} value={logo.width ?? 320}
            aria-label={tr('hyperSettings.signatures.width') + number}
            onChange={event => update(index, { ...placement, logo: { ...logo, width: event.currentTarget.valueAsNumber } })} />
        </label>
        <div className="flex flex-wrap gap-1">
          <Button type="button" size="xs" variant="ghost" disabled={disabled}
            onClick={() => update(index, { ...placement, logo, offset: cursor() })}>{tr('hyperSettings.signatures.moveImage')}</Button>
          <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={() => choose(index)}>{tr('hyperSettings.signatures.replaceImage')}</Button>
          <Button type="button" size="icon-sm" variant="ghost" disabled={disabled} aria-label={tr('hyperSettings.signatures.removeImage') + number}
            title={tr('hyperSettings.signatures.removeImage')} onClick={() => onChange(images.filter((_, i) => i !== index))}><Trash2 /></Button>
        </div>
      </div>;
    })}
  </div>;
}
