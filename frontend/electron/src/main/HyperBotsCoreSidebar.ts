import { z } from 'zod';
import type { HyperBotsCardRow } from '@shared/HyperBots';
import {
  HYPER_BOTS_CORE_SPACE_COLORS, HYPER_BOTS_CORE_SPACE_ICONS, type HyperBotsCoreSpaceColor,
} from '@shared/HyperBotsCoreSidebar';
import { hyperTaskViewExtra } from '@shared/HyperTaskView';
import { hyperReminderInInbox } from '@shared/HyperReminderInbox';
import { DocumentDataPBSchema, OpenDocumentPayloadPBSchema } from '@shared/protobuf/hyper-document/entities_pb';
import { RepeatedReminderPBSchema, ReminderPBSchema, type ReminderPB } from '@shared/protobuf/hyper-user/reminder_pb';
import {
  CreateViewPayloadPBSchema, RepeatedFavoriteViewPBSchema, RepeatedViewIdPBSchema, RepeatedViewPBSchema, UpdateViewPayloadPBSchema,
  ViewIdPBSchema, ViewLayoutPB, ViewPBSchema, ViewSectionPB, type ViewPB,
} from '@shared/protobuf/hyper-folder/view_pb';
import {
  hyperBotsCoreEvents, hyperBotsCoreFingerprint, hyperBotsCoreId, hyperBotsCoreIsolate, hyperBotsCoreLine, hyperBotsCoreNamed, hyperBotsCorePage, hyperBotsCoreSlice, hyperBotsCoreTool,
  hyperBotsCoreVerify, hyperBotsCoreWorkspaceBinding, type HyperBotsCoreContext, type HyperBotsCoreFactory,
} from './HyperBotsCoreKit';
import type { HyperBotsProjectCore } from './HyperBotsProjectCore';
import { HyperBotsToolError } from './HyperBotsRuntime';

// Core domain "sidebar spaces & inbox" (catalog: src/shared/HyperBotsCoreSidebar.ts).
// - Spaces: the same folder events and view extra keys as the sidebar's space store (renderer features/sidebar/stores/
//   space-store.ts: is_space, space_icon, space_icon_color, space_permission, space_created_at). Bots create, rename and
//   restyle spaces; they never delete or duplicate one, or change who can see an existing one.
// - Pinned favorites: reordered as the sidebar does it, by removing and re-adding each pinned favorite in the new order
//   (the core has no single reorder event, and re-adding a favorite without removing it first lists it twice). If a
//   step fails, a page left out of the favorites is added back (at the end) when the workspace is still the same, and
//   the result reports exactly which pages moved and what state the page it stopped at is in.
// - Inbox: only items the notification panel shows (the shared rule in @shared/HyperReminderInbox), each bound with its
//   ID and the text on the card; UpdateReminder with the reminder merged as the panel merges it (is_read,
//   meta.is_archived). The panel picks the change up on its next refresh (at most 30 seconds).

/** Every core event the sidebar domain sends (a test checks the tools never send anything else). */
export const HYPER_BOTS_CORE_SIDEBAR_EVENTS = [
  'GetUserProfile', 'GetCurrentWorkspaceSetting', 'ReadCurrentWorkspace', 'GetAllViews', 'GetView', 'CreateView', 'UpdateView',
  'ReadFavorites', 'ToggleFavorite', 'GetAllReminders', 'UpdateReminder', 'OpenDocument',
] as const;

/**
 * The reminders the notification panel shows now (its own rule, @shared/HyperReminderInbox): due or read, page exists,
 * mention still there. `all` is every reminder of the workspace. Also used by hypertask_list_inbox (HyperBotsCorePersonal).
 */
export async function hyperBotsCoreInboxItems(core: HyperBotsProjectCore): Promise<{ all: ReminderPB[]; shown: ReminderPB[] }> {
  const { items } = await core.read('GetAllReminders', RepeatedReminderPBSchema);
  const { items: views } = await core.read('GetAllViews', RepeatedViewPBSchema);
  const ids = new Set(items.map(item => item.id)), now = Date.now();
  const shown: ReminderPB[] = [];
  for (const item of items) {
    const inInbox = await hyperReminderInInbox(item, ids, {
      now, view: viewId => views.find(view => view.id === viewId),
      openDocument: documentId => core.read('OpenDocument', DocumentDataPBSchema, OpenDocumentPayloadPBSchema, { documentId }).catch(() => null),
    });
    if (inInbox) shown.push(item);
  }
  return { all: items, shown };
}
/** Whether the panel lists the item under Archived (meta.is_archived, as the panel sets it). */
export const hyperBotsCoreInboxArchived = (reminder: ReminderPB) => reminder.meta[KEYS.archived] === 'true';

