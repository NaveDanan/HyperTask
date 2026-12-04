// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { hyperDocumentBlockText, hyperDocumentPlainText, hyperDocumentViewExtra, readHyperDocument } from '@shared/HyperDocumentModel';
import { hyperIsGeneralProject, hyperTaskViewExtra } from '@shared/HyperTaskView';
import { DatabaseIdPBSchema, DatabaseViewIdPBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { DatabaseExportDataPBSchema } from '@shared/protobuf/hyper-database2/share_entities_pb';
import { DocumentDataPBSchema, OpenDocumentPayloadPBSchema, type DocumentDataPB } from '@shared/protobuf/hyper-document/entities_pb';
import { RepeatedViewPBSchema, ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import {
  hyperBotsCoreEvents, hyperBotsCoreFingerprint, hyperBotsCoreId, hyperBotsCoreLine, hyperBotsCoreTool, hyperBotsCoreVerify, hyperBotsCoreWorkspaceBinding,
  type HyperBotsCoreContext, type HyperBotsCoreFactory,
} from './HyperBotsCoreKit';
import { Tree, hyperBotsCoreLayout } from './HyperBotsCoreWorkspace';
import type { HyperBotsProjectCore } from './HyperBotsProjectCore';
import { HyperBotsToolError, type HyperBotsBinding } from './HyperBotsRuntime';

/*
 * Core domain "search" (catalog: src/shared/HyperBotsCoreSearch.ts): one search over the current workspace's page
 * titles, document text and database rows.
 *
 * It does not use the core's StreamSearch (what the command palette uses, src/renderer/features/search): that search
 * keeps one "current search" for the whole app, so a bot search would cancel the owner's palette search (and the other
 * way round); it streams to a renderer port; its local index returns only the top 10 documents with no snippet and no
 * database rows. Instead it reads what the owner can open, through the same core events, pinned to the account and
 * workspace: the page tree (GetAllViews), each document page as the page opens it (GetDocumentData + readHyperDocument,
 * so standard and HyperDocument pages read alike, their whole text) and each database once (ExportRawDatabaseData: row
 * IDs and cells in one call). Budgets bound the work, every core read is raced with the time left and the cancel signal
 * (a late reply is ignored), and the result says what they cut short.
 *
 * Paging: each search keeps its result list as a snapshot under a random ID, owned by the account, workspace and bot
 * that ran it, and nextCursor is an opaque token for the next position in that snapshot. A cursor only continues the
 * search that issued it, for the same owner (another bot, account or workspace is refused, and another search makes its
 * own snapshot), it expires after CURSOR_MS of disuse with an explicit error, and every page after the first
 * re-reads the items it returns: an item that no longer matches is left out (and counted), the others carry current
 * titles and snippets.
 */

export const HYPER_BOTS_SEARCH_SOURCES = ['titles', 'documents', 'rows'] as const;
type Source = typeof HYPER_BOTS_SEARCH_SOURCES[number];

/** Work budgets for one search. Exported for tests. */
export const HYPER_BOTS_SEARCH_LIMITS = { documents: 1_500, databases: 200, rowsPerDatabase: 10_000, databaseBytes: 25_000_000, millis: 15_000, parallel: 6 };
const RESULT_MAX = 18_000;
const SNIPPET = 180;
/** How long an unused search snapshot (and its cursors) stays available, and how many are kept. */
const CURSOR_MS = 10 * 60_000;
const SNAPSHOTS = 20;
/** The most different words a query may have; a longer query is refused rather than cut. */
export const HYPER_BOTS_SEARCH_MAX_TERMS = 12;
const CURSOR = /^[0-9a-f]{24}\.[0-9a-z]{1,8}$/;

const viewId = hyperBotsCoreId('Page or space ID from hypertask_list_pages or another HyperTask tool.');
const searchArgs = z.strictObject({
  query: hyperBotsCoreLine(200)
    .refine(query => hyperBotsSearchTerms(query).length <= HYPER_BOTS_SEARCH_MAX_TERMS, `Use at most ${HYPER_BOTS_SEARCH_MAX_TERMS} different words.`)
    .describe(`Words to find, case-insensitive; every word must appear (at most ${HYPER_BOTS_SEARCH_MAX_TERMS} words).`),
  sources: z.array(z.enum(HYPER_BOTS_SEARCH_SOURCES)).min(1).max(3).optional()
    .describe('Where to look (default all): titles = page names, documents = text of document pages, rows = database row cells.'),
  parentId: viewId.optional().describe('Only search inside this page or space.'),
  cursor: z.string().regex(CURSOR, 'Pass nextCursor from the previous result of this search.').optional()
    .describe('nextCursor from the previous result of the same search (same query, sources and parentId), for its next page. Expires after 10 minutes unused.'),
  limit: z.int().min(1).max(25).optional().describe('Results per page (default 15, maximum 25).'),
});

export interface HyperBotsSearchHit {
  type: 'page' | 'row';
  /** Page ID, or row ID for a row. */
  id: string;
  /** The page, or the database view the row was found through. */
  viewId: string;
  title: string;
  path: string;
  layout?: string;
  matched: Array<'title' | 'content' | 'cell'>;
  field?: string;
  snippet?: string;
  databaseId?: string;
  /** On a later page: the item could not be re-read, so it is shown as found, without its old snippet. */
  unchecked?: true;
  score: number;
  order: number;
}

const fold = (text: string) => text.normalize('NFKC').toLocaleLowerCase();
const clip = (text: string, max: number) => text.length > max ? text.slice(0, max) + '…' : text;
const isSpace = (view: ViewPB) => hyperTaskViewExtra(view)?.is_space === true;

/** The query's words, folded and de-duplicated (the schema refuses more than HYPER_BOTS_SEARCH_MAX_TERMS). */
export function hyperBotsSearchTerms(query: string): string[] {
  return [...new Set(fold(query).split(/\s+/).filter(Boolean))];
}

/** A read that ran past the search's deadline; its reply, if it ever comes, is ignored. */
class SearchTimeLimit extends Error {}
const cancelled = () => new HyperBotsToolError('refused', 'The search was cancelled.');
const isCancel = (error: unknown) => error instanceof HyperBotsToolError && /cancelled/.test(error.message);

/** `work`, unless the deadline passes (SearchTimeLimit) or the search is cancelled first. */
function bounded<T>(work: Promise<T>, deadline: number, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(cancelled());
  const left = deadline - Date.now();
  if (left <= 0) return Promise.reject(new SearchTimeLimit());
  return new Promise<T>((resolve, reject) => {
    const finish = (settle: () => void) => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); settle(); };
    const onAbort = () => finish(() => reject(cancelled()));
    const timer = setTimeout(() => finish(() => reject(new SearchTimeLimit())), left);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(value => finish(() => resolve(value)), (error: unknown) => finish(() => reject(error)));
  });
}

