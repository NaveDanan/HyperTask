// Adapted from t3code's WorkspaceFileDropOverlay, Copyright (c) 2026 T3 Tools Inc., MIT License.
// See features/settings/appearance/NOTICE.md.
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Paperclip } from 'lucide-react';
import { useTr } from '@/i18n';
import { HyperTabKeyContext } from '@/features/tabs/HyperTabGuards';
import { useTabsStore } from '@/features/tabs/tabs-store';
import './HyperFileDropOverlay.css';

/** Pages mark their content area with this attribute; the overlay covers it, not the window chrome. */
export const hyperDropZone = 'data-hyper-drop-zone';
type Box = { top: number; left: number; width: number; height: number };

/** Only the marked page owns file drops. Dialogs such as Settings handle their own imports. */
export function HyperFileDropOverlay({ onFiles, enabled: available = true }: { onFiles: (files: File[]) => void; enabled?: boolean }) {
  const { tr } = useTr();
  // Inactive tabs stay mounted. Only the visible tab should handle drops.
  const tabKey = useContext(HyperTabKeyContext);
  const active = useTabsStore(state => tabKey === undefined || state.tabs[state.currentIndex]?.key === tabKey);
  const enabled = available && active;
  const [dragging, setDragging] = useState(false);
  const [box, setBox] = useState<Box>();
  const anchor = useRef<HTMLSpanElement>(null);
  const callback = useRef(onFiles);
  callback.current = onFiles;
  useEffect(() => {
    if (!enabled) return;
    const target = anchor.current?.closest<HTMLElement>(`[${hyperDropZone}]`);
    if (!target) return;
    let depth = 0;
    const files = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
    const clear = () => { depth = 0; setDragging(false); };
    const enter = (event: DragEvent) => {
      if (!files(event)) return;
      event.preventDefault(); depth++; setDragging(true);
    };
    const over = (event: DragEvent) => {
      if (!files(event)) return;
      event.preventDefault();
      // Chromium can deliver the first file-bearing event as dragover (for
      // example when a native drag crosses an embedded window). Recover here.
      depth = Math.max(1, depth); setDragging(true);
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };
    const leave = (event: DragEvent) => {
      if (!files(event) && !depth) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      if (!files(event)) return;
      event.preventDefault(); event.stopPropagation();
      const picked = Array.from(event.dataTransfer?.files ?? []);
      if (picked.length) callback.current(picked);
    };
    target.addEventListener('dragenter', enter, true);
    target.addEventListener('dragover', over, true);
    target.addEventListener('dragleave', leave, true);
    target.addEventListener('drop', drop, true);
    // End the visual feedback even when the drag finishes outside the page.
    window.addEventListener('drop', clear, true);
    window.addEventListener('dragend', clear, true);
    window.addEventListener('blur', clear);
    return () => {
      target.removeEventListener('dragenter', enter, true);
      target.removeEventListener('dragover', over, true);
      target.removeEventListener('dragleave', leave, true);
      target.removeEventListener('drop', drop, true);
      window.removeEventListener('drop', clear, true);
      window.removeEventListener('dragend', clear, true);
      window.removeEventListener('blur', clear);
      clear();
    };
  }, [enabled]);
  const show = dragging && enabled;
  // Follow the page's content area while a drag is in progress.
  useLayoutEffect(() => {
    if (!show) return;
    const zone = anchor.current?.closest<HTMLElement>(`[${hyperDropZone}]`);
    if (!zone) return setBox(undefined);
    const measure = () => {
      const rect = zone.getBoundingClientRect();
      setBox({ top: rect.top, left: rect.left, width: rect.width, height: rect.height });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(zone);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [show]);
  return <>
    <span ref={anchor} hidden />
    {show && createPortal(<div className="hyper-file-drop-overlay" data-hyper-file-drop-overlay="true" data-scoped={box ? true : undefined}
      style={box && { top: box.top, left: box.left, width: box.width, height: box.height }}>
      <div className="hyper-file-drop-card" role="status">
        <span className="hyper-file-drop-icon"><Paperclip aria-hidden="true" /></span>
        <strong>{tr('hyperBots.composer.dropFiles')}</strong>
        <span className="hyper-file-drop-hint">{tr('hyperBots.composer.dropHint')}</span>
      </div>
    </div>, document.body)}
  </>;
}
