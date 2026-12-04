// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { randomUUID } from 'node:crypto';
import { toBinary } from '@bufbuild/protobuf';
import { z } from 'zod';
import {
  HYPER_DOCUMENT_EXTRA_MARKDOWN_VIEW_KEY, HYPER_DOCUMENT_EXTRA_MODE_KEY, HYPER_DOCUMENT_EXTRA_VERSION_KEY, HYPER_DOCUMENT_MARKDOWN_VIEWS,
  HYPER_DOCUMENT_MAX_CONTENT, HYPER_DOCUMENT_MODES, HYPER_DOCUMENT_MODE_META, buildHyperDocumentInitialData, hyperDocumentDefaultPayload,
  hyperDocumentFingerprint, hyperDocumentHash, hyperDocumentIsEmpty, hyperDocumentModeContent, hyperDocumentPayloadsEqual,
  hyperDocumentPlainText, hyperDocumentSetModeContent, hyperDocumentSwitchMode, hyperDocumentViewExtra, hyperMergeDocumentViewExtra, readHyperDocument,
  type HyperDocumentMode, type HyperDocumentPayload,
} from '@shared/HyperDocumentModel';
import { HyperDocumentLockedError, hyperDocumentWrite } from '@shared/HyperDocumentWriter';
import { hyperIsGeneralProject, hyperTaskViewExtra } from '@shared/HyperTaskView';
import type { HyperBotsCardRow } from '@shared/HyperBots';
import { CloseDocumentPayloadPBSchema, DocumentDataPBSchema, OpenDocumentPayloadPBSchema, type DocumentDataPB } from '@shared/protobuf/hyper-document/entities_pb';
import { UpdateViewIconPayloadPBSchema, ViewIconTypePB } from '@shared/protobuf/hyper-folder/icon_pb';
import {
  CreateViewPayloadPBSchema, RepeatedViewPBSchema, UpdateViewPayloadPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema, type ViewPB,
} from '@shared/protobuf/hyper-folder/view_pb';
import {
  hyperBotsCoreEmoji, hyperBotsCoreEvents, hyperBotsCoreFingerprint, hyperBotsCoreId, hyperBotsCoreIsolate, hyperBotsCoreLine, hyperBotsCoreTool,
  hyperBotsCoreVerify, hyperBotsCoreWorkspaceBinding, type HyperBotsCoreContext, type HyperBotsCoreFactory,
} from './HyperBotsCoreKit';
import { Tree, hyperBotsCoreLayout } from './HyperBotsCoreWorkspace';
import type { HyperBotsProjectCore } from './HyperBotsProjectCore';
import { HYPER_BOTS_PROJECT_DOCUMENT_OPENUI, hyperBotsProjectDocumentGuideSections, type HyperBotsProjectDocumentsOptions } from './HyperBotsProjectDocuments';
import { HyperBotsToolError, type HyperBotsBinding } from './HyperBotsRuntime';
import { HYPER_BOTS_TEXT_PART_MAX, hyperBotsTextPart } from './HyperBotsTextPart';

