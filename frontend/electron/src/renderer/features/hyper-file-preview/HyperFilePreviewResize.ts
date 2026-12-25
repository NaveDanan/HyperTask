// Ported from t3code (apps/web/src/hooks/useResizeDrag.ts, useResizableWidth.ts and usePreviewPanelInlineSize.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useCallback, useLayoutEffect, useRef, useState } from 'react';

export interface HyperResizeBounds {
  readonly min: number;
  readonly max: number;
}

interface ResizeSession {
  width: number;
  /** The panel edge the handle sits on: dragging away from the panel grows it. */
  edge: 'left' | 'right';
  bounds: HyperResizeBounds;
  resize: (width: number) => number;
  finish: (width: number, moved: boolean) => void;
  cleanup?: (committed: boolean) => void;
}

const clampToBounds = (width: number, bounds: HyperResizeBounds) => Math.max(bounds.min, Math.min(bounds.max, width));

interface ActiveDrag<T extends HTMLElement> {
  session: ResizeSession;
  target: T;
  pointerId: number;
  startX: number;
  pendingX: number;
  width: number;
  moved: boolean;
  frame: number | null;
  onBlur: () => void;
}

function createResizeDrag<T extends HTMLElement>() {
  let drag: ActiveDrag<T> | null = null;
  const flush = () => {
    const active = drag;
    if (!active) return;
    const delta = (active.pendingX - active.startX) * (active.session.edge === 'left' ? -1 : 1);
    if (Math.abs(delta) > 2) active.moved = true;
    active.width = active.session.resize(clampToBounds(active.session.width + delta, active.session.bounds));
  };
  const finish = (commit: boolean) => {
    const active = drag;
    if (!active) return;
    if (active.frame !== null) cancelAnimationFrame(active.frame);
    window.removeEventListener('blur', active.onBlur);
    if (commit) flush();
    // Release can synchronously dispatch lostpointercapture.
    drag = null;
    try {
      if (active.target.hasPointerCapture(active.pointerId)) active.target.releasePointerCapture(active.pointerId);
    } catch { /* the pointer is already gone */ }
    document.body.style.removeProperty('cursor');
    document.body.style.removeProperty('user-select');
    active.session.cleanup?.(commit);
    if (commit) active.session.finish(active.width, active.moved);
  };
  const end = (event: ReactPointerEvent<T>, usePosition: boolean) => {
    const active = drag;
    if (!active || active.pointerId !== event.pointerId) return;
    event.preventDefault();
    if (usePosition) active.pendingX = event.clientX;
    finish(true);
  };
  return {
    ref: (node: T | null) => (node === null ? undefined : () => finish(false)),
    refresh(bounds?: HyperResizeBounds) {
      if (!drag) return;
      if (bounds) drag.session.bounds = bounds;
      flush();
    },
    begin(event: ReactPointerEvent<T>, start: (event: ReactPointerEvent<T>) => ResizeSession | null) {
      if (event.button !== 0 || drag) return;
      const session = start(event);
      if (!session) return;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        session.cleanup?.(false);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const onBlur = () => finish(true);
      window.addEventListener('blur', onBlur);
      drag = { session, target: event.currentTarget, pointerId: event.pointerId, startX: event.clientX, pendingX: event.clientX, width: session.width, moved: false, frame: null, onBlur };
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    },
    onPointerMove(event: ReactPointerEvent<T>) {
      const active = drag;
      if (!active || active.pointerId !== event.pointerId) return;
      event.preventDefault();
      active.pendingX = event.clientX;
      if (Math.abs(event.clientX - active.startX) > 2) active.moved = true;
      if (active.frame !== null) return;
      active.frame = requestAnimationFrame(() => {
        active.frame = null;
        flush();
      });
    },
    onPointerUp: (event: ReactPointerEvent<T>) => end(event, true),
    onPointerCancel: (event: ReactPointerEvent<T>) => end(event, false),
    onLostPointerCapture: (event: ReactPointerEvent<T>) => end(event, false),
  };
}

/** The host sizes itself from this custom property. */
export const HYPER_RESIZABLE_WIDTH_PROPERTY = '--hyper-resizable-width';

export interface HyperResizableWidthHandlers {
  readonly ref: (node: HTMLElement | null) => (() => void) | undefined;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
}

