// Adapted from t3code's WorkspaceFileDropOverlay, Copyright (c) 2026 T3 Tools Inc., MIT License.
// See features/settings/appearance/NOTICE.md.
import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Paperclip } from 'lucide-react';
import { useTr } from '@/i18n';
import { HyperTabKeyContext } from '@/features/tabs/HyperTabGuards';
import { useTabsStore } from '@/features/tabs/tabs-store';
import './HyperFileDropOverlay.css';

/** Tracks native file drags across nested elements, including outside the composer. */
export function HyperFileDropOverlay({ onFiles, enabled: available = true }: { onFiles: (files: File[]) => void; enabled?: boolean }) {
  const { tr } = useTr();
  // Inactive tabs stay mounted. Only the visible tab can own a window-wide drop.
  const tabKey = useContext(HyperTabKeyContext);
  const active = useTabsStore(state => tabKey === undefined || state.tabs[state.currentIndex]?.key === tabKey);
  const enabled = available && active;
  const [dragging, setDragging] = useState(false);
  const callback = useRef(onFiles);
  callback.current = onFiles;
  useEffect(() => {
    if (!enabled) return;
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
      clear();
      if (!files(event)) return;
      event.preventDefault(); event.stopPropagation();
      const picked = Array.from(event.dataTransfer?.files ?? []);
      if (picked.length) callback.current(picked);
    };
    window.addEventListener('dragenter', enter, true);
    window.addEventListener('dragover', over, true);
    window.addEventListener('dragleave', leave, true);
    window.addEventListener('drop', drop, true);
    window.addEventListener('dragend', clear, true);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('dragenter', enter, true);
      window.removeEventListener('dragover', over, true);
      window.removeEventListener('dragleave', leave, true);
      window.removeEventListener('drop', drop, true);
      window.removeEventListener('dragend', clear, true);
      window.removeEventListener('blur', clear);
      clear();
    };
  }, [enabled]);
  return dragging && enabled ? createPortal(<div className="hyper-file-drop-overlay" data-hyper-file-drop-overlay="true">
    <div role="status"><Paperclip aria-hidden="true" />{tr('hyperBots.composer.dropFiles')}</div>
  </div>, document.body) : null;
}
