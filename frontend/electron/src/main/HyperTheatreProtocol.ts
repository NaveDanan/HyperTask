import { HyperAppFilePath } from '@shared/HyperAppCode';
import { HYPER_APP_COLORS, HYPER_APP_ICONS_APP } from '@shared/HyperAppKitManifest';
import { HYPER_THEATRE_WORLDS, type HyperTheatreWorldId } from '@shared/HyperTheatre/HyperTheatreContract';

/**
 * The HyperTheatre reply grammar (docs/HYPER_THEATRE.md section 10.3): `<app>` header, whole `<file>` blocks and
 * SEARCH/REPLACE `<edit>` blocks. Pure and forgiving: mid-strength models wrap replies in fences, mix quote styles,
 * leak `<think>` text, forget a closing tag or name files `src/App.jsx`. The same line machine runs on stream deltas
 * (progress only) and on the final message (authoritative).
 */
export type HyperTheatreIcon = typeof HYPER_APP_ICONS_APP[number];
export type HyperTheatreColor = typeof HYPER_APP_COLORS[number];
export interface HyperTheatreHeader { name?: string; subtitle?: string; icon?: HyperTheatreIcon; color?: HyperTheatreColor; world?: HyperTheatreWorldId; hue?: number }
export interface HyperTheatreHunk { search: string; replace: string }
export type HyperTheatreBlock =
  | { kind: 'file'; path: string; content: string }
  | { kind: 'edit'; path: string; hunks: HyperTheatreHunk[] };
export interface HyperTheatreReply {
  header?: HyperTheatreHeader;
  blocks: HyperTheatreBlock[];
  /** An unclosed block (or an opened `<app>` that never closed): the reply was cut off. The open block is discarded. */
  truncated: boolean;
  /** `</app>` arrived. */
  ended: boolean;
  /** The reply is only "OK" (polish: nothing to change). */
  ok: boolean;
  /** Paths the parser refused (unsafe or unsupported). */
  dropped: string[];
}
export type HyperTheatreParseEvent = { kind: 'header'; header: HyperTheatreHeader } | { kind: 'block'; block: HyperTheatreBlock };

