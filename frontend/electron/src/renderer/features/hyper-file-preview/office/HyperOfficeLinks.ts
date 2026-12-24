// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
// Ported from t3code (apps/web/src/components/files/office/links.ts), Copyright (c) 2026 T3 Tools Inc., MIT License. See ../NOTICE.md.
import type { WordLink } from "./HyperOfficeWordProtocol";

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** The schemes the host opens outside the app (main/index.ts opens only http and https); any other, such as `mailto:`, `javascript:` or `file:`, stays text. */
const schemes = new Set(["http:", "https:"]);

/** A document's link address, normalized, when the host may open it; undefined otherwise, so the link stays text. */
export function externalUrl(href: string) {
  const url = parseUrl(href);

  return url && schemes.has(url.protocol) ? url.href : undefined;
}

/** Where a Word link leads, if it is one a reader may follow: a bookmark in the document, or an `externalUrl`. */
export function wordLink(href: string | undefined): WordLink | undefined {
  if (!href) return undefined;

  if (href.startsWith("#"))
    return href.length > 1 ? { kind: "internal", bookmark: href.slice(1) } : undefined;

  const url = externalUrl(href);

  return url ? { kind: "external", url } : undefined;
}
