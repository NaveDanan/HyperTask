import { readFileSync } from 'node:fs';
import { fromBinary } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import { HYPER_BOTS_CORE_SPACE_COLORS, HYPER_BOTS_CORE_SPACE_ICONS } from '@shared/HyperBotsCoreSidebar';
import {
  CreateViewPayloadPBSchema, RepeatedFavoriteViewPBSchema, RepeatedViewIdPBSchema, RepeatedViewPBSchema, UpdateViewPayloadPBSchema, ViewIdPBSchema,
  ViewPBSchema, ViewSectionPB, type ViewPB,
} from '@shared/protobuf/hyper-folder/view_pb';
import { RepeatedReminderPBSchema, ReminderPBSchema, type ReminderPB } from '@shared/protobuf/hyper-user/reminder_pb';
import { DocumentDataPBSchema, OpenDocumentPayloadPBSchema } from '@shared/protobuf/hyper-document/entities_pb';
import { HyperBotsToolError } from './HyperBotsRuntime';
import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { empty, hyperCoreExec, hyperCoreFake, hyperCoreRefusal as refusal, hyperCoreView, ok, signal } from './HyperBotsCoreHost.test-support';
import { HYPER_BOTS_CORE_SIDEBAR_EVENTS, hyperBotsCoreSidebarTools } from './HyperBotsCoreSidebar';
import { HYPER_BOTS_MAX_RESULT } from './HyperBotsRuntime';

const extra = (value: Record<string, unknown>) => ({ oneOfExtra: { case: 'extra' as const, value: JSON.stringify(value) } });
const HOUR = 3600;
/** A document whose block b1 mentions the given reminders (as a reminder mention in its text does). */
const mentioning = (pageId: string, reminderIds: string[]) => ({ pageId, blocks: { b1: { id: 'b1', ty: 'paragraph',
  data: JSON.stringify({ delta: reminderIds.map(id => ({ insert: '$', attributes: { mention: { type: 'date', reminder_id: id } } })) }) } } });

