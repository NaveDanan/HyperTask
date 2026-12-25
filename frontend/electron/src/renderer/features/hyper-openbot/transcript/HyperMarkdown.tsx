// Adapted from OpenBot app/src/lib/markdown.tsx. Copyright (c) 2026 CopilotKit. MIT, see LICENSE.
import { defaultRehypePlugins, defaultTranslations, detectTextDirection, Streamdown, type AllowElement, type StreamdownTranslations } from 'streamdown';
import { code, type CodeHighlighterPlugin } from '@streamdown/code';
import { cn } from '@/lib/utils';
import { hasMixedDirection, textDirection, textIsolatedRanges } from '@/lib/HyperTextDirection';
import { useAppearancePref } from '@/features/settings/appearance/font-families';
import { Children, cloneElement, createContext, isValidElement, useContext, type ComponentProps, type ReactNode } from 'react';
import { HyperCitation, hyperSafeHref } from './citations';
import { hyperRehypeHeadingIds } from './HyperMarkdownFragments';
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
/** A relative link as a reply's file link may draw it (hyperFileLinkSources): inline, the link inside it as before. */
const FILE_LINK_TAG = 'hyper-file-link';
const inlineTags = new Set([FILE_LINK_TAG, 'a', 'strong', 'em', 'b', 'i', 'u', 's', 'del', 'ins', 'mark', 'sub', 'sup', 'span', 'small']);

type MarkdownInline = MarkdownElement['children'][number];

/**
 * Puts each quoted value and each side of an arrow in its own bdi (textIsolatedRanges), with any formatting inside the
 * quotes ("**12 במרץ 20XX**") kept inside the bdi; the text is unchanged. A value that starts or ends inside formatting
 * is isolated within that formatting instead.
 */
function isolateValues(node: MarkdownElement, context: string): boolean {
  const children: MarkdownInline[] = [];
  let run: MarkdownInline[] = [];
  const flush = () => { children.push(...isolateRun(run, context)); run = []; };
  for (const child of node.children) {
    if (child.type === 'text' || (child.type === 'element' && (inlineTags.has(child.tagName) || child.tagName === 'code'))) run.push(child);
    else { flush(); children.push(child); }
  }
  flush();
  node.children = children;
  return hasIsolate(node);
}

const hasIsolate = (node: MarkdownElement): boolean =>
  node.children.some(child => child.type === 'element' && ((child.tagName === 'bdi' && 'dataHyperIsolate' in child.properties) || hasIsolate(child)));

/** All text of a node, code included. */
const allText = (node: MarkdownNode): string => node.type === 'text' ? node.value : node.type === 'element' ? node.children.map(allText).join('') : '';