/*
 * Core domain "documents" (catalog: src/shared/HyperBotsCoreDocuments.ts): the content of any document page, not only
 * project documents (those also have hypertask_read_document / hypertask_update_document; both use the same writer).
 *
 * One write path. Every content change goes through hyperDocumentWrite (src/shared/HyperDocumentWriter.ts), the
 * writer the document pages save through: a per-document lock shared with open pages, a base version (the stored
 * fingerprint this edit was computed from; storage holding anything else is a conflict, nothing is written), the
 * searchable plain-text mirror paragraph and the HyperDocument state block. An open page receives the change live, and
 * one with unsaved edits shows the conflict instead of overwriting either side.
 *
 * Standard (AppFlowy-style block) document pages: there is no separate ApplyAction path. They are read with
 * readHyperDocument, which converts their blocks to Markdown exactly as opening the page in HyperTask does, and blocks it
 * cannot represent (tables, embeds, databases…) are reported and kept untouched. The first bot write converts the page
 * the way the editor's first save does (every document page opens in the HyperDocument editor), so the bot never edits
 * a page differently from the owner, and the approval card says so. A page saved by a newer HyperTask version is
 * read-only. Patching blocks through ApplyAction instead would bypass the writer's lock and base check and race with an
 * open editor, which is exactly what the shared writer exists to prevent.
 *
 * Conflicts: hypertask_read_doc_page returns `version`. A rewrite must pass it, and edits/appends may: when the page
 * changed since that read, the call is refused before approval. Approval fingerprints cover the page's stored version,
 * its core revision (every block, including the ones kept as is) and the whole approval card, so a page that changes
 * after approval is refused too. The writer refuses a change racing the write itself (a compare-and-apply in the core)
 * and a page locked since the preflight (checked right before the change is applied).
 *
 * A standard page longer than one HyperDocument page (HYPER_DOCUMENT_MAX_CONTENT) is read and edited as its complete
 * conversion: a change that leaves it too long is refused, never cut. Interactive pages are not appended to: OpenUI
 * statements with an existing name (root included) replace the existing ones, so edits change them explicitly.
 */

const READ_MAX = HYPER_BOTS_TEXT_PART_MAX;
/** A standard page's conversion can be longer than one HyperDocument page; offsets cover any of it. */
const READ_OFFSET_MAX = 50_000_000;
const EDIT_MAX = 20_000;
const NAME = 200;
const CONTENT_FIELD = { markdown: 'markdown', richtext: 'markdown', html: 'html', interactive: 'openui' } as const satisfies Record<HyperDocumentMode, keyof HyperDocumentPayload>;
const MODE_CONTENT = 'Markdown for markdown/richtext pages, semantic HTML for html pages, OpenUI Lang statements for interactive pages';

const viewId = hyperBotsCoreId('Document page ID from hypertask_list_pages, hypertask_search_workspace or another HyperTask tool.');
const version = z.string().min(1).max(64).regex(/^[\w.-]+$/, 'Use the version hypertask_read_doc_page returned.')
  .describe('The version hypertask_read_doc_page (or the last write) returned. The call is refused if the page changed since.');
const readArgs = z.strictObject({
  viewId: viewId.optional(),
  guideSection: z.string().min(1).max(32).regex(/^[\w-]+$/).optional()
    .describe('Instead of a page, read one section of the page authoring guide ("modes", then openui-* for interactive pages).'),
  offset: z.int().min(0).max(READ_OFFSET_MAX).optional().describe('Character offset to read from; pass the previous nextOffset. Default 0.'),
  maxChars: z.int().min(1_000).max(READ_MAX).optional().describe(`Largest part to return (default and maximum ${READ_MAX}).`),
}).refine(args => (args.viewId === undefined) !== (args.guideSection === undefined), 'Pass either viewId or guideSection.')
  .refine(args => args.guideSection === undefined || (args.offset === undefined && args.maxChars === undefined), 'offset and maxChars apply to a page, not a guide section.');