/** Everything a document page shows, in full: its content in every mode it opens in, and the blocks kept as they are. */
function documentText(doc: DocumentDataPB, view: ViewPB): string {
  const read = readHyperDocument(doc, hyperDocumentViewExtra(view));
  return [hyperDocumentPlainText(read.full, Infinity), ...read.preservedBlocks.map(block => hyperDocumentBlockText(doc, block.id))].join('\n');
}

/** 0 when `text` misses a word; otherwise higher for an exact text, then the whole phrase, then the words apart. */
function matchScore(text: string, phrase: string, terms: readonly string[]): number {
  const folded = fold(text);
  if (!terms.every(term => folded.includes(term))) return 0;
  if (folded.trim() === phrase) return 3;
  return folded.includes(phrase) ? 2 : 1;
}

/** A short excerpt of `text` around the first match, on one line. */
export function hyperBotsSearchSnippet(text: string, phrase: string, terms: readonly string[]): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const folded = fold(flat);
  // NFKC can change lengths; when it did, fall back to the start rather than a shifted window.
  const aligned = folded.length === flat.length;
  let at = aligned ? folded.indexOf(phrase) : -1;
  if (at < 0 && aligned) at = Math.max(0, ...terms.map(term => folded.indexOf(term)).filter(index => index >= 0).slice(0, 1));
  const start = Math.max(0, at - 60);
  const end = Math.min(flat.length, start + SNIPPET);
  return (start > 0 ? '…' : '') + flat.slice(start, end) + (end < flat.length ? '…' : '');
}

// ---- Database rows from ExportRawDatabaseData (collab-database DatabaseData as JSON) ----

const RawField = z.object({
  id: z.string(), name: z.string().catch(''), field_type: z.number().catch(-1), is_primary: z.boolean().catch(false),
  type_options: z.record(z.string(), z.record(z.string(), z.unknown())).catch({}),
});
const RawDatabase = z.object({
  database_id: z.string(),
  fields: z.array(RawField).catch([]),
  rows: z.array(z.object({ id: z.string(), cells: z.record(z.string(), z.record(z.string(), z.unknown())).catch({}) })).catch([]),
});
type RawField = z.output<typeof RawField>;