/** Inline code inside a run stays one unit, so a quoted value around it ("12 במרץ `20XX`") is still found. */
function isolateRun(run: MarkdownInline[], context: string): MarkdownInline[] {
  const texts = run.map(child => child.type === 'element' && child.tagName === 'code' ? allText(child) : prose(child)), full = texts.join('');
  const starts = texts.map((_, index) => texts.slice(0, index).join('').length);
  const cuttable = (at: number) => run.every((child, index) => child.type === 'text' || at <= starts[index]! || at >= starts[index]! + texts[index]!.length);
  const ranges = textIsolatedRanges(full, context).filter(([start, end]) => cuttable(start) && cuttable(end));
  const pieces: { node: MarkdownInline; start: number; end: number }[] = [];
  run.forEach((child, index) => {
    const start = starts[index]!, end = start + texts[index]!.length;
    if (child.type !== 'text') { pieces.push({ node: child, start, end }); return; }
    const cuts = [start, ...ranges.flat().filter(at => at > start && at < end), end];
    for (let cut = 0; cut + 1 < cuts.length; cut += 1)
      if (cuts[cut + 1]! > cuts[cut]!) pieces.push({ node: { type: 'text', value: full.slice(cuts[cut], cuts[cut + 1]) }, start: cuts[cut]!, end: cuts[cut + 1]! });
  });
  const out: MarkdownInline[] = [];
  let next = 0;
  for (let index = 0; index < pieces.length;) {
    while (next < ranges.length && ranges[next]![1] <= pieces[index]!.start) next += 1;
    const range = ranges[next];
    if (range && pieces[index]!.start >= range[0] && pieces[index]!.end <= range[1]) {
      const group: MarkdownInline[] = [];
      while (index < pieces.length && pieces[index]!.end <= range[1]) group.push(pieces[index++]!.node);
      out.push({ type: 'element', tagName: 'bdi', properties: { dir: textDirection(full.slice(range[0], range[1])) ?? 'auto', dataHyperIsolate: '' }, children: group });
    } else {
      const piece = pieces[index++]!;
      if (piece.node.type === 'element' && piece.node.tagName === FILE_LINK_TAG) piece.node.children.forEach(link => link.type === 'element' && isolateValues(link, context));
      else if (piece.node.type === 'element' && piece.node.tagName !== 'code') isolateValues(piece.node, context);
      out.push(piece.node);
    }
  }
  return out;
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
      // Hebrew with numbers or English reorders a quoted value ("12 במרץ 20XX" read as "12 במרץ 8").
      // dir="auto" skips text inside bdi, so a block that gains one keeps the direction it had before.
      if (proseTags.has(node.tagName) && hasMixedDirection(text) && isolateValues(node, text) && node.properties.dir === 'auto') node.properties.dir = firstStrong;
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
const fragmentRehypePlugins = [...Object.values(defaultRehypePlugins), hyperRehypeHeadingIds];
const directionalFragmentRehypePlugins = [...directionalRehypePlugins, hyperRehypeHeadingIds];

/** Streamdown's own controls (copy code, table downloads, link prompts) in the owner's language; English is its fallback. */
export function hyperMarkdownTranslations(tr: (key: string) => string): StreamdownTranslations {
  return Object.fromEntries(Object.entries(defaultTranslations).map(([name, english]) => {
    const key = 'hyperOpenBot.markdown.' + name;
    const text = tr(key);
    return [name, text === key ? english : text];
  })) as unknown as StreamdownTranslations;
}

/**
 * Files a reply may name: `match` finds the file an inline code span or a link that is not http(s)/mail names (null:
 * none, and it stays as it is), `render` draws its link, with the link's own label for a link. Both are asked while
 * drawing, so a new lookup redraws what it changes without reading the Markdown again.
 */
export interface HyperMarkdownFileLinks { match(reference: string, kind: 'code' | 'link'): unknown; render(file: unknown, label?: ReactNode): ReactNode }
/** The text of drawn Markdown children that are text only, or null when they hold formatting or other elements. */
export const hyperMarkdownPlainText = (children: ReactNode): string | null => {
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (!Array.isArray(children)) return null;
  const parts = children.map(hyperMarkdownPlainText);
  return parts.every(part => part !== null) ? parts.join('') : null;
};
/** Marks code in a link's label, which stays code (no link in a link). */
const LINK_LABEL = 'dataHyperLinkLabel';
const labelCode = (node: MarkdownNode) => {
  if (node.type !== 'element') return;
  if (node.tagName === 'code') node.properties[LINK_LABEL] = 'true';
  node.children.forEach(child => labelCode(child as MarkdownNode));
};
type MarkdownParent = { children: MarkdownNode[] };
/**
 * Runs after sanitizing and before harden: each relative link with a destination is wrapped, the destination kept as
 * written, and harden then draws the link inside as before. Drawing chooses the file link or what harden made. It looks
 * nothing up, so every reply shares one processor (Streamdown keeps one per plugin name).
 */
function hyperFileLinkSources() {
  const visit = (parent: MarkdownParent) => parent.children.forEach((node, index) => {
    if (node.type !== 'element') return;
    if (node.tagName !== 'a') { visit(node as MarkdownParent); return; }
    node.children.forEach(child => labelCode(child as MarkdownNode));
    const href = node.properties.href;
    if (typeof href !== 'string' || !href || href.startsWith('#') || hyperSafeHref(href)) return;
    parent.children[index] = { type: 'element', tagName: FILE_LINK_TAG, properties: { dataHref: href }, children: [node] } as MarkdownNode;
  });
  return (tree: MarkdownParent) => visit(tree);
}
/** The reply's file links, for the components Streamdown draws. */
const HyperMarkdownFiles = createContext<HyperMarkdownFileLinks | undefined>(undefined);
/** The label of a link as harden drew it: the link's children, or a blocked link's without its " [blocked]". */
function drawnLabel(link: ReactNode): ReactNode {
  if (!isValidElement<{ title?: unknown; children?: ReactNode }>(link)) return undefined;
  const label = Children.toArray(link.props.children);
  const last = label.at(-1);
  // Harden's blocked form is a plain span; a link that stayed a link (its own title whatever it says) keeps its label.
  if (link.type === 'span' && typeof link.props.title === 'string' && link.props.title.startsWith('Blocked URL: ') && typeof last === 'string' && last.endsWith(' [blocked]')) {
    const kept = last.slice(0, -' [blocked]'.length);
    label.splice(-1, 1, ...kept ? [kept] : []);
  }
  return label.length === 1 ? label[0] : label;
}
function HyperMarkdownFileLink({ node: _node, 'data-href': href, children, ...given }: Record<string, unknown>) {
  const files = useContext(HyperMarkdownFiles);
  const file = files && typeof href === 'string' ? files.match(href, 'link') : null;
  const [link] = Children.toArray(children as ReactNode);
  if (file != null) return files!.render(file, drawnLabel(link));
  // What Streamdown gives the wrapper in the link's place (data-block in a <pre>) belongs to the link as drawn.
  return Object.keys(given).length && isValidElement<Record<string, unknown>>(link) ? cloneElement(link, given) : <>{children as ReactNode}</>;
}
/** A code block with a longer line is shown plain: shiki tokenises a long line in about quadratic time on the page's thread. */
export const HYPER_MARKDOWN_HIGHLIGHT_LINE = 2_000;

/** Streamdown's shiki plugin, except that a block with a very long line keeps its plain text (a null result is never replaced). */
export const hyperMarkdownCode: CodeHighlighterPlugin = {
  ...code,
  highlight: (options, callback) => options.code.split('\n').some(line => line.length > HYPER_MARKDOWN_HIGHLIGHT_LINE) ? null : code.highlight(options, callback),
};

/** Streamdown's own inline code look, kept for code that names no file. */
function HyperMarkdownInlineCode({ node: _node, className, children, 'data-hyper-link-label': inLink, ...props }: ComponentProps<'code'> & { node?: unknown; 'data-hyper-link-label'?: unknown }) {
  const files = useContext(HyperMarkdownFiles);
  const text = files && inLink == null ? hyperMarkdownPlainText(children) : null;
  const file = text != null ? files!.match(text, 'code') : null;
  return file != null ? files!.render(file, text)
    : <code className={cn('rounded bg-muted px-1.5 py-0.5 font-mono text-sm', className)} data-streamdown="inline-code" {...props}>{children}</code>;
}
const fileLinkPlugins = (directional: boolean) => {
  const { harden, ...before } = defaultRehypePlugins;
  return [...Object.values(before), hyperFileLinkSources, ...harden ? [harden] : [], ...directional ? [directionalMarkdown] : []];
};
const fileLinkRehypePlugins = { plain: fileLinkPlugins(false), directional: fileLinkPlugins(true) };

export interface HyperMarkdownProps {
  content: string; preserveLineBreaks?: boolean; directional?: boolean; className?: string; onOpenLink?: (href: string) => void;
  /** A document of its own (the file preview): headings get ids and '#…' links scroll to them. Chat leaves '#…' links as text. */
  fragmentLinks?: boolean;
  /** Files a chat reply's code and relative links may name. */
  fileLinks?: HyperMarkdownFileLinks;
}
export function HyperMarkdown({ content, preserveLineBreaks = false, directional = false, className, onOpenLink, fragmentLinks = false, fileLinks }: HyperMarkdownProps) {
  const { tr } = useTr();
  // Word wrap and the code size of the Appearance settings (styles/appearance-typography.css) apply here.
  const wordWrap = useAppearancePref((prefs) => prefs.wordWrap);
  const rehypePlugins = fileLinks ? fileLinkRehypePlugins[directional ? 'directional' : 'plain']
    : fragmentLinks ? (directional ? directionalFragmentRehypePlugins : fragmentRehypePlugins) : directional ? directionalRehypePlugins : undefined;
  const markdown = <HyperMarkdownFiles.Provider value={fileLinks}><Streamdown
    key={fileLinks ? 'files' : 'plain'}
    plugins={{ code: hyperMarkdownCode }}
    // A document is parsed whole, so heading ids are unique across it; chat keeps streaming.
    mode={fragmentLinks ? 'static' : undefined}
    translations={hyperMarkdownTranslations(tr)}
    rehypePlugins={rehypePlugins}
    skipHtml
    // Model and tool text cannot initiate passive resource requests or image preloads.
    urlTransform={(url, key, node) => node.tagName === 'img' || ['src', 'srcSet', 'srcset', 'poster'].includes(key) ? undefined : url}
    // Directional lists hang their markers on their own start side (styles/HyperDirection.css).
    className={cn('hyper-markdown min-w-0 break-words text-sm [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3 [&_table]:w-full [&_td]:border [&_td]:border-border [&_td]:p-2 [&_th]:border [&_th]:border-border [&_th]:p-2', wordWrap ? '[&_pre]:whitespace-pre-wrap [&_pre]:break-words' : '[&_pre]:whitespace-pre', preserveLineBreaks && 'whitespace-pre-line', directional && 'hyper-markdown-directional', className)}
    components={{
      img: ({ alt }) => <span className="text-muted-foreground" data-hyper-markdown-image="blocked">{alt || tr('hyperOpenBot.transcript.imageNotDisplayed')}</span>,
      a: ({ href, children }) => <HyperCitation href={href ?? ''} onOpenLink={onOpenLink} fragmentLinks={fragmentLinks}>{children}</HyperCitation>,
      ...(fileLinks && { inlineCode: HyperMarkdownInlineCode, [FILE_LINK_TAG]: HyperMarkdownFileLink }),
    }}
  >{content}</Streamdown></HyperMarkdownFiles.Provider>;
  // Fragment links look for their target only inside this wrapper.
  return fragmentLinks ? <div data-hyper-markdown-fragments="" className="contents">{markdown}</div> : markdown;
}
