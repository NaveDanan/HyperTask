import { memo, useEffect, useState, type CSSProperties } from 'react';
import type { BundledLanguage, ThemedToken } from 'shiki';
import { useI18nStore, useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import { HyperFilePreviewNotice } from './HyperFilePreviewChrome';

/** Tokenising more than this on the page's thread can stall the app; larger files show plain lines. */
export const HYPER_FILE_PREVIEW_HIGHLIGHT_BYTES = 200_000;
/** Each line is a few elements; a 1 MB file of short lines would mount hundreds of thousands, so only the first ones show. */
export const HYPER_FILE_PREVIEW_MAX_LINES = 10_000;

const ALIASES: Record<string, string> = { h: 'c', cc: 'cpp', hpp: 'cpp', htm: 'html', mjs: 'js', cjs: 'js', mts: 'ts', cts: 'ts', jsonl: 'json', ndjson: 'json', jsonc: 'jsonc', conf: 'ini', config: 'ini', env: 'dotenv', kts: 'kotlin', pyi: 'python', gql: 'graphql', bat: 'batch', cmd: 'batch' };
/** Prose is shown per line in its own direction; code reads left to right. */
const PROSE = new Set(['', 'txt', 'log', 'md', 'markdown', 'mdown', 'mkd', 'mdx', 'csv', 'tsv', 'rtf']);

export function hyperFilePreviewLanguage(name: string) {
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return { extension, language: ALIASES[extension] ?? extension, prose: PROSE.has(extension) };
}

type Tokens = ThemedToken[][];
const highlighters = new Map<string, Promise<{ tokens: (code: string) => Tokens } | null>>();

function highlighter(language: string) {
  let promise = highlighters.get(language);
  if (promise) return promise;
  promise = import('shiki').then(async ({ createHighlighter, bundledLanguages }) => {
    if (!Object.hasOwn(bundledLanguages, language)) return null;
    const { createJavaScriptRegexEngine } = await import('shiki/engine/javascript');
    const shiki = await createHighlighter({ themes: ['github-light', 'github-dark'], langs: [language as BundledLanguage], engine: createJavaScriptRegexEngine({ forgiving: true }) });
    return { tokens: (code: string) => shiki.codeToTokens(code, { lang: language as BundledLanguage, themes: { light: 'github-light', dark: 'github-dark' }, defaultColor: 'light' }).tokens };
  }).catch(() => null);
  highlighters.set(language, promise);
  return promise;
}

const Line = memo(function Line({ number, text, tokens, prose }: { number: number; text: string; tokens?: ThemedToken[]; prose: boolean }) {
  return <div className="hfp-line">
    <span className="hfp-line__number" aria-hidden="true">{number}</span>
    <span className="hfp-line__text" dir={prose ? 'auto' : undefined}>
      {tokens ? tokens.map((token, index) => <span key={index} style={token.htmlStyle as CSSProperties | undefined}>{token.content}</span>) : text}
    </span>
  </div>;
});

/** Read-only source with line numbers and optional word wrap; code is highlighted with shiki when small enough. */
export default function HyperFilePreviewSource({ name, text, wrap, label }: { name: string; text: string; wrap: boolean; label: string }) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const { language, prose } = hyperFilePreviewLanguage(name);
  const [tokens, setTokens] = useState<{ text: string; lines: Tokens } | null>(null);
  useEffect(() => {
    if (prose || !language || text.length > HYPER_FILE_PREVIEW_HIGHLIGHT_BYTES) return;
    let cancelled = false;
    void highlighter(language).then(shiki => {
      if (cancelled || !shiki) return;
      try { setTokens({ text, lines: shiki.tokens(text) }); } catch { /* plain lines stay */ }
    });
    return () => { cancelled = true; };
  }, [language, prose, text]);
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  const highlighted = tokens?.text === text ? tokens.lines : null;
  const shown = lines.length > HYPER_FILE_PREVIEW_MAX_LINES ? lines.slice(0, HYPER_FILE_PREVIEW_MAX_LINES) : lines;
  return <>
    {shown !== lines && <HyperFilePreviewNotice>{tr('hyperBots.preview.linesTruncated', { namedArgs: { shown: shown.length.toLocaleString(locale), total: lines.length.toLocaleString(locale) } })}</HyperFilePreviewNotice>}
    <div className={cn('hfp-source', wrap && 'is-wrapped')} dir="ltr" role="region" aria-label={label} tabIndex={0}
      style={{ '--hfp-gutter': `${String(shown.length).length + 1}ch` } as CSSProperties}>
      <div className="hfp-source__lines">{shown.map((line, index) => <Line key={index} number={index + 1} text={line} tokens={highlighted?.[index]} prose={prose} />)}</div>
    </div>
  </>;
}
