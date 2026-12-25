// The preview panel's shell. Layout, resize, maximise, narrow-window sheet and open/close animation follow t3code
// (apps/web/src/components/preview/PreviewPanelShell.tsx, RightPanelResizeHandle.tsx, RightPanelSheet.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Maximize2, Minimize2, PanelRightClose } from 'lucide-react';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { useTr } from '@/i18n';
import { hyperRegisterTabShortcuts } from '@/features/home/HyperTabShortcuts';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { HYPER_FILE_PREVIEW_EXPLORER_ROW_MIN, HyperFilePreviewExplorer, hyperFilePreviewExplorerOpen, hyperFilePreviewSetExplorerOpen } from './HyperFilePreviewExplorer';
import type { HyperFilePreviewEntry, HyperFilePreviewFiles } from './HyperFilePreviewFiles';
import { HyperFilePreviewTabs } from './HyperFilePreviewTabs';
import { HyperFilePreviewView, type HyperFilePreviewApi } from './HyperFilePreviewView';
import { HYPER_FILE_PREVIEW_INLINE_ROW_MIN, HYPER_RESIZABLE_WIDTH_PROPERTY, useHyperFilePreviewInlineSize } from './HyperFilePreviewResize';
import { hyperFilePreviewActions as A, type HyperFilePreviewPanelState } from './HyperFilePreviewStore';
import './HyperFilePreview.css';
import './HyperFilePreviewPdf.css';

export const HYPER_FILE_PREVIEW_WIDTH_KEY = 'hypertask.hyperFilePreview.width';
/**
 * Below this width shared by the chat and the panel, the panel is a sheet over the chat (unless maximised): beside it,
 * the chat would be narrower than its composer. T3 Code switches at a 980px window, which leaves about this much.
 */
export const HYPER_FILE_PREVIEW_SHEET_WIDTH = HYPER_FILE_PREVIEW_INLINE_ROW_MIN;

export interface HyperFilePreviewPanelProps {
  panel: HyperFilePreviewPanelState;
  mode: 'inline' | 'sheet';
  direction: 'ltr' | 'rtl';
  api: HyperFilePreviewApi;
  originOf: (target: HyperBotFileTarget) => string;
  /** The width the chat and the panel share, for the maximum width. */
  measureRow: (host: HTMLElement) => number | undefined;
  update: (change: (panel: HyperFilePreviewPanelState) => HyperFilePreviewPanelState) => void;
  /** Changes when the bot may have changed files, so the shown file is read again. */
  refreshKey?: string;
  /** The conversation's files, listed beside the file (and filling the panel when no file is open). */
  files?: HyperFilePreviewFiles;
}

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]';
/** The panel's keyboard stops, in order: enabled, not taken out of the tab order, and laid out. */
const focusables = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>(FOCUSABLE)]
  .filter(node => node.tabIndex >= 0 && !(node as HTMLButtonElement).disabled && !node.closest('[inert]') && node.getClientRects().length > 0);
/** Shown on screen: a Hyper-Bot app tab in the background is kept mounted but hidden. */
const shown = (node: HTMLElement | null) => !!node?.isConnected && (typeof node.checkVisibility !== 'function' || node.checkVisibility());

/** Focus goes back where it came from when the panel hides, else to the panel toggle, else to the chat's message box. */
function returnFocus(host: HTMLElement, origin: HTMLElement | null) {
  const candidates = [
    origin?.isConnected && !host.contains(origin) ? origin : null,
    document.querySelector<HTMLElement>('[data-hfp-toggle]'),
    (host.parentElement ?? document).querySelector<HTMLElement>('[data-testid="composer-editor"]'),
  ];
  for (const candidate of candidates) {
    candidate?.focus({ preventScroll: true });
    if (candidate && document.activeElement === candidate) return;
  }
}

