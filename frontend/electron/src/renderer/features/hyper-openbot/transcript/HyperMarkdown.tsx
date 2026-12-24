// Adapted from OpenBot app/src/lib/markdown.tsx. Copyright (c) 2026 CopilotKit. MIT, see LICENSE.
import { defaultRehypePlugins, defaultTranslations, detectTextDirection, Streamdown, type AllowElement, type StreamdownTranslations } from 'streamdown';
import { code } from '@streamdown/code';
import { cn } from '@/lib/utils';
import { hasMixedDirection, textDirection, textIsolatedSpans } from '@/lib/HyperTextDirection';
import { useAppearancePref } from '@/features/settings/appearance/font-families';
import { HyperCitation } from './citations';
import { useTr } from '@/i18n';
type MarkdownRoot = Extract<NonNullable<Parameters<AllowElement>[2]>, { type: 'root' }>;
type MarkdownNode = MarkdownRoot['children'][number];
type MarkdownElement = Extract<MarkdownNode, { type: 'element' }>;

const proseTags = new Set(['p', 'li', 'th', 'td', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const listTags = new Set(['ul', 'ol']);
const layoutTags = new Set([...listTags, 'blockquote', 'table']);

function prose(node: MarkdownNode): string {
  if (node.type === 'text') return node.value;
  if (node.type !== 'element' || node.tagName === 'code' || node.tagName === 'pre') return '';
  const children = node.tagName === 'li'
    ? node.children.filter(child => child.type !== 'element' || !listTags.has(child.tagName))
    : node.children;
  return children.map(prose).join('');
}

/** Inline content of a block: its own blocks (paragraphs of a list item, nested lists, code) get their own visit. */
const inlineTags = new Set(['a', 'strong', 'em', 'b', 'i', 'u', 's', 'del', 'ins', 'mark', 'sub', 'sup', 'span', 'small']);

/** Puts each quoted value and each side of an arrow in its own bdi (textIsolatedSpans); the text is unchanged. */
function isolateValues(node: MarkdownElement, context: string) {
  node.children = node.children.flatMap((child): MarkdownElement['children'] => {
    if (child.type === 'element') {
      if (inlineTags.has(child.tagName)) isolateValues(child, context);
      return [child];
    }
    if (child.type !== 'text') return [child];
    return textIsolatedSpans(child.value, context).map(span => span.isolate
      ? { type: 'element', tagName: 'bdi', properties: { dir: textDirection(span.text) ?? 'auto', dataHyperIsolate: '' }, children: [{ type: 'text', value: span.text }] }
      : { type: 'text', value: span.text });
  });
}

function directionalMarkdown() {
  function visit(node: MarkdownElement): MarkdownElement {
    if (node.tagName === 'pre') {
      // Streamdown replaces pre with its highlighted code UI. Keep the direction around that renderer.
      return { type: 'element', tagName: 'div', properties: { dir: 'ltr' }, children: [node] };
    }
    if (node.tagName === 'code') node.properties.dir = 'ltr';
    if (proseTags.has(node.tagName) || layoutTags.has(node.tagName)) {
      const text = prose(node);
      const firstStrong = detectTextDirection(text);
      const isRtlProse = textDirection(text) === 'rtl';
      const isLooseItem = node.tagName === 'li' && node.children.some(child => child.type === 'element' && child.tagName === 'p');
      // These layouts need a direction before their child blocks get their own dir.
      if (layoutTags.has(node.tagName) || isLooseItem) {
        if (/\p{L}/u.test(text)) {
          const direction = isRtlProse ? 'rtl' : firstStrong;
          node.properties.dir = direction;
          if (listTags.has(node.tagName) && node.children.some(child => {
            if (child.type !== 'element' || child.tagName !== 'li') return false;
            const item = prose(child);
            return /\p{L}/u.test(item) && (textDirection(item) === 'rtl' ? 'rtl' : detectTextDirection(item)) !== direction;
          })) node.properties.dataOppositeMarker = '';
        }
      } else {
        // A brand name at the beginning of Hebrew prose can give auto direction the wrong base.
        node.properties.dir = isRtlProse && firstStrong === 'ltr' ? 'rtl' : 'auto';
      }
      // Hebrew with numbers or English reorders a quoted value ("16 בספטמבר 20XX" read as "16 בספטמבר 24").
      if (proseTags.has(node.tagName) && hasMixedDirection(text)) isolateValues(node, text);
    }
    node.children = node.children.map(child => child.type === 'element' ? visit(child) : child);
    // Streamdown renders table controls outside the table node.
    if (node.tagName === 'table' && node.properties.dir) {
      return { type: 'element', tagName: 'div', properties: { dir: node.properties.dir }, children: [node] };
    }
    return node;
  }
  return (tree: { children: MarkdownNode[] }) => {
    tree.children = tree.children.map(child => child.type === 'element' ? visit(child) : child);
  };
}

const directionalRehypePlugins = [...Object.values(defaultRehypePlugins), directionalMarkdown];

/** Streamdown's own controls (copy code, table downloads, link prompts) in the owner's language; English is its fallback. */
export function hyperMarkdownTranslations(tr: (key: string) => string): StreamdownTranslations {
  return Object.fromEntries(Object.entries(defaultTranslations).map(([name, english]) => {
    const key = 'hyperOpenBot.markdown.' + name;
    const text = tr(key);
    return [name, text === key ? english : text];
  })) as unknown as StreamdownTranslations;
}

export interface HyperMarkdownProps { content: string; preserveLineBreaks?: boolean; directional?: boolean; className?: string; onOpenLink?: (href: string) => void }
export function HyperMarkdown({ content, preserveLineBreaks = false, directional = false, className, onOpenLink }: HyperMarkdownProps) {
  const { tr } = useTr();
  // Word wrap and the code size of the Appearance settings (styles/appearance-typography.css) apply here.
  const wordWrap = useAppearancePref((prefs) => prefs.wordWrap);
  return <Streamdown
    plugins={{ code }}
    translations={hyperMarkdownTranslations(tr)}
    rehypePlugins={directional ? directionalRehypePlugins : undefined}
    skipHtml
    // Model and tool text cannot initiate passive resource requests or image preloads.
    urlTransform={(url, key, node) => node.tagName === 'img' || ['src', 'srcSet', 'srcset', 'poster'].includes(key) ? undefined : url}
    // Directional lists hang their markers on their own start side (styles/HyperDirection.css).
    className={cn('hyper-markdown min-w-0 break-words text-sm [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3 [&_table]:w-full [&_td]:border [&_td]:border-border [&_td]:p-2 [&_th]:border [&_th]:border-border [&_th]:p-2', wordWrap ? '[&_pre]:whitespace-pre-wrap [&_pre]:break-words' : '[&_pre]:whitespace-pre', preserveLineBreaks && 'whitespace-pre-line', directional && 'hyper-markdown-directional', className)}
    components={{
      img: ({ alt }) => <span className="text-muted-foreground" data-hyper-markdown-image="blocked">{alt || tr('hyperOpenBot.transcript.imageNotDisplayed')}</span>,
      a: ({ href, children }) => <HyperCitation href={href ?? ''} onOpenLink={onOpenLink}>{children}</HyperCitation>,
    }}
  >{content}</Streamdown>;
}
