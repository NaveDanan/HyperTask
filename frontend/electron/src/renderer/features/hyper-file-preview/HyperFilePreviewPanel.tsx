// The preview panel's shell. Layout, resize, maximise, narrow-window sheet and open/close animation follow t3code
// (apps/web/src/components/preview/PreviewPanelShell.tsx, RightPanelResizeHandle.tsx, RightPanelSheet.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Maximize2, Minimize2, PanelRightClose } from 'lucide-react';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { useTr } from '@/i18n';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { HyperFilePreviewTabs } from './HyperFilePreviewTabs';
import { HyperFilePreviewView, type HyperFilePreviewApi } from './HyperFilePreviewView';
import { HYPER_RESIZABLE_WIDTH_PROPERTY, useHyperFilePreviewInlineSize } from './HyperFilePreviewResize';
import { hyperFilePreviewActions as A, type HyperFilePreviewPanelState } from './HyperFilePreviewStore';
import './HyperFilePreview.css';
import './HyperFilePreviewPdf.css';

export const HYPER_FILE_PREVIEW_WIDTH_KEY = 'hypertask.hyperFilePreview.width';
/** At or below this container width the panel is a sheet over the chat, unless maximised. */
export const HYPER_FILE_PREVIEW_SHEET_WIDTH = 980;

export interface HyperFilePreviewPanelProps {
  panel: HyperFilePreviewPanelState;
  mode: 'inline' | 'sheet';
  direction: 'ltr' | 'rtl';
  api: HyperFilePreviewApi;
  originOf: (target: HyperBotFileTarget) => string;
  /** The width the chat and the panel share, for the maximum width. */
  measureRow: (host: HTMLElement) => number | undefined;
  update: (change: (panel: HyperFilePreviewPanelState) => HyperFilePreviewPanelState) => void;
}

/** Focus goes back where it came from when the panel hides, else to the panel toggle. */
function returnFocus(host: HTMLElement, origin: HTMLElement | null) {
  if (origin?.isConnected && !host.contains(origin)) {
    origin.focus({ preventScroll: true });
    if (document.activeElement === origin) return;
  }
  document.querySelector<HTMLElement>('[data-hfp-toggle]')?.focus();
}

export function HyperFilePreviewPanel({ panel, mode, direction, api, originOf, measureRow, update }: HyperFilePreviewPanelProps) {
  const { tr } = useTr();
  const { open, maximized } = panel;
  const inline = mode === 'inline';
  // The handle sits on the panel's inner edge: its left in English, its right in Hebrew.
  const edge = direction === 'rtl' ? 'right' : 'left';
  const size = useHyperFilePreviewInlineSize({ storageKey: HYPER_FILE_PREVIEW_WIDTH_KEY, edge, measureRow });
  const host = useRef<HTMLElement | null>(null);
  const focusOrigin = useRef<HTMLElement | null>(null);
  // Width animates only for an open or close, never for a resize or maximise. The chat mounts the panel even while it
  // is closed, so a panel restored open at start does not animate.
  const [transition, setTransition] = useState(() => ({ open, width: size.width, maximized, enabled: false }));
  if (transition.open !== open || transition.width !== size.width || transition.maximized !== maximized) {
    setTransition({ open, width: size.width, maximized, enabled: transition.open !== open });
  }
  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    if (!open && node.contains(document.activeElement)) returnFocus(node, focusOrigin.current);
    if (!open) focusOrigin.current = null;
  }, [open]);
  const active = panel.tabs.find(tab => tab.id === panel.activeId) ?? null;
  const { observeRow } = size;
  const attach = useCallback((node: HTMLElement | null) => {
    host.current = node;
    if (!node || !inline) return;
    return observeRow(node);
  }, [inline, observeRow]);
  const close = () => update(current => A.setOpen(current, false));
  // Escape closes the sheet or restores a maximised panel wherever focus is: opening from a chat card leaves it there.
  const escapes = open && (!inline || maximized);
  useEffect(() => {
    if (!escapes) return;
    const onKey = (event: KeyboardEvent) => {
      // A held Escape repeats; only the first press acts. An open menu or dialog takes its own Escape.
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.target instanceof Element && event.target.closest('[role="menu"], [role="dialog"], [role="listbox"]')) return;
      event.preventDefault();
      update(current => inline ? A.setMaximized(current, false) : A.setOpen(current, false));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [escapes, inline, update]);
  return <aside
    ref={attach}
    className={cn('hfp-panel', inline ? 'is-inline' : 'is-sheet', open ? 'is-open' : 'is-closed', open && maximized && inline && 'is-maximized', inline && transition.enabled && 'is-animated')}
    data-preview-panel-mode={mode}
    aria-label={active ? tr('hyperBots.preview.panelNamed', { namedArgs: { name: active.target.name } }) : tr('hyperBots.preview.panel')}
    aria-hidden={!open || undefined}
    inert={!open}
    style={{ [HYPER_RESIZABLE_WIDTH_PROPERTY]: `${size.width}px` } as CSSProperties}
    onFocus={event => {
      const from = event.relatedTarget;
      if (from instanceof HTMLElement && !event.currentTarget.contains(from)) focusOrigin.current = from;
    }}
  >
    {inline && !maximized && <div role="separator" aria-orientation="vertical" aria-label={tr('hyperBots.preview.resize')}
      aria-valuenow={size.width} aria-valuemin={size.minWidth} aria-valuemax={size.maxWidth} tabIndex={0} className="hfp-resize" {...size.handlers}>
      <span aria-hidden="true" className="hfp-resize__line" />
    </div>}
    {/* Content keeps its width while the panel animates, so closing uncovers the chat instead of squeezing the page. */}
    <div className="hfp-panel__clip">
      <div className="hfp-panel__content">
        <div className="hfp-tabbar">
          <HyperFilePreviewTabs tabs={panel.tabs} activeId={panel.activeId} direction={direction}
            onActivate={id => update(current => A.activate(current, id))}
            onClose={id => update(current => A.close(current, id))}
            onCloseOthers={id => update(current => A.closeOthers(current, id))}
            onCloseAfter={id => update(current => A.closeAfter(current, id))}
            onCloseAll={() => update(current => A.closeAll(current))}
            onMove={(id, toIndex) => update(current => A.move(current, id, toIndex))} />
          {<Button type="button" size="icon-xs" variant="ghost" aria-label={maximized ? tr('hyperBots.preview.restore') : tr('hyperBots.preview.maximize')} title={maximized ? tr('hyperBots.preview.restore') : tr('hyperBots.preview.maximize')}
            aria-pressed={maximized} onClick={() => update(current => A.setMaximized(current, !maximized))}>
            {maximized ? <Minimize2 /> : <Maximize2 />}
          </Button>}
          <Button type="button" size="icon-xs" variant="ghost" aria-label={tr('hyperBots.preview.hide')} title={tr('hyperBots.preview.hideShortcut')} onClick={close}>
            <PanelRightClose className="hyper-mirror-icon" />
          </Button>
        </div>
        {active && <HyperFilePreviewView key={active.id} tab={active} api={api} origin={originOf(active.target)}
          onPatch={patch => update(current => A.patchTab(current, active.id, patch))} />}
      </div>
    </div>
  </aside>;
}