export function HyperFilePreviewPanel({ panel, mode, direction, api, originOf, measureRow, update, refreshKey, files }: HyperFilePreviewPanelProps) {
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
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    const node = host.current;
    const closing = wasOpen.current && !open;
    wasOpen.current = open;
    if (!node) return;
    // Closing the last tab removes the focused tab first, so focus that fell to the page body comes back too.
    const lost = !document.activeElement || document.activeElement === document.body;
    if (closing && (node.contains(document.activeElement) || lost)) returnFocus(node, focusOrigin.current);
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
  // The file list shows beside a file unless the owner hid it, and fills the panel while no file is open, as in T3 Code.
  const [explorerOpen, setExplorerOpen] = useState(hyperFilePreviewExplorerOpen);
  // Too narrow for the file and the list side by side (the narrow-window sheet, a narrow panel), the list covers the
  // file's body while it is asked for, and goes once a file is picked; the saved choice stays for wider panels.
  const [stageWidth, setStageWidth] = useState(0);
  const [listOver, setListOver] = useState(false);
  const measureStage = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    setStageWidth(node.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setStageWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const narrow = stageWidth > 0 && stageWidth < HYPER_FILE_PREVIEW_EXPLORER_ROW_MIN;
  const listShown = narrow ? listOver : explorerOpen;
  const toggleExplorer = () => {
    if (narrow) { setListOver(current => !current); return; }
    hyperFilePreviewSetExplorerOpen(!explorerOpen);
    setExplorerOpen(!explorerOpen);
  };
  const showExplorer = !!files && (listShown || !active);
  const explorerLayout = !active ? 'fill' : narrow ? 'over' : 'column';
  // A file picked from the list over the file takes focus to its tab, as the list it was picked in goes away.
  const focusPicked = useRef(false);
  useEffect(() => {
    if (!focusPicked.current || listOver) return;
    focusPicked.current = false;
    host.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
  }, [listOver, panel.activeId]);
  const openEntry = (entry: HyperFilePreviewEntry) => {
    if (narrow && listOver) focusPicked.current = !!host.current?.querySelector('.hfp-explorer')?.contains(document.activeElement);
    setListOver(false);
    update(current => A.browse(current, entry.target, entry.size === undefined ? {} : { size: entry.size }));
  };
  // Ctrl+W closes the active file tab while the panel is open, and Ctrl+Shift+T reopens the last closed one, as in T3 Code.
  const latest = useRef(panel);
  latest.current = panel;
  useEffect(() => hyperRegisterTabShortcuts({
    close() {
      const { open: isOpen, activeId } = latest.current;
      if (!isOpen || !activeId || !shown(host.current)) return false;
      update(current => A.close(current, activeId));
      return true;
    },
    reopen() {
      if (!shown(host.current) || !A.reopen(latest.current)) return false;
      update(current => A.reopen(current) ?? current);
      return true;
    },
  }), [update]);
  // The narrow-window sheet is modal, as in T3 Code: the chat behind it is inert, so focus moves into the sheet when it
  // opens, comes back to the selected tab when the focused tab closes, and Tab and Shift+Tab cycle inside it.
  const modal = open && !inline;
  const wasModal = useRef(false);
  useEffect(() => {
    const node = host.current;
    const opening = modal && !wasModal.current;
    wasModal.current = modal;
    if (!modal || !node || node.contains(document.activeElement) || !shown(node)) return;
    const lost = !document.activeElement || document.activeElement === document.body;
    if (!opening && !lost) return;
    // The selected file tab, else (no file open) the file list's current row, else the first stop.
    const first = node.querySelector<HTMLElement>('[role="tab"][aria-selected="true"], [role="treeitem"][tabindex="0"]') ?? focusables(node)[0];
    first?.focus({ preventScroll: true });
  }, [modal, panel.activeId, panel.tabs.length]);
  useEffect(() => {
    if (!modal) return;
    const onKey = (event: KeyboardEvent) => {
      const node = host.current;
      if (event.key !== 'Tab' || event.defaultPrevented || !node || !shown(node)) return;
      const at = document.activeElement;
      const inside = !!at && node.contains(at);
      // A menu or dialog over the sheet keeps its own Tab.
      if (!inside && at?.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      const stops = focusables(node);
      if (!stops.length) return;
      const first = stops[0]!, last = stops.at(-1)!;
      // Focus outside the sheet (the page body after switching app tabs) comes back into it.
      if (!inside || (event.shiftKey ? at === first : at === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal]);
  // Escape closes the sheet or restores a maximised panel wherever focus is: opening from a chat card leaves it there.
  const escapes = open && (!inline || maximized);
  useEffect(() => {
    if (!escapes) return;
    const onKey = (event: KeyboardEvent) => {
      // A held Escape repeats; only the first press acts. An open menu or dialog takes its own Escape.
      // A Hyper-Bot app tab in the background leaves Escape to the page on show.
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat || !shown(host.current)) return;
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
        {/* The file's header spans the panel; its body and the file list share the row below it. */}
        <div ref={measureStage} className={cn('hfp-stage', showExplorer && explorerLayout === 'over' && 'is-listing')}>
          {active && <HyperFilePreviewView key={active.id} tab={active} api={api} origin={originOf(active.target)}
            onPatch={patch => update(current => A.patchTab(current, active.id, patch))} {...(refreshKey !== undefined && { refreshKey })}
            {...(files && { files, onOpenEntry: openEntry, explorer: { open: listShown, onToggle: toggleExplorer } })} />}
          {showExplorer && files && <HyperFilePreviewExplorer files={files} selected={active?.target ?? null} layout={explorerLayout} direction={direction} onOpen={openEntry} />}
        </div>
      </div>
    </div>
  </aside>;
}