const KEYS = { isSpace: 'is_space', icon: 'space_icon', color: 'space_icon_color', permission: 'space_permission', createdAt: 'space_created_at', pinned: 'is_pinned', archived: 'is_archived' } as const;
const COLOR_NAMES = Object.keys(HYPER_BOTS_CORE_SPACE_COLORS) as [HyperBotsCoreSpaceColor, ...HyperBotsCoreSpaceColor[]];
const colorName = (value: unknown) => COLOR_NAMES.find(name => HYPER_BOTS_CORE_SPACE_COLORS[name] === value);
const clip = (text: string, max = 200) => text.length > max ? text.slice(0, max) + '…' : text;
const row = (label: string, value: string, extra?: Partial<HyperBotsCardRow>): HyperBotsCardRow => ({ label, value, ...extra });
const isSpace = (view: ViewPB) => hyperTaskViewExtra(view)?.[KEYS.isSpace] === true;
const isPublic = (view: ViewPB) => hyperTaskViewExtra(view)?.[KEYS.permission] === 0;
const archived = (reminder: ReminderPB) => reminder.meta[KEYS.archived] === 'true';
const names = (items: readonly string[], max = 8) => items.slice(0, max).map(name => hyperBotsCoreIsolate(clip(name, 80))).join(', ') + (items.length > max ? `, and ${items.length - max} more` : '');

const spaceId = hyperBotsCoreId('Space ID returned by hypertask_list_spaces.');
const spaceName = hyperBotsCoreLine(255);
const icon = z.enum(HYPER_BOTS_CORE_SPACE_ICONS).describe('Icon from the sidebar icon picker.');
const color = z.enum(COLOR_NAMES).describe('Icon background colour.');
const createArgs = z.strictObject({
  name: spaceName, icon: icon.optional(), color: color.optional(),
  visibility: z.enum(['private', 'public']).optional().describe('private (default): only the owner sees it; public: everyone in the workspace.'),
});
const updateArgs = z.strictObject({ spaceId, name: spaceName.optional(), icon: icon.optional(), color: color.optional() })
  .refine(args => args.name !== undefined || args.icon !== undefined || args.color !== undefined, 'Give a new name, icon or colour.');
const reorderArgs = z.strictObject({
  viewIds: z.array(hyperBotsCoreId('Pinned favorite page ID.')).min(2).max(50).refine(ids => new Set(ids).size === ids.length, 'List each page once.')
    .describe('Every pinned favorite (from hypertask_list_spaces → pinnedFavorites), in the new order, top first.'),
});
const INBOX_ACTIONS = { read: 'Mark as read', unread: 'Mark as unread', archive: 'Archive (also marks read)', unarchive: 'Move back to the inbox' } as const;
const listArgs = z.strictObject({ ...hyperBotsCorePage });
const inboxArgs = z.strictObject({
  action: z.enum(['read', 'unread', 'archive', 'unarchive']),
  ids: z.array(z.string().min(1).max(128)).min(1).max(100).refine(ids => new Set(ids).size === ids.length, 'List each item once.').optional()
    .describe('Inbox item IDs from hypertask_list_inbox (items the notification inbox shows).'),
  all: z.literal(true).optional().describe('Every item the notification inbox shows (only with read or archive), as "Mark all as read" and "Archive all" do.'),
}).refine(args => (args.ids === undefined) !== (args.all === undefined), 'Give either ids or all.')
  .refine(args => !args.all || args.action === 'read' || args.action === 'archive', 'all works only with read or archive.');

