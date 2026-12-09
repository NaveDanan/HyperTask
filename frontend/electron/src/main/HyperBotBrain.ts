import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  HYPER_BOT_BRAIN_AREA_LIMIT, HYPER_BOT_BRAIN_INDEX, HYPER_BOT_BRAIN_KINDS, HYPER_BOT_NOTE_LENGTH, HyperBotBrainArea, HyperBotBrainPath,
  hyperBotBrainPathInfo, type HyperBotBrainFile, type HyperBotBrainKind, type HyperBotNotesView,
} from '@shared/HyperBotNotes';
import type { HyperBotPersonalizationState, HyperBotPreferenceDraft } from '@shared/HyperBotPersonalization';
import { hyperBotDiskDirectory, hyperBotDiskFile, hyperBotDiskRead, hyperBotDiskRemove, hyperBotDiskWrite } from './HyperBotDisk';
import { hyperBotPersonalizationContext, hyperBotPrivateText } from './HyperBotPersonalization';
import { SettingsError } from './settings-error';

// The bot's brain, kept in its Files library (<bot>/files):
//   MEMORY.md         index: one line per memory area, "- [Title](memory/<area>.md): what the area holds"
//   memory/<area>.md  what the bot remembers, as compact bullets under "## Topic" headings
//   SOUL.md           index: one line per personality area
//   soul/<area>.md    how the bot answers: style, tone and formality, preferred Hebrew and English words
// Every change is one transaction (a pending record replayed after a crash). Automatic changes (the bot's own writes and
// reflection after a chat) can be undone; an owner edit clears the undo.

/** A change: the new content of a brain path, or null to delete it. */
export type HyperBotBrainChanges = Record<string, string | null>;
/** Index details for an area a change writes: its title and the one-line summary of what it holds. */
export type HyperBotBrainMeta = Record<string, { title?: string; summary?: string }>;

const Writes = z.record(HyperBotBrainPath, z.string().max(HYPER_BOT_NOTE_LENGTH).nullable());
const Undo = z.strictObject({ before: Writes, after: z.string(), group: z.string().max(200).optional() });
const Transaction = z.strictObject({ writes: Writes, undo: Undo.nullable() });
const LegacyTransaction = z.object({ content: z.object({ memory: z.string(), soul: z.string() }) });
const pendingFile = '.brain-pending.json';
const undoFile = '.brain-undo.json';
const marker = '.brain-v2';
const legacyFiles = { memory: 'MEMORY.md', soul: 'SOUL.md', migrated: '.notes-migrated', undo: '.notes-undo.json', pending: '.notes-pending.json' };
const fileBytes = HYPER_BOT_NOTE_LENGTH * 4;
const legacyBytes = 4 * 1024 * 1024;
/** Text cut into parts of at most `limit` characters at line boundaries (a single longer line is cut). */
function splitLines(text: string, limit: number) {
  const parts: string[] = [];
  let part = '';
  for (const line of text.split('\n')) {
    for (let rest = line; ; rest = rest.slice(limit)) {
      const piece = rest.slice(0, limit);
      if (part && part.length + 1 + piece.length > limit) { parts.push(part); part = ''; }
      part = part ? part + '\n' + piece : piece;
      if (rest.length <= limit) break;
    }
  }
  if (part.trim()) parts.push(part);
  return parts;
}
const recordBytes = fileBytes * (HYPER_BOT_BRAIN_AREA_LIMIT + 1) * HYPER_BOT_BRAIN_KINDS.length * 2 + 65_536;