async function fixture() {
  const state = {
    views: [
      hyperCoreView('space-1', 'Team', { parentViewId: 'ws-1', ...extra({ is_space: true, space_icon: 'interface_essential/home-3', space_icon_color: '0xFF2AC985', space_permission: 0 }) }),
      hyperCoreView('space-2', 'Mine', { parentViewId: 'ws-1', ...extra({ is_space: true, space_permission: 1, other: 'kept' }) }),
      hyperCoreView('page-1', 'Plan', { parentViewId: 'space-1', ...extra({ is_pinned: true }) }),
      hyperCoreView('page-2', 'Specs', { parentViewId: 'space-1', ...extra({ is_pinned: true }) }),
      hyperCoreView('page-3', 'Loose', { parentViewId: 'space-2' }),
    ] as ViewPB[],
    favorites: ['page-1', 'page-2', 'page-3'],
    reminders: [
      { id: 'r1', objectId: 'page-1', scheduledAt: BigInt(Math.floor(Date.now() / 1000) - HOUR), isRead: false, title: 'Due', message: 'Review', meta: { block_id: 'b1' } },
      { id: 'r2', objectId: 'page-2', scheduledAt: BigInt(Math.floor(Date.now() / 1000) - HOUR), isRead: true, title: 'Seen', message: '', meta: {} },
      { id: 'r3', objectId: 'page-3', scheduledAt: BigInt(Math.floor(Date.now() / 1000) + 24 * HOUR), isRead: false, title: 'Later', message: '', meta: {} },
      // Due, but its page was deleted: the panel does not show it.
      { id: 'r4', objectId: 'page-gone', scheduledAt: BigInt(Math.floor(Date.now() / 1000) - HOUR), isRead: false, title: 'Gone', message: '', meta: { block_id: 'b1' } },
    ].map(item => create(ReminderPBSchema, item as MessageInitShape<typeof ReminderPBSchema>)) as ReminderPB[],
    writes: [] as { event: string; payload: unknown }[],
    documents: { 'page-1': mentioning('page-1', ['r1']) } as Record<string, ReturnType<typeof mentioning>>,
    /** Runs before each ToggleFavorite; a returned reply replaces the core's (e.g. a failure). */
    onToggle: undefined as ((count: number) => { status: number; payload: Uint8Array } | void) | undefined,
    toggles: 0,
  };
  const core = await hyperCoreFake((event, payload) => {
    switch (event) {
      case 'ReadCurrentWorkspace': return undefined;
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: state.views });
      case 'GetView': {
        const id = fromBinary(ViewIdPBSchema, payload).value;
        return ok(ViewPBSchema, state.views.find(view => view.id === id)!);
      }
      case 'CreateView': {
        const args = fromBinary(CreateViewPayloadPBSchema, payload);
        state.writes.push({ event, payload: args });
        const view = hyperCoreView('space-new', args.name, { parentViewId: args.parentViewId, oneOfExtra: args.oneOfExtra });
        state.views.push(view);
        return ok(ViewPBSchema, view);
      }
      case 'UpdateView': {
        const args = fromBinary(UpdateViewPayloadPBSchema, payload);
        state.writes.push({ event, payload: args });
        state.views = state.views.map(view => view.id !== args.viewId ? view : create(ViewPBSchema, {
          ...view, ...(args.oneOfName.case && { name: args.oneOfName.value }), ...(args.oneOfExtra.case && { oneOfExtra: args.oneOfExtra }) }));
        return empty();
      }
      case 'ReadFavorites': return ok(RepeatedFavoriteViewPBSchema, { items: state.favorites.map(id => ({ item: state.views.find(view => view.id === id)!, timestamp: 1n })) });
      case 'ToggleFavorite': {
        const [id] = fromBinary(RepeatedViewIdPBSchema, payload).items;
        const replaced = state.onToggle?.(++state.toggles);
        if (replaced) return replaced;
        state.writes.push({ event, payload: id });
        state.favorites = state.favorites.includes(id) ? state.favorites.filter(item => item !== id) : [...state.favorites, id];
        return empty();
      }
      case 'GetAllReminders': return ok(RepeatedReminderPBSchema, { items: state.reminders });
      case 'OpenDocument': {
        const doc = state.documents[fromBinary(OpenDocumentPayloadPBSchema, payload).documentId];
        return doc ? ok(DocumentDataPBSchema, doc) : { status: 1, payload: new Uint8Array() };
      }
      case 'UpdateReminder': {
        const next = fromBinary(ReminderPBSchema, payload);
        state.writes.push({ event, payload: next });
        state.reminders = state.reminders.map(item => item.id === next.id ? next : item);
        return empty();
      }
      default: return undefined;
    }
  });
  const tools = hyperBotsCoreSidebarTools({ request: core.request, userKey: core.userKey });
  return { state, core, tools, ...hyperCoreExec(tools) };
}