const TEXT_FIELDS = new Set([0, 1, 6, 11, 12]); // RichText, Number, URL, Summary, Translate
const SELECT_FIELDS = new Set([3, 4]); // SingleSelect, MultiSelect

function selectOptions(field: RawField): Map<string, string> {
  const options = new Map<string, string>();
  const raw = field.type_options[String(field.field_type)];
  let parsed: unknown = raw;
  if (typeof raw?.content === 'string') { try { parsed = JSON.parse(raw.content); } catch { return options; } }
  const list = (parsed as { options?: unknown } | undefined)?.options;
  if (Array.isArray(list)) for (const option of list) {
    if (option && typeof option === 'object' && typeof (option as { id?: unknown }).id === 'string') options.set((option as { id: string }).id, String((option as { name?: unknown }).name ?? ''));
  }
  return options;
}

/** The searchable text of every row: its title (primary field) and its text and select cells. Exported for tests. */
export function hyperBotsSearchRows(json: string) {
  const parsed = RawDatabase.safeParse(JSON.parse(json));
  if (!parsed.success) throw new Error('Unexpected database data.');
  const { fields, rows, database_id: databaseId } = parsed.data;
  const primary = fields.find(field => field.is_primary) ?? fields.find(field => field.field_type === 0);
  const searchable = fields.filter(field => TEXT_FIELDS.has(field.field_type) || SELECT_FIELDS.has(field.field_type));
  const options = new Map(searchable.filter(field => SELECT_FIELDS.has(field.field_type)).map(field => [field.id, selectOptions(field)]));
  const text = (field: RawField, cell: Record<string, unknown> | undefined): string => {
    const data = cell?.data;
    if (SELECT_FIELDS.has(field.field_type)) return String(data ?? '').split(',').map(id => options.get(field.id)?.get(id.trim()) ?? '').filter(Boolean).join(', ');
    return typeof data === 'string' ? data : typeof data === 'number' ? String(data) : '';
  };
  return {
    databaseId,
    total: rows.length,
    rows: rows.map(row => ({
      id: row.id,
      title: primary ? text(primary, row.cells[primary.id]) : '',
      cells: searchable.map(field => ({ field: field.name || 'Untitled field', primary: field.id === primary?.id, text: text(field, row.cells[field.id]) })).filter(cell => cell.text),
    })),
  };
}

