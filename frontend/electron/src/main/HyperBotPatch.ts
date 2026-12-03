// Adapted from OpenAI Codex apply-patch, Copyright 2025 OpenAI, Apache-2.0.
// See resources/assets/licenses/OpenAI-Codex.txt.
import { hyperBotFileExtension, hyperBotWorkspaceFileName } from '@shared/HyperBotFiles';

type PatchLine = { kind: ' ' | '-' | '+'; text: string };
type Chunk = { anchor?: string; lines: PatchLine[]; eof: boolean };
type Patch = { kind: 'add'; name: string; text: string } | { kind: 'delete'; name: string } |
  { kind: 'update'; name: string; moveTo?: string; chunks: Chunk[] };

const editable = ['md', 'txt', 'csv', 'json', 'html'];
const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/;
const move = '*** Move to: ';
const newlines = /\r\n|\n|\r/;

function patchName(value: string) {
  const name = hyperBotWorkspaceFileName(value);
  if (!name || !editable.includes(hyperBotFileExtension(name))) throw new Error('Use a Markdown, text, CSV, JSON, or HTML file name inside your bot folder.');
  return name;
}

export function hyperBotParsePatch(patch: string): Patch[] {
  const lines = patch.trim().split(newlines);
  if (/^<<(['"]?)EOF\1$/.test(lines[0]!) && lines.at(-1) === 'EOF') { lines.shift(); lines.pop(); }
  if (lines.shift()?.trim() !== '*** Begin Patch' || lines.pop()?.trim() !== '*** End Patch') {
    throw new Error('Start the patch with *** Begin Patch and end it with *** End Patch.');
  }
  const operations: Patch[] = [];
  let index = 0;
  while (index < lines.length) {
    const match = header.exec(lines[index++]!.trim());
    if (!match) throw new Error('Expected Add File, Update File, or Delete File at patch line ' + (index + 1) + '.');
    if (operations.length >= 12) throw new Error('A patch can touch up to 12 source files.');
    const name = patchName(match[2]!);
    if (match[1] === 'Delete') { operations.push({ kind: 'delete', name }); continue; }
    if (match[1] === 'Add') {
      const added: string[] = [];
      while (lines[index]?.startsWith('+')) added.push(lines[index++]!.slice(1));
      operations.push({ kind: 'add', name, text: added.length ? added.join('\n') + '\n' : '' });
      continue;
    }
    const moveLine = lines[index]?.trim();
    const moveTo = moveLine?.startsWith(move) ? patchName(lines[index++]!.trim().slice(move.length)) : undefined;
    const chunks: Chunk[] = [];
    while (index < lines.length && !header.test(lines[index]!.trim())) {
      const line = lines[index]!;
      const anchor = line === '@@' ? '' : line.startsWith('@@ ') ? line.slice(3) : undefined;
      if (anchor !== undefined) index++;
      else if (chunks.length) throw new Error('Start each update hunk with @@ and optional context.');
      const changes: PatchLine[] = [];
      while (index < lines.length) {
        const row = lines[index]!;
        const kind = row[0] ?? ' ';
        if (kind !== ' ' && kind !== '-' && kind !== '+') break;
        changes.push({ kind, text: row.slice(1) });
        index++;
      }
      if (!changes.length || chunks.length >= 48) throw new Error('An update needs between 1 and 48 nonempty hunks.');
      const eof = lines[index]?.trim() === '*** End of File';
      if (eof) index++;
      chunks.push({ anchor: anchor || undefined, lines: changes, eof });
    }
    if (!moveTo && !chunks.length) throw new Error('Supply update hunks or a Move to destination.');
    operations.push({ kind: 'update', name, moveTo, chunks });
  }
  if (!operations.length) throw new Error('The patch has no file operations.');
  return operations;
}

type SourceLine = { text: string; ending: string };
const normalize = [
  (line: string) => line,
  (line: string) => line.trimEnd(),
  (line: string) => line.trim(),
  (line: string) => line.trim().replace(/[‐-―−]/gu, '-').replace(/[‘-‛]/gu, "'")
    .replace(/[“-‟]/gu, '"').replace(/[\u00a0\u2002-\u200a\u202f\u205f\u3000]/gu, ' '),
];

function lineMatcher(source: SourceLine[]) {
  let comparisons = 2_000_000;
  const cache = normalize.map(() => new Map<number, string>());
  return (pattern: string[], start: number, eof = false) => {
    if (!pattern.length) return start;
    const end = source.length - pattern.length;
    for (const [mode, convert] of normalize.entries()) {
      const expected = pattern.map(convert);
      for (let at = eof ? Math.max(start, end) : start; at <= end; at++) {
        const matches = expected.every((value, offset) => {
          if (--comparisons < 0) throw new Error('The patch context is too broad. Add a more specific @@ anchor.');
          const index = at + offset;
          if (!mode) return source[index]!.text === value;
          const normalized = cache[mode]!;
          let actual = normalized.get(index);
          if (actual === undefined) { actual = convert(source[index]!.text); normalized.set(index, actual); }
          return actual === value;
        });
        if (matches) return at;
      }
    }
    return -1;
  };
}

export function hyperBotUpdateText(content: string, chunks: Chunk[], name: string) {
  if (!chunks.length) return content;
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
  const source: SourceLine[] = [];
  for (const [full, text, ending] of content.slice(bom.length).matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)) {
    if (!full) break;
    if (source.length >= 150_000) throw new Error('This file has too many lines to patch.');
    source.push({ text: text!, ending: ending! });
  }
  const ending = source[0]?.ending || '\n';
  const seek = lineMatcher(source);
  const result: string[] = [];
  const appended: string[] = [];
  const keep = (line: SourceLine) => line.text + (line.ending || ending);
  let copied = 0, cursor = 0;
  for (const chunk of chunks) {
    if (chunk.anchor) {
      const anchor = seek([chunk.anchor], cursor);
      if (anchor < 0) throw new Error('Could not find the @@ anchor in ' + name + '. Read the file and try again.');
      cursor = anchor + 1;
    }
    const pattern = chunk.lines.filter(line => line.kind !== '+').map(line => line.text);
    if (!pattern.length) {
      for (const line of chunk.lines) appended.push(line.text + ending);
      continue;
    }
    let match = seek(pattern, cursor, chunk.eof);
    let changes = chunk.lines;
    if (match < 0 && pattern.at(-1) === '') {
      const lastOld = changes.findLastIndex(line => line.kind !== '+');
      if (lastOld > 0 && pattern.length > 1) {
        const lastNew = changes.findLastIndex(line => line.kind !== '-');
        const dropNew = lastNew >= 0 && changes[lastNew]!.text === '';
        changes = changes.flatMap((line, index) => {
          if (index === lastOld) return line.kind === ' ' && (!dropNew || index !== lastNew) ? [{ ...line, kind: '+' as const }] : [];
          if (dropNew && index === lastNew) return line.kind === ' ' ? [{ ...line, kind: '-' as const }] : [];
          return [line];
        });
        match = seek(pattern.slice(0, -1), cursor, chunk.eof);
      }
    }
    if (match < 0) throw new Error('Could not find the expected lines in ' + name + '. Read the file and try again.');
    for (; copied < match; copied++) result.push(keep(source[copied]!));
    for (const line of changes) {
      if (line.kind === '+') result.push(line.text + ending);
      else if (line.kind === ' ') result.push(keep(source[copied++]!));
      else copied++;
    }
    cursor = copied;
  }
  for (; copied < source.length; copied++) result.push(keep(source[copied]!));
  return bom + result.join('') + appended.join('');
}