describe('sidebar core tools', () => {
  it('lists spaces, pinned favorites in order, and the icons and colours a space can use', async () => {
    const { exec } = await fixture();
    const { result } = await exec('hypertask_list_spaces', {});
    expect(result).toMatchObject({ total: 2, offset: 0 });
    expect(result.items).toEqual([
      { id: 'space-1', name: 'Team', visibility: 'public', icon: 'interface_essential/home-3', color: 'green' },
      { id: 'space-2', name: 'Mine', visibility: 'private' },
    ]);
    expect(result.pinnedFavorites).toEqual([{ id: 'page-1', name: 'Plan' }, { id: 'page-2', name: 'Specs' }]);
    expect(result.colors).toContain('purple');
  });

  it('pages a long space list by its serialized size; only the first page has the favorites, icons and colours', async () => {
    const { exec, state } = await fixture();
    state.views.push(...Array.from({ length: 150 }, (_, i) => hyperCoreView('space-x' + i, 'מרחב'.repeat(40), { parentViewId: 'ws-1', ...extra({ is_space: true, space_permission: 0 }) })));
    const seen: unknown[] = [];
    let offset: number | undefined = 0, pages = 0;
    while (offset !== undefined) {
      const { result } = await exec('hypertask_list_spaces', { offset });
      expect(JSON.stringify(result).length).toBeLessThan(HYPER_BOTS_MAX_RESULT);
      expect('icons' in result).toBe(offset === 0);
      seen.push(...result.items as unknown[]);
      offset = result.nextOffset as number | undefined;
      pages++;
    }
    expect(seen).toHaveLength(152);
    expect(pages).toBeGreaterThan(1);
  });

  it('creates a private space by default with the sidebar’s extra keys', async () => {
    const { exec, state, tool } = await fixture();
    const create = tool('hypertask_create_space');
    expect(create.summarize(create.parse({ name: 'Research' }))).toBe('Create private space ⁨Research⁩');
    const { binding, result } = await exec('hypertask_create_space', { name: 'Research', icon: 'interface_essential/lightbulb' });
    expect(binding?.card).toEqual([{ label: 'Space', value: '⁨Research⁩' }, { label: 'Icon', value: 'interface_essential/lightbulb' },
      { label: 'Colour', value: 'purple' }, { label: 'Visible to', value: 'Only you' }]);
    expect(result).toMatchObject({ spaceId: 'space-new', visibility: 'private', color: 'purple' });
    const args = state.writes[0].payload as ReturnType<typeof fromBinary<typeof CreateViewPayloadPBSchema>>;
    expect(args).toMatchObject({ parentViewId: 'ws-1', name: 'Research', setAsCurrent: false, oneOfSection: { case: 'section', value: ViewSectionPB.Private } });
    expect(JSON.parse(args.oneOfExtra.value as string)).toMatchObject({ is_space: true, space_icon: 'interface_essential/lightbulb', space_icon_color: '0xFFA34AFD', space_permission: 1 });
  });

  it('warns on the card when a new space is public', async () => {
    const { tool } = await fixture();
    const create = tool('hypertask_create_space');
    const binding = await create.bind!(create.parse({ name: 'Team', visibility: 'public' }), signal);
    expect(binding.card).toContainEqual({ label: 'Visible to', value: 'Everyone in the workspace', tone: 'warning' });
    expect(binding.card).toContainEqual({ label: 'Note', value: 'A space with this name already exists.' });
    expect(() => create.parse({ name: 'X', icon: 'not/an-icon' })).toThrow();
  });

  it('renames a space and merges its icon and colour into the existing extra', async () => {
    const { exec, state } = await fixture();
    await exec('hypertask_update_space', { spaceId: 'space-2', name: 'Private notes', icon: 'interface_essential/star-1' });
    const space = state.views.find(view => view.id === 'space-2')!;
    expect(space.name).toBe('Private notes');
    expect(JSON.parse(space.oneOfExtra.value as string)).toEqual({ is_space: true, space_permission: 1, other: 'kept', space_icon: 'interface_essential/star-1', space_icon_color: '0xFFA34AFD' });
  });

  it('changes only spaces, and refuses when the space changed after approval', async () => {
    const { tool, state } = await fixture();
    const update = tool('hypertask_update_space');
    await refusal(update.bind!(update.parse({ spaceId: 'page-1', name: 'X' }), signal), /No space with that ID/);
    const args = update.parse({ spaceId: 'space-1', color: 'red' });
    expect(update.summarize(args)).toBe('Change a space’s colour');
    const binding = await update.bind!(args, signal);
    expect(binding.card).toContainEqual({ label: 'Colour', value: 'green → red' });
    state.views = state.views.map(view => view.id === 'space-1' ? create(ViewPBSchema, { ...view, name: 'Renamed' }) : view);
    await refusal(update.run(args, signal, binding.fingerprint), /changed since approval/);
    expect(() => update.parse({ spaceId: 'space-1' })).toThrow();
  });

  it('reorders pinned favorites by re-adding each in the new order', async () => {
    const { exec, state, tool } = await fixture();
    await refusal(exec('hypertask_reorder_favorites', { viewIds: ['page-1', 'page-3'] }), /every pinned favorite/);
    expect((await exec('hypertask_reorder_favorites', { viewIds: ['page-1', 'page-2'] })).result).toMatchObject({ unchanged: true });
    const { result } = await exec('hypertask_reorder_favorites', { viewIds: ['page-2', 'page-1'] });
    expect(state.writes.filter(write => write.event === 'ToggleFavorite').map(write => write.payload)).toEqual(['page-2', 'page-2', 'page-1', 'page-1']);
    expect(result.order).toEqual(['page-2', 'page-1']);
    expect(() => tool('hypertask_reorder_favorites').parse({ viewIds: ['page-1', 'page-1'] })).toThrow();
  });

  it('a reorder cut off by a workspace switch reports how far it got and that the page may be unfavorited', async () => {
    const { exec, state, core } = await fixture();
    // page-2 is removed, then the owner switches workspace before it is added back.
    state.onToggle = count => { if (count === 1) core.state.workspaceId = 'ws-2'; };
    const error = await exec('hypertask_reorder_favorites', { viewIds: ['page-2', 'page-1'] }).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(HyperBotsToolError);
    expect(error).toMatchObject({ kind: 'transport', progress: { moved: [], stoppedAt: 'page-2', stoppedAtFavorite: 'unknown' } });
    expect((error as Error).message).toMatch(/0 of 2 .*may no longer be a favorite/);
    expect(state.favorites).not.toContain('page-2');
    // Nothing is written in the other workspace.
    expect(state.writes.filter(write => write.event === 'ToggleFavorite')).toHaveLength(1);
  });

  it('a reorder whose re-add fails puts the page back as a favorite and says so', async () => {
    const { exec, state } = await fixture();
    state.onToggle = count => count === 4 ? { status: 1, payload: new Uint8Array() } : undefined;
    const error = await exec('hypertask_reorder_favorites', { viewIds: ['page-2', 'page-1'] }).then(() => null, (e: unknown) => e);
    expect(error).toMatchObject({ kind: 'transport', progress: { moved: ['page-2'], stoppedAt: 'page-1', stoppedAtFavorite: 'restored' } });
    expect((error as Error).message).toMatch(/1 of 2 .*added back as a favorite/);
    expect(state.favorites).toEqual(expect.arrayContaining(['page-1', 'page-2']));
  });

  it('archives inbox items as the notification panel does (archived items are also read)', async () => {
    const { exec, state, tool } = await fixture();
    const update = tool('hypertask_update_inbox');
    expect(update.summarize(update.parse({ action: 'archive', ids: ['r1'] }))).toBe('Archive (also marks read): 1 inbox item');
    const { binding } = await exec('hypertask_update_inbox', { action: 'archive', ids: ['r1'] });
    expect(binding?.card).toEqual([{ label: 'Change', value: 'Archive (also marks read)' }, { label: 'Items', value: '1: ⁨Due⁩', long: true }]);
    expect(state.reminders[0]).toMatchObject({ id: 'r1', isRead: true, title: 'Due', meta: { block_id: 'b1', is_archived: 'true' } });
    await exec('hypertask_update_inbox', { action: 'unarchive', ids: ['r1'] });
    expect(state.reminders[0].meta.is_archived).toBe('false');
    await refusal(exec('hypertask_update_inbox', { action: 'read', ids: ['zz'] }), /No inbox item/);
  });

  it('marks every due item read without touching upcoming ones', async () => {
    const { exec, state, tool } = await fixture();
    expect((await exec('hypertask_update_inbox', { action: 'read', all: true })).result).toMatchObject({ changed: 1, ids: ['r1'] });
    expect(state.reminders.find(item => item.id === 'r3')?.isRead).toBe(false);
    const update = tool('hypertask_update_inbox');
    expect(() => update.parse({ action: 'unread', all: true })).toThrow();
    expect(() => update.parse({ action: 'read' })).toThrow();
    expect(() => update.parse({ action: 'read', all: true, ids: ['r1'] })).toThrow();
  });

  it('opens each page once per approval check, retrying failed pages on the next check', async () => {
    const { core, state, tool } = await fixture();
    const due = (id: string, objectId: string) => create(ReminderPBSchema, { ...state.reminders[0], id, objectId, title: id });
    state.reminders = [due('a', 'page-2'), due('b', 'page-1'), due('c', 'page-2'), due('d', 'page-1')];
    state.documents['page-1'] = mentioning('page-1', ['b', 'd']);
    const update = tool('hypertask_update_inbox');
    const args = update.parse({ action: 'read', all: true });
    const binding = await update.bind!(args, signal);
    expect(core.state.events.filter(e => e === 'OpenDocument')).toHaveLength(2);
    state.documents['page-2'] = mentioning('page-2', ['a', 'c']);
    await refusal(update.run(args, signal, binding.fingerprint), /changed since approval/);
    expect(core.state.events.filter(e => e === 'OpenDocument')).toHaveLength(4);
    expect(state.writes).toHaveLength(0);
  });

  it('refuses an inbox change when the items changed after approval', async () => {
    const { tool, state } = await fixture();
    const update = tool('hypertask_update_inbox');
    const args = update.parse({ action: 'read', ids: ['r1'] });
    const binding = await update.bind!(args, signal);
    state.reminders = state.reminders.map(item => item.id === 'r1' ? create(ReminderPBSchema, { ...item, isRead: true }) : item);
    await refusal(update.run(args, signal, binding.fingerprint), /changed since approval/);
  });

  it('binds an inbox change to each item’s text: a retitled item needs a new approval', async () => {
    const { tool, state } = await fixture();
    const update = tool('hypertask_update_inbox');
    const args = update.parse({ action: 'archive', all: true });
    const binding = await update.bind!(args, signal);
    expect(binding.card).toContainEqual({ label: 'Items', value: '1: ⁨Due⁩', long: true });
    state.reminders = state.reminders.map(item => item.id === 'r1' ? create(ReminderPBSchema, { ...item, title: 'Pay the invoice' }) : item);
    await refusal(update.run(args, signal, binding.fingerprint), /changed since approval/);
    expect(state.writes).toHaveLength(0);
  });

  it('changes only what the notification panel shows: not items whose page or mention is gone, nor upcoming ones', async () => {
    const { exec, state } = await fixture();
    await refusal(exec('hypertask_update_inbox', { action: 'archive', ids: ['r4'] }), /not in the notification inbox/);
    await refusal(exec('hypertask_update_inbox', { action: 'read', ids: ['r3'] }), /not in the notification inbox/);
    // The mention that set r1 was removed from its page: the panel hides r1, so "all" leaves it alone. r2's is there.
    state.documents['page-1'] = mentioning('page-1', []);
    state.documents['page-2'] = mentioning('page-2', ['r2']);
    state.reminders = state.reminders.map(item => item.id === 'r2' ? create(ReminderPBSchema, { ...item, meta: { block_id: 'b1' } }) : item);
    const { result } = await exec('hypertask_update_inbox', { action: 'archive', all: true });
    expect(result).toMatchObject({ changed: 1, ids: ['r2'] });
    expect(state.writes.map(write => (write.payload as ReminderPB).id)).toEqual(['r2']);
    // A database page needs no mention.
    state.views.push(hyperCoreView('grid', 'Tasks', { parentViewId: 'space-1', layout: 1 }));
    state.reminders.push(create(ReminderPBSchema, { id: 'r5', objectId: 'grid', scheduledAt: BigInt(Math.floor(Date.now() / 1000) - HOUR), title: 'Row due' }));
    expect((await exec('hypertask_update_inbox', { action: 'read', all: true })).result).toMatchObject({ changed: 1, ids: ['r5'] });
  });

  it('sends only the events it declares', async () => {
    const { exec, core } = await fixture();
    await exec('hypertask_list_spaces', {});
    await exec('hypertask_create_space', { name: 'A' });
    await exec('hypertask_update_space', { spaceId: 'space-1', icon: 'interface_essential/heart' });
    await exec('hypertask_reorder_favorites', { viewIds: ['page-2', 'page-1'] });
    await exec('hypertask_update_inbox', { action: 'read', all: true });
    for (const event of core.state.events) expect(HYPER_BOTS_CORE_SIDEBAR_EVENTS).toContain(event);
  });

  it('offers only icons that exist in the icon picker and the picker’s colours', () => {
    const icons = JSON.parse(readFileSync(new URL('../../resources/assets/icons/icons.json', import.meta.url), 'utf8')) as Record<string, { name: string }[]>;
    for (const id of HYPER_BOTS_CORE_SPACE_ICONS) {
      const [group, name] = id.split('/');
      expect(icons[group]?.some(icon => icon.name === name), id).toBe(true);
    }
    const source = readFileSync(new URL('../renderer/features/sidebar/stores/types.ts', import.meta.url), 'utf8');
    const start = source.indexOf('export const builtInSpaceColors = [');
    const colors = [...source.slice(start, source.indexOf('];', start)).matchAll(/'(0x[0-9A-F]{8})'/g)].map(match => match[1]);
    expect(Object.values(HYPER_BOTS_CORE_SPACE_COLORS)).toEqual(colors);
  });
});