export const hyperBotsCoreSearchTools: HyperBotsCoreFactory = (context: HyperBotsCoreContext) => {
  /** Search snapshots by ID: the result list of one search, for its cursors, with its owner (account, workspace, bot). */
  const snapshots = new Map<string, { at: number; owner: string; key: string; hits: HyperBotsSearchHit[]; coverage: Record<string, unknown> }>();
  type Read = <T>(work: Promise<T>) => Promise<T>;
  /** A database's rows, or null when its export is over the byte budget (counted in UTF-8, as the core sends it). */
  const exportRows = async (core: HyperBotsProjectCore, view: ViewPB, read: Read) => {
    const { data } = await read(core.read('ExportRawDatabaseData', DatabaseExportDataPBSchema, DatabaseViewIdPBSchema, { value: view.id }));
    if (Buffer.byteLength(data, 'utf8') > HYPER_BOTS_SEARCH_LIMITS.databaseBytes) return null;
    return hyperBotsSearchRows(data);
  };
  /**
   * The current state of snapshot hits about to be returned again: null when an item is gone or no longer matches what
   * it matched, otherwise the hit with today's title, path and snippet (`unchecked` when it could not be re-read).
   */
  async function recheck(core: HyperBotsProjectCore, tree: Tree, hits: readonly HyperBotsSearchHit[], args: z.output<typeof searchArgs>, read: Read) {
    const terms = hyperBotsSearchTerms(args.query), phrase = terms.join(' ');
    const views = new Map(tree.ordered('').map(({ view }) => [view.id, view]));
    const unchecked = (hit: HyperBotsSearchHit): HyperBotsSearchHit => { const { snippet: _snippet, ...rest } = hit; return { ...rest, unchecked: true }; };
    const databases = new Map<string, Promise<ReturnType<typeof hyperBotsSearchRows> | null>>();
    return await Promise.all(hits.map(async (hit): Promise<HyperBotsSearchHit | null> => {
      const view = views.get(hit.viewId);
      if (!view) return null;
      const path = clip(tree.path(view), 160);
      if (hit.type === 'page') {
        const title = hit.matched.includes('title') && matchScore(view.name, phrase, terms) > 0;
        let content = false, snippet: string | undefined;
        if (hit.matched.includes('content')) {
          try {
            const text = documentText(await read(core.read('GetDocumentData', DocumentDataPBSchema, OpenDocumentPayloadPBSchema, { documentId: view.id })), view);
            content = matchScore(text, phrase, terms) > 0;
            if (content) snippet = hyperBotsSearchSnippet(text, phrase, terms);
          } catch (error) {
            if (isCancel(error)) throw error;
            return unchecked({ ...hit, title: clip(view.name || 'Untitled', 120), path });
          }
        }
        if (!title && !content) return null;
        const { snippet: _old, ...rest } = hit;
        return { ...rest, title: clip(view.name || 'Untitled', 120), path, matched: [...(title ? ['title' as const] : []), ...(content ? ['content' as const] : [])], ...(snippet && { snippet }) };
      }
      let rows = databases.get(view.id);
      if (!rows) databases.set(view.id, rows = exportRows(core, view, read));
      let database: Awaited<typeof rows>;
      try { database = await rows; } catch (error) {
        if (isCancel(error)) throw error;
        return unchecked({ ...hit, path });
      }
      if (!database) return unchecked({ ...hit, path });
      const row = database.rows.find(item => item.id === hit.id);
      if (!row || !matchScore(row.cells.map(cell => cell.text).join('\n'), phrase, terms)) return null;
      const cell = row.cells.find(item => matchScore(item.text, phrase, terms)) ?? row.cells.find(item => terms.some(term => fold(item.text).includes(term)));
      const { field: _field, snippet: _snippet, ...rest } = hit;
      return { ...rest, title: clip(row.title || 'Untitled', 120), path, ...(cell && { field: clip(cell.field, 60), snippet: hyperBotsSearchSnippet(cell.text, phrase, terms) }) };
    }));
  }
  const workspaceFingerprint = (workspaceId: string) => hyperBotsCoreFingerprint([context.userKey, workspaceId]);
  /** Reads are bound to the account and workspace (shown by name), as in every core domain. */
  const bindWorkspace = (_: unknown, signal: AbortSignal): Promise<HyperBotsBinding> => hyperBotsCoreWorkspaceBinding(context, signal);

  async function search(core: HyperBotsProjectCore, tree: Tree, args: z.output<typeof searchArgs>, signal: AbortSignal, deadline: number) {
    const sources = new Set<Source>(args.sources ?? HYPER_BOTS_SEARCH_SOURCES);
    const terms = hyperBotsSearchTerms(args.query), phrase = terms.join(' ');
    if (args.parentId !== undefined) tree.page(args.parentId);
    const scoped = tree.ordered(args.parentId ?? '').map(({ view }) => view);
    const order = new Map(scoped.map((view, index) => [view.id, index]));
    const coverage = { documents: 0, databases: 0, rows: 0, unreadable: 0 } as Record<string, number>;
    const skipped: string[] = [];
    const pages = new Map<string, HyperBotsSearchHit>();
    const rows: HyperBotsSearchHit[] = [];
    const pageHit = (view: ViewPB, score: number, match: 'title' | 'content', snippet?: string) => {
      const hit = pages.get(view.id) ?? { type: 'page' as const, id: view.id, viewId: view.id, title: clip(view.name || 'Untitled', 120), path: clip(tree.path(view), 160),
        layout: isSpace(view) ? 'space' : hyperBotsCoreLayout(view), matched: [], score: 0, order: order.get(view.id) ?? 0 };
      hit.matched.push(match);
      hit.score += score;
      if (snippet) hit.snippet = snippet;
      pages.set(view.id, hit);
    };
    const read = <T>(work: Promise<T>) => bounded(work, deadline, signal);
    /** Runs `work` over `items` a few at a time until the deadline; returns how many were not reached (or timed out). */
    const each = async <T>(items: readonly T[], work: (item: T) => Promise<void>) => {
      let next = 0, timedOut = 0;
      const worker = async () => {
        while (next < items.length && Date.now() < deadline && !signal.aborted) {
          try { await work(items[next++]!); } catch (error) {
            if (!(error instanceof SearchTimeLimit)) throw error;
            timedOut++;
          }
        }
      };
      await Promise.all(Array.from({ length: HYPER_BOTS_SEARCH_LIMITS.parallel }, worker));
      if (signal.aborted) throw cancelled();
      return items.length - next + timedOut;
    };

    if (sources.has('titles')) for (const view of scoped) {
      const score = matchScore(view.name, phrase, terms);
      if (score) pageHit(view, 10 * score, 'title');
    }

    if (sources.has('documents')) {
      const documents = scoped.filter(view => view.layout === ViewLayoutPB.Document && !isSpace(view) && !hyperIsGeneralProject(view));
      const reached = documents.slice(0, HYPER_BOTS_SEARCH_LIMITS.documents);
      if (documents.length > reached.length) skipped.push(`${documents.length - reached.length} document pages beyond the first ${reached.length}`);
      const left = await each(reached, async view => {
        try {
          const text = documentText(await read(core.read('GetDocumentData', DocumentDataPBSchema, OpenDocumentPayloadPBSchema, { documentId: view.id })), view);
          coverage.documents!++;
          const score = matchScore(text, phrase, terms);
          if (score) pageHit(view, 4 * score, 'content', hyperBotsSearchSnippet(text, phrase, terms));
        } catch (error) {
          if (error instanceof SearchTimeLimit || isCancel(error)) throw error;
          coverage.unreadable!++;
        }
      });
      if (left) skipped.push(`${left} document pages (time limit)`);
    }

    if (sources.has('rows')) {
      // A database can have several views (grid, board, calendar); search it once, through its first view in the tree.
      const views = scoped.filter(view => [ViewLayoutPB.Grid, ViewLayoutPB.Board, ViewLayoutPB.Calendar].includes(view.layout));
      const databases = new Map<string, ViewPB>();
      const unmapped = await each(views, async view => {
        try {
          const { value } = await read(core.read('GetDatabaseId', DatabaseIdPBSchema, DatabaseViewIdPBSchema, { value: view.id }));
          if (value && (!databases.has(value) || order.get(view.id)! < order.get(databases.get(value)!.id)!)) databases.set(value, view);
        } catch (error) {
          if (error instanceof SearchTimeLimit || isCancel(error)) throw error;
          coverage.unreadable!++;
        }
      });
      const list = [...databases.values()].sort((a, b) => order.get(a.id)! - order.get(b.id)!);
      const reached = list.slice(0, HYPER_BOTS_SEARCH_LIMITS.databases);
      if (list.length > reached.length) skipped.push(`${list.length - reached.length} databases beyond the first ${reached.length}`);
      const left = await each(reached, async view => {
        try {
          const database = await exportRows(core, view, read);
          if (!database) { skipped.push(`database “${clip(view.name, 60)}” (too large)`); return; }
          coverage.databases!++;
          const scanned = database.rows.slice(0, HYPER_BOTS_SEARCH_LIMITS.rowsPerDatabase);
          if (database.rows.length > scanned.length) skipped.push(`${database.rows.length - scanned.length} rows of “${clip(view.name, 60)}”`);
          coverage.rows! += scanned.length;
          for (const row of scanned) {
            const score = matchScore(row.cells.map(cell => cell.text).join('\n'), phrase, terms);
            if (!score) continue;
            const cell = row.cells.find(item => matchScore(item.text, phrase, terms)) ?? row.cells.find(item => terms.some(term => fold(item.text).includes(term)));
            rows.push({ type: 'row', id: row.id, viewId: view.id, databaseId: database.databaseId, title: clip(row.title || 'Untitled', 120), path: clip(tree.path(view), 160),
              matched: ['cell'], ...(cell && { field: clip(cell.field, 60), snippet: hyperBotsSearchSnippet(cell.text, phrase, terms) }),
              score: (cell?.primary ? 6 : 3) * score, order: order.get(view.id) ?? 0 });
          }
        } catch (error) {
          if (error instanceof SearchTimeLimit || isCancel(error)) throw error;
          coverage.unreadable!++;
        }
      });
      if (left || unmapped) skipped.push(`${left + unmapped} database views (time limit)`);
    }

    if (signal.aborted) throw cancelled();
    const hits = [...pages.values(), ...rows].sort((a, b) => b.score - a.score || a.order - b.order);
    if (!coverage.unreadable) delete coverage.unreadable;
    return { hits, coverage: { scanned: coverage, ...(skipped.length && { incomplete: `Not searched: ${skipped.slice(0, 5).join('; ')}${skipped.length > 5 ? '; …' : ''}. Narrow the search with parentId.` }) } };
  }

  return [
    hyperBotsCoreTool('hypertask_search_workspace', searchArgs,
      'Search the current workspace: page titles, document page text and database rows. Returns IDs, titles, paths and snippets, best matches first. Paged: for more, call again with the same arguments and cursor = nextCursor. Use parentId to search inside one page or space.',
      args => `Search the workspace for “⁨${args.query}⁩”`,
      async (args, signal, approved, options) => {
        const core = hyperBotsCoreEvents(context, signal);
        const workspaceId = await core.pin();
        hyperBotsCoreVerify(approved, workspaceFingerprint(workspaceId));
        // Whose search it is: the account, the workspace and the bot that ran it (the runtime passes the bot in local rooms).
        const owner = JSON.stringify([context.userKey, workspaceId, options?.botId ?? null]);
        const key = JSON.stringify([hyperBotsSearchTerms(args.query), [...new Set(args.sources ?? HYPER_BOTS_SEARCH_SOURCES)].sort(), args.parentId ?? null]);
        const now = Date.now();
        for (const [id, value] of snapshots) if (now - value.at > CURSOR_MS) snapshots.delete(id);
        let id: string, offset = 0;
        if (args.cursor !== undefined) {
          const [cursorId, position] = args.cursor.split('.') as [string, string];
          const found = snapshots.get(cursorId);
          if (!found) throw new HyperBotsToolError('args', 'This search cursor has expired (a search is kept for 10 minutes after its last use) or is unknown. Search again without cursor to start over.');
          if (found.owner !== owner) throw new HyperBotsToolError('refused', 'This cursor belongs to a search made by another bot, account or workspace. Search again without cursor.');
          if (found.key !== key) throw new HyperBotsToolError('args', 'This cursor belongs to a different search. Pass the same query, sources and parentId, or search again without cursor.');
          offset = parseInt(position, 36);
          if (!Number.isSafeInteger(offset) || offset > found.hits.length) throw new HyperBotsToolError('args', 'This search cursor is not valid. Search again without cursor.');
          id = cursorId;
        } else {
          id = randomBytes(12).toString('hex');
        }
        const deadline = Date.now() + HYPER_BOTS_SEARCH_LIMITS.millis;
        const read = <T>(work: Promise<T>) => bounded(work, deadline, signal);
        let views: ViewPB[];
        try { ({ items: views } = await read(core.read('GetAllViews', RepeatedViewPBSchema))); } catch (error) {
          if (error instanceof SearchTimeLimit) throw new HyperBotsToolError('transport', 'HyperTask did not list the workspace pages in time; nothing was searched. Try again.');
          throw error;
        }
        const tree = new Tree(workspaceId, views.filter(view => view.id !== workspaceId));
        const snapshot = args.cursor !== undefined ? snapshots.get(id)! : { at: now, owner, key, ...await search(core, tree, args, signal, deadline) };
        snapshot.at = Date.now();
        snapshots.delete(id);
        snapshots.set(id, snapshot);
        while (snapshots.size > SNAPSHOTS) snapshots.delete(snapshots.keys().next().value!);

        const candidates = snapshot.hits.slice(offset, offset + (args.limit ?? 15));
        const current = args.cursor === undefined ? candidates : await recheck(core, tree, candidates, args, read);
        await core.pin();
        // Stay well inside the runtime's result cap; what does not fit comes with the next page.
        const items: Array<Omit<HyperBotsSearchHit, 'score' | 'order'>> = [];
        let consumed = 0, changed = 0;
        for (const hit of current) {
          if (!hit) { consumed++; changed++; continue; }
          const { score: _score, order: _order, ...shown } = hit;
          items.push(shown);
          if (items.length > 1 && JSON.stringify(items).length > RESULT_MAX) { items.pop(); break; }
          consumed++;
        }
        const next = offset + consumed;
        return { query: args.query, total: snapshot.hits.length, offset, items, ...(next < snapshot.hits.length && { nextCursor: `${id}.${next.toString(36)}` }),
          ...(changed && { changedSinceSearch: `${changed} result(s) changed since this search and no longer match; they were left out.` }), ...snapshot.coverage };
      }, { bind: bindWorkspace }),
  ];
};
