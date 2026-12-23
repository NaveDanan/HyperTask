import * as React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { hyperRtl, hyperText } from '../HyperTheatreState';
import { hyperBurst, hyperDismissToast, overlaySnapshot, overlaySubscribe } from '../HyperTheatreOverlayStore';
import { hyperCssRgb } from './HyperTheatreBackdrop';
import { Icon } from './HyperTheatreSlots';

/** Confetti in the world's colours. Skipped under reduced motion. */
function Confetti({ burst }: { burst: number }) {
  const ref = React.useRef<HTMLCanvasElement>(null);
  React.useEffect(() => {
    const canvas = ref.current;
    if (!burst || !canvas || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = window.innerWidth, height = window.innerHeight;
    canvas.width = width * ratio; canvas.height = height * ratio;
    const style = getComputedStyle(canvas);
    const colors = ['--hy-accent', '--hy-accent-2', '--hy-success', '--hy-warning', '--hy-a-300'].map(token => {
      const [r, g, b] = hyperCssRgb(style.getPropertyValue(token).trim(), [0.9, 0.5, 0.3]);
      return `rgb(${r * 255} ${g * 255} ${b * 255})`;
    });
    const origin = hyperRtl() ? 0.62 : 0.38;
    const pieces = Array.from({ length: 150 }, (_, index) => {
      const side = index % 2 ? 1 : -1;
      const angle = -Math.PI / 2 + side * (0.15 + Math.random() * 0.75);
      const speed = 9 + Math.random() * 10;
      return {
        x: width * (index % 3 === 0 ? 0.5 : index % 3 === 1 ? origin : 1 - origin), y: height * 0.72,
        vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 3, size: 5 + Math.random() * 6, spin: Math.random() * 6, turn: (Math.random() - 0.5) * 0.4,
        color: colors[index % colors.length], shape: index % 4, wobble: Math.random() * 10,
      };
    });
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const elapsed = (now - start) / 1000;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      for (const piece of pieces) {
        piece.vy += 0.32; piece.vx *= 0.985; piece.vy *= 0.985;
        piece.x += piece.vx + Math.sin(elapsed * 6 + piece.wobble) * 0.6; piece.y += piece.vy; piece.spin += piece.turn;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, 2.6 - elapsed));
        ctx.translate(piece.x, piece.y); ctx.rotate(piece.spin);
        ctx.scale(1, Math.cos(elapsed * 8 + piece.wobble));
        ctx.fillStyle = piece.color;
        if (piece.shape === 0) { ctx.beginPath(); ctx.arc(0, 0, piece.size / 2, 0, Math.PI * 2); ctx.fill(); }
        else if (piece.shape === 1) { ctx.beginPath(); ctx.moveTo(0, -piece.size / 1.6); ctx.lineTo(piece.size / 1.8, piece.size / 2.2); ctx.lineTo(-piece.size / 1.8, piece.size / 2.2); ctx.fill(); }
        else ctx.fillRect(-piece.size / 2, -piece.size / 4, piece.size, piece.size / 2);
        ctx.restore();
      }
      if (elapsed < 2.8) frame = requestAnimationFrame(tick); else ctx.clearRect(0, 0, width, height);
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); ctx.clearRect(0, 0, canvas.width, canvas.height); };
  }, [burst]);
  return <canvas ref={ref} className="hy-confetti" aria-hidden="true" />;
}

function ConfirmDialog({ text, resolve }: { text: string; resolve: (value: boolean) => void }) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const confirm = React.useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
    confirm.current?.focus();
  }, []);
  const done = (value: boolean) => { try { ref.current?.close(); } catch { /* closed */ } resolve(value); };
  return (
    <dialog ref={ref} className="hy-dialog hy-confirm" onCancel={event => { event.preventDefault(); done(false); }} aria-describedby="hy-confirm-text">
      <div className="hy-dialog__frame">
        <p id="hy-confirm-text" className="hy-confirm__text" dir="auto">{text}</p>
        <div className="hy-confirm__actions">
          <button type="button" className="hy-btn" data-variant="ghost" data-size="md" onClick={() => done(false)}>{hyperText('cancel')}</button>
          <button ref={confirm} type="button" className="hy-btn" data-variant="primary" data-size="md" onClick={() => done(true)}>{hyperText('confirm')}</button>
        </div>
      </div>
    </dialog>
  );
}

/** Toasts, the confirm dialog and confetti, drawn above the app. */
export function HyperOverlay() {
  const state = React.useSyncExternalStore(overlaySubscribe, overlaySnapshot, overlaySnapshot);
  const confirm = state.confirms[0];
  return (
    <>
      <div className="hy-toasts" aria-live="polite">
        <AnimatePresence initial={false}>
          {state.toasts.map(toast => (
            <motion.div key={toast.id} layout className="hy-toast" data-tone={toast.tone} role="status"
              initial={{ opacity: 0, y: 24, scale: 0.94 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 12, scale: 0.96, transition: { duration: 0.18 } }}>
              <Icon name={toast.tone === 'danger' ? 'triangle-alert' : toast.undo ? 'circle-check' : 'info'} size={17} />
              <span className="hy-toast__text" dir="auto">{toast.text}</span>
              {toast.undo ? (
                <button type="button" className="hy-toast__undo" onClick={() => { hyperDismissToast(toast.id); toast.undo?.(); }}>
                  <Icon name="undo-2" size={15} />{hyperText('undo')}
                </button>
              ) : null}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
      {confirm ? <ConfirmDialog key={confirm.id} text={confirm.text} resolve={confirm.resolve} /> : null}
      <Confetti burst={state.bursts} />
    </>
  );
}

export const celebrate = () => hyperBurst();