export const hyperBotsCoreSidebarTools: HyperBotsCoreFactory = (context: HyperBotsCoreContext) => {
  const readFingerprint = (workspaceId: string) => hyperBotsCoreFingerprint([context.userKey, workspaceId]);
  const views = async (signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    const workspaceId = await core.pin();
    const { items } = await core.read('GetAllViews', RepeatedViewPBSchema);
    return { core, workspaceId, items };
  };
  const spacesOf = (items: readonly ViewPB[], workspaceId: string) => items.filter(view => view.parentViewId === workspaceId && isSpace(view));
  const spaceOut = (view: ViewPB) => {
    const extra = hyperTaskViewExtra(view) ?? {};
    const iconId = typeof extra[KEYS.icon] === 'string' ? extra[KEYS.icon] as string : '', colour = colorName(extra[KEYS.color]);
    return { id: view.id, name: clip(view.name), visibility: isPublic(view) ? 'public' : 'private', ...(iconId && { icon: clip(iconId, 100) }), ...(colour && { color: colour }) };
  };
  const pinnedFavorites = async (core: HyperBotsProjectCore) => (await core.read('ReadFavorites', RepeatedFavoriteViewPBSchema)).items
    .flatMap(entry => entry.item && !isSpace(entry.item) && hyperTaskViewExtra(entry.item)?.[KEYS.pinned] === true ? [entry.item] : []);

  // Each write has one scope: what it acts on, its approval card and its fingerprint, used by bind and run alike.
  const createScope = async (args: z.output<typeof createArgs>, signal: AbortSignal) => {
    const { core, workspaceId, items } = await views(signal);
    const visibility = args.visibility ?? 'private', colour = args.color ?? 'purple';
    const taken = spacesOf(items, workspaceId).some(view => view.name.trim().toLocaleLowerCase() === args.name.toLocaleLowerCase());
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, workspaceId, 'create-space', args.name, args.icon, colour, visibility]);
    const card = [row('Space', hyperBotsCoreIsolate(args.name)), ...(args.icon ? [row('Icon', args.icon)] : []), row('Colour', colour),
      row('Visible to', visibility === 'public' ? 'Everyone in the workspace' : 'Only you', visibility === 'public' ? { tone: 'warning' } : undefined),
      ...(taken ? [row('Note', 'A space with this name already exists.')] : [])];
    return { core, workspaceId, visibility, colour, fingerprint, binding: { destination: 'Sidebar of the current workspace', fingerprint, card } };
  };
  const updateScope = async (args: z.output<typeof updateArgs>, signal: AbortSignal) => {
    const { core, workspaceId, items } = await views(signal);
    const space = spacesOf(items, workspaceId).find(view => view.id === args.spaceId);
    if (!space) throw new HyperBotsToolError('refused', 'No space with that ID in the current workspace. Use an ID from hypertask_list_spaces.');
    if (space.oneOfIsLocked.value === true) throw new HyperBotsToolError('refused', 'The space is locked. Unlock it before you change it.');
    const before = spaceOut(space);
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, workspaceId, 'update-space', space.id, space.name, space.oneOfExtra.value, args.name, args.icon, args.color]);
    const card = [row('Space', hyperBotsCoreNamed(clip(space.name), space.id)),
      ...(args.name !== undefined ? [row('New name', hyperBotsCoreIsolate(args.name))] : []),
      ...(args.icon !== undefined ? [row('Icon', `${before.icon ?? 'Letter'} → ${args.icon}`)] : []),
      ...(args.color !== undefined ? [row('Colour', `${before.color ?? 'Default'} → ${args.color}`)] : [])];
    return { core, space, fingerprint, binding: { destination: 'Sidebar of the current workspace', fingerprint, card } };
  };
  const reorderScope = async (args: z.output<typeof reorderArgs>, signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    const workspaceId = await core.pin();
    const current = await pinnedFavorites(core);
    const ids = current.map(view => view.id);
    if (ids.length !== args.viewIds.length || !args.viewIds.every(id => ids.includes(id))) {
      throw new HyperBotsToolError('refused', 'List every pinned favorite exactly once, in the new order (see pinnedFavorites in hypertask_list_spaces).');
    }
    const byId = new Map(current.map(view => [view.id, view]));
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, workspaceId, 'reorder-favorites', ids, args.viewIds]);
    const card = [row('New order', args.viewIds.map((id, index) => `${index + 1}. ${hyperBotsCoreIsolate(clip(byId.get(id)!.name, 80))}`).join('  '), { long: true })];
    return { core, workspaceId, unchanged: ids.every((id, index) => id === args.viewIds[index]), fingerprint, binding: { destination: 'Pinned favorites', fingerprint, card } };
  };
  /**
   * After a reorder step failed: the page is a favorite again ('kept' if it still was, 'restored' if it was added
   * back), or 'unknown' when that cannot be checked (the account or workspace changed, or the core did not answer).
   * Runs with its own signal, so a cancelled call still repairs what it started.
   */
  const restoreFavorite = async (id: string, workspaceId: string): Promise<'kept' | 'restored' | 'unknown'> => {
    try {
      const repair = hyperBotsCoreEvents(context, new AbortController().signal);
      if (await repair.pin() !== workspaceId) return 'unknown';
      const favorites = await repair.read('ReadFavorites', RepeatedFavoriteViewPBSchema);
      if (favorites.items.some(entry => entry.item?.id === id)) return 'kept';
      await repair.writeVoid('ToggleFavorite', RepeatedViewIdPBSchema, { items: [id] });
      const after = await repair.read('ReadFavorites', RepeatedFavoriteViewPBSchema);
      return after.items.some(entry => entry.item?.id === id) ? 'restored' : 'unknown';
    } catch {
      return 'unknown';
    }
  };
  const inboxItems = hyperBotsCoreInboxItems;
  const inboxScope = async (args: z.output<typeof inboxArgs>, signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    const workspaceId = await core.pin();
    const { all, shown } = await inboxItems(core);
    let targets: ReminderPB[];
    if (args.ids) {
      const byId = new Map(shown.map(item => [item.id, item]));
      const missing = args.ids.find(id => !byId.has(id));
      if (missing !== undefined) {
        throw new HyperBotsToolError('refused', all.some(item => item.id === missing)
          ? `Inbox item ${clip(missing, 64)} is not in the notification inbox now (not due yet, or its page or mention is gone).`
          : `No inbox item with ID ${clip(missing, 64)}. Use IDs from hypertask_list_inbox.`);
      }
      targets = args.ids.map(id => byId.get(id)!);
    } else {
      // As "Mark all as read" / "Archive all": the items the panel shows that need the change.
      targets = shown.filter(item => args.action === 'read' ? !item.isRead : !archived(item));
    }
    // Each item by its ID and the text on its card: a retitled item is another approval.
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, workspaceId, 'inbox', args.action,
      targets.map(item => [item.id, item.objectId, item.title, item.message, item.isRead, archived(item)])]);
    const card = [row('Change', INBOX_ACTIONS[args.action]),
      row('Items', targets.length ? `${targets.length}: ${names(targets.map(item => item.title || item.message || 'Notification'))}` : 'None need this change', { long: true })];
    return { core, targets, fingerprint, binding: { destination: 'Notification inbox', fingerprint, card } };
  };

  return [
    hyperBotsCoreTool('hypertask_list_spaces', listArgs,
      'List the workspace’s sidebar spaces (ID, name, icon, colour, visibility), paged; the first page also has the pinned favorites in their sidebar order and the icons and colours a space can use.',
      () => 'List spaces',
      async (args, signal, approved) => {
        const { core, workspaceId, items } = await views(signal);
        hyperBotsCoreVerify(approved, readFingerprint(workspaceId));
        const first = (args.offset ?? 0) === 0;
        const pinned = first ? await pinnedFavorites(core) : [];
        const extras = first ? { pinnedFavorites: pinned.slice(0, 50).map(view => ({ id: view.id, name: clip(view.name, 120) })),
          icons: HYPER_BOTS_CORE_SPACE_ICONS, colors: COLOR_NAMES } : {};
        // The page is sized after the first page's extras, so the whole result stays under the stored-result cap.
        const budget = 16_000 - JSON.stringify(extras).length;
        return { ...extras, ...hyperBotsCoreSlice(spacesOf(items, workspaceId).map(spaceOut), args.offset, args.limit ?? 50, budget) };
      }, { bind: (_, signal) => hyperBotsCoreWorkspaceBinding(context, signal) }),
    hyperBotsCoreTool('hypertask_create_space', createArgs,
      'Create a sidebar space in the current workspace (private by default). Optional icon and colour from hypertask_list_spaces.',
      args => `Create ${args.visibility === 'public' ? 'public' : 'private'} space ${hyperBotsCoreIsolate(args.name)}`,
      async (args, signal, approved) => {
        const { core, workspaceId, visibility, colour, fingerprint } = await createScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        const extra = { [KEYS.isSpace]: true, ...(args.icon && { [KEYS.icon]: args.icon }), [KEYS.color]: HYPER_BOTS_CORE_SPACE_COLORS[colour],
          [KEYS.permission]: visibility === 'public' ? 0 : 1, [KEYS.createdAt]: Date.now() };
        const space = await core.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, {
          parentViewId: workspaceId, name: args.name, layout: ViewLayoutPB.Document, setAsCurrent: false, initialData: new Uint8Array(), meta: {},
          oneOfSection: { case: 'section', value: visibility === 'public' ? ViewSectionPB.Public : ViewSectionPB.Private },
          oneOfExtra: { case: 'extra', value: JSON.stringify(extra) },
        });
        return { spaceId: space.id, name: clip(space.name), visibility, color: colour, ...(args.icon && { icon: args.icon }) };
      }, { bind: async (args, signal) => (await createScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_update_space', updateArgs,
      'Rename a sidebar space or change its icon or colour. It never changes who can see the space.',
      args => args.name !== undefined ? `Rename space to ${hyperBotsCoreIsolate(args.name)}` : args.icon !== undefined ? 'Change a space’s icon' : 'Change a space’s colour',
      async (args, signal, approved) => {
        const { core, space, fingerprint } = await updateScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        if (args.name !== undefined) await core.writeVoid('UpdateView', UpdateViewPayloadPBSchema, { viewId: space.id, oneOfName: { case: 'name', value: args.name } });
        if (args.icon !== undefined || args.color !== undefined) {
          // Merge into the current extra, as the sidebar's icon picker does; the icon shows only with a colour.
          const current = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: space.id });
          const extra: Record<string, unknown> = { ...hyperTaskViewExtra(current) ?? {} };
          if (args.icon !== undefined) extra[KEYS.icon] = args.icon;
          if (args.color !== undefined) extra[KEYS.color] = HYPER_BOTS_CORE_SPACE_COLORS[args.color];
          else if (typeof extra[KEYS.color] !== 'string') extra[KEYS.color] = HYPER_BOTS_CORE_SPACE_COLORS.purple;
          await core.writeVoid('UpdateView', UpdateViewPayloadPBSchema, { viewId: space.id, oneOfExtra: { case: 'extra', value: JSON.stringify(extra) } });
        }
        return { spaceId: space.id, ...(args.name !== undefined && { name: args.name }), ...(args.icon && { icon: args.icon }), ...(args.color && { color: args.color }) };
      }, { bind: async (args, signal) => (await updateScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_reorder_favorites', reorderArgs,
      'Put the pinned favorites in a new order (every pinned favorite, top first), as dragging them in the sidebar does.',
      () => 'Reorder pinned favorites',
      async (args, signal, approved) => {
        const { core, workspaceId, unchanged, fingerprint } = await reorderScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        if (unchanged) return { order: args.viewIds, unchanged: true };
        // Each favorite is removed and added again in the new order, so its favorite time sets its place.
        const moved: string[] = [];
        for (const id of args.viewIds) {
          try {
            await core.writeVoid('ToggleFavorite', RepeatedViewIdPBSchema, { items: [id] });
            await core.writeVoid('ToggleFavorite', RepeatedViewIdPBSchema, { items: [id] });
          } catch (error) {
            // Never leave the page out of the favorites without saying so: add it back when it is missing.
            const page = await restoreFavorite(id, workspaceId);
            const state = page === 'kept' ? 'it is still a favorite' : page === 'restored' ? 'it was added back as a favorite, at the end'
              : 'it may no longer be a favorite (it could not be checked): the owner should check the sidebar and favorite it again if needed';
            const reason = error instanceof Error ? error.message : 'the change failed';
            throw new HyperBotsToolError('transport', `Reordering stopped: ${reason} ${moved.length} of ${args.viewIds.length} pinned favorites were moved into the new order; for the page it stopped at, ${state}.`,
              { moved, stoppedAt: id, stoppedAtFavorite: page });
          }
          moved.push(id);
        }
        return { order: (await pinnedFavorites(core)).map(view => view.id) };
      }, { bind: async (args, signal) => (await reorderScope(args, signal)).binding }),
    hyperBotsCoreTool('hypertask_update_inbox', inboxArgs,
      'Mark notification inbox items read or unread, archive them, or move them back to the inbox. Use ids from hypertask_list_inbox, or all for every due item (read or archive only).',
      args => `${INBOX_ACTIONS[args.action]}: ${args.all ? 'all inbox items' : `${args.ids!.length} inbox item${args.ids!.length === 1 ? '' : 's'}`}`,
      async (args, signal, approved) => {
        const { core, targets, fingerprint } = await inboxScope(args, signal);
        hyperBotsCoreVerify(approved, fingerprint);
        const changed: string[] = [];
        for (const item of targets) {
          const meta = { ...item.meta };
          if (args.action === 'archive') meta[KEYS.archived] = 'true';
          if (args.action === 'unarchive') meta[KEYS.archived] = 'false';
          const isRead = args.action === 'unread' ? false : args.action === 'unarchive' ? item.isRead : true;
          await core.writeVoid('UpdateReminder', ReminderPBSchema, { id: item.id, objectId: item.objectId, scheduledAt: item.scheduledAt, isAck: item.isAck,
            isRead, title: item.title, message: item.message, meta });
          changed.push(item.id);
        }
        return { action: args.action, changed: changed.length, ids: changed.slice(0, 50), ...(changed.length > 50 && { more: changed.length - 50 }) };
      }, { bind: async (args, signal) => (await inboxScope(args, signal)).binding }),
  ];
};