const intro = {
  memory: 'Index of what I remember about the owner and their work. Each line points to an area in memory/ that keeps compact notes grouped by topic.',
  soul: 'Index of my personality for this owner: how I answer, the tone and formality I match, and the words I prefer in Hebrew and English. Each line points to an area in soul/.',
};
const heading = { memory: '# Memory', soul: '# Soul' };
/** The personality areas every brain starts with. */
export const HYPER_BOT_SOUL_AREAS = [
  { area: 'answer-style', title: 'Answer style', summary: 'structure, length and format of my answers' },
  { area: 'tone', title: 'Tone & formality', summary: 'how warm, direct or formal I am, and how I match the owner\'s tone' },
  { area: 'words-he', title: 'Hebrew words', summary: 'Hebrew words and phrasing the owner prefers, and words to avoid' },
  { area: 'words-en', title: 'English words', summary: 'English words and phrasing the owner prefers, and words to avoid' },
] as const;
const generalSummary = {
  memory: 'earlier notes, to sort into the other areas',
  soul: 'earlier notes about how to answer',
};

/**
 * Private text (credentials, contact details, identifiers) by the personalization rule. Dates and times are taken out
 * first: "2026-12-20 10:00" is not a phone number.
 */
export function hyperBotBrainPrivate(text: string) {
  return hyperBotPrivateText(text.replace(/\b\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?\b/gu, 'DATE').replace(/\b\d{1,2}:\d{2}\b/gu, 'TIME'));
}

const indexLine = /^- \[([^\]\r\n]{1,80})\]\(((?:memory|soul)\/[a-z0-9-]+\.md)\)(?:\s*[:—–-]\s*(.*))?$/u;
const clean = (text: string) => text.replace(/[\r\n]+/gu, ' ').replace(/[[\]]/gu, '').trim();

