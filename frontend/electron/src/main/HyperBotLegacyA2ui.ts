/** Placeholder text the A2UI-era runtime stored for an interactive reply without Markdown prose. */
export const HYPER_BOT_LEGACY_INTERACTIVE_TEXT = 'Interactive reply';

const MAX_TEXT = 4000;

function literalText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof (value as { literalString?: unknown }).literalString === 'string') {
    return (value as { literalString: string }).literalString;
  }
  return null;
}

/**
 * Readable text for a reply whose content lived only in A2UI messages (no longer rendered): the literal
 * texts of its Text components in message order, without duplicates. Bound values are skipped.
 */
export function hyperBotLegacyA2uiText(a2ui: readonly unknown[]): string {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const message of a2ui) {
    const update = message && typeof message === 'object' ? (message as { updateComponents?: unknown }).updateComponents : undefined;
    const components = update && typeof update === 'object' ? (update as { components?: unknown }).components : undefined;
    if (!Array.isArray(components)) continue;
    for (const component of components) {
      if (!component || typeof component !== 'object' || (component as { component?: unknown }).component !== 'Text') continue;
      const text = literalText((component as { text?: unknown }).text)?.replace(/\s+/g, ' ').trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      lines.push(text);
    }
  }
  return lines.join('\n\n').slice(0, MAX_TEXT).trim();
}