const createArgs = z.strictObject({
  parentId: viewId.describe('The space or page to create the document page in.'),
  title: hyperBotsCoreLine(150),
  mode: z.enum(HYPER_DOCUMENT_MODES).default('markdown').describe('markdown (notes, plans), richtext (visual editor), html (styled static page) or interactive (OpenUI Lang dashboard).'),
  content: z.string().max(HYPER_DOCUMENT_MAX_CONTENT).default('').describe(`The page content: ${MODE_CONTENT}.`),
  markdownView: z.enum(HYPER_DOCUMENT_MARKDOWN_VIEWS).optional().describe('How a Markdown page opens: plain, rendered or split.'),
  icon: hyperBotsCoreEmoji.optional(),
});
const appendArgs = z.strictObject({
  viewId,
  content: z.string().min(1).max(HYPER_DOCUMENT_MAX_CONTENT).refine(value => value.trim().length > 0, 'Give the section to add.')
    .describe(`The section to add at the end, in the page's mode: ${MODE_CONTENT}. An interactive page that has content cannot be appended to; use hypertask_edit_doc_page.`),
  version: version.optional(),
});
const editArgs = z.strictObject({
  viewId,
  edits: z.array(z.strictObject({
    find: z.string().min(1).max(EDIT_MAX).describe('Exact text of the page source as read; it must occur exactly once. Include surrounding text to make it unique.'),
    replace: z.string().max(EDIT_MAX).describe('Its replacement; empty deletes it.'),
  })).min(1).max(50).optional().describe('Targeted changes applied in order. Prefer these over rewriting a long page.'),
  content: z.string().max(HYPER_DOCUMENT_MAX_CONTENT).optional().describe('The complete new page, replacing all of its content. Requires version.'),
  mode: z.enum(HYPER_DOCUMENT_MODES).optional().describe('With content only: write the new content in this mode.'),
  version: version.optional(),
}).refine(args => (args.edits === undefined) !== (args.content === undefined), 'Pass either edits or content.')
  .refine(args => args.mode === undefined || args.content !== undefined, 'mode can only be changed together with content.')
  .refine(args => args.content === undefined || args.version !== undefined, 'A rewrite needs the version from hypertask_read_doc_page, so it never replaces changes you have not read.');

type EditArgs = z.output<typeof editArgs>;
type AppendArgs = z.output<typeof appendArgs>;

const clip = (text: string, max = NAME) => text.length > max ? text.slice(0, max) + '…' : text;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const isSpace = (view: ViewPB) => hyperTaskViewExtra(view)?.is_space === true;
const isLocked = (view: ViewPB) => view.oneOfIsLocked.value === true;
/** A block and everything nested in it (type, data, text), for approval fingerprints. */
const blockDigest = (doc: DocumentDataPB, id: string, seen = new Set<string>()): unknown => {
  const block = doc.blocks[id];
  if (!block || seen.has(id)) return null;
  seen.add(id);
  const text = block.oneOfExternalId.case === 'externalId' ? doc.meta?.textMap[block.oneOfExternalId.value] ?? '' : '';
  return [id, block.ty, block.data, text, (doc.meta?.childrenMap[block.childrenId]?.children ?? []).map(child => blockDigest(doc, child, seen))];
};
const LAYOUT_NAME: Record<string, string> = { grid: 'grid', board: 'Kanban board', calendar: 'calendar', gantt: 'Gantt chart', chat: 'chat' };

/** What the approval card shows for targeted edits: each replaced and new text, shortened. */
function editsPreview(edits: ReadonlyArray<{ find: string; replace: string }>): string {
  const short = (text: string) => clip(text, 240) || '(Empty)';
  const shown = edits.slice(0, 8).map(({ find, replace }, index) => `${index + 1}. Replace:\n${short(find)}\nWith:\n${short(replace)}`);
  if (edits.length > shown.length) shown.push(`…and ${edits.length - shown.length} more`);
  return shown.join('\n\n');
}

/** Applies exact, unique find/replace edits in order; refuses an edit whose text is missing or ambiguous. */
export function hyperBotsCoreApplyEdits(source: string, edits: ReadonlyArray<{ find: string; replace: string }>): string {
  let text = source;
  edits.forEach(({ find, replace }, index) => {
    const label = edits.length > 1 ? `Edit ${index + 1}` : 'The edit';
    const at = text.indexOf(find);
    if (at < 0) throw new HyperBotsToolError('refused', `${label}: its find text is not on the page. Read the page again with hypertask_read_doc_page and copy the text exactly.`);
    if (text.indexOf(find, at + 1) >= 0) throw new HyperBotsToolError('refused', `${label}: its find text occurs more than once. Include more surrounding text so it matches exactly once.`);
    text = text.slice(0, at) + replace + text.slice(at + find.length);
  });
  return text;
}

