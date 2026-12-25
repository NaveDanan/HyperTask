// Ported from t3code (apps/web/src/components/chat/ExpandedImageDialog.tsx, ZoomableImage.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Check, Copy, XIcon } from 'lucide-react';
import { useTr } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { HyperFilePreviewAction } from './HyperFilePreviewChrome';
import { useHyperFilePreviewImageCopy } from './HyperFilePreviewImageCopy';
import { useHyperImageGestures, type HyperImagePoint } from './HyperFilePreviewImageGestures';

const MAX_ZOOM = 8;

/** The image fitted to the dialog; a click toggles 2× zoom at the pointer, Ctrl+wheel or pinch zooms up to 8×, a drag pans. */
export function HyperZoomableImage({ src, name, vector }: { src: string; name: string; vector: boolean }) {
  const { tr } = useTr();
  const areaRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  useLayoutEffect(() => {
    const node = areaRef.current;
    if (!node) return;
    const update = () => {
      const size = getComputedStyle(node);
      setArea({ width: Math.floor(Number.parseFloat(size.width) || 0), height: Math.floor(Number.parseFloat(size.height) || 0) });
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // A vector scales without loss, and an SVG without a width and height reports a tiny default size.
  const fit = Math.min(vector ? Infinity : 1, Math.max(1, area.width) / (natural.width || 1), Math.max(1, area.height) / (natural.height || 1));
  const width = natural.width * fit * zoom;
  const height = natural.height * fit * zoom;

  const changeZoom = (next: number, point?: HyperImagePoint) => {
    const viewport = viewportRef.current;
    const clamped = Math.min(MAX_ZOOM, Math.max(1, next));
    if (!viewport || zoom === clamped) return;
    const bounds = viewport.getBoundingClientRect();
    const x = point ? point.x - bounds.left : viewport.clientWidth / 2;
    const y = point ? point.y - bounds.top : viewport.clientHeight / 2;
    const anchorX = (viewport.scrollLeft + x) / zoom;
    const anchorY = (viewport.scrollTop + y) / zoom;
    const clientX = bounds.left + x;
    const clientY = bounds.top + y;
    // The new size must be laid out before the scroll position can keep the anchor in place.
    flushSync(() => setZoom(clamped));
    const resized = viewport.getBoundingClientRect();
    viewport.scrollLeft = anchorX * clamped - (clientX - resized.left);
    viewport.scrollTop = anchorY * clamped - (clientY - resized.top);
  };
  const gestures = useHyperImageGestures(viewportRef, { zoomBy: (factor, point) => changeZoom(zoom * factor, point), canPan: zoom > 1 });

  return <div ref={areaRef} className="hfp-image-dialog__area" dir="ltr">
    <div ref={viewportRef} role="region" tabIndex={0}
      aria-label={tr('hyperBots.preview.zoomableImage', { namedArgs: { name } })}
      aria-description={tr('hyperBots.preview.zoomableImageHelp')}
      className="hfp-image-dialog__viewport"
      style={{ width: width || undefined, height: height || undefined, cursor: zoom > 1 ? (gestures.dragging ? 'grabbing' : 'grab') : 'zoom-in' }}
      {...gestures.handlers}
      onClick={event => {
        if (gestures.wasDrag() || event.detail > 1) return;
        changeZoom(zoom > 1 ? 1 : 2, { x: event.clientX, y: event.clientY });
      }}
      onKeyDown={event => {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        // Codes as well as keys, so the shortcuts are the same keys on every keyboard layout.
        const key = event.key === 'Enter' || event.key === ' ' ? 'toggle'
          : event.key === '+' || event.key === '=' || event.code === 'Equal' || event.code === 'NumpadAdd' ? 'in'
          : event.key === '-' || event.code === 'Minus' || event.code === 'NumpadSubtract' ? 'out'
          : event.key === '0' || event.code === 'Digit0' || event.code === 'Numpad0' ? 'fit' : null;
        if (!key) return;
        event.preventDefault();
        if (key === 'toggle') { if (!event.repeat) changeZoom(zoom > 1 ? 1 : 2); }
        else changeZoom(key === 'in' ? zoom * 1.5 : key === 'out' ? zoom / 1.5 : 1);
      }}>
      <img src={src} alt={name} draggable={false} className="hfp-image__img"
        style={natural.width ? { width, height } : { maxWidth: '100%', maxHeight: '100%' }}
        onLoad={event => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
    </div>
    <span className="sr-only" aria-live="polite">{tr('hyperBots.preview.zoomPercent', { namedArgs: { percent: Math.round(zoom * 100) } })}</span>
  </div>;
}

/** The image enlarged to the window, with zoom, pan and Copy image. Escape or the close button closes it. */
export default function HyperFilePreviewImageDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly src: string;
  readonly name: string;
  readonly image: Blob;
}) {
  const { tr } = useTr();
  const { copied, copy } = useHyperFilePreviewImageCopy(props.image);
  return <Dialog open={props.open} onOpenChange={open => props.onOpenChange(open)}>
    <DialogContent showCloseButton={false} className="hfp-image-dialog">
      <div className="hfp-image-dialog__header">
        <DialogTitle className="min-w-0 truncate text-sm" dir="auto">{props.name}</DialogTitle>
        <div className="flex shrink-0 items-center gap-1">
          <HyperFilePreviewAction label={tr(copied ? 'hyperBots.preview.copied' : 'hyperBots.preview.copyImage')} onPress={copy}>
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          </HyperFilePreviewAction>
          <DialogClose render={<Button type="button" variant="ghost" size="icon-sm" aria-label={tr('hyperBots.preview.closeImage')} />}>
            <XIcon aria-hidden="true" />
          </DialogClose>
        </div>
      </div>
      <HyperZoomableImage src={props.src} name={props.name} vector={props.image.type === 'image/svg+xml'} />
    </DialogContent>
  </Dialog>;
}
