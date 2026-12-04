import { z } from 'zod';
import { hyperTaskViewExtra } from '@shared/HyperTaskView';
import { UpdateViewIconPayloadPBSchema, ViewIconTypePB } from '@shared/protobuf/hyper-folder/icon_pb';
import { RepeatedTrashIdPBSchema, RepeatedTrashPBSchema, TrashIdPBSchema } from '@shared/protobuf/hyper-folder/trash_pb';
import {
  CreateViewPayloadPBSchema, DuplicateViewPayloadPBSchema, MoveNestedViewPayloadPBSchema, ReadRecentViewsPBSchema, RepeatedFavoriteViewPBSchema,
  RepeatedRecentViewPBSchema, RepeatedViewIdPBSchema, RepeatedViewPBSchema, UpdateRecentViewPayloadPBSchema, UpdateViewPayloadPBSchema,
  ViewIdPBSchema, ViewLayoutPB, ViewPBSchema, type ViewPB,
} from '@shared/protobuf/hyper-folder/view_pb';
import type { HyperBotsCardRow } from '@shared/HyperBots';
import {
  hyperBotsCoreEmoji, hyperBotsCoreEvents, hyperBotsCoreFingerprint, hyperBotsCoreId, hyperBotsCoreIsolate, hyperBotsCoreLine, hyperBotsCoreNamed, hyperBotsCorePage,
  hyperBotsCoreSlice, hyperBotsCoreTool, hyperBotsCoreVerify, hyperBotsCoreWorkspaceBinding, type HyperBotsCoreContext, type HyperBotsCoreFactory,
} from './HyperBotsCoreKit';
import type { HyperBotsProjectCore } from './HyperBotsProjectCore';
import { HyperBotsToolError, type HyperBotsBinding } from './HyperBotsRuntime';

// Core domain "workspace & pages" (catalog: src/shared/HyperBotsCoreWorkspace.ts). Uses the same folder events as the
// sidebar, page header and trash (src/renderer/features/view, sidebar, plugins/trash), pinned to the runtime's account
// and the workspace each call started in. Spaces (the workspace's top-level sections) can be listed, renamed and used as
// parents, but bots never trash, move or duplicate them.

export const HYPER_BOTS_CORE_PAGE_LAYOUTS = ['document', 'grid', 'board', 'calendar', 'gantt'] as const;
type Layout = typeof HYPER_BOTS_CORE_PAGE_LAYOUTS[number];
const LAYOUT_LABEL: Record<Layout, string> = { document: 'Document', grid: 'Grid', board: 'Kanban board', calendar: 'Calendar', gantt: 'Gantt' };
const NAME = 200;

const viewId = hyperBotsCoreId('Page ID returned by hypertask_list_pages, hypertask_get_page or another HyperTask tool.');
const trashId = hyperBotsCoreId('Trash item ID returned by hypertask_list_trash.');
const pageName = hyperBotsCoreLine(255);
const listArgs = z.strictObject({
  parentId: viewId.optional().describe('Only list pages inside this page or space.'),
  query: hyperBotsCoreLine(100).optional().describe('Only pages whose name contains this text.'),
  maxDepth: z.int().min(0).max(20).optional().describe('0 lists only top-level entries (or direct children of parentId).'),
  ...hyperBotsCorePage,
});
const viewArgs = z.strictObject({ viewId });
const createArgs = z.strictObject({
  parentId: viewId.describe('The space or page to create the page in.'),
  name: pageName, layout: z.enum(HYPER_BOTS_CORE_PAGE_LAYOUTS), icon: hyperBotsCoreEmoji.optional(),
});
const updateArgs = z.strictObject({ viewId, name: pageName.optional(), icon: hyperBotsCoreEmoji.optional() })
  .refine(args => args.name !== undefined || args.icon !== undefined, 'Give a new name or icon.');
