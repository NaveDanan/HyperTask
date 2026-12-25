// Ported from t3code (apps/web/src/components/files/PreviewImageContent.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Check, Copy, Maximize, Minus, Plus, Scan } from 'lucide-react';
import { useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import { HyperFilePreviewAction, HyperFilePreviewFailure } from './HyperFilePreviewChrome';
import HyperFilePreviewImageDialog from './HyperFilePreviewImageDialog';
import { useHyperFilePreviewImageCopy } from './HyperFilePreviewImageCopy';
import { useHyperImageGestures, type HyperImagePoint } from './HyperFilePreviewImageGestures';

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', svg: 'image/svg+xml' };
const PADDING = 16;
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 8;

/** Where an image `size` pixels long starts inside a pane `pane` pixels long: centred when it fits, after the padding when not. */
const imageStart = (size: number, pane: number) => (Math.max(pane, size + PADDING * 2) - size) / 2;

/**
 * An image with zoom (5–800%), fit to the pane and actual size; Ctrl+wheel or pinch zooms, a drag pans, a click enlarges it.
 * An image that fails to load shows an error until the file is rewritten (a bot's edit, Refresh); the viewer then mounts
 * afresh, so its size and gesture observers attach to its new pane.
 */
export default function HyperFilePreviewImage({ data, name }: { data: Uint8Array; name: string }) {
  const { tr } = useTr();
  const [failed, setFailed] = useState<Uint8Array | null>(null);
  if (failed === data) return <HyperFilePreviewFailure message={tr('hyperBots.preview.imageError')} />;
  return <HyperFilePreviewImageViewer data={data} name={name} onFailed={() => setFailed(data)} />;
}

function HyperFilePreviewImageViewer({ data, name, onFailed }: { data: Uint8Array; name: string; onFailed: () => void }) {
  const { tr } = useTr();
  const mimeType = MIME[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';
  const image = useMemo(() => new Blob([data as BlobPart], { type: mimeType }), [data, mimeType]);
  const [src, setSrc] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const { copied, copy } = useHyperFilePreviewImageCopy(image);
  useEffect(() => {
    const url = URL.createObjectURL(image);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);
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
  const fit = natural.width ? Math.min(1, Math.max(1, viewport.width - PADDING * 2) / natural.width, Math.max(1, viewport.height - PADDING * 2) / natural.height) : 1;
  const scale = zoom ?? fit;
  const width = natural.width * scale;
  const height = natural.height * scale;
  const pannable = natural.width > 0 && (width + PADDING * 2 > viewport.width || height + PADDING * 2 > viewport.height);

  /** Zoom to `next`, keeping the image point under `point` (or the pane's centre) where it is. */
  const zoomTo = (next: number, point?: HyperImagePoint) => {
    const node = ref.current;
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next));
    if (!node || !natural.width || clamped === scale) return;
    const bounds = node.getBoundingClientRect();
    const x = point ? point.x - bounds.left : node.clientWidth / 2;
    const y = point ? point.y - bounds.top : node.clientHeight / 2;
    const imageX = (node.scrollLeft + x - imageStart(width, node.clientWidth)) / scale;
    const imageY = (node.scrollTop + y - imageStart(height, node.clientHeight)) / scale;
    // The new size must be laid out before the scroll position can keep the point in place.
    flushSync(() => setZoom(clamped));
    node.scrollLeft = imageX * clamped + imageStart(natural.width * clamped, node.clientWidth) - x;
    node.scrollTop = imageY * clamped + imageStart(natural.height * clamped, node.clientHeight) - y;
  };
  const gestures = useHyperImageGestures(ref, { zoomBy: (factor, point) => zoomTo(scale * factor, point), canPan: pannable });

  return <>
    <div className="hfp-toolbar justify-between text-muted-foreground">
      <span className="tabular-nums" dir="ltr">{natural.width ? `${natural.width.toLocaleString()} × ${natural.height.toLocaleString()}` : tr('hyperBots.preview.loadingImage')}</span>
      <div className="flex items-center gap-1">
        <HyperFilePreviewAction label={tr('hyperBots.preview.zoomOut')} disabled={!natural.width || scale <= MIN_ZOOM} onPress={() => zoomTo(scale / 1.25)}><Minus className="size-3.5" /></HyperFilePreviewAction>
        <span className="min-w-10 text-center tabular-nums" dir="ltr">{Math.round(scale * 100)}%</span>
        <HyperFilePreviewAction label={tr('hyperBots.preview.zoomIn')} disabled={!natural.width || scale >= MAX_ZOOM} onPress={() => zoomTo(scale * 1.25)}><Plus className="size-3.5" /></HyperFilePreviewAction>
        <HyperFilePreviewAction label={tr('hyperBots.preview.fitImage')} pressed={zoom === null} onPress={() => setZoom(null)}><Scan className="size-3.5" /></HyperFilePreviewAction>
        <HyperFilePreviewAction label={tr('hyperBots.preview.actualSize')} pressed={zoom === 1} onPress={() => setZoom(1)}><Maximize className="size-3.5" /></HyperFilePreviewAction>
        <HyperFilePreviewAction label={tr(copied ? 'hyperBots.preview.copied' : 'hyperBots.preview.copyImage')} disabled={!natural.width} onPress={copy}>
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </HyperFilePreviewAction>
      </div>
    </div>
    <div ref={ref} className={cn('hfp-image', pannable && 'is-pannable', gestures.dragging && 'is-dragging')} dir="ltr" {...gestures.handlers}>
      <div className="hfp-image__stage" style={{ width: natural.width ? width + PADDING * 2 : undefined, height: natural.height ? height + PADDING * 2 : undefined }}>
        {src && <button type="button" className="hfp-image__open" aria-label={tr('hyperBots.preview.expandImage', { namedArgs: { name } })}
          onClick={event => {
            // A drag that ends over the image is a pan, not a click.
            if (gestures.wasDrag() || event.detail > 1) return;
            setExpanded(true);
          }}>
          <img src={src} alt={name} draggable={false} className="hfp-image__img"
            // A cached image has its size before onLoad runs, so it stays 0x0 until the fit is known instead of flashing at full size.
            style={natural.width ? { width, height } : { width: 0, height: 0 }}
            onLoad={event => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
            onError={onFailed} />
        </button>}
      </div>
    </div>
    {src && <HyperFilePreviewImageDialog open={expanded} onOpenChange={setExpanded} src={src} name={name} image={image} />}
  </>;
}
