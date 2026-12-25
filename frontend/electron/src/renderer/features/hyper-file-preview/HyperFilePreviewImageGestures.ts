// Ported from t3code (apps/web/src/components/chat/ZoomableImage.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';

export type HyperImagePoint = { x: number; y: number };

/**
 * Ctrl+wheel and trackpad pinch zoom at the pointer, and mouse-drag panning, for a scrolling image viewport.
 * `wasDrag()` tells a click that ends a drag apart from a real click.
 */
export function useHyperImageGestures(viewport: RefObject<HTMLDivElement | null>, options: {
  readonly zoomBy: (factor: number, point: HyperImagePoint) => void;
  readonly canPan: boolean;
}) {
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    // Pinch arrives as a ctrlKey wheel. React's onWheel is passive and cannot stop the window's own zoom.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.deltaY === 0) return;
      event.preventDefault();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight : 1);
      latest.current.zoomBy(Math.exp(-delta * 0.01), { x: event.clientX, y: event.clientY });
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [viewport]);

  const drag = useRef<{ pointerId: number; x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const [dragging, setDragging] = useState(false);
  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    drag.current = null;
    setDragging(false);
  };
  return {
    dragging,
    wasDrag: () => dragged.current,
    handlers: {
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (drag.current) return;
        dragged.current = false;
        if (event.pointerType !== 'mouse' || event.button !== 0 || !latest.current.canPan) return;
        const node = event.currentTarget;
        const bounds = node.getBoundingClientRect();
        // A press on a scrollbar is the scrollbar's.
        if (event.clientX - bounds.left >= node.clientWidth || event.clientY - bounds.top >= node.clientHeight) return;
        drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: node.scrollLeft, top: node.scrollTop, moved: false };
        setDragging(true);
        // Before the pointer is captured, a release outside the pane never reaches it; the window still ends the press.
        const pointerId = event.pointerId;
        const release = (up: globalThis.PointerEvent) => {
          if (up.pointerId !== pointerId) return;
          window.removeEventListener('pointerup', release);
          window.removeEventListener('pointercancel', release);
          if (drag.current?.pointerId !== pointerId) return;
          drag.current = null;
          setDragging(false);
        };
        window.addEventListener('pointerup', release);
        window.addEventListener('pointercancel', release);
      },
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        if (!current.moved && Math.hypot(event.clientX - current.x, event.clientY - current.y) > 4) {
          current.moved = true;
          dragged.current = true;
          // Captured only once it is a drag, so a plain click still reaches the image under it.
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }
        if (!current.moved) return;
        event.currentTarget.scrollLeft = current.left - (event.clientX - current.x);
        event.currentTarget.scrollTop = current.top - (event.clientY - current.y);
      },
      onPointerUp: end,
      onPointerCancel: end,
      onLostPointerCapture: end,
    },
  };
}