const moveArgs = z.strictObject({
  viewId, parentId: viewId.describe('The space or page to move it into.'),
  afterViewId: viewId.optional().describe('Place it after this page of the new parent; by default it goes last.'),
});
const duplicateArgs = z.strictObject({ viewId, includeChildren: z.boolean().optional().describe('Also copy sub-pages (default true).') });
const favoriteArgs = z.strictObject({ viewId, favorite: z.boolean() });
const lockArgs = z.strictObject({ viewId, locked: z.boolean() });
const trashListArgs = z.strictObject({ query: hyperBotsCoreLine(100).optional(), ...hyperBotsCorePage });
const trashArgs = z.strictObject({ trashId });
const recentArgs = z.strictObject({ limit: z.int().min(1).max(50).optional() });

const clip = (text: string) => text.length > NAME ? text.slice(0, NAME) + '…' : text;
const fold = (text: string) => text.normalize('NFKC').toLocaleLowerCase();
/** Seconds or milliseconds since the epoch, as ISO; undefined when unset. */
function time(value: bigint): string | undefined {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const date = new Date(n < 1e11 ? n * 1000 : n);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
const isSpace = (view: ViewPB) => hyperTaskViewExtra(view)?.is_space === true;
const locked = (view: ViewPB) => view.oneOfIsLocked.value === true;
export function hyperBotsCoreLayout(view: ViewPB): Layout | 'chat' {
  switch (view.layout) {
    case ViewLayoutPB.Grid: return hyperTaskViewExtra(view)?.hyper_layout === 'gantt' ? 'gantt' : 'grid';
    case ViewLayoutPB.Board: return 'board';
    case ViewLayoutPB.Calendar: return 'calendar';
    case ViewLayoutPB.Chat: return 'chat';
    default: return 'document';
  }
}
const icon = (view: ViewPB) => view.oneOfIcon.value?.ty === ViewIconTypePB.Emoji && view.oneOfIcon.value.value ? view.oneOfIcon.value.value : undefined;

/** The current workspace's live pages (no trash, no other people's private pages), with their tree. Shared with other core domains. */
export class Tree {
  readonly byId: Map<string, ViewPB>;
  readonly children = new Map<string, ViewPB[]>();
  constructor(readonly workspaceId: string, readonly views: ViewPB[]) {
    this.byId = new Map(views.map(view => [view.id, view]));
    for (const view of views) {
      const parent = this.byId.has(view.parentViewId) ? view.parentViewId : '';
      this.children.set(parent, [...this.children.get(parent) ?? [], view]);
    }
  }
  page(id: string): ViewPB {
    const view = this.byId.get(id);
    if (!view) throw new HyperBotsToolError('refused', 'No page with that ID in the current workspace. Use an ID from hypertask_list_pages.');
    return view;
  }
  ancestors(view: ViewPB): ViewPB[] {
    const out: ViewPB[] = [], seen = new Set([view.id]);
    for (let next = this.byId.get(view.parentViewId); next && !seen.has(next.id); next = this.byId.get(next.parentViewId)) { seen.add(next.id); out.unshift(next); }
    return out;
  }
  path(view: ViewPB): string { return [...this.ancestors(view), view].map(item => clip(item.name || 'Untitled')).join(' / '); }
  label(view: ViewPB): string { return '‎' + [...this.ancestors(view), view].map(item => hyperBotsCoreIsolate(clip(item.name))).join(' / '); }
  descendants(view: ViewPB): ViewPB[] {
    const out: ViewPB[] = [], seen = new Set([view.id]);
    const walk = (id: string) => { for (const child of this.children.get(id) ?? []) if (!seen.has(child.id)) { seen.add(child.id); out.push(child); walk(child.id); } };
    walk(view.id); return out;
  }
  /** Depth-first, in the core's order. */
  ordered(rootId = '', maxDepth = Infinity): { view: ViewPB; depth: number }[] {
    const out: { view: ViewPB; depth: number }[] = [], seen = new Set<string>([rootId]);
    const walk = (id: string, depth: number) => {
      if (depth > maxDepth) return;
      for (const child of this.children.get(id) ?? []) if (!seen.has(child.id)) { seen.add(child.id); out.push({ view: child, depth }); walk(child.id, depth + 1); }
    };
    walk(rootId, 0); return out;
  }
  item(view: ViewPB, depth?: number) {
    return {
      id: view.id, name: clip(view.name), layout: hyperBotsCoreLayout(view), parentId: this.byId.has(view.parentViewId) ? view.parentViewId : null,
      ...(isSpace(view) && { space: true }), ...(icon(view) && { icon: icon(view) }), ...(locked(view) && { locked: true }), ...(view.isFavorite && { favorite: true }),
      ...(depth !== undefined && { depth }), childCount: this.children.get(view.id)?.length ?? 0,
    };
  }
}

export const hyperBotsCoreWorkspaceTools: HyperBotsCoreFactory = (context: HyperBotsCoreContext) => {
  const tree = async (core: HyperBotsProjectCore) => {
    const workspaceId = await core.pin();
    const { items } = await core.read('GetAllViews', RepeatedViewPBSchema);
    return new Tree(workspaceId, items.filter(view => view.id !== workspaceId));
  };
  const scope = async (signal: AbortSignal) => { const core = hyperBotsCoreEvents(context, signal); return { core, tree: await tree(core) }; };
  /** Reads are bound to the account and workspace (shown by name), so an approved read never runs in another workspace. */
  const workspaceFingerprint = (workspaceId: string) => hyperBotsCoreFingerprint([context.userKey, workspaceId]);
  const bindWorkspace = (_: unknown, signal: AbortSignal): Promise<HyperBotsBinding> => hyperBotsCoreWorkspaceBinding(context, signal);
  const readScope = async (signal: AbortSignal, approved?: string | null) => {
    const found = await scope(signal);
    hyperBotsCoreVerify(approved, workspaceFingerprint(found.tree.workspaceId));
    return found;
  };
  const editable = (view: ViewPB, action: string) => {
    if (locked(view)) throw new HyperBotsToolError('refused', `The page is locked. Unlock it before you ${action}.`);
  };
  const notSpace = (view: ViewPB, action: string) => {
    if (isSpace(view)) throw new HyperBotsToolError('refused', `Spaces cannot be ${action} by a bot. Choose a page inside the space.`);
  };
  const row = (label: string, value: string, extra?: Partial<HyperBotsCardRow>): HyperBotsCardRow => ({ label, value, ...extra });
  /** A page on a card: its name (escaped and isolated) and its ID, which tells same-named pages apart. */
  const named = (view: Pick<ViewPB, 'name' | 'id'>) => hyperBotsCoreNamed(clip(view.name), view.id);
  /**
   * The approval of a write: card, destination and fingerprint come from the same resolved state, and the fingerprint
   * covers every fact the card and destination show (plus `ids`, what the call acts on), so any change asks again.
   */
  const approval = (workspaceId: string, kind: string, ids: readonly unknown[], destination: string, card: HyperBotsCardRow[]) => {
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, workspaceId, kind, ids, destination, card]);
    return { fingerprint, binding: { destination, fingerprint, card } };
  };
  const trashItems = async (core: HyperBotsProjectCore) => {
    await core.pin();
    return (await core.read('ListTrashItems', RepeatedTrashPBSchema)).items;
  };
  const trashScope = async (input: { trashId: string }, signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    const workspaceId = await core.pin();
    const item = (await trashItems(core)).find(entry => entry.id === input.trashId);
    if (!item) throw new HyperBotsToolError('refused', 'That item is not in the trash. Use an ID from hypertask_list_trash.');
    return { core, item, workspaceId, ids: [item.id, item.name, String(item.modifiedTime)] };
  };

  // Each write has one scope: it resolves what the call acts on, its approval card and its fingerprint, used by both
  // bind (when proposed and again before running) and run (which verifies the approved fingerprint first).
  const createScope = async (args: z.output<typeof createArgs>, signal: AbortSignal) => {
    const { core, tree } = await scope(signal);
    const parent = tree.page(args.parentId);
    editable(parent, 'add pages to it');
    const card = [row('Name', hyperBotsCoreIsolate(args.name)), row('Layout', LAYOUT_LABEL[args.layout]), row('Inside', tree.label(parent)), ...(args.icon ? [row('Icon', args.icon)] : [])];
    const { fingerprint, binding } = approval(tree.workspaceId, 'create', [parent.id, parent.parentViewId, args.name, args.layout, args.icon], tree.label(parent), card);
    return { core, tree, parent, fingerprint, binding };
  };
  const updateScope = async (args: z.output<typeof updateArgs>, signal: AbortSignal) => {
    const { core, tree } = await scope(signal);
    const view = tree.page(args.viewId);
    editable(view, 'rename it or change its icon');
    if (args.icon !== undefined && isSpace(view)) throw new HyperBotsToolError('refused', 'Space icons are changed in the sidebar. Choose a page to set an icon.');
    const card = [row('Page', named(view)), ...(args.name !== undefined ? [row('New name', hyperBotsCoreIsolate(args.name))] : []), ...(args.icon ? [row('New icon', args.icon)] : [])];
    const { fingerprint, binding } = approval(tree.workspaceId, 'update', [view.id, view.name, view.parentViewId, icon(view), args.name, args.icon], tree.label(view), card);
    return { core, view, fingerprint, binding };
  };
  const moveScope = async (args: z.output<typeof moveArgs>, signal: AbortSignal) => {
    const { core, tree } = await scope(signal);
    const view = tree.page(args.viewId), parent = tree.page(args.parentId);
    notSpace(view, 'moved'); editable(view, 'move it');
    if (parent.id === view.id || tree.ancestors(parent).some(item => item.id === view.id)) throw new HyperBotsToolError('refused', 'A page cannot be moved into itself or one of its sub-pages.');
    editable(parent, 'move pages into it');
    if (args.afterViewId !== undefined) {
      const after = tree.page(args.afterViewId);
      if (after.parentViewId !== parent.id || after.id === view.id) throw new HyperBotsToolError('refused', 'afterViewId must be another page directly inside the new parent.');
    }
    // Without afterViewId the page goes last: after the parent's current last child (the core puts it first otherwise).
    // The sibling is resolved here once, shown on the card, bound in the fingerprint and used by the run.
    const afterId = args.afterViewId ?? (await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: parent.id })).childViews.filter(child => child.id !== view.id).at(-1)?.id;
    const after = afterId === undefined ? undefined : tree.byId.get(afterId) ?? { id: afterId, name: '' };
    const from = tree.byId.get(view.parentViewId);
    const card = [row('Page', named(view)), row('From', from ? tree.label(from) : 'Workspace'), row('To', tree.label(parent)),
      row('Position', after ? `After ${named(after)}` : 'First (the only page inside)')];
    const { fingerprint, binding } = approval(tree.workspaceId, 'move', [view.id, view.name, view.parentViewId, parent.id, parent.parentViewId, args.afterViewId, afterId], tree.label(parent), card);
    return { core, tree, view, parent, afterId, fingerprint, binding };
  };
  const duplicateScope = async (args: z.output<typeof duplicateArgs>, signal: AbortSignal) => {
    const { core, tree } = await scope(signal);
    const view = tree.page(args.viewId);
    notSpace(view, 'duplicated');
    const includeChildren = args.includeChildren ?? true;
    // The approval covers exactly the sub-pages shown; a new sub-page asks again.
    const copied = includeChildren ? tree.descendants(view) : [];
    const card = [row('Page', named(view)), row('Sub-pages', includeChildren ? `Copied (${copied.length})${copied.length ? ': ' + list(copied) : ''}` : 'Not copied', { long: copied.length > 3 })];
    const { fingerprint, binding } = approval(tree.workspaceId, 'duplicate', [view.id, view.name, view.parentViewId, includeChildren, copied.map(item => item.id).sort()], tree.label(view), card);
    return { core, tree, view, includeChildren, fingerprint, binding };
  };
  const toggleScope = (kind: 'favorite' | 'lock') => async (args: { viewId: string; favorite?: boolean; locked?: boolean }, signal: AbortSignal) => {
    const { core, tree } = await scope(signal);
    const view = tree.page(args.viewId);
    const on = kind === 'favorite' ? args.favorite! : args.locked!;
    const change = kind === 'favorite' ? (on ? 'Add to favorites' : 'Remove from favorites') : (on ? 'Lock page' : 'Unlock page');
    const card = [row('Page', named(view)), row('Change', change)];
    const { fingerprint, binding } = approval(tree.workspaceId, kind, [view.id, on], tree.label(view), card);
    return { core, view, on, fingerprint, binding };
  };
  const favoriteScope = toggleScope('favorite'), lockScope = toggleScope('lock');
  /** Names of pages, at most 10, for a card. */
  const list = (views: readonly ViewPB[]) => views.slice(0, 10).map(item => hyperBotsCoreIsolate(clip(item.name))).join(', ') + (views.length > 10 ? `, and ${views.length - 10} more` : '');
  const trashPageScope = async (args: z.output<typeof viewArgs>, signal: AbortSignal) => {
    const { core, tree } = await scope(signal);
    const view = tree.page(args.viewId);
    notSpace(view, 'moved to the trash'); editable(view, 'move it to the trash');
    const descendants = tree.descendants(view);
    // Trashing a page trashes its sub-pages: a locked sub-page is protected the same way as a locked page.
    const lockedBelow = descendants.filter(locked);
    if (lockedBelow.length) {
      throw new HyperBotsToolError('refused', `Sub-page${lockedBelow.length === 1 ? '' : 's'} ${list(lockedBelow)} ${lockedBelow.length === 1 ? 'is' : 'are'} locked. Unlock ${lockedBelow.length === 1 ? 'it' : 'them'} before you move this page to the trash.`);
    }
    // The approval covers the page and exactly the sub-pages shown (as a tree); a new sub-page asks again.
    const subtree = tree.ordered(view.id);
    const lines = subtree.slice(0, 25).map(({ view: item, depth }) => `${'  '.repeat(depth)}• ${named(item)}`);
    if (subtree.length > 25) lines.push(`… and ${subtree.length - 25} more`);
    const card = [row('Page', named(view)), row('Location', tree.label(view)),
      ...(descendants.length ? [row('Also moves to the trash', `${descendants.length} sub-page${descendants.length === 1 ? '' : 's'}:\n${lines.join('\n')}`, { tone: 'warning', long: true })] : [])];
    const { fingerprint, binding } = approval(tree.workspaceId, 'trash-page', [view.id, view.name, view.parentViewId, descendants.map(item => item.id).sort()], tree.label(view), card);
    return { core, view, descendants, fingerprint, binding };
  };
  const restoreScope = async (args: z.output<typeof trashArgs>, signal: AbortSignal) => {
    const found = await trashScope(args, signal);
    return { ...found, ...approval(found.workspaceId, 'restore', found.ids, 'HyperTask trash', [row('Page', named(found.item))]) };
  };
  const purgeScope = async (args: z.output<typeof trashArgs>, signal: AbortSignal) => {
    const found = await trashScope(args, signal);
    return { ...found, ...approval(found.workspaceId, 'purge', found.ids, 'HyperTask trash',
      [row('Page', named(found.item)), row('Permanent', 'The page and its content are deleted and cannot be restored.', { tone: 'warning' })]) };
  };

  return [
    hyperBotsCoreTool('hypertask_list_pages', listArgs,
      'List the current workspace’s spaces and pages as a tree (depth-first) with IDs, names, layouts, parents and flags. Paged: pass nextOffset as offset for more.',
      args => args.query ? `Find pages matching “${args.query}”` : 'List workspace pages',
      async (args, signal, fingerprint) => {
        const { tree } = await readScope(signal, fingerprint);
        if (args.parentId !== undefined) tree.page(args.parentId);
        const query = args.query && fold(args.query);
        const rows = tree.ordered(args.parentId ?? '', args.maxDepth ?? Infinity)
          .filter(({ view }) => !query || fold(view.name).includes(query))
          .map(({ view, depth }) => ({ ...tree.item(view, depth), ...(query && { path: tree.path(view) }) }));
        return hyperBotsCoreSlice(rows, args.offset, args.limit);
      }, { bind: bindWorkspace }),
    hyperBotsCoreTool('hypertask_get_page', viewArgs,
      'Read one page’s details: path, layout, icon, lock and favorite state, times, and its direct sub-pages in order.',
      () => 'Read page details',
      async (args, signal, fingerprint) => {
        const { core, tree } = await readScope(signal, fingerprint);
        tree.page(args.viewId);
        const view = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: args.viewId });
        return { ...tree.item(view), path: tree.path(tree.byId.get(view.id) ?? view), createdAt: time(view.createTime), lastEdited: time(view.lastEdited),
          children: view.childViews.slice(0, 200).map(child => ({ id: child.id, name: clip(child.name), layout: hyperBotsCoreLayout(child) })) };
      }, { bind: bindWorkspace }),
    hyperBotsCoreTool('hypertask_list_recent_pages', recentArgs,
      'List the pages the owner opened most recently, newest first.',
      () => 'List recent pages',
      async (args, signal, fingerprint) => {
        const { core, tree } = await readScope(signal, fingerprint);
        const { items } = await core.read('ReadRecentViews', RepeatedRecentViewPBSchema, ReadRecentViewsPBSchema, { start: 0n, limit: BigInt(args.limit ?? 20) });
        return { items: items.filter(entry => entry.item && tree.byId.has(entry.item.id)).sort((a, b) => Number(b.timestamp - a.timestamp))
          .map(entry => ({ ...tree.item(tree.byId.get(entry.item!.id)!), path: tree.path(tree.byId.get(entry.item!.id)!), viewedAt: time(entry.timestamp) })) };
      }, { bind: bindWorkspace }),
    hyperBotsCoreTool('hypertask_list_favorites', z.strictObject({}),
      'List the owner’s favorite pages.',
      () => 'List favorite pages',
      async (_, signal, fingerprint) => {
        const { core, tree } = await readScope(signal, fingerprint);
        const { items } = await core.read('ReadFavorites', RepeatedFavoriteViewPBSchema);
        return { items: items.filter(entry => entry.item && tree.byId.has(entry.item.id)).map(entry => ({ ...tree.item(tree.byId.get(entry.item!.id)!), path: tree.path(tree.byId.get(entry.item!.id)!) })) };
      }, { bind: bindWorkspace }),
    hyperBotsCoreTool('hypertask_list_trash', trashListArgs,
      'List pages in the trash with their trash IDs, for hypertask_restore_page or hypertask_delete_page_permanently. Paged.',
      () => 'List pages in the trash',
      async (args, signal, fingerprint) => {
        const core = hyperBotsCoreEvents(context, signal);
        const workspaceId = await core.pin();
        hyperBotsCoreVerify(fingerprint, workspaceFingerprint(workspaceId));
        const query = args.query && fold(args.query);
        const rows = (await trashItems(core)).filter(item => !query || fold(item.name).includes(query))
          .map(item => ({ trashId: item.id, name: clip(item.name), deletedAt: time(item.modifiedTime), createdAt: time(item.createTime) }));
        return hyperBotsCoreSlice(rows, args.offset, args.limit);
      }, { bind: bindWorkspace }),
    hyperBotsCoreTool('hypertask_open_page', viewArgs,
      'Open a page in the HyperTask window for the owner to see. It does not change the page.',
      () => 'Open a page in the app window',
      async (args, signal, fingerprint) => {
        const { tree } = await readScope(signal, fingerprint);
        const view = tree.page(args.viewId);
        if (!context.openMain) throw new HyperBotsToolError('refused', 'The HyperTask window is not available.');
        await context.openMain({ route: 'view', viewId: view.id });
        return { opened: view.id, name: clip(view.name), path: tree.path(view) };
      }, { bind: bindWorkspace }),
    hyperBotsCoreTool('hypertask_create_page', createArgs,
      `Create a page inside a space or page from hypertask_list_pages. Layouts: ${HYPER_BOTS_CORE_PAGE_LAYOUTS.join(', ')} (board is Kanban; gantt is a Gantt grid). Optional emoji icon.`,
      args => `Create ${LAYOUT_LABEL[args.layout].toLowerCase()} page “⁨${args.name}⁩”`,
      async (args, signal, approved) => {
        const { core, tree, parent, fingerprint } = await createScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        const layout = { document: ViewLayoutPB.Document, grid: ViewLayoutPB.Grid, board: ViewLayoutPB.Board, calendar: ViewLayoutPB.Calendar, gantt: ViewLayoutPB.Grid }[args.layout];
        const view = await core.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, {
          parentViewId: parent.id, name: args.name, layout, setAsCurrent: false, initialData: new Uint8Array(), meta: {},
          ...(args.layout === 'gantt' && { oneOfExtra: { case: 'extra' as const, value: JSON.stringify({ hyper_layout: 'gantt' }) } }),
        });
        let iconError: string | undefined;
        if (args.icon) {
          try { await core.writeVoid('UpdateViewIcon', UpdateViewIconPayloadPBSchema, { viewId: view.id, oneOfIcon: { case: 'icon', value: { ty: ViewIconTypePB.Emoji, value: args.icon } } }); }
          catch { iconError = 'The page was created, but its icon could not be set. Try hypertask_update_page.'; }
        }
        return { viewId: view.id, name: clip(view.name), layout: args.layout, parentId: parent.id, path: `${tree.path(parent)} / ${clip(view.name)}`, ...(iconError && { iconError }) };
      }, { bind: async (args, signal) => (await createScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_update_page', updateArgs,
      'Rename a page or space, or set a page’s emoji icon.',
      args => args.name !== undefined ? `Rename page to “⁨${args.name}⁩”` : `Set page icon to ${args.icon}`,
      async (args, signal, approved) => {
        const { core, view, fingerprint } = await updateScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        if (args.name !== undefined) await core.writeVoid('UpdateView', UpdateViewPayloadPBSchema, { viewId: view.id, oneOfName: { case: 'name', value: args.name } });
        if (args.icon !== undefined) await core.writeVoid('UpdateViewIcon', UpdateViewIconPayloadPBSchema, { viewId: view.id, oneOfIcon: { case: 'icon', value: { ty: ViewIconTypePB.Emoji, value: args.icon } } });
        return { viewId: view.id, name: clip(args.name ?? view.name), ...(args.icon && { icon: args.icon }) };
      }, { bind: async (args, signal) => (await updateScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_move_page', moveArgs,
      'Move a page (with its sub-pages) into another space or page. Spaces cannot be moved.',
      () => 'Move a page',
      async (args, signal, approved) => {
        const { core, tree, view, parent, afterId, fingerprint } = await moveScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        // The sibling the approved card showed (the fingerprint binds it).
        await core.writeVoid('MoveNestedView', MoveNestedViewPayloadPBSchema, { viewId: view.id, newParentId: parent.id, ...(afterId && { oneOfPrevViewId: { case: 'prevViewId' as const, value: afterId } }) });
        return { viewId: view.id, parentId: parent.id, path: `${tree.path(parent)} / ${clip(view.name)}` };
      }, { bind: async (args, signal) => (await moveScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_duplicate_page', duplicateArgs,
      'Duplicate a page next to the original, with “(Copy)” added to its name. Sub-pages are copied unless includeChildren is false.',
      () => 'Duplicate a page',
      async (args, signal, approved) => {
        const { core, tree, view, includeChildren, fingerprint } = await duplicateScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        const copy = await core.write('DuplicateView', ViewPBSchema, DuplicateViewPayloadPBSchema, {
          viewId: view.id, openAfterDuplicate: false, includeChildren, syncAfterCreate: true, oneOfSuffix: { case: 'suffix', value: ' (Copy)' },
        });
        const parent = tree.byId.get(copy.parentViewId);
        return { viewId: copy.id, name: clip(copy.name), parentId: copy.parentViewId, ...(parent && { path: `${tree.path(parent)} / ${clip(copy.name)}` }) };
      }, { bind: async (args, signal) => (await duplicateScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_set_favorite', favoriteArgs,
      'Add a page to the owner’s favorites or remove it.',
      args => args.favorite ? 'Add a page to favorites' : 'Remove a page from favorites',
      async (args, signal, approved) => {
        const { core, view, on, fingerprint } = await favoriteScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        const current = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: view.id });
        if (current.isFavorite === on) return { viewId: view.id, favorite: on, unchanged: true };
        await core.writeVoid('ToggleFavorite', RepeatedViewIdPBSchema, { items: [view.id] });
        return { viewId: view.id, favorite: on };
      }, { bind: async (args, signal) => (await favoriteScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_set_page_lock', lockArgs,
      'Lock a page so it cannot be edited, or unlock it.',
      args => args.locked ? 'Lock a page' : 'Unlock a page',
      async (args, signal, approved) => {
        const { core, view, on, fingerprint } = await lockScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        const current = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: view.id });
        if ((current.oneOfIsLocked.value === true) === on) return { viewId: view.id, locked: on, unchanged: true };
        await core.writeVoid(on ? 'LockView' : 'UnlockView', ViewIdPBSchema, { value: view.id });
        return { viewId: view.id, locked: on };
      }, { bind: async (args, signal) => (await lockScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_restore_page', trashArgs,
      'Restore a page from the trash to where it was.',
      () => 'Restore a page from the trash',
      async (args, signal, approved) => {
        const { core, item, fingerprint } = await restoreScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        await core.writeVoid('RestoreTrashItem', TrashIdPBSchema, { id: item.id });
        return { restored: item.id, name: clip(item.name) };
      }, { bind: async (args, signal) => (await restoreScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_trash_page', viewArgs,
      'Move a page and its sub-pages to the trash. It can be restored with hypertask_restore_page. Only when the owner asks to delete or trash it.',
      () => 'Move a page to the trash',
      async (args, signal, approved) => {
        const { core, view, descendants, fingerprint } = await trashPageScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        await core.writeVoid('DeleteView', RepeatedViewIdPBSchema, { items: [view.id] });
        // As the page menu does: drop it from recent pages. The page is already in the trash if this fails.
        await core.writeVoid('UpdateRecentViews', UpdateRecentViewPayloadPBSchema, { viewIds: [view.id], addInRecent: false }).catch(() => undefined);
        return { trashed: view.id, name: clip(view.name), subPages: descendants.length };
      }, { bind: async (args, signal) => (await trashPageScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_delete_page_permanently', trashArgs,
      'Permanently delete a page that is already in the trash. This cannot be undone. Only when the owner explicitly asks for permanent deletion.',
      () => 'Permanently delete a page',
      async (args, signal, approved) => {
        const { core, item, fingerprint } = await purgeScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        // Account and workspace first; trash membership is the last check, right before the event is sent, so a page
        // restored meanwhile is never deleted (writeVoidNow awaits nothing between the check and the dispatch).
        await core.pin();
        const still = (await core.read('ListTrashItems', RepeatedTrashPBSchema)).items.find(entry => entry.id === item.id);
        if (!still || still.name !== item.name || still.modifiedTime !== item.modifiedTime) {
          throw new HyperBotsToolError('refused', 'That page is no longer in the trash (it was restored or changed); nothing was deleted.');
        }
        await core.writeVoidNow('PermanentlyDeleteTrashItem', RepeatedTrashIdPBSchema, { items: [{ id: item.id }] });
        return { deleted: item.id, name: clip(item.name) };
      }, { bind: async (args, signal) => (await purgeScope(args, signal)).binding }),
  ];
};