const fits = (text: string) => {
  if (text.length > HYPER_DOCUMENT_MAX_CONTENT) {
    throw new HyperBotsToolError('refused', `The page would have ${text.length} characters; a page holds at most ${HYPER_DOCUMENT_MAX_CONTENT}. Nothing was changed. Shorten it or split it into sub-pages.`);
  }
  return text;
};
/** Every mode's source fits a page (a rewrite keeps the other modes' sources). */
const fitsPayload = (payload: HyperDocumentPayload) => {
  fits(payload.markdown); fits(payload.html); fits(payload.openui);
  return payload;
};

/** Core tools for document page content. `options` is the OpenUI validator and merger (tests may replace them). */
export const hyperBotsCoreDocumentsWith = (options: HyperBotsProjectDocumentsOptions): HyperBotsCoreFactory => (context: HyperBotsCoreContext) => {
  const loadTree = async (core: HyperBotsProjectCore) => {
    const workspaceId = await core.pin();
    const { items } = await core.read('GetAllViews', RepeatedViewPBSchema);
    return new Tree(workspaceId, items.filter(view => view.id !== workspaceId));
  };
  const workspaceFingerprint = (workspaceId: string) => hyperBotsCoreFingerprint([context.userKey, workspaceId]);
  /** Reads are bound to the account and workspace (shown by name), as in every core domain. */
  const bindWorkspace = (_: unknown, signal: AbortSignal): Promise<HyperBotsBinding> => hyperBotsCoreWorkspaceBinding(context, signal);
  const row = (label: string, value: string, extra?: Partial<HyperBotsCardRow>): HyperBotsCardRow => ({ label, value, ...extra });
  const validate = (mode: HyperDocumentMode, content: string) => {
    if (mode !== 'interactive' || !content.trim() || !options.validateOpenUi) return;
    const verdict = options.validateOpenUi(content);
    if (!verdict.valid) {
      throw new HyperBotsToolError('args', `The interactive page's OpenUI Lang is not valid: ${verdict.errors.slice(0, 3).join('; ') || 'syntax error'}. Fix it and try again; hypertask_read_doc_page with a guideSection has the component reference.`);
    }
  };

  /** A document page with its stored content, as the page itself would open it. */
  const pageScope = async (id: string, signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    const tree = await loadTree(core);
    const listed = tree.page(id);
    if (isSpace(listed)) throw new HyperBotsToolError('refused', 'Spaces have no page content. Choose a document page inside the space.');
    if (listed.layout !== ViewLayoutPB.Document) {
      const layout = hyperBotsCoreLayout(listed);
      throw new HyperBotsToolError('refused', `That page is a ${LAYOUT_NAME[layout] ?? layout}, not a document page.`);
    }
    const view = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: listed.id });
    if (hyperIsGeneralProject(view)) throw new HyperBotsToolError('refused', 'The General page is an overview of every project, not a document page.');
    const doc = await core.read('GetDocumentData', DocumentDataPBSchema, OpenDocumentPayloadPBSchema, { documentId: view.id });
    // As the page does: the stored version is what writes are checked against; a standard page opens in its chosen mode.
    const stored = readHyperDocument(doc);
    const shown = stored.legacy ? readHyperDocument(doc, hyperDocumentViewExtra(view)) : stored;
    // What an approval covers besides the content: the core's revision of every block, and the blocks kept as they are
    // (for a core that reports no revision).
    const revision = [doc.revision, hyperDocumentHash(JSON.stringify(shown.preservedBlocks.map(block => blockDigest(doc, block.id))))];
    // Edits work on the complete content: a standard page can convert to more than one page holds (shown.clipped).
    return { core, tree, view, listed, stored, shown, payload: shown.full, version: stored.fingerprint, revision };
  };
  type PageScope = Awaited<ReturnType<typeof pageScope>>;
  const writable = (scope: PageScope, expected: string | undefined) => {
    if (isLocked(scope.listed) || isLocked(scope.view)) throw new HyperBotsToolError('refused', 'The page is locked. Unlock it (hypertask_set_page_lock) before changing it.');
    if (scope.stored.unsupported) throw new HyperBotsToolError('refused', 'This page was saved by a newer version of HyperTask and is read-only here.');
    if (expected !== undefined && expected !== scope.version) {
      throw new HyperBotsToolError('refused', 'The page changed since you read it (someone may be editing it). Read it again with hypertask_read_doc_page, then retry with the new version.');
    }
  };
  /** Card rows every content change shows: the page, where it is, its mode and (for a standard page) the conversion. */
  const pageRows = (scope: PageScope, mode: HyperDocumentMode): HyperBotsCardRow[] => [
    row('Page', hyperBotsCoreIsolate(clip(scope.view.name))), row('Location', scope.tree.label(scope.listed)), row('Mode', HYPER_DOCUMENT_MODE_META[mode].label),
    ...(scope.stored.legacy ? [row('Format', `A standard page: saving converts it to a ${HYPER_DOCUMENT_MODE_META[mode].label} page, as editing it in HyperTask does.`, { tone: 'warning' as const })] : []),
    ...(scope.shown.preservedBlocks.length ? [row('Kept as is', `${plural(scope.shown.preservedBlocks.length, 'block')} this editor cannot show (${[...new Set(scope.shown.preservedBlocks.map(block => block.type.replace(/_/g, ' ')))].join(', ')}).`)] : []),
  ];
  /** Saves `next` through the shared writer, based on the version this change was computed from. */
  const save = async (scope: PageScope, next: HyperDocumentPayload) => {
    await scope.core.pin();
    let result: Awaited<ReturnType<typeof hyperDocumentWrite>>;
    try {
      result = await hyperDocumentWrite(context.request, { documentId: scope.view.id, payload: fitsPayload(next), base: scope.version, refuseLocked: true });
    } catch (error) {
      if (error instanceof HyperDocumentLockedError) {
        throw new HyperBotsToolError('refused', 'The page was locked before the change was applied. Nothing was written. Unlock it (hypertask_set_page_lock) before changing it.');
      }
      throw new HyperBotsToolError('transport', `The page could not be saved: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (result.status === 'conflict') {
      throw new HyperBotsToolError('refused', 'The page changed while this change was being saved (someone may be editing it). Nothing was written. Read it again with hypertask_read_doc_page and retry.');
    }
    const saved = { viewId: scope.view.id, title: clip(scope.view.name || 'Untitled'), path: scope.tree.path(scope.listed), mode: next.mode,
      contentLength: hyperDocumentModeContent(next).length, version: result.fingerprint, ...(scope.stored.legacy && { converted: true }) };
    // The content is committed. The page's own mode choice lives in the view; keep it in step as the editor's mode
    // switch does. A failure here (or a cancel) does not undo the content, so it is reported as a partial success.
    const extra = hyperDocumentViewExtra(scope.view);
    if (extra.mode !== next.mode || extra.markdownView !== next.markdownView) {
      try {
        await scope.core.writeVoid('UpdateView', UpdateViewPayloadPBSchema, {
          viewId: scope.view.id, oneOfExtra: { case: 'extra', value: hyperMergeDocumentViewExtra(scope.view, { mode: next.mode, markdownView: next.markdownView }) },
        });
      } catch (error) {
        return { ...saved, partial: true, warning: `The content was saved (version ${result.fingerprint}), but the page's ${HYPER_DOCUMENT_MODE_META[next.mode].label} mode setting was not updated (${error instanceof Error ? error.message : String(error)}); the page may open in its previous mode until it is switched.` };
      }
    }
    return saved;
  };
  /** What an approval of a content change covers: the page, its stored version and revision, the result and the card. */
  const changeFingerprint = (kind: string, scope: PageScope, next: HyperDocumentPayload, card: HyperBotsCardRow[]) =>
    hyperBotsCoreFingerprint([context.userKey, scope.tree.workspaceId, kind, scope.view.id, scope.view.name, scope.view.parentViewId,
      scope.version, scope.revision, hyperDocumentFingerprint(next), card]);

  // Each write has one scope: it resolves the page, the new content, the approval card and the fingerprint, used by
  // both bind (when proposed and again before running) and run (which verifies the approved fingerprint first).
  const editScope = async (args: EditArgs, signal: AbortSignal) => {
    const scope = await pageScope(args.viewId, signal);
    writable(scope, args.version);
    const current = scope.payload;
    let next: HyperDocumentPayload;
    if (args.content !== undefined) {
      const mode = args.mode ?? current.mode;
      validate(mode, args.content);
      next = fitsPayload(hyperDocumentSetModeContent(hyperDocumentSwitchMode(current, mode), mode, fits(args.content)));
    } else {
      // Against the complete content: a long standard page is never cut before the edit.
      const edited = fits(hyperBotsCoreApplyEdits(hyperDocumentModeContent(current), args.edits!));
      validate(current.mode, edited);
      next = fitsPayload(hyperDocumentSetModeContent(current, current.mode, edited));
    }
    const before = hyperDocumentModeContent(current).length;
    const card = [...pageRows(scope, next.mode),
      ...(args.content !== undefined
        ? [row('Action', `Replace all content (${plural(before, 'character')} now)`, { tone: 'warning' as const }), row('New content', clip(args.content.trim(), 600) || '(Empty)', { long: true })]
        : [row('Action', `Edit content (${plural(args.edits!.length, 'change')})`), row('Changes', editsPreview(args.edits!), { long: true })])];
    const fingerprint = changeFingerprint('edit-doc', scope, next, card);
    return { scope, next, fingerprint, binding: { destination: scope.tree.label(scope.listed), fingerprint, card } };
  };
  const appendScope = async (args: AppendArgs, signal: AbortSignal) => {
    const scope = await pageScope(args.viewId, signal);
    writable(scope, args.version);
    const current = scope.payload, existing = hyperDocumentModeContent(current);
    // Merging OpenUI statements replaces every statement the section names again, root included, so "adding" to a
    // dashboard would replace it. An interactive page with content changes only through explicit edits.
    if (current.mode === 'interactive' && existing.trim()) {
      throw new HyperBotsToolError('refused', 'Interactive pages cannot be appended to: OpenUI statements that reuse a name (root included) replace the existing ones, so the dashboard would be replaced. Use hypertask_edit_doc_page with edits: add the new statements and add their names to root.');
    }
    const merged = !existing.trim() ? args.content : `${existing.trimEnd()}\n\n${args.content}`;
    validate(current.mode, merged);
    const next = fitsPayload(hyperDocumentSetModeContent(current, current.mode, fits(merged)));
    const card = [...pageRows(scope, next.mode), row('Action', existing.trim() ? 'Add a section at the end' : 'Add the first content to an empty page'),
      row('New section', clip(args.content.trim(), 600), { long: true })];
    const fingerprint = changeFingerprint('append-doc', scope, next, card);
    return { scope, next, fingerprint, binding: { destination: scope.tree.label(scope.listed), fingerprint, card } };
  };
  const createScope = async (args: z.output<typeof createArgs>, signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    const tree = await loadTree(core);
    const parent = tree.page(args.parentId);
    if (isLocked(parent)) throw new HyperBotsToolError('refused', 'The parent page is locked. Unlock it before adding pages to it.');
    validate(args.mode, args.content);
    const markdownView = args.markdownView ?? (args.mode === 'markdown' && args.content.trim() ? 'rendered' : 'plain');
    const payload = hyperDocumentSetModeContent(hyperDocumentDefaultPayload(args.mode, { markdownView }), args.mode, args.content);
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, tree.workspaceId, 'create-doc', parent.id, parent.parentViewId, args.title, args.icon, hyperDocumentFingerprint(payload)]);
    const card = [row('Title', hyperBotsCoreIsolate(args.title)), row('Inside', tree.label(parent)), row('Mode', HYPER_DOCUMENT_MODE_META[args.mode].label),
      ...(args.icon ? [row('Icon', args.icon)] : []), ...(args.content.trim() ? [row('Content', clip(args.content.trim(), 600), { long: true })] : [])];
    return { core, tree, parent, payload, fingerprint, binding: { destination: tree.label(parent), fingerprint, card } };
  };

  return [
    hyperBotsCoreTool('hypertask_read_doc_page', readArgs,
      'Read a document page’s content in its editor mode (Markdown, HTML or OpenUI Lang; contentField names the field) with its version for later edits. Long pages come in parts: call again with offset = nextOffset until it is null. Or pass guideSection to read the page authoring guide.',
      args => args.guideSection !== undefined ? 'Read page authoring guide' : 'Read a document page',
      async (args, signal, approved) => {
        if (args.guideSection !== undefined) {
          const sections = hyperBotsProjectDocumentGuideSections();
          const section = sections.find(item => item.section === args.guideSection);
          if (!section) throw new HyperBotsToolError('args', `Unknown guide section. Use one of: ${sections.map(item => item.section).join(', ')}.`);
          hyperBotsCoreVerify(approved, workspaceFingerprint(await hyperBotsCoreEvents(context, signal).pin()));
          return { guideSection: section.section, covers: section.covers, text: section.text, nextSection: sections[sections.indexOf(section) + 1]?.section ?? null };
        }
        const scope = await pageScope(args.viewId!, signal);
        hyperBotsCoreVerify(approved, workspaceFingerprint(scope.tree.workspaceId));
        const { payload } = scope, source = hyperDocumentModeContent(payload), field = CONTENT_FIELD[payload.mode];
        const part = hyperBotsTextPart(source, args.offset ?? 0, args.maxChars ?? READ_MAX);
        const whole = part.offset === 0 && part.nextOffset === null;
        // The rendered text only accompanies a page read whole in one small part, so the result stays under the cap.
        const plainText = whole && payload.mode !== 'markdown' && payload.mode !== 'richtext' ? hyperDocumentPlainText(payload) : '';
        const kept = scope.shown.preservedBlocks;
        return {
          viewId: scope.view.id, title: clip(scope.view.name || 'Untitled'), path: scope.tree.path(scope.listed), mode: payload.mode, markdownView: payload.markdownView,
          version: scope.version, contentField: field, [field]: part.text, contentLength: source.length, offset: part.offset, nextOffset: part.nextOffset,
          ...(part.nextOffset !== null && { truncated: `Characters ${part.offset}-${part.end} of ${source.length}. Call again with offset ${part.nextOffset} for the rest; change part of it with hypertask_edit_doc_page edits.` }),
          ...(plainText && JSON.stringify(plainText).length + JSON.stringify(part.text).length <= READ_MAX + 2_000 && { plainText }),
          ...(scope.stored.legacy && { standardPage: 'A standard page shown as Markdown; the first change converts it, as editing it in HyperTask does.' }),
          ...(scope.shown.clipped && { tooLong: `This page converts to ${source.length} characters; a HyperDocument page holds at most ${HYPER_DOCUMENT_MAX_CONTENT}. A change that leaves it longer is refused: shorten it with edits first.` }),
          ...(kept.length && { keptBlocks: { count: kept.length, types: [...new Set(kept.map(block => block.type))].slice(0, 10), note: 'Blocks this editor cannot show; changes keep them as they are.' } }),
          ...(scope.stored.unsupported && { readOnly: 'Saved by a newer HyperTask version; it cannot be changed here.' }),
          ...(isLocked(scope.listed) && { locked: true }),
        };
      }, { bind: bindWorkspace }),
    hyperBotsCoreTool('hypertask_create_doc_page', createArgs,
      'Create a document page inside any space or page (IDs from hypertask_list_pages). Modes: markdown, richtext, html, interactive (OpenUI Lang; read the guide with hypertask_read_doc_page guideSection first). Optional emoji icon.',
      args => `Create ${HYPER_DOCUMENT_MODE_META[args.mode].shortLabel} page “⁨${args.title}⁩”`,
      async (args, signal, approved) => {
        const { core, tree, parent, payload, fingerprint } = await createScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        const created = await core.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, {
          parentViewId: parent.id, name: args.title, layout: ViewLayoutPB.Document, setAsCurrent: false, oneOfViewId: { case: 'viewId', value: randomUUID() },
          initialData: toBinary(DocumentDataPBSchema, buildHyperDocumentInitialData(payload)),
          oneOfExtra: { case: 'extra', value: JSON.stringify({ [HYPER_DOCUMENT_EXTRA_VERSION_KEY]: 1, [HYPER_DOCUMENT_EXTRA_MODE_KEY]: payload.mode, [HYPER_DOCUMENT_EXTRA_MARKDOWN_VIEW_KEY]: payload.markdownView }) },
        });
        let version: string | undefined;
        let note: string | undefined;
        try {
          // CreateView stored the content (initialData). Only a core that started a default page instead gets it
          // written, and only while that page is still pristine: the owner may already be typing in the new page,
          // and the write is based on the version read here, so it never replaces their change.
          try {
            await core.pin();
            const read = readHyperDocument(await core.read('OpenDocument', DocumentDataPBSchema, OpenDocumentPayloadPBSchema, { documentId: created.id }));
            if (hyperDocumentPayloadsEqual(read.payload, payload) && !read.clipped) version = read.fingerprint;
            else if (read.legacy && hyperDocumentIsEmpty(read.payload) && !read.preservedBlocks.length) {
              await core.pin();
              const saved = await hyperDocumentWrite(context.request, { documentId: created.id, payload, base: read.fingerprint });
              if (saved.status === 'saved') version = saved.fingerprint;
              else note = 'The page was changed by someone else right after it was created, so its content was not written over that change.';
            } else note = 'The page was changed by someone else right after it was created; that change was kept.';
          } finally {
            await core.writeVoid('CloseDocument', CloseDocumentPayloadPBSchema, { documentId: created.id }).catch(() => undefined);
          }
          if (args.icon) await core.writeVoid('UpdateViewIcon', UpdateViewIconPayloadPBSchema, { viewId: created.id, oneOfIcon: { case: 'icon', value: { ty: ViewIconTypePB.Emoji, value: args.icon } } });
        } catch (error) {
          throw new HyperBotsToolError(error instanceof HyperBotsToolError ? error.kind : 'transport',
            `Page ${created.id} was created, but its content or icon could not be confirmed: ${error instanceof Error ? error.message : String(error)}`);
        }
        return { viewId: created.id, title: clip(created.name || args.title), mode: payload.mode, parentId: parent.id, path: `${tree.path(parent)} / ${clip(created.name || args.title)}`,
          contentLength: hyperDocumentModeContent(payload).length, ...(version && { version }), ...(note && { note }) };
      }, { bind: async (args, signal) => (await createScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_append_doc_page', appendArgs,
      'Add a section at the end of a document page, in the page’s mode. Existing text is not changed. Interactive pages with content cannot be appended to (use hypertask_edit_doc_page).',
      () => 'Add a section to a document page',
      async (args, signal, approved) => {
        const { scope, next, fingerprint } = await appendScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        return save(scope, next);
      }, { bind: async (args, signal) => (await appendScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_edit_doc_page', editArgs,
      'Change a document page’s existing content: edits (exact find/replace pairs against the source hypertask_read_doc_page returned, each matching once), or content to rewrite the whole page (pass version; optional mode). Open pages update live.',
      args => args.content !== undefined ? 'Rewrite a document page' : 'Edit a document page',
      async (args, signal, approved) => {
        const { scope, next, fingerprint } = await editScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        return save(scope, next);
      }, { bind: async (args, signal) => (await editScope(args, signal)).binding }),
  ];
};

export const hyperBotsCoreDocumentsTools: HyperBotsCoreFactory = hyperBotsCoreDocumentsWith(HYPER_BOTS_PROJECT_DOCUMENT_OPENUI);
