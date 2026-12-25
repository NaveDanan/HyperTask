import { useLayoutEffect, type RefObject } from 'react';

/** Scroll positions of preview bodies by tab and view, so going to another tab and back keeps the reader's place. */
const positions = new Map<string, { top: number; left: number }>();
const MAX_POSITIONS = 200;

export function hyperPreviewScrollPosition(key: string) {
  return positions.get(key);
}

export function hyperSavePreviewScroll(key: string, node: { scrollTop: number; scrollLeft: number }) {
  positions.delete(key);
  positions.set(key, { top: node.scrollTop, left: node.scrollLeft });
  // The oldest entries go first; a closed tab's place is not worth keeping forever.
  while (positions.size > MAX_POSITIONS) positions.delete(positions.keys().next().value!);
}

/**
 * Restores the saved position of `key` once `ready` (the content is laid out), and saves it on every scroll.
 * Without a key nothing is kept.
 */
export function useHyperPreviewScroll(ref: RefObject<HTMLElement | null>, key: string | undefined, ready = true) {
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !key || !ready) return;
    // A key not seen before starts at the top: a virtualiser moving to a new scroller (another part of a file) carries its old offset over.
    const saved = positions.get(key) ?? (node.scrollTop || node.scrollLeft ? { top: 0, left: 0 } : undefined);
    if (saved) {
      node.scrollTop = saved.top;
      node.scrollLeft = saved.left;
      // The browser reports the scroll on its next frame, which a background window may not draw for a while;
      // a virtualised body must lay out the rows at the restored place now.
      node.dispatchEvent(new Event('scroll'));
    }
    const save = () => hyperSavePreviewScroll(key, node);
    node.addEventListener('scroll', save, { passive: true });
    return () => node.removeEventListener('scroll', save);
  }, [ref, key, ready]);
}
