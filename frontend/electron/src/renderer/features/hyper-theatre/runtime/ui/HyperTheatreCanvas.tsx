import * as React from 'react';
import { cn } from '../HyperTheatreFormat';
import { hyperAt, hyperMessage, hyperRecord, hyperText } from '../HyperTheatreState';
import { hyperCssRgb } from './HyperTheatreBackdrop';
import { Icon } from './HyperTheatreSlots';

export interface HyperCanvasColors { bg: string; surface: string; ink: string; muted: string; accent: string; accent2: string; success: string; warning: string; danger: string }
export interface HyperCanvasFrame { width: number; height: number; time: number; delta: number; colors: HyperCanvasColors; pointer: { x: number; y: number; down: boolean } }
export interface CanvasProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onKeyDown'> {
  height?: number; animate?: boolean; label: string;
  draw: (ctx: CanvasRenderingContext2D, frame: HyperCanvasFrame) => void;
  onPointer?: (event: { x: number; y: number; type: 'down' | 'move' | 'up' }) => void;
  onKey?: (key: string) => void;
}

const TOKENS: [keyof HyperCanvasColors, string][] = [['bg', '--hy-bg'], ['surface', '--hy-surface'], ['ink', '--hy-ink'], ['muted', '--hy-muted'], ['accent', '--hy-accent'], ['accent2', '--hy-accent-2'], ['success', '--hy-success'], ['warning', '--hy-warning'], ['danger', '--hy-danger']];

function readColors(element: Element): HyperCanvasColors {
  const style = getComputedStyle(element);
  const out = {} as HyperCanvasColors;
  for (const [name, token] of TOKENS) {
    const [r, g, b] = hyperCssRgb(style.getPropertyValue(token).trim(), name === 'bg' || name === 'surface' ? [1, 1, 1] : [0.2, 0.2, 0.2]);
    out[name] = `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`;
  }
  return out;
}

/**
 * A drawing surface. The host handles pixel ratio (draw in CSS pixels), resizing, pausing while hidden or
 * off screen, a single frame under reduced motion, and draw errors (recorded once; drawing stops).
 */
export function Canvas({ height = 320, animate = true, label, draw, onPointer, onKey, className, style, ...rest }: CanvasProps) {
  const wrap = React.useRef<HTMLDivElement>(null);
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const drawRef = React.useRef(draw);
  drawRef.current = draw;
  const pointerRef = React.useRef(onPointer);
  pointerRef.current = onPointer;
  const keyRef = React.useRef(onKey);
  keyRef.current = onKey;
  const [failed, setFailed] = React.useState(false);
  const state = React.useRef({ pointer: { x: 0, y: 0, down: false }, redraw: () => {} });
  const cssHeight = Math.max(80, Math.min(2000, Number(height) || 320));

  React.useEffect(() => {
    const element = canvas.current, box = wrap.current;
    if (!element || !box) return;
    const ctx = element.getContext('2d');
    if (!ctx) return;
    let colors = readColors(element);
    let frame = 0, start = performance.now(), last = start, visible = true, stopped = false;
    const reduced = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : undefined;
    const size = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2.5);
      const width = Math.max(1, box.clientWidth), heightPx = cssHeight;
      if (element.width !== Math.round(width * ratio) || element.height !== Math.round(heightPx * ratio)) {
        element.width = Math.round(width * ratio); element.height = Math.round(heightPx * ratio);
      }
      return { width, height: heightPx, ratio };
    };
    const paint = (now: number) => {
      if (stopped) return;
      const { width, height: heightPx, ratio } = size();
      // Every frame starts clean: cleared pixels and default state (filter, alpha, composite, shadows).
      if (typeof (ctx as { reset?: () => void }).reset === 'function') (ctx as { reset: () => void }).reset();
      else { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, element.width, element.height); }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.save();
      try {
        drawRef.current?.(ctx, { width, height: heightPx, time: (now - start) / 1000, delta: Math.min(0.1, (now - last) / 1000), colors, pointer: { ...state.current.pointer } });
      } catch (error) {
        stopped = true;
        hyperRecord('runtime-error', `Canvas draw failed: ${hyperMessage(error)}`, hyperAt(error));
        setFailed(true);
      } finally {
        ctx.restore();
      }
      last = now;
    };
    const running = () => animate && visible && !document.hidden && !reduced?.matches && !stopped;
    const loop = (now: number) => { frame = 0; if (!running()) return; paint(now); frame = requestAnimationFrame(loop); };
    const sync = () => {
      if (running()) { if (!frame) { last = performance.now(); frame = requestAnimationFrame(loop); } }
      else { if (frame) cancelAnimationFrame(frame); frame = 0; paint(performance.now()); }
    };
    state.current.redraw = () => { if (!running()) paint(performance.now()); };
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (!running()) paint(performance.now()); }) : undefined;
    resize?.observe(box);
    const seen = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => { visible = entries.some(entry => entry.isIntersecting); sync(); }) : undefined;
    seen?.observe(box);
    const theme = new MutationObserver(() => { colors = readColors(element); state.current.redraw(); });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-world', 'style', 'class'] });
    document.addEventListener('visibilitychange', sync);
    reduced?.addEventListener?.('change', sync);
    start = performance.now();
    sync();
    return () => {
      stopped = true;
      if (frame) cancelAnimationFrame(frame);
      resize?.disconnect(); seen?.disconnect(); theme.disconnect();
      document.removeEventListener('visibilitychange', sync);
      reduced?.removeEventListener?.('change', sync);
    };
  }, [animate, cssHeight]);

  // A static canvas redraws when its props change.
  React.useEffect(() => { state.current.redraw(); });

  const pointer = (type: 'down' | 'move' | 'up') => (event: React.PointerEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left, y = event.clientY - box.top;
    state.current.pointer = { x, y, down: type === 'down' ? true : type === 'up' ? false : state.current.pointer.down };
    if (type === 'down') { try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* not captured */ } event.currentTarget.focus({ preventScroll: true }); }
    try { pointerRef.current?.({ x, y, type }); } catch (error) { hyperRecord('runtime-error', hyperMessage(error), hyperAt(error)); }
    state.current.redraw();
  };

  return (
    <div ref={wrap} className={cn('hy-canvas', className)} style={{ height: cssHeight, ...style }} data-hyper-kind="Canvas" {...rest}>
      <canvas ref={canvas} role="img" aria-label={label} tabIndex={onKey ? 0 : undefined} style={{ width: '100%', height: cssHeight }}
        onPointerDown={pointer('down')} onPointerMove={pointer('move')} onPointerUp={pointer('up')} onPointerCancel={pointer('up')}
        onKeyDown={onKey ? event => {
          if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'Spacebar'].includes(event.key)) event.preventDefault();
          try { keyRef.current?.(event.key); } catch (error) { hyperRecord('runtime-error', hyperMessage(error), hyperAt(error)); }
          state.current.redraw();
        } : undefined} />
      {failed ? <span className="hy-canvas__failed" role="status"><Icon name="triangle-alert" size={14} />{hyperText('canvasFailed')}</span> : null}
    </div>
  );
}