export const HYPER_THEATRE_NAME_LIMIT = 36;
const SUBTITLE_LIMIT = 140;
const theatreExtension = /\.(?:tsx|ts|css|json|txt)$/;
// Tags are lowercase: JSX components (<App>, <Edit>, </File>) must never open or close a block.
const opener = /^<(app|file|edit)(?=[\s>/]|$)/;
const closer = /^<\/(app|file|edit)\s*>$/;
/** A new block opener inside an open block means the model forgot `</file>`. */
const blockOpener = /^<(file|edit)\s+(?:path|file)\s*=\s*["'][^"'{}]+["']\s*>/;
const fence = /^\s*(```|~~~)/;
const searchMark = /^<{5,9}\s*SEARCH\b.*$/i;
const dividerMark = /^={5,9}\s*$/;
const replaceMark = /^>{5,9}\s*REPLACE\b.*$/i;

/** Normalise a model-written path; undefined when it is unsafe or not a version 3 source type. */
export function hyperTheatrePath(raw: string): string | undefined {
  let path = raw.trim().replace(/^["'`]|["'`]$/g, '').replaceAll('\\', '/');
  while (path.startsWith('./') || path.startsWith('/')) path = path.replace(/^\.?\//, '');
  if (/^src\//i.test(path)) path = path.slice(4);
  path = path.replace(/\.jsx$/i, '.tsx').replace(/\.js$/i, '.ts');
  if (/^(?:app|index|main)\.tsx$/i.test(path)) path = 'App.tsx';
  if (!HyperAppFilePath.safeParse(path).success || !theatreExtension.test(path)) return undefined;
  if (path.split('/').some(part => ['__proto__', 'prototype', 'constructor'].includes(part.replace(/\.[^.]+$/, '')))) return undefined;
  return path;
}

/** Attribute values by known key. Values may hold the other quote (Hebrew gershayim: צה"ל), so keys delimit values. */
function attributes(tag: string): Record<string, string> {
  const body = tag.replace(/^<\w+/, '').replace(/\/?>\s*$/, '');
  const keys = /(?:^|\s)(name|subtitle|icon|color|colour|world|hue|path|file)\s*=\s*/gi;
  const found: { key: string; start: number; end: number }[] = [];
  for (let match = keys.exec(body); match; match = keys.exec(body)) found.push({ key: match[1]!.toLowerCase(), start: match.index, end: match.index + match[0].length });
  const values: Record<string, string> = {};
  found.forEach((item, index) => {
    let value = body.slice(item.end, found[index + 1]?.start ?? body.length).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.endsWith(quote) && value.length >= 2) value = value.slice(1, -1);
    else if (quote === '"' || quote === "'") value = value.slice(1);
    values[item.key === 'colour' ? 'color' : item.key === 'file' ? 'path' : item.key] ??= value.trim();
  });
  return values;
}

function header(tag: string): HyperTheatreHeader {
  const values = attributes(tag), result: HyperTheatreHeader = {};
  const name = values.name?.replace(/\s+/g, ' ').trim();
  if (name) result.name = [...name].slice(0, HYPER_THEATRE_NAME_LIMIT).join('').trim();
  if (values.subtitle !== undefined) result.subtitle = [...values.subtitle.replace(/\s+/g, ' ').trim()].slice(0, SUBTITLE_LIMIT).join('');
  const lower = (value?: string) => value?.trim().toLowerCase();
  if ((HYPER_APP_ICONS_APP as readonly string[]).includes(lower(values.icon) ?? '')) result.icon = lower(values.icon) as HyperTheatreIcon;
  if ((HYPER_APP_COLORS as readonly string[]).includes(lower(values.color) ?? '')) result.color = lower(values.color) as HyperTheatreColor;
  if ((HYPER_THEATRE_WORLDS as readonly string[]).includes(lower(values.world) ?? '')) result.world = lower(values.world) as HyperTheatreWorldId;
  const hue = Number(values.hue);
  if (values.hue?.trim() && Number.isFinite(hue)) result.hue = ((Math.round(hue) % 360) + 360) % 360;
  return result;
}

/** Remove one wrapping code fence (and blank edge lines) from block content. */
function unfence(lines: string[]) {
  let start = 0, end = lines.length;
  while (start < end && !lines[start]!.trim()) start++;
  while (end > start && !lines[end - 1]!.trim()) end--;
  if (start < end && fence.test(lines[start]!)) {
    start++;
    if (end > start && /^\s*(```|~~~)\s*$/.test(lines[end - 1]!)) end--;
  } else if (end > start && /^\s*(```|~~~)\s*$/.test(lines[end - 1]!) && !lines.slice(start, end - 1).some(line => fence.test(line))) end--;
  return lines.slice(start, end);
}

function hunks(lines: string[]): HyperTheatreHunk[] | undefined {
  const result: HyperTheatreHunk[] = [];
  let state: 'out' | 'search' | 'replace' = 'out', search: string[] = [], replace: string[] = [];
  for (const line of lines) {
    if (state === 'out') { if (searchMark.test(line.trim())) { state = 'search'; search = []; replace = []; } continue; }
    if (state === 'search') { if (dividerMark.test(line.trim())) state = 'replace'; else search.push(line); continue; }
    if (replaceMark.test(line.trim())) { result.push({ search: search.join('\n'), replace: replace.join('\n') }); state = 'out'; } else replace.push(line);
  }
  // A missing final `>>>>>>> REPLACE` before `</edit>`: keep the pair, minus a closing fence.
  if (state === 'replace') {
    while (replace.length && (!replace.at(-1)!.trim() || fence.test(replace.at(-1)!))) replace.pop();
    result.push({ search: search.join('\n'), replace: replace.join('\n') });
  }
  return result.length ? result : undefined;
}

function finishContent(lines: string[]) {
  const body = unfence(lines);
  return body.length ? body.join('\n') + '\n' : '';
}

/** Incremental line parser. `push` returns header and closed-block events; `finish` returns the whole reply. */
export class HyperTheatreReplyParser {
  private buffer = '';
  private state: 'out' | 'think' | 'file' | 'edit' = 'out';
  private open?: { kind: 'file' | 'edit'; path?: string; lines: string[] };
  private appOpen = false;
  private appClosed = false;
  private readonly reply: HyperTheatreReply = { blocks: [], truncated: false, ended: false, ok: false, dropped: [] };
  /** Fenced code outside any block, kept for the "one fenced App" fallback. */
  private fences: { info: string; before: string; lines: string[]; closed: boolean }[] = [];
  private fenceOpen?: { info: string; before: string; lines: string[]; closed: boolean };
  private lastText = '';
  private prose: string[] = [];

  push(text: string): HyperTheatreParseEvent[] {
    this.buffer += text.replace(/\r\n?/g, '\n');
    const events: HyperTheatreParseEvent[] = [];
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      this.line(this.buffer.slice(0, newline), events);
      this.buffer = this.buffer.slice(newline + 1);
      newline = this.buffer.indexOf('\n');
    }
    return events;
  }

  finish(): HyperTheatreReply {
    const events: HyperTheatreParseEvent[] = [];
    if (this.buffer) { this.line(this.buffer, events); this.buffer = ''; }
    if (this.state === 'file' || this.state === 'edit') { this.reply.truncated = true; this.open = undefined; this.state = 'out'; }
    if (this.state === 'think') this.reply.truncated = !this.reply.blocks.length;
    if (this.appOpen && !this.appClosed && !this.reply.blocks.length) this.reply.truncated = true;
    if (!this.reply.blocks.length && !this.reply.truncated) this.fallback();
    const loose = [...this.prose, ...this.fences.flatMap(item => item.lines), ...this.fenceOpen?.lines ?? []];
    const words = loose.length <= 4 ? loose.join(' ').replace(/[`*_."'!]/g, '').trim() : '';
    this.reply.ok = !this.reply.blocks.length && /^(ok|okay|looks good|lgtm|no changes?)$/i.test(words);
    this.reply.ended = this.appClosed;
    return this.reply;
  }

  private line(raw: string, events: HyperTheatreParseEvent[]) {
    const trimmed = raw.trim();
    if (this.state === 'think') {
      const end = /<\/think(?:ing)?>/i.exec(raw);
      if (end) { this.state = 'out'; const rest = raw.slice(end.index + end[0].length); if (rest.trim()) this.line(rest, events); }
      return;
    }
    if (this.state === 'file' || this.state === 'edit') {
      const open = this.open!;
      const closing = closer.exec(trimmed);
      if (closing) {
        this.close(events);
        if (closing[1] === 'app') this.appClosed = true;
        return;
      }
      // A forgotten `</file>`: a new block closes the open one.
      if (blockOpener.test(trimmed)) { this.close(events); this.line(raw, events); return; }
      // `}</file>`: the closing tag glued to the last code line.
      const glued = /^(.*\S)\s*<\/(file|edit)>\s*$/.exec(raw);
      if (glued) { open.lines.push(glued[1]!); this.close(events); return; }
      open.lines.push(raw);
      return;
    }
    // Outside a block.
    const think = /^<(\/?)think(?:ing)?>/i.exec(trimmed);
    if (think) {
      const end = think[1] ? think : /<\/think(?:ing)?>/i.exec(trimmed);
      if (!end) { this.state = 'think'; return; }
      const rest = trimmed.slice(end.index + end[0].length);
      if (rest.trim()) this.line(rest, events);
      return;
    }
    const tag = opener.exec(trimmed);
    if (tag) {
      this.fenceOpen = undefined;
      const kind = tag[1]!;
      const end = trimmed.indexOf('>');
      const head = end >= 0 ? trimmed.slice(0, end + 1) : trimmed;
      const rest = end >= 0 ? trimmed.slice(end + 1) : '';
      if (kind === 'app') {
        this.appOpen = true;
        const parsed = header(head);
        this.reply.header = parsed; events.push({ kind: 'header', header: parsed });
        if (/\/>$/.test(head) || /<\/app>\s*$/i.test(rest)) this.appClosed = true;
        return;
      }
      const rawPath = attributes(head).path;
      const path = rawPath === undefined ? undefined : hyperTheatrePath(rawPath);
      if (rawPath !== undefined && !path) this.reply.dropped.push(rawPath.slice(0, 120));
      this.open = { kind: kind as 'file' | 'edit', path, lines: [] };
      this.state = kind as 'file' | 'edit';
      if (rest.trim()) this.line(rest, events);
      return;
    }
    if (closer.test(trimmed)) { if (trimmed.includes('app')) this.appClosed = true; return; }
    // Fences and prose outside blocks: remember them for the single-fence fallback.
    if (this.fenceOpen) {
      if (/^\s*(```|~~~)\s*$/.test(raw)) { this.fenceOpen.closed = true; this.fences.push(this.fenceOpen); this.fenceOpen = undefined; }
      else this.fenceOpen.lines.push(raw);
      return;
    }
    if (fence.test(raw)) { this.fenceOpen = { info: trimmed.replace(/^(```|~~~)/, '').trim(), before: this.lastText, lines: [], closed: false }; return; }
    if (trimmed) { this.lastText = trimmed; if (this.prose.length < 8) this.prose.push(trimmed); }
  }

  private close(events: HyperTheatreParseEvent[]) {
    const open = this.open;
    this.open = undefined; this.state = 'out';
    if (!open?.path) return;
    let block: HyperTheatreBlock;
    const edits = hunks(open.lines);
    if (edits) block = { kind: 'edit', path: open.path, hunks: edits };
    else if (open.kind === 'edit') return; // an edit with no SEARCH/REPLACE pair says nothing
    else block = { kind: 'file', path: open.path, content: finishContent(open.lines) };
    if (block.kind === 'file' && !block.content.trim()) return;
    this.reply.blocks.push(block); events.push({ kind: 'block', block });
  }

  /** No blocks: fenced files named by their info string or a heading, or one fenced default-exporting component. */
  private fallback() {
    if (this.fenceOpen) { this.fences.push(this.fenceOpen); this.fenceOpen = undefined; }
    const code = this.fences.filter(item => /^(tsx|ts|typescript|jsx|js|javascript|react|css|json)?\b/i.test(item.info));
    const named: HyperTheatreBlock[] = [];
    for (const item of code) {
      const candidate = /([\w./-]+\.(?:tsx|ts|jsx|js|css|json))\b/i.exec(item.info + ' ' + item.before)?.[1]
        ?? /^\s*\/\/\s*([\w./-]+\.(?:tsx|ts|jsx|js))\s*$/i.exec(item.lines[0] ?? '')?.[1];
      const path = candidate ? hyperTheatrePath(candidate) : undefined;
      if (path) named.push({ kind: 'file', path, content: finishContent(item.lines) });
    }
    if (named.some(block => block.path === 'App.tsx')) {
      for (const block of named) if (!this.reply.blocks.some(other => other.path === block.path)) this.reply.blocks.push(block);
      this.reply.truncated ||= code.some(item => !item.closed);
      return;
    }
    const apps = code.filter(item => /export\s+default\b/.test(item.lines.join('\n')) && /^(tsx|ts|typescript|jsx|js|javascript|react)?$/i.test(item.info.split(/\s/)[0] ?? ''));
    if (apps.length === 1) {
      if (!apps[0]!.closed) { this.reply.truncated = true; return; }
      this.reply.blocks.push({ kind: 'file', path: 'App.tsx', content: finishContent(apps[0]!.lines) });
    }
  }
}

/** Parse a complete reply. Text before the last `</think>` (a template that omits `<think>`) is ignored. */
export function hyperTheatreParseReply(text: string): HyperTheatreReply {
  let body = text.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '');
  const stray = body.search(/<\/think(?:ing)?>(?![\s\S]*<\/think(?:ing)?>)/i);
  if (stray >= 0) body = body.slice(body.indexOf('>', stray) + 1);
  const parser = new HyperTheatreReplyParser();
  parser.push(body);
  return parser.finish();
}

export interface HyperTheatreEditProblem { path: string; message: string }
export interface HyperTheatreApplied { files: Record<string, string>; changed: string[]; problems: HyperTheatreEditProblem[] }

function applyHunk(content: string, hunk: HyperTheatreHunk): string | undefined {
  if (!hunk.search.trim()) return undefined;
  const first = content.indexOf(hunk.search);
  if (first >= 0 && content.indexOf(hunk.search, first + 1) < 0) return content.slice(0, first) + hunk.replace + content.slice(first + hunk.search.length);
  // Unique match ignoring per-line leading and trailing space.
  const lines = content.split('\n'), want = hunk.search.split('\n').map(line => line.trim());
  while (want.length && !want[0]) want.shift();
  while (want.length && !want.at(-1)) want.pop();
  if (!want.length) return undefined;
  const matches: number[] = [];
  for (let at = 0; at + want.length <= lines.length; at++) if (want.every((line, index) => lines[at + index]!.trim() === line)) matches.push(at);
  if (matches.length !== 1) return undefined;
  const at = matches[0]!;
  const replacement = hunk.replace.split('\n');
  while (replacement.length && !replacement[0]!.trim()) replacement.shift();
  while (replacement.length && !replacement.at(-1)!.trim()) replacement.pop();
  // Re-indent by the difference between the file and the model's SEARCH indentation.
  const indent = (line: string) => /^\s*/.exec(line)![0];
  const searchFirst = hunk.search.split('\n').find(line => line.trim()) ?? '';
  const fileIndent = indent(lines[at]!), modelIndent = indent(searchFirst);
  const shifted = replacement.map(line => !line.trim() ? line : modelIndent && line.startsWith(modelIndent) ? fileIndent + line.slice(modelIndent.length) : !modelIndent ? fileIndent + line : line);
  return [...lines.slice(0, at), ...shifted, ...lines.slice(at + want.length)].join('\n');
}

/** Apply reply blocks to a copy of `files`. A failed edit leaves that file unchanged and reports "send the whole file". */
export function hyperTheatreApply(files: Readonly<Record<string, string>>, blocks: HyperTheatreBlock[]): HyperTheatreApplied {
  const next: Record<string, string> = Object.assign(Object.create(null), files);
  const changed = new Set<string>(), problems: HyperTheatreEditProblem[] = [];
  for (const block of blocks) {
    if (block.kind === 'file') {
      if (next[block.path] !== block.content) { next[block.path] = block.content; changed.add(block.path); }
      continue;
    }
    let content = next[block.path];
    if (content === undefined) {
      // An edit with empty SEARCH creates a new file.
      if (block.hunks.every(hunk => !hunk.search.trim())) { next[block.path] = block.hunks.map(hunk => hunk.replace).join('\n').replace(/\n*$/, '\n'); changed.add(block.path); }
      else problems.push({ path: block.path, message: `${block.path} does not exist. Send it as a whole <file> block.` });
      continue;
    }
    let failed = false;
    for (const hunk of block.hunks) {
      const updated = applyHunk(content, hunk);
      if (updated === undefined) {
        const head = hunk.search.split('\n').find(line => line.trim())?.trim().slice(0, 80) ?? '';
        problems.push({ path: block.path, message: `An edit to ${block.path} did not match the current file exactly once (SEARCH starting "${head}"). Send the whole file as a <file> block.` });
        failed = true; break;
      }
      content = updated;
    }
    if (!failed && content !== next[block.path]) { next[block.path] = content; changed.add(block.path); }
  }
  return { files: { ...next }, changed: [...changed], problems };
}
