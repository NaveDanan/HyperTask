// Ported from t3code (apps/web/src/components/files/PreviewImageContent.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Maximize, Minus, Plus, Scan } from 'lucide-react';
import { useTr } from '@/i18n';
import { HyperFilePreviewAction, HyperFilePreviewFailure } from './HyperFilePreviewChrome';

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', svg: 'image/svg+xml' };

/** An image with zoom (5–800%), fit to the pane and actual size. */
export default function HyperFilePreviewImage({ data, name }: { data: Uint8Array; name: string }) {
  const { tr } = useTr();
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
    const url = URL.createObjectURL(new Blob([data as BlobPart], { type: MIME[extension] ?? 'application/octet-stream' }));
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [data, name]);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    // clientWidth rounds a fractional pane up, and an image fitted to it would overflow; the computed size keeps the fraction.
    const update = () => {
      const size = getComputedStyle(node);
      setViewport({ width: Math.floor(Number.parseFloat(size.width) || 0), height: Math.floor(Number.parseFloat(size.height) || 0) });
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const fit = natural.width ? Math.min(1, Math.max(1, viewport.width - 32) / natural.width, Math.max(1, viewport.height - 32) / natural.height) : 1;
  const scale = zoom ?? fit;
  const changeZoom = (factor: number) => setZoom(Math.max(0.05, Math.min(8, scale * factor)));
  if (failed) return <HyperFilePreviewFailure message={tr('hyperBots.preview.imageError')} />;
  return <>
    <div className="hfp-toolbar justify-between text-muted-foreground">
      <span className="tabular-nums" dir="ltr">{natural.width ? `${natural.width.toLocaleString()} × ${natural.height.toLocaleString()}` : tr('hyperBots.preview.loadingImage')}</span>
      <div className="flex items-center gap-1">
        <HyperFilePreviewAction label={tr('hyperBots.preview.zoomOut')} disabled={!natural.width || scale <= 0.05} onPress={() => changeZoom(1 / 1.25)}><Minus className="size-3.5" /></HyperFilePreviewAction>
        <span className="min-w-10 text-center tabular-nums" dir="ltr">{Math.round(scale * 100)}%</span>
        <HyperFilePreviewAction label={tr('hyperBots.preview.zoomIn')} disabled={!natural.width || scale >= 8} onPress={() => changeZoom(1.25)}><Plus className="size-3.5" /></HyperFilePreviewAction>
        <HyperFilePreviewAction label={tr('hyperBots.preview.fitImage')} pressed={zoom === null} onPress={() => setZoom(null)}><Scan className="size-3.5" /></HyperFilePreviewAction>
        <HyperFilePreviewAction label={tr('hyperBots.preview.actualSize')} pressed={zoom === 1} onPress={() => setZoom(1)}><Maximize className="size-3.5" /></HyperFilePreviewAction>
      </div>
    </div>
    <div ref={ref} className="hfp-image" dir="ltr">
      <div className="hfp-image__stage" style={{ width: natural.width ? natural.width * scale + 32 : undefined, height: natural.height ? natural.height * scale + 32 : undefined }}>
        {src && <img src={src} alt={name} draggable={false} className="hfp-image__img"
          // A cached image has its size before onLoad runs, so it stays 0x0 until the fit is known instead of flashing at full size.
          style={natural.width ? { width: natural.width * scale, height: natural.height * scale } : { width: 0, height: 0 }}
          onLoad={event => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
          onError={() => setFailed(true)} />}
      </div>
    </div>
  </>;
}