function readStoredWidth(key: string): number | null {
  try {
    const value = Number(globalThis.localStorage?.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch { return null; }
}

/** Uses the default until a width is chosen; saves on drag end, not every frame. */
export function useHyperResizableWidth(options: { storageKey: string; defaultWidth: number; minWidth: number; maxWidth: number; edge: 'left' | 'right' }) {
  const { storageKey, defaultWidth, minWidth, maxWidth, edge } = options;
  const clamp = (value: number) => Number.isFinite(value) ? Math.max(minWidth, Math.min(maxWidth, value)) : defaultWidth;
  const [stored, setStored] = useState(() => readStoredWidth(storageKey));
  const width = clamp(stored ?? defaultWidth);
  const commit = (next: number) => {
    // Resizing stays usable for this session when storage is unavailable.
    setStored(next);
    try { globalThis.localStorage?.setItem(storageKey, String(Math.round(next))); } catch { /* not saved */ }
  };
  const [drag] = useState(createResizeDrag<HTMLElement>);
  const latest = useRef({ width, edge, minWidth, maxWidth, commit });
  latest.current = { width, edge, minWidth, maxWidth, commit };
  const start = (event: ReactPointerEvent<HTMLElement>): ResizeSession => {
    const host = event.currentTarget.parentElement;
    // Width changes during a drag never animate.
    host?.style.setProperty('transition-property', 'none');
    const { width: startWidth, edge: startEdge, minWidth: min, maxWidth: max, commit: save } = latest.current;
    return {
      width: startWidth,
      edge: startEdge,
      bounds: { min, max },
      resize(next) {
        host?.style.setProperty(HYPER_RESIZABLE_WIDTH_PROPERTY, `${next}px`);
        return next;
      },
      finish(final, moved) {
        if (moved) save(final);
        else host?.style.setProperty(HYPER_RESIZABLE_WIDTH_PROPERTY, `${startWidth}px`);
      },
      cleanup(committed) {
        host?.style.removeProperty('transition-property');
        if (!committed) host?.style.setProperty(HYPER_RESIZABLE_WIDTH_PROPERTY, `${startWidth}px`);
      },
    };
  };
  // Bounds can change mid-drag (the window narrows), so the live pointer position is applied again.
  useLayoutEffect(() => drag.refresh({ min: minWidth, max: maxWidth }), [drag, minWidth, maxWidth]);
  const handlers: HyperResizableWidthHandlers = {
    ref: drag.ref,
    onPointerDown: event => drag.begin(event, start),
    onPointerMove: drag.onPointerMove,
    onPointerUp: drag.onPointerUp,
    onPointerCancel: drag.onPointerCancel,
    onLostPointerCapture: drag.onLostPointerCapture,
    // The arrow pointing away from the panel grows it, in either direction of the page.
    onKeyDown(event) {
      const step = event.shiftKey ? 64 : 16;
      const grow = edge === 'left' ? 'ArrowLeft' : 'ArrowRight';
      const shrink = edge === 'left' ? 'ArrowRight' : 'ArrowLeft';
      const next = event.key === grow ? width + step : event.key === shrink ? width - step : event.key === 'Home' ? minWidth : event.key === 'End' ? maxWidth : null;
      if (next === null) return;
      event.preventDefault();
      commit(clamp(next));
    },
  };
  return { width, handlers };
}

const PREVIEW_PANEL_MIN_WIDTH = 360;
const PREVIEW_PANEL_MAX_WIDTH_FRACTION = 0.7;
/** Below this the chat column beside the panel is too narrow for its composer. */
const SIBLING_COLUMN_MIN_WIDTH = 360;
export const HYPER_FILE_PREVIEW_DEFAULT_WIDTH = 540;
export const HYPER_FILE_PREVIEW_MIN_WIDTH = PREVIEW_PANEL_MIN_WIDTH;
/** The narrowest width the chat and the panel can share side by side. */
export const HYPER_FILE_PREVIEW_INLINE_ROW_MIN = PREVIEW_PANEL_MIN_WIDTH + SIBLING_COLUMN_MIN_WIDTH;

/** max = min(70% of the window, the row less the chat's minimum), never below the minimum. */
export function hyperFilePreviewMaxWidth(viewportWidth: number, rowWidth?: number): number {
  const fractionCap = Math.floor(viewportWidth * PREVIEW_PANEL_MAX_WIDTH_FRACTION);
  const rowCap = rowWidth === undefined ? Infinity : Math.floor(rowWidth) - SIBLING_COLUMN_MIN_WIDTH;
  // Keep max >= min; an inverted clamp would overwrite the saved width on drag end.
  return Math.max(PREVIEW_PANEL_MIN_WIDTH, Math.min(fractionCap, rowCap));
}

/**
 * The inline panel's width. `measureRow` returns the width the chat and the panel share (the row less a sidebar in it).
 * `observeRow` is a ref-callback body for the panel host.
 */
export function useHyperFilePreviewInlineSize(options: { storageKey: string; edge: 'left' | 'right'; measureRow: (host: HTMLElement) => number | undefined }) {
  const [maxWidth, setMaxWidth] = useState(() => hyperFilePreviewMaxWidth(typeof window === 'undefined' ? 1280 : window.innerWidth));
  const { width, handlers } = useHyperResizableWidth({ storageKey: options.storageKey, defaultWidth: HYPER_FILE_PREVIEW_DEFAULT_WIDTH, minWidth: PREVIEW_PANEL_MIN_WIDTH, maxWidth, edge: options.edge });
  const measureRow = useRef(options.measureRow);
  measureRow.current = options.measureRow;
  const observeRow = useCallback((host: HTMLElement) => {
    const row = host.parentElement;
    // Ref callbacks run before paint, so the width is clamped without an over-wide flash on mount.
    const measure = () => setMaxWidth(hyperFilePreviewMaxWidth(window.innerWidth, measureRow.current(host)));
    measure();
    let frame = 0;
    const onResize = () => {
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    window.addEventListener('resize', onResize);
    const observer = typeof ResizeObserver === 'undefined' || !row ? null : new ResizeObserver(onResize);
    if (row) observer?.observe(row);
    return () => {
      window.removeEventListener('resize', onResize);
      if (frame !== 0) window.cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, []);
  return { width, handlers, observeRow, minWidth: PREVIEW_PANEL_MIN_WIDTH, maxWidth };
}
