import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { HYPER_BOT_NOTE_LENGTH, HyperBotNotesContent, type HyperBotNotesView } from '@shared/HyperBotNotes';
import type { HyperBotPersonalizationState, HyperBotPreferenceDraft } from '@shared/HyperBotPersonalization';
import { hyperBotDiskRead, hyperBotDiskRemove, hyperBotDiskWrite } from './HyperBotDisk';
import { hyperBotPersonalizationContext, hyperBotPrivateText } from './HyperBotPersonalization';
import { SettingsError } from './settings-error';

const names = { memory: 'MEMORY.md', soul: 'SOUL.md' } as const;
const kinds = ['memory', 'soul'] as const;
type Content = z.infer<typeof HyperBotNotesContent>;
const Undo = z.strictObject({ before: HyperBotNotesContent, after: z.string() });
const Transaction = z.strictObject({ content: HyperBotNotesContent, undo: Undo.nullable() });
const revisionOf = (content: Content) => createHash('sha256').update(JSON.stringify([content.memory, content.soul])).digest('hex');
const migrationFile = '.notes-migrated';
const undoFile = '.notes-undo.json';
const pendingFile = '.notes-pending.json';
const heading = { memory: '# Memory\n', soul: '# Soul\n' };
const noteBytes = HYPER_BOT_NOTE_LENGTH * 4;
const recordBytes = noteBytes * 8;

function legacyLine(draft: HyperBotPreferenceDraft) {
  const title = draft.kind === 'memory' ? draft.topic + ' (' + draft.category + ')' : draft.field;
  return '- ' + (title + ': ' + draft.value).replace(/\r?\n/g, '\n  ');
}

const wrappedBlock = (text: string) => '\n' + text.replace(/\r\n/g, '\n') + '\n';

export class HyperBotNotes {
  constructor(private readonly folder: string, private readonly profile: HyperBotPersonalizationState) {}

  private file(name: string) { return path.join(this.folder, name); }
  private read(name: string, maxSize: number) { return hyperBotDiskRead(this.file(name), maxSize)?.toString('utf8'); }
  private write(name: string, text: string) { hyperBotDiskWrite(this.file(name), text, true); }

  private apply(transaction: z.infer<typeof Transaction>) {
    for (const kind of kinds) if (this.read(names[kind], noteBytes) !== transaction.content[kind]) this.write(names[kind], transaction.content[kind]);
    if (transaction.undo) this.write(undoFile, JSON.stringify(transaction.undo));
    else hyperBotDiskRemove(this.file(undoFile));
    hyperBotDiskRemove(this.file(pendingFile));
  }

  private commit(content: Content, undo: z.infer<typeof Undo> | null) {
    const transaction = { content, undo };
    this.write(pendingFile, JSON.stringify(transaction));
    this.apply(transaction);
  }

  view(): HyperBotNotesView {
    const pending = this.read(pendingFile, recordBytes);
    if (pending) this.apply(Transaction.parse(JSON.parse(pending)));
    if (!this.read(migrationFile, 16)) {
      for (const kind of kinds) {
        if (this.read(names[kind], noteBytes) !== undefined) continue;
        const lines = this.profile.entries.filter(entry => entry.draft.kind === kind).map(entry => legacyLine(entry.draft)).filter(line => !hyperBotPrivateText(line));
        this.write(names[kind], heading[kind] + (lines.length ? '\n' + lines.join('\n') + '\n' : ''));
      }
      this.write(migrationFile, '1');
    }
    const content = HyperBotNotesContent.safeParse({
      memory: this.read(names.memory, noteBytes) ?? '', soul: this.read(names.soul, noteBytes) ?? '',
    });
    if (!content.success) throw new SettingsError('state', 'Keep each personalization file under 16,000 characters.');
    const revision = revisionOf(content.data);
    return { ...content.data, revision, canUndo: this.previous()?.after === revision };
  }

  forPrompt(view: Content, includeStructured: boolean): Content {
    if (includeStructured) return view;
    const visible = { memory: view.memory, soul: view.soul };
    for (const { draft } of this.profile.entries) {
      const file = draft.kind;
      visible[file] = wrappedBlock(visible[file]).replace(wrappedBlock(legacyLine(draft)), '\n').slice(1, -1);
    }
    return visible;
  }

  structuredContext(view: Content, request: string) {
    const files = { memory: wrappedBlock(view.memory), soul: wrappedBlock(view.soul) };
    const entries = this.profile.entries.filter(({ draft }) => files[draft.kind].includes(wrappedBlock(legacyLine(draft))));
    return hyperBotPersonalizationContext({ ...this.profile, entries }, request);
  }

  private previous() {
    const stored = this.read(undoFile, recordBytes);
    return stored ? Undo.parse(JSON.parse(stored)) : null;
  }

  private checkRevision(revision: string) {
    const current = this.view();
    if (current.revision !== revision) throw new SettingsError('state', 'Memory & Soul changed. Reload the files before saving.');
    return current;
  }

  save(content: Content, revision: string) {
    const current = this.checkRevision(revision);
    if (kinds.some(kind => hyperBotPrivateText(content[kind]))) {
      throw new SettingsError('format', 'Keep credentials, contact details and private identifiers out of Memory & Soul.');
    }
    if (revisionOf(content) !== current.revision) this.commit(content, null);
    return this.view();
  }

  reflect(content: Content, revision: string) {
    if (!HyperBotNotesContent.safeParse(content).success) return false;
    const current = this.view();
    if (current.revision !== revision || revisionOf(content) === revision || kinds.some(kind => hyperBotPrivateText(content[kind]))) return false;
    this.commit(content, { before: { memory: current.memory, soul: current.soul }, after: revisionOf(content) });
    return true;
  }

  undo(revision: string) {
    this.checkRevision(revision);
    const previous = this.previous();
    if (!previous || previous.after !== revision) throw new SettingsError('state', 'There is no reflection update to undo for these files.');
    this.commit(previous.before, null);
    return this.view();
  }

  syncLegacy(before: HyperBotPersonalizationState, after: HyperBotPersonalizationState, clear: boolean) {
    const current = this.view();
    const content = { memory: current.memory, soul: current.soul };
    for (const kind of kinds) {
      if (clear) { content[kind] = heading[kind]; continue; }
      const old = before.entries.filter(entry => entry.draft.kind === kind).map(entry => legacyLine(entry.draft));
      const next = after.entries.filter(entry => entry.draft.kind === kind).map(entry => legacyLine(entry.draft));
      const kept = ('\n' + content[kind] + '\n');
      let updated = kept;
      for (const line of old) if (!next.includes(line)) updated = updated.replace('\n' + line + '\n', '\n');
      updated = updated.slice(1, -1);
      const added = next.filter(line => !old.includes(line) && !updated.includes(line));
      content[kind] = added.length ? updated.trimEnd() + '\n\n' + added.join('\n') + '\n' : updated;
    }
    this.save(HyperBotNotesContent.parse(content), current.revision);
  }
}
