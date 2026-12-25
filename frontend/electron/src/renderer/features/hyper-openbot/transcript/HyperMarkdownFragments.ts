// Ported from t3code (apps/web/src/components/chat/markdownFragments.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See features/hyper-file-preview/NOTICE.md.
import type { MouseEvent as ReactMouseEvent } from 'react';

const SANITIZED_FRAGMENT_PREFIX = 'user-content-';

function decodeFragmentId(href: string): string {
  const encoded = href.slice(1);
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

function normalizeSanitizedFragmentId(id: string): string {
  let normalized = id;
  while (normalized.startsWith(SANITIZED_FRAGMENT_PREFIX)) normalized = normalized.slice(SANITIZED_FRAGMENT_PREFIX.length);
  return normalized;
}

/** The heading a '#…' link points to, looked up only inside its own rendered document. */
function findFragmentTarget(anchor: HTMLElement, href: string): HTMLElement | null {
  const root = anchor.closest<HTMLElement>('[data-hyper-markdown-fragments]');
  if (!root) return null;
  const decoded = decodeFragmentId(href);
  const normalized = normalizeSanitizedFragmentId(decoded);
  return Array.from(root.querySelectorAll<HTMLElement>('[id]'))
    .find(element => element.id === decoded || normalizeSanitizedFragmentId(element.id) === normalized) ?? null;
}

/** Scrolls to the target of a '#…' link. The hash is never changed: it carries the app's route. */
export function hyperHandleMarkdownFragmentClick(event: ReactMouseEvent<HTMLAnchorElement>, href: string) {
  if (event.defaultPrevented) return;
  event.preventDefault();
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  findFragmentTarget(event.currentTarget, href)?.scrollIntoView({ block: 'start' });
}

type HeadingNode = { type?: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HeadingNode[] };

const plainText = (node: HeadingNode): string => node.type === 'text' ? node.value ?? '' : (node.children ?? []).map(plainText).join('');

/** GitHub's heading anchors: lower case, punctuation dropped, spaces as dashes; letters of any script stay (\p{L}). */
export function hyperHeadingSlug(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
}

/**
 * Gives each heading an id from its text. Like the sanitizer's ids, they carry the `user-content-` prefix so they
 * cannot clash with the app's own ids; fragment lookup strips it.
 */
export function hyperRehypeHeadingIds() {
  return (tree: HeadingNode) => {
    const taken = new Set<string>();
    const collect = (node: HeadingNode) => {
      const id = node.properties?.id;
      if (typeof id === 'string') taken.add(id);
      node.children?.forEach(collect);
    };
    collect(tree);
    const nextSuffix = new Map<string, number>();
    const visit = (node: HeadingNode) => {
      if (node.type === 'element' && node.tagName && /^h[1-6]$/.test(node.tagName)) {
        const slug = hyperHeadingSlug(plainText(node));
        if (node.properties?.id === undefined && slug) {
          let count = nextSuffix.get(slug) ?? 0;
          let id = SANITIZED_FRAGMENT_PREFIX + slug;
          while (taken.has(id)) {
            count += 1;
            id = `${SANITIZED_FRAGMENT_PREFIX}${slug}-${count}`;
          }
          nextSuffix.set(slug, count);
          taken.add(id);
          node.properties = { ...node.properties, id };
        }
        return;
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}
