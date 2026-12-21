import { useEffect, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { useTr } from '@/i18n';
import { HyperUpdateControl } from './HyperUpdateControl';

type Caption = 'minimize' | 'maximize' | 'unmaximize' | 'close';

// Windows 11 caption glyphs, 10px, 1px strokes.
const GLYPHS: Record<Caption, ReactNode> = {
  minimize: <path d="M0 5.5h10" />,
  maximize: <rect x="0.5" y="0.5" width="9" height="9" rx="1" />,
  unmaximize: (
    <>
      <rect x="0.5" y="2.5" width="7" height="7" rx="1" />
      <path d="M2.5 2.5V1.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1" />
    </>
  ),
  close: <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />,
};

function CaptionButton({ kind, label, onClick }: { kind: Caption; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'no-drag flex h-full w-11 items-center justify-center text-foreground/80 transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        kind === 'close'
          ? 'hover:bg-destructive hover:text-destructive-foreground active:bg-destructive/90'
          : 'hover:bg-(--caption-hover) active:bg-(--caption-pressed)',
      )}
    >
      {/* A right-to-left Windows caption mirrors the restore glyph with the rest of the strip. */}
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden
        className={kind === 'unmaximize' ? 'hyper-mirror-icon' : undefined}>
        {GLYPHS[kind]}
      </svg>
    </button>
  );
}

export function hyperUsesCustomWindowChrome(userAgent: string) {
  return userAgent.includes('Windows') || userAgent.includes('Linux');
}

export const customWindowChrome = hyperUsesCustomWindowChrome(navigator.userAgent);

/**
 * Minimize / maximize / close for the frameless window. Renders nothing on macOS. The strip
 * inherits the document direction like a right-to-left Windows caption: close stays outermost,
 * at the right corner in English and at the left corner in Hebrew.
 */
export function WindowControls({ className }: { className?: string }) {
  const { tr } = useTr();
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    void window.hypertask.window.isMaximized().then(setMaximized);
    return window.hypertask.window.onMaximizedChange(setMaximized);
  }, []);
  if (!customWindowChrome) return null;
  return (
    <div data-slot="window-controls" className={cn('flex h-full shrink-0 items-stretch', className)}>
      <CaptionButton kind="minimize" label={tr('hyperChrome.window.minimize')} onClick={() => window.hypertask.window.minimize()} />
      <CaptionButton
        kind={maximized ? 'unmaximize' : 'maximize'}
        label={tr(maximized ? 'hyperChrome.window.restore' : 'hyperChrome.window.maximize')}
        onClick={() => window.hypertask.window.toggleMaximize()}
      />
      <CaptionButton kind="close" label={tr('hyperChrome.window.close')} onClick={() => window.hypertask.window.close()} />
    </div>
  );
}

/**
 * A draggable window strip (40px). Double-click toggles maximize. Interactive children must
 * carry `no-drag` (Buttons inside `children` get it automatically through the wrapper).
 * The children sit at the inline start and the update pill and caption buttons at the inline
 * end, so Hebrew puts the caption buttons at the window's left edge without any reordering.
 * `help` (the home screen's help menu) sits just before the update pill.
 */
export function TitleBar({ children, className, controls = true, help }: { children?: ReactNode; className?: string; controls?: boolean; help?: ReactNode }) {
  return (
    <div
      className={cn('drag-region flex h-10 shrink-0 items-center', className)}
      onDoubleClick={(event) => {
        if (event.target === event.currentTarget) window.hypertask.window.toggleMaximize();
      }}
    >
      <div className="no-drag flex min-w-0 items-center gap-1">{children}</div>
      <div className="h-full flex-1" onDoubleClick={() => window.hypertask.window.toggleMaximize()} />
      {help}
      {controls && <HyperUpdateControl />}
      {controls && <WindowControls />}
    </div>
  );
}