/** "answer-style" → "Answer style". */
export function hyperBotBrainTitle(area: string) {
  const words = area.replace(/-/gu, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The areas an index points to, in its order. */
export function hyperBotBrainIndexEntries(index: string) {
  return index.split(/\r?\n/u).flatMap(line => {
    const match = indexLine.exec(line.trimEnd());
    return match ? [{ title: match[1]!.trim(), path: match[2]!, summary: (match[3] ?? '').trim(), line: line.trimEnd() }] : [];
  });
}

/** The index with one line for `area`: updated in place when it is already listed, appended otherwise. */
export function hyperBotBrainWire(index: string, area: string, title: string, summary?: string) {
  const lines = index.replace(/\r\n/gu, '\n').trimEnd().split('\n');
  const at = lines.findIndex(line => indexLine.exec(line.trimEnd())?.[2] === area);
  const previous = at >= 0 ? indexLine.exec(lines[at]!.trimEnd()) : null;
  const text = clean(summary ?? previous?.[3] ?? '').slice(0, 200);
  const line = '- [' + (clean(title).slice(0, 80) || hyperBotBrainTitle(area)) + '](' + area + ')' + (text ? ': ' + text : '');
  if (at >= 0) lines[at] = line;
  else {
    // Lines go after the last index line, or after a blank line below the intro.
    const last = lines.findLastIndex(row => indexLine.test(row.trimEnd()));
    if (last >= 0) lines.splice(last + 1, 0, line);
    else lines.push('', line);
  }
  return lines.join('\n') + '\n';
}

export function hyperBotBrainUnwire(index: string, area: string) {
  const lines = index.replace(/\r\n/gu, '\n').trimEnd().split('\n').filter(line => indexLine.exec(line.trimEnd())?.[2] !== area);
  return lines.join('\n') + '\n';
}

/** A file's text without its first "# " heading; empty when the file holds nothing else. */
export function hyperBotBrainBody(text: string) {
  return text.replace(/\r\n/gu, '\n').replace(/^\s*# [^\n]*\n?/u, '').trim();
}

/** The "# " heading of a file, if it has one. */
const titleOf = (text: string) => /^\s*# ([^\n]+)/u.exec(text.replace(/\r\n/gu, '\n'))?.[1]?.trim();

/**
 * Adds and removes "- " bullets in an area file. Removed bullets go wherever they are; added ones go at the end of the
 * "## topic" section (created at the end when missing), or at the end of the file without a topic. Bullets already
 * present are not added again.
 */
export function hyperBotBrainEditBullets(text: string, edit: { topic?: string; add?: readonly string[]; remove?: readonly string[] }) {
  let lines = text.replace(/\r\n/gu, '\n').trimEnd().split('\n');
  let added = 0, removed = 0;
  for (const bullet of edit.remove ?? []) {
    const index = lines.findIndex(line => line.trimEnd() === bullet.trimEnd());
    if (index < 0) continue;
    lines.splice(index, 1);
    removed++;
  }
  const topic = clean(edit.topic ?? '').replace(/^#+\s*/u, '').slice(0, 80);
  for (const bullet of edit.add ?? []) {
    if (lines.some(line => line.trimEnd() === bullet.trimEnd())) continue;
    if (!topic) {
      lines.push(bullet);
      added++;
      continue;
    }
    const start = lines.findIndex(line => /^## /u.test(line) && line.slice(3).trim().toLowerCase() === topic.toLowerCase());
    if (start < 0) {
      if (lines.at(-1)?.trim()) lines.push('');
      lines.push('## ' + topic, bullet);
    } else {
      let end = start + 1;
      while (end < lines.length && !/^#{1,2} /u.test(lines[end]!)) end++;
      while (end > start + 1 && !lines[end - 1]!.trim()) end--;
      lines.splice(end, 0, bullet);
    }
    added++;
  }
  // Topics left without any bullet are dropped.
  lines = lines.filter((line, index) => {
    if (!/^## /u.test(line)) return true;
    const next = lines.slice(index + 1).find(row => row.trim());
    return Boolean(next && !/^#{1,2} /u.test(next));
  }).filter((line, index, all) => line.trim() || (index > 0 && all[index - 1]!.trim()));
  return { text: lines.join('\n').trimEnd() + '\n', added, removed };
}

/** A fresh index of `kind` listing `areas` (with their titles and summaries). */
function freshIndex(kind: HyperBotBrainKind, areas: ReadonlyArray<{ area: string; title: string; summary?: string }>) {
  let index = heading[kind] + '\n\n' + intro[kind] + '\n';
  for (const entry of areas) index = hyperBotBrainWire(index, kind + '/' + entry.area + '.md', entry.title, entry.summary);
  return index;
}

const ordered = (files: ReadonlyMap<string, HyperBotBrainFile>) => HYPER_BOT_BRAIN_KINDS.flatMap(kind => {
  const index = files.get(HYPER_BOT_BRAIN_INDEX[kind]);
  const areas = [...files.values()].filter(file => file.path.startsWith(kind + '/')).sort((a, b) => a.path.localeCompare(b.path));
  return [...(index ? [index] : []), ...areas];
});
const revisionOf = (files: readonly HyperBotBrainFile[]) =>
  createHash('sha256').update(JSON.stringify(files.map(file => [file.path, file.content]))).digest('hex');

function legacyLine(draft: HyperBotPreferenceDraft) {
  const title = draft.kind === 'memory' ? draft.topic + ' (' + draft.category + ')' : draft.field;
  return '- ' + (title + ': ' + draft.value).replace(/\r?\n/g, '\n  ');
}
const wrappedBlock = (text: string) => '\n' + text.replace(/\r\n/g, '\n') + '\n';
/** Structured preferences (Bot settings) are mirrored as lines in the "general" area of their kind. */
const generalPath = (kind: HyperBotBrainKind) => kind + '/general.md';
/** The last view read from each bot folder, with the stamp of its files on disk (see HyperBotBrain.view). */
const brainViews = new Map<string, { stamp: string; view: HyperBotNotesView }>();

export class HyperBotBrain {
  /** `folder` is the bot folder; the brain lives in its files/ folder. */
  constructor(private readonly folder: string, private readonly profile: HyperBotPersonalizationState) {}

  private get filesDir() { return path.join(this.folder, 'files'); }
  private brainFile(brainPath: string) { return path.join(this.filesDir, ...brainPath.split('/')); }
  private own(name: string) { return path.join(this.folder, name); }
  private readText(file: string, limit = fileBytes) { return hyperBotDiskRead(file, limit)?.toString('utf8'); }

  private areaNames(kind: HyperBotBrainKind): string[] {
    const dir = path.join(this.filesDir, kind);
    if (!hyperBotDiskDirectory(dir, false)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const area = entry.isFile() && entry.name.endsWith('.md') ? entry.name.slice(0, -3) : '';
      return area && HyperBotBrainArea.safeParse(area).success ? [area] : [];
    }).sort();
  }

  private collect(): Map<string, HyperBotBrainFile> {
    const files = new Map<string, HyperBotBrainFile>();
    for (const kind of HYPER_BOT_BRAIN_KINDS) {
      for (const brainPath of [HYPER_BOT_BRAIN_INDEX[kind], ...this.areaNames(kind).map(area => kind + '/' + area + '.md')]) {
        const file = this.brainFile(brainPath);
        const content = this.readText(file);
        if (content === undefined) continue;
        if (content.length > HYPER_BOT_NOTE_LENGTH) {
          throw new SettingsError('state', `${brainPath} is over ${HYPER_BOT_NOTE_LENGTH.toLocaleString('en-US')} characters. Shorten it in the bot's Files.`);
        }
        const stat = hyperBotDiskFile(file);
        files.set(brainPath, { path: brainPath, content, ...(stat && { modifiedAt: new Date(stat.mtimeMs).toISOString() }) });
      }
    }
    return files;
  }

  private applyTransaction(transaction: z.infer<typeof Transaction>) {
    for (const [brainPath, content] of Object.entries(transaction.writes)) {
      const file = this.brainFile(brainPath);
      if (content === null) hyperBotDiskRemove(file);
      else if (this.readText(file) !== content) hyperBotDiskWrite(file, content, true);
    }
    if (transaction.undo) hyperBotDiskWrite(this.own(undoFile), JSON.stringify(transaction.undo), true);
    else hyperBotDiskRemove(this.own(undoFile));
    hyperBotDiskRemove(this.own(pendingFile));
  }

  private commit(writes: HyperBotBrainChanges, undo: z.infer<typeof Undo> | null) {
    const transaction = { writes, undo };
    hyperBotDiskWrite(this.own(pendingFile), JSON.stringify(transaction), true);
    this.applyTransaction(transaction);
  }

  /** Moves MEMORY.md and SOUL.md from the bot folder (the first layout) into the Files library, once. */
  private migrate() {
    if (this.readText(this.own(marker), 16)) return;
    const old: Partial<Record<HyperBotBrainKind, string>> = {};
    const pending = this.readText(this.own(legacyFiles.pending), recordBytes);
    if (pending) {
      try { Object.assign(old, LegacyTransaction.parse(JSON.parse(pending)).content); } catch { /* a damaged record is ignored */ }
    }
    const migrated = Boolean(this.readText(this.own(legacyFiles.migrated), 16));
    const writes: HyperBotBrainChanges = {};
    for (const kind of HYPER_BOT_BRAIN_KINDS) {
      // The old files were capped at 16,000 characters, but one edited outside the app may be larger.
      old[kind] ??= this.readText(this.own(legacyFiles[kind]), legacyBytes);
      if (old[kind] === undefined && !migrated) {
        const lines = this.profile.entries.filter(entry => entry.draft.kind === kind).map(entry => legacyLine(entry.draft)).filter(line => !hyperBotBrainPrivate(line));
        old[kind] = lines.join('\n');
      }
      const indexPath = HYPER_BOT_BRAIN_INDEX[kind];
      const existing = this.readText(this.brainFile(indexPath));
      let index = existing ?? freshIndex(kind, kind === 'soul' ? HYPER_BOT_SOUL_AREAS : []);
      if (existing === undefined && kind === 'soul') {
        for (const entry of HYPER_BOT_SOUL_AREAS) {
          const areaPath = 'soul/' + entry.area + '.md';
          if (this.readText(this.brainFile(areaPath)) === undefined) writes[areaPath] = '# ' + entry.title + '\n';
        }
      }
      const body = hyperBotBrainBody(old[kind] ?? '');
      // Already moved (a migration that stopped before its marker was written runs again): nothing is added twice.
      const moved = body && this.areaNames(kind).some(area => this.readText(this.brainFile(kind + '/' + area + '.md'))?.includes(body.split('\n')[0]!));
      if (body && !moved) {
        const general = generalPath(kind);
        const current = this.readText(this.brainFile(general));
        const merged = current ? current.trimEnd() + '\n\n' + body + '\n' : '# General\n\n' + body + '\n';
        if (merged.length <= HYPER_BOT_NOTE_LENGTH) {
          writes[general] = merged;
          index = hyperBotBrainWire(index, general, 'General', generalSummary[kind]);
        } else {
          // Too long for one file: new "earlier" areas, split at line boundaries, never over an existing file.
          let n = 1;
          for (const part of splitLines(body, HYPER_BOT_NOTE_LENGTH - 32)) {
            let target: string;
            do target = kind + '/earlier' + (n > 1 ? '-' + n : '') + '.md', n++;
            while (this.readText(this.brainFile(target)) !== undefined || writes[target] !== undefined);
            writes[target] = '# Earlier\n\n' + part + '\n';
            index = hyperBotBrainWire(index, target, 'Earlier', generalSummary[kind]);
          }
        }
      }
      if (index !== existing) writes[indexPath] = index;
    }
    this.commit(writes, null);
    hyperBotDiskWrite(this.own(marker), '2', true);
    // The old MEMORY.md and SOUL.md stay beside the bot folder as .bak copies; their bookkeeping files are removed.
    for (const kind of HYPER_BOT_BRAIN_KINDS) {
      const text = this.readText(this.own(legacyFiles[kind]), legacyBytes);
      if (text !== undefined) hyperBotDiskWrite(this.own(legacyFiles[kind] + '.bak'), text, true);
    }
    for (const name of Object.values(legacyFiles)) hyperBotDiskRemove(this.own(name));
  }

  /** An index removed outside the app (for example in File Explorer) is rebuilt from the areas it pointed to. */
  private rebuildMissingIndexes(files: Map<string, HyperBotBrainFile>) {
    const writes: HyperBotBrainChanges = {};
    for (const kind of HYPER_BOT_BRAIN_KINDS) {
      if (!files.has(HYPER_BOT_BRAIN_INDEX[kind])) writes[HYPER_BOT_BRAIN_INDEX[kind]] = this.rebuiltIndex(kind, files);
    }
    if (!Object.keys(writes).length) return files;
    this.commit(writes, null);
    return this.collect();
  }

  private rebuiltIndex(kind: HyperBotBrainKind, files: ReadonlyMap<string, HyperBotBrainFile>) {
    return freshIndex(kind, [...files.values()].filter(file => file.path.startsWith(kind + '/')).map(file => {
      const area = file.path.slice(kind.length + 1, -3);
      const seeded = kind === 'soul' ? HYPER_BOT_SOUL_AREAS.find(entry => entry.area === area) : undefined;
      return { area, title: titleOf(file.content) ?? seeded?.title ?? hyperBotBrainTitle(area), summary: seeded?.summary };
    }));
  }

  private files(): Map<string, HyperBotBrainFile> {
    const pending = this.readText(this.own(pendingFile), recordBytes);
    if (pending) this.applyTransaction(Transaction.parse(JSON.parse(pending)));
    hyperBotDiskDirectory(this.filesDir, true);
    this.migrate();
    return this.rebuildMissingIndexes(this.collect());
  }

  view(): HyperBotNotesView {
    // Runs read the brain on every step and before every tool call: an unchanged brain (same files, sizes and times,
    // nothing pending) is answered from memory.
    const stamp = this.stamp();
    const cached = stamp ? brainViews.get(this.folder) : undefined;
    if (cached && cached.stamp === stamp) return cached.view;
    const files = ordered(this.files());
    const revision = revisionOf(files);
    const view = { files, revision, canUndo: this.previous()?.after === revision };
    // Kept only when nothing changed on disk while it was read (an editor or a sync client may write meanwhile).
    if (stamp && this.stamp() === stamp) brainViews.set(this.folder, { stamp, view });
    else brainViews.delete(this.folder);
    return view;
  }

  /** What identifies the brain's state on disk without reading it; undefined while a transaction is pending. */
  private stamp(): string | undefined {
    try {
      const of = (file: string) => {
        const stat = fs.lstatSync(file, { throwIfNoEntry: false });
        return stat ? stat.mtimeMs + '/' + stat.ctimeMs + '/' + stat.size + '/' + stat.ino : '-';
      };
      if (of(this.own(pendingFile)) !== '-') return;
      const parts = [of(this.own(undoFile)), of(this.own(marker))];
      for (const kind of HYPER_BOT_BRAIN_KINDS) {
        parts.push(of(this.brainFile(HYPER_BOT_BRAIN_INDEX[kind])));
        const dir = path.join(this.filesDir, kind);
        const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.endsWith('.md')).sort() : [];
        for (const name of names) parts.push(kind + '/' + name + ':' + of(path.join(dir, name)));
      }
      return parts.join('|');
    } catch {
      return;
    }
  }

  private previous() {
    const stored = this.readText(this.own(undoFile), recordBytes);
    return stored ? Undo.parse(JSON.parse(stored)) : null;
  }

  private checkRevision(revision: string) {
    const current = this.view();
    if (current.revision !== revision) throw new SettingsError('state', 'Memory & Soul changed. Reload the files before saving.');
    return current;
  }

  /**
   * The writes that bring `view` to `changes`: a new area is added to its index, a removed area leaves it, and a removed
   * index is replaced by a fresh one listing the remaining areas. Only paths whose content changes are returned.
   */
  private prepare(view: HyperBotNotesView, changes: HyperBotBrainChanges, meta: HyperBotBrainMeta = {}): HyperBotBrainChanges {
    const next = new Map(view.files.map(file => [file.path, file]));
    for (const [brainPath, content] of Object.entries(changes)) {
      const info = hyperBotBrainPathInfo(brainPath);
      if (!info) throw new SettingsError('format', 'Use MEMORY.md, SOUL.md, memory/<area>.md or soul/<area>.md.');
      if (content !== null && content.length > HYPER_BOT_NOTE_LENGTH) {
        throw new SettingsError('format', `Keep ${brainPath} under ${HYPER_BOT_NOTE_LENGTH.toLocaleString('en-US')} characters.`);
      }
      const indexPath = HYPER_BOT_BRAIN_INDEX[info.kind];
      if (!info.area) {
        if (content === null) next.delete(brainPath);
        else next.set(brainPath, { path: brainPath, content });
        continue;
      }
      const index = next.get(indexPath)?.content ?? freshIndex(info.kind, []);
      if (content === null) {
        next.delete(brainPath);
        next.set(indexPath, { path: indexPath, content: hyperBotBrainUnwire(index, brainPath) });
        continue;
      }
      const isNew = !next.has(brainPath);
      if (isNew && [...next.keys()].filter(key => key.startsWith(info.kind + '/')).length >= HYPER_BOT_BRAIN_AREA_LIMIT) {
        throw new SettingsError('format', `${HYPER_BOT_BRAIN_INDEX[info.kind]} already points to ${HYPER_BOT_BRAIN_AREA_LIMIT} areas. Merge or delete an area first.`);
      }
      next.set(brainPath, { path: brainPath, content });
      const listed = hyperBotBrainIndexEntries(index).find(entry => entry.path === brainPath);
      const wanted = meta[brainPath];
      if (!listed || wanted?.title || wanted?.summary !== undefined) {
        const title = wanted?.title ?? listed?.title ?? titleOf(content) ?? hyperBotBrainTitle(info.area);
        next.set(indexPath, { path: indexPath, content: hyperBotBrainWire(index, brainPath, title, wanted?.summary ?? listed?.summary) });
      }
    }
    for (const kind of HYPER_BOT_BRAIN_KINDS) {
      if (!next.has(HYPER_BOT_BRAIN_INDEX[kind])) next.set(HYPER_BOT_BRAIN_INDEX[kind], { path: HYPER_BOT_BRAIN_INDEX[kind], content: this.rebuiltIndex(kind, next) });
    }
    const writes: HyperBotBrainChanges = {};
    const before = new Map(view.files.map(file => [file.path, file.content]));
    for (const [brainPath, file] of next) if (before.get(brainPath) !== file.content) writes[brainPath] = file.content;
    for (const brainPath of before.keys()) if (!next.has(brainPath)) writes[brainPath] = null;
    for (const [brainPath, content] of Object.entries(writes)) {
      if (content !== null && content.length > HYPER_BOT_NOTE_LENGTH) {
        throw new SettingsError('format', `Keep ${brainPath} under ${HYPER_BOT_NOTE_LENGTH.toLocaleString('en-US')} characters.`);
      }
    }
    return writes;
  }

  private revisionAfter(view: HyperBotNotesView, writes: HyperBotBrainChanges) {
    const next = new Map(view.files.map(file => [file.path, file]));
    for (const [brainPath, content] of Object.entries(writes)) {
      if (content === null) next.delete(brainPath);
      else next.set(brainPath, { path: brainPath, content });
    }
    return revisionOf(ordered(next));
  }

  /** An owner edit of one file. */
  save(brainPath: string, content: string, revision: string) {
    const current = this.checkRevision(revision);
    if (hyperBotBrainPrivate(content)) {
      throw new SettingsError('format', 'Keep credentials, contact details and private identifiers out of Memory & Soul.');
    }
    const writes = this.prepare(current, { [brainPath]: content });
    if (Object.keys(writes).length) this.commit(writes, null);
    return this.view();
  }

  /** An owner deletion of one file. */
  remove(brainPath: string, revision: string) {
    const current = this.checkRevision(revision);
    if (!current.files.some(file => file.path === brainPath)) throw new SettingsError('state', 'This memory file is already gone.');
    this.commit(this.prepare(current, { [brainPath]: null }), null);
    return this.view();
  }

  /**
   * An automatic change (the bot's own write or reflection after a chat), applied only while the brain is still at
   * `revision`. Changes of the same `group` (one run, one reflection) are undone together. Returns the new view, the
   * current view when nothing changed, or undefined when the brain moved on.
   */
  change(changes: HyperBotBrainChanges, revision: string, options: { group?: string; meta?: HyperBotBrainMeta } = {}): HyperBotNotesView | undefined {
    const current = this.view();
    if (current.revision !== revision) return;
    const writes = this.prepare(current, changes, options.meta);
    // Every line the change adds is checked, index titles and summaries included. A line already in a file (for example
    // one the owner keeps there) never blocks an update.
    for (const [brainPath, content] of Object.entries(writes)) {
      if (content === null) continue;
      const before = new Set((current.files.find(file => file.path === brainPath)?.content ?? '').split(/\r?\n/u));
      if (content.split(/\r?\n/u).some(line => !before.has(line) && hyperBotBrainPrivate(line))) {
        throw new SettingsError('format', 'Keep credentials, contact details and private identifiers out of memory.');
      }
    }
    if (!Object.keys(writes).length) return current;
    const touched = Object.fromEntries(Object.keys(writes).map(brainPath => [brainPath, current.files.find(file => file.path === brainPath)?.content ?? null]));
    const previous = this.previous();
    const chained = Boolean(options.group && previous && previous.after === current.revision && previous.group === options.group);
    const before = chained ? { ...touched, ...previous!.before } : touched;
    this.commit(writes, { before, after: this.revisionAfter(current, writes), ...(options.group && { group: options.group }) });
    return this.view();
  }

  undo(revision: string) {
    this.checkRevision(revision);
    const previous = this.previous();
    if (!previous || previous.after !== revision) throw new SettingsError('state', 'There is no automatic memory update to undo.');
    this.commit(previous.before, null);
    return this.view();
  }

  /** The files for a prompt. Without structured preferences, their mirrored lines are left out (they come separately). */
  forPrompt(view: HyperBotNotesView, includeStructured: boolean): HyperBotBrainFile[] {
    if (includeStructured) return view.files;
    return view.files.map(file => {
      const kind = HYPER_BOT_BRAIN_KINDS.find(entry => file.path === generalPath(entry));
      if (!kind) return file;
      let content = wrappedBlock(file.content);
      for (const { draft } of this.profile.entries) if (draft.kind === kind) content = content.replace(wrappedBlock(legacyLine(draft)), '\n');
      return { ...file, content: content.slice(1, -1) };
    });
  }

  structuredContext(view: HyperBotNotesView, request: string) {
    const general = (kind: HyperBotBrainKind) => wrappedBlock(view.files.find(file => file.path === generalPath(kind))?.content ?? '');
    const files = { memory: general('memory'), soul: general('soul') };
    const entries = this.profile.entries.filter(({ draft }) => files[draft.kind].includes(wrappedBlock(legacyLine(draft))));
    return hyperBotPersonalizationContext({ ...this.profile, entries }, request);
  }

  /** Mirrors structured preference changes (Bot settings) into the general areas; `clear` resets the whole brain. */
  syncLegacy(before: HyperBotPersonalizationState, after: HyperBotPersonalizationState, clear: boolean) {
    const current = this.view();
    const changes: HyperBotBrainChanges = {};
    if (clear) {
      for (const file of current.files) changes[file.path] = null;
      changes[HYPER_BOT_BRAIN_INDEX.memory] = freshIndex('memory', []);
      changes[HYPER_BOT_BRAIN_INDEX.soul] = freshIndex('soul', HYPER_BOT_SOUL_AREAS);
      for (const entry of HYPER_BOT_SOUL_AREAS) changes['soul/' + entry.area + '.md'] = '# ' + entry.title + '\n';
    } else {
      for (const kind of HYPER_BOT_BRAIN_KINDS) {
        const target = generalPath(kind);
        const existing = current.files.find(file => file.path === target)?.content;
        const old = before.entries.filter(entry => entry.draft.kind === kind).map(entry => legacyLine(entry.draft));
        const next = after.entries.filter(entry => entry.draft.kind === kind).map(entry => legacyLine(entry.draft));
        let updated = wrappedBlock(existing ?? '# General\n');
        for (const line of old) if (!next.includes(line)) updated = updated.replace('\n' + line + '\n', '\n');
        updated = updated.slice(1, -1);
        const added = next.filter(line => !old.includes(line) && !updated.includes(line));
        const content = added.length ? updated.trimEnd() + '\n\n' + added.join('\n') + '\n' : updated;
        if (content !== (existing ?? '# General\n') || (existing === undefined && added.length)) changes[target] = content;
      }
    }
    if (!Object.keys(changes).length) return;
    const writes = this.prepare(current, changes, clear ? {} : {
      [generalPath('memory')]: { title: 'General', summary: generalSummary.memory },
      [generalPath('soul')]: { title: 'General', summary: generalSummary.soul },
    });
    if (Object.keys(writes).length) this.commit(writes, null);
  }
}
