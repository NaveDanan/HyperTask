import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { describe, expect, it, vi } from 'vitest';
import { HYPER_BOTS_CORE_LOADER, HYPER_BOTS_CORE_TOOL_NAMES, hyperBotsCoreDomainTools } from '@shared/HyperBotsCoreTools';
import { ErrorCode } from '@shared/protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { UpdateViewIconPayloadPBSchema, ViewIconTypePB } from '@shared/protobuf/hyper-folder/icon_pb';
import { RepeatedTrashIdPBSchema, RepeatedTrashPBSchema, TrashIdPBSchema, type TrashPB } from '@shared/protobuf/hyper-folder/trash_pb';
import {
  CreateViewPayloadPBSchema, DuplicateViewPayloadPBSchema, MoveNestedViewPayloadPBSchema, ReadRecentViewsPBSchema, RepeatedFavoriteViewPBSchema,
  RepeatedRecentViewPBSchema, RepeatedViewIdPBSchema, RepeatedViewPBSchema, UpdateRecentViewPayloadPBSchema, UpdateViewPayloadPBSchema,
  ViewIdPBSchema, ViewLayoutPB, ViewPBSchema, type ViewPB,
} from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema, WorkspacePBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import type { HyperDesktopOpenMainTarget } from '@shared/HyperDesktop';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import { hyperBotsCoreLoad, hyperBotsCoreLoaded, hyperBotsCoreLoaderSpec, hyperBotsCorePrompt } from './HyperBotsCoreLoader';
import { hyperBotsCoreMissing, hyperBotsCoreTools } from './HyperBotsCoreTools';
import type { HyperBotsProjectRequest } from './HyperBotsProjectCore';
import { HYPER_BOTS_MAX_RESULT, HyperBotsToolError, hyperBotsStoredResult, type HyperBotsTool } from './HyperBotsRuntime';
import { hyperBotsCoreSlice } from './HyperBotsCoreKit';
import { HyperBotsTools } from './HyperBotsConnectors';
import { Status } from './core/protocol';

const signal = new AbortController().signal;
const ok = <D extends DescMessage>(schema: D, value: MessageInitShape<D>) => ({ status: Status.Ok, payload: toBinary(schema, create(schema, value)) });
const empty = () => ({ status: Status.Ok, payload: new Uint8Array() });
const failed = (code: ErrorCode) => ({ ...ok(HyperErrorSchema, { code, msg: 'raw diagnostic' }), status: Status.Err });
const page = (id: string, name: string, parentViewId: string, over: Exclude<MessageInitShape<typeof ViewPBSchema>, ViewPB> = {}) =>
  create(ViewPBSchema, { id, name, parentViewId, layout: ViewLayoutPB.Document, ...over });
const space = (id: string, name: string) => page(id, name, 'workspace', { oneOfExtra: { case: 'extra', value: JSON.stringify({ is_space: true }) } });

async function fixture() {
  const state = {
    workspaceId: 'workspace',
    views: [
      page('workspace', 'Workspace root', ''),
      space('space', 'Team space'),
      page('notes', 'Notes', 'space', { oneOfIcon: { case: 'icon', value: { ty: ViewIconTypePB.Emoji, value: '📝' } }, isFavorite: true }),
      page('child', 'Meeting notes', 'notes'),
      page('grandchild', 'Agenda', 'child'),
      page('board', 'Roadmap', 'space', { layout: ViewLayoutPB.Board }),
      page('gantt', 'Plan', 'space', { layout: ViewLayoutPB.Grid, oneOfExtra: { case: 'extra', value: JSON.stringify({ hyper_layout: 'gantt' }) } }),
      page('locked', 'Policy', 'space', { oneOfIsLocked: { case: 'isLocked', value: true } }),
    ] as ViewPB[],
    trash: [create(RepeatedTrashPBSchema, { items: [{ id: 'old', name: 'Old page', modifiedTime: 1_700_000_000n, createTime: 1_600_000_000n }] }).items[0]!] as TrashPB[],
    recent: [{ id: 'board', timestamp: 1_700_000_100n }, { id: 'notes', timestamp: 1_700_000_200n }, { id: 'gone', timestamp: 1_700_000_300n }],
    calls: [] as { event: string; payload: unknown }[],
    fail: undefined as ((event: string) => ErrorCode | 'transport' | undefined) | undefined,
    /** Called before each core event is answered (to change state while a call is in flight). */
    before: undefined as ((event: string) => void) | undefined,
    workspaceName: 'Product team',
  };
  const profile = create(UserProfilePBSchema, { id: 7n, email: 'owner@example.com', name: 'Owner', userAuthType: AuthTypePB.Server });
  const record = <D extends DescMessage>(event: string, schema: D, payload: Uint8Array) => { const value = fromBinary(schema, payload); state.calls.push({ event, payload: value }); return value; };
  const children = (id: string) => state.views.filter(view => view.parentViewId === id && view.id !== id);
  const request: HyperBotsProjectRequest = vi.fn(async (event: string, payload: Uint8Array) => {
    state.before?.(event);
    const failure = state.fail?.(event);
    if (failure === 'transport') throw new Error('lost');
    if (failure !== undefined) return failed(failure);
    switch (event) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, profile);
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: state.workspaceId });
      case 'ReadCurrentWorkspace': return ok(WorkspacePBSchema, { id: state.workspaceId, name: state.workspaceName });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: state.views });
      case 'GetView': {
        const found = state.views.find(view => view.id === fromBinary(ViewIdPBSchema, payload).value);
        return found ? ok(ViewPBSchema, { ...found, childViews: children(found.id) }) : failed(ErrorCode.RecordNotFound);
      }
      case 'CreateView': {
        const args = record(event, CreateViewPayloadPBSchema, payload);
        const created = page(`new-${state.views.length}`, args.name, args.parentViewId, { layout: args.layout, oneOfExtra: args.oneOfExtra });
        state.views.push(created); return ok(ViewPBSchema, created);
      }
      case 'UpdateView': {
        const args = record(event, UpdateViewPayloadPBSchema, payload);
        const view = state.views.find(item => item.id === args.viewId)!;
        if (args.oneOfName.case === 'name') view.name = args.oneOfName.value;
        return empty();
      }
      case 'UpdateViewIcon': record(event, UpdateViewIconPayloadPBSchema, payload); return empty();
      case 'MoveNestedView': {
        const args = record(event, MoveNestedViewPayloadPBSchema, payload);
        state.views.find(item => item.id === args.viewId)!.parentViewId = args.newParentId; return empty();
      }
      case 'DuplicateView': {
        const args = record(event, DuplicateViewPayloadPBSchema, payload), source = state.views.find(item => item.id === args.viewId)!;
        const copy = page(`copy-${state.views.length}`, source.name + (args.oneOfSuffix.value ?? ''), source.parentViewId);
        state.views.push(copy); return ok(ViewPBSchema, copy);
      }
      case 'ToggleFavorite': {
        const args = record(event, RepeatedViewIdPBSchema, payload);
        for (const id of args.items) { const view = state.views.find(item => item.id === id)!; view.isFavorite = !view.isFavorite; }
        return empty();
      }
      case 'LockView': case 'UnlockView': {
        const id = record(event, ViewIdPBSchema, payload).value;
        state.views.find(item => item.id === id)!.oneOfIsLocked = { case: 'isLocked', value: event === 'LockView' }; return empty();
      }
      case 'DeleteView': {
        const ids = record(event, RepeatedViewIdPBSchema, payload).items;
        const removed = state.views.filter(view => ids.includes(view.id));
        state.views = state.views.filter(view => !ids.includes(view.id) && !ids.includes(view.parentViewId));
        for (const view of removed) state.trash.push(create(RepeatedTrashPBSchema, { items: [{ id: view.id, name: view.name, modifiedTime: 1_800_000_000n }] }).items[0]!);
        return empty();
      }
      case 'UpdateRecentViews': record(event, UpdateRecentViewPayloadPBSchema, payload); return empty();
      case 'ListTrashItems': return ok(RepeatedTrashPBSchema, { items: state.trash });
      case 'RestoreTrashItem': { const id = record(event, TrashIdPBSchema, payload).id; state.trash = state.trash.filter(item => item.id !== id); return empty(); }
      case 'PermanentlyDeleteTrashItem': {
        const ids = record(event, RepeatedTrashIdPBSchema, payload).items.map(item => item.id);
        state.trash = state.trash.filter(item => !ids.includes(item.id)); return empty();
      }
      case 'ReadFavorites': return ok(RepeatedFavoriteViewPBSchema, { items: state.views.filter(view => view.isFavorite).map(item => ({ item, timestamp: 1n })) });
      case 'ReadRecentViews': {
        const args = record(event, ReadRecentViewsPBSchema, payload);
        return ok(RepeatedRecentViewPBSchema, { items: state.recent.slice(0, Number(args.limit)).map(entry => ({ item: state.views.find(view => view.id === entry.id) ?? page(entry.id, 'Gone', 'space'), timestamp: entry.timestamp })) });
      }
      default: throw new Error(`Unexpected event ${event}`);
    }
  });
  const opened: HyperDesktopOpenMainTarget[] = [];
  const identity = await hyperBotsReadIdentity(request);
  const tools = hyperBotsCoreTools({ request, userKey: identity!.key, openMain: async target => { opened.push(target); } });
  const tool = (name: string) => tools.find(item => item.name === name)!;
  /** As the runtime does it: parse, bind when proposed, bind again before running, then run with the approved fingerprint. */
  const exec = async (name: string, args: unknown) => {
    const found = tool(name), parsed = found.parse(args);
    const approved = found.bind ? await found.bind(parsed, signal) : null;
    return { binding: approved, result: await found.run(parsed, signal, approved?.fingerprint) as Record<string, unknown> };
  };
  const writes = () => state.calls.filter(entry => entry.event !== 'ReadRecentViews');
  return { state, request, tools, tool, exec, opened, writes, identity: identity! };
}

const refusal = async (promise: Promise<unknown>, pattern: RegExp) => {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(HyperBotsToolError);
  expect((error as HyperBotsToolError).kind).not.toBe('transport');
  expect((error as Error).message).toMatch(pattern);
};

describe('core-tool registry', () => {
  it('implements every catalog tool exactly once with the catalog access, and registers next to connector tools', async () => {
    const { tools } = await fixture();
    expect(hyperBotsCoreMissing(tools)).toEqual([]);
    expect(tools.map(tool => tool.name).sort()).toEqual([...HYPER_BOTS_CORE_TOOL_NAMES].sort());
    expect(() => new HyperBotsTools(tools)).not.toThrow();
    for (const tool of tools) {
      expect(tool.parameters).toMatchObject({ type: 'object', additionalProperties: false });
      if (tool.access === 'write') expect(tool.bind, tool.name).toBeTypeOf('function');
    }
  });

  it('rejects an implementation that is not in the catalog, is duplicated, or has the wrong access', async () => {
    const { tool } = await fixture();
    const base = tool('hypertask_list_pages');
    const context = { request: vi.fn(), userKey: 'k' } as never;
    expect(() => hyperBotsCoreTools(context, [() => [{ ...base, name: 'outlook_list_events' } as HyperBotsTool]])).toThrow(/not declared/);
    expect(() => hyperBotsCoreTools(context, [() => [base, base]])).toThrow(/twice/);
    expect(() => hyperBotsCoreTools(context, [() => [{ ...base, access: 'write' }]])).toThrow(/access read/);
  });

  it('keeps the per-request catalog small and measures what loading a domain adds', async () => {
    const { tools } = await fixture();
    const loader = hyperBotsCoreLoaderSpec(['core-workspace'])!;
    const catalog = JSON.stringify(loader).length;
    const domain = JSON.stringify(new HyperBotsTools(tools).specs(hyperBotsCoreDomainTools('core-workspace'))).length;
    // Documented in HyperBotsCoreLoader.ts: the catalog is sent on every request, the domain only after a load.
    expect(catalog).toBeLessThan(1_000);
    expect(domain).toBeGreaterThan(catalog * 5);
    expect(domain).toBeLessThan(12_000);
  });
});

describe('core-tool loader', () => {
  const specs = [{ type: 'function' as const, function: { name: 'hypertask_list_pages', description: 'List pages', parameters: {} } }];
  it('loads a known domain and remembers it from the transcript', () => {
    const result = hyperBotsCoreLoad('{"domain":"core-workspace"}', () => specs);
    expect(JSON.parse(result)).toMatchObject({ loaded: 'core-workspace', tools: [{ name: 'hypertask_list_pages' }] });
    const call = { id: 'c1', type: 'function' as const, function: { name: HYPER_BOTS_CORE_LOADER, arguments: '{"domain":"core-workspace"}' } };
    expect([...hyperBotsCoreLoaded([{ role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: 'c1', content: result }])]).toEqual(['core-workspace']);
    // A result from another tool, or an error, loads nothing.
    expect(hyperBotsCoreLoaded([{ role: 'tool', tool_call_id: 'c1', content: result }]).size).toBe(0);
    expect(hyperBotsCoreLoaded([{ role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: 'c1', content: '{"error":"x"}' }]).size).toBe(0);
  });
  it('rejects unknown domains and unavailable ones', () => {
    expect(JSON.parse(hyperBotsCoreLoad('{"domain":"core-nope"}', () => specs)).error).toMatch(/core-workspace/);
    expect(JSON.parse(hyperBotsCoreLoad('not json', () => specs)).error).toBeDefined();
    expect(JSON.parse(hyperBotsCoreLoad('{"domain":"core-workspace"}', () => [])).error).toMatch(/not available/);
  });
  it('offers nothing when no domain is available', () => {
    expect(hyperBotsCoreLoaderSpec([])).toBeNull();
    expect(hyperBotsCorePrompt([])).toBe('');
    expect(hyperBotsCorePrompt(['core-workspace'])).toContain(HYPER_BOTS_CORE_LOADER);
  });
});

describe('workspace core tools', () => {
  it('lists the page tree depth-first with layouts, flags and paging, without the workspace root', async () => {
    const t = await fixture();
    const { result } = await t.exec('hypertask_list_pages', {});
    expect(result.total).toBe(7);
    expect((result.items as { id: string }[]).map(item => item.id)).toEqual(['space', 'notes', 'child', 'grandchild', 'board', 'gantt', 'locked']);
    expect((result.items as unknown[])[0]).toMatchObject({ id: 'space', space: true, parentId: null, depth: 0, childCount: 4 });
    expect((result.items as unknown[])[1]).toMatchObject({ id: 'notes', layout: 'document', icon: '📝', favorite: true, parentId: 'space', depth: 1 });
    expect((result.items as unknown[])[5]).toMatchObject({ id: 'gantt', layout: 'gantt' });
    expect((result.items as unknown[])[6]).toMatchObject({ id: 'locked', locked: true });
    const paged = (await t.exec('hypertask_list_pages', { offset: 2, limit: 2 })).result;
    expect(paged).toMatchObject({ total: 7, offset: 2, nextOffset: 4, items: [{ id: 'child' }, { id: 'grandchild' }] });
    const query = (await t.exec('hypertask_list_pages', { query: 'agenda' })).result;
    expect(query.items).toEqual([expect.objectContaining({ id: 'grandchild', path: 'Team space / Notes / Meeting notes / Agenda' })]);
    const under = (await t.exec('hypertask_list_pages', { parentId: 'notes', maxDepth: 0 })).result;
    expect(under.items).toEqual([expect.objectContaining({ id: 'child', depth: 0 })]);
    expect(t.writes()).toEqual([]);
  });

  it('validates arguments strictly', async () => {
    const t = await fixture();
    const bad: [string, unknown][] = [
      ['hypertask_list_pages', { extra: true }], ['hypertask_list_pages', { limit: 500 }], ['hypertask_get_page', { viewId: 'a b' }],
      ['hypertask_get_page', { viewId: 'x'.repeat(129) }], ['hypertask_create_page', { parentId: 'space', name: 'Two\nlines', layout: 'document' }],
      ['hypertask_create_page', { parentId: 'space', name: 'Bidi ‮eman', layout: 'document' }], ['hypertask_create_page', { parentId: 'space', name: 'Chat', layout: 'chat' }],
      ['hypertask_create_page', { parentId: 'space', name: 'Icon', layout: 'document', icon: 'ab' }], ['hypertask_update_page', { viewId: 'notes' }],
      ['hypertask_set_favorite', { viewId: 'notes' }], ['hypertask_restore_page', { viewId: 'old' }], ['hypertask_list_recent_pages', { limit: 0 }],
    ];
    for (const [name, args] of bad) expect(() => t.tool(name).parse(args), `${name} ${JSON.stringify(args)}`).toThrow(HyperBotsToolError);
  });

  it('reads a page with its children, times and path', async () => {
    const t = await fixture();
    const { result, binding } = await t.exec('hypertask_get_page', { viewId: 'notes' });
    // Reads name the workspace (and its ID) they run in.
    expect(binding?.destination).toBe('HyperTask workspace ⁨Product team⁩ · ID workspace');
    expect(result).toMatchObject({ id: 'notes', path: 'Team space / Notes', children: [{ id: 'child', name: 'Meeting notes', layout: 'document' }] });
    await refusal(t.exec('hypertask_get_page', { viewId: 'missing' }), /No page with that ID/);
  });

  it('lists recent pages newest first and favorites, skipping pages that are gone', async () => {
    const t = await fixture();
    const recent = (await t.exec('hypertask_list_recent_pages', { limit: 5 })).result;
    expect((recent.items as { id: string }[]).map(item => item.id)).toEqual(['notes', 'board']);
    const favorites = (await t.exec('hypertask_list_favorites', {})).result;
    expect(favorites.items).toEqual([expect.objectContaining({ id: 'notes', path: 'Team space / Notes' })]);
  });

  it('creates every supported layout under a parent, gantt as a marked grid, with an optional icon', async () => {
    const t = await fixture();
    const { binding, result } = await t.exec('hypertask_create_page', { parentId: 'notes', name: 'Sprint', layout: 'gantt', icon: '🚀' });
    expect(binding?.card).toEqual(expect.arrayContaining([{ label: 'Layout', value: 'Gantt' }, { label: 'Icon', value: '🚀' }]));
    expect(result).toMatchObject({ name: 'Sprint', layout: 'gantt', parentId: 'notes', path: 'Team space / Notes / Sprint' });
    const created = t.state.calls.find(entry => entry.event === 'CreateView')!.payload as { layout: ViewLayoutPB; setAsCurrent: boolean; oneOfExtra: { value?: string } };
    expect(created).toMatchObject({ layout: ViewLayoutPB.Grid, setAsCurrent: false });
    expect(JSON.parse(created.oneOfExtra.value!)).toEqual({ hyper_layout: 'gantt' });
    expect(t.state.calls.find(entry => entry.event === 'UpdateViewIcon')!.payload).toMatchObject({ viewId: result.viewId, oneOfIcon: { value: { value: '🚀' } } });
    for (const [layout, expected] of [['document', ViewLayoutPB.Document], ['grid', ViewLayoutPB.Grid], ['board', ViewLayoutPB.Board], ['calendar', ViewLayoutPB.Calendar]] as const) {
      await t.exec('hypertask_create_page', { parentId: 'space', name: layout, layout });
      expect((t.state.calls.at(-1)!.payload as { layout: ViewLayoutPB }).layout).toBe(expected);
    }
    await refusal(t.exec('hypertask_create_page', { parentId: 'locked', name: 'x', layout: 'document' }), /locked/);
    await refusal(t.exec('hypertask_create_page', { parentId: 'missing', name: 'x', layout: 'document' }), /No page/);
  });

  it('runs a write only where its approval was bound', async () => {
    const t = await fixture();
    const create = t.tool('hypertask_create_page'), args = create.parse({ parentId: 'notes', name: 'Bound', layout: 'document' });
    const approved = await create.bind!(args, signal);
    // The parent moves after approval: the call is refused, not run somewhere else.
    t.state.views.find(view => view.id === 'notes')!.parentViewId = 'board';
    await refusal(create.run(args, signal, approved.fingerprint), /changed since approval/);
    expect(t.state.calls.some(entry => entry.event === 'CreateView')).toBe(false);
    // Another account: refused before anything is read.
    const other = hyperBotsCoreTools({ request: t.request, userKey: 'someone-else' }).find(tool => tool.name === 'hypertask_create_page')!;
    await refusal(other.bind!(args, signal), /account changed/);
  });

  it('renames a page and sets its icon; refuses locked pages and space icons', async () => {
    const t = await fixture();
    const { binding, result } = await t.exec('hypertask_update_page', { viewId: 'notes', name: 'Team notes', icon: '📒' });
    // The registry adds the workspace the write acts in to every workspace write's card.
    expect(binding?.card).toEqual([{ label: 'Workspace', value: '⁨Product team⁩ · ID workspace' }, { label: 'Page', value: '⁨Notes⁩ · ID notes' }, { label: 'New name', value: '⁨Team notes⁩' }, { label: 'New icon', value: '📒' }]);
    expect(result).toEqual({ viewId: 'notes', name: 'Team notes', icon: '📒' });
    expect(t.state.views.find(view => view.id === 'notes')!.name).toBe('Team notes');
    await refusal(t.exec('hypertask_update_page', { viewId: 'locked', name: 'x' }), /locked/);
    await refusal(t.exec('hypertask_update_page', { viewId: 'space', icon: '😀' }), /Space icons/);
    await t.exec('hypertask_update_page', { viewId: 'space', name: 'Renamed space' });
  });

  it('moves a page last into a new parent, or after a sibling; never into itself or a space move', async () => {
    const t = await fixture();
    const { binding } = await t.exec('hypertask_move_page', { viewId: 'board', parentId: 'notes' });
    expect(binding?.card?.map(row => row.label)).toEqual(['Workspace', 'Page', 'From', 'To', 'Position']);
    expect(binding?.card?.at(-1)).toEqual({ label: 'Position', value: 'After ⁨Meeting notes⁩ · ID child' });
    expect(t.state.calls.find(entry => entry.event === 'MoveNestedView')!.payload).toMatchObject({ viewId: 'board', newParentId: 'notes', oneOfPrevViewId: { value: 'child' } });
    await t.exec('hypertask_move_page', { viewId: 'gantt', parentId: 'notes', afterViewId: 'child' });
    expect(t.state.calls.at(-1)!.payload).toMatchObject({ viewId: 'gantt', oneOfPrevViewId: { value: 'child' } });
    await refusal(t.exec('hypertask_move_page', { viewId: 'notes', parentId: 'grandchild' }), /into itself/);
    await refusal(t.exec('hypertask_move_page', { viewId: 'space', parentId: 'notes' }), /Spaces cannot be moved/);
    await refusal(t.exec('hypertask_move_page', { viewId: 'locked', parentId: 'notes' }), /locked/);
    await refusal(t.exec('hypertask_move_page', { viewId: 'child', parentId: 'space', afterViewId: 'grandchild' }), /afterViewId/);
  });

  it('duplicates a page with or without sub-pages', async () => {
    const t = await fixture();
    const { binding, result } = await t.exec('hypertask_duplicate_page', { viewId: 'notes' });
    expect(binding?.card).toContainEqual({ label: 'Sub-pages', value: 'Copied (2): ⁨Meeting notes⁩, ⁨Agenda⁩', long: false });
    expect(result).toMatchObject({ name: 'Notes (Copy)', parentId: 'space', path: 'Team space / Notes (Copy)' });
    expect(t.state.calls.at(-1)!.payload).toMatchObject({ viewId: 'notes', includeChildren: true, openAfterDuplicate: false });
    await t.exec('hypertask_duplicate_page', { viewId: 'board', includeChildren: false });
    expect(t.state.calls.at(-1)!.payload).toMatchObject({ includeChildren: false });
    await refusal(t.exec('hypertask_duplicate_page', { viewId: 'space' }), /Spaces cannot be duplicated/);
  });

  it('sets favorites and locks idempotently', async () => {
    const t = await fixture();
    expect((await t.exec('hypertask_set_favorite', { viewId: 'notes', favorite: true })).result).toMatchObject({ unchanged: true });
    expect((await t.exec('hypertask_set_favorite', { viewId: 'board', favorite: true })).result).toEqual({ viewId: 'board', favorite: true });
    expect(t.state.calls.filter(entry => entry.event === 'ToggleFavorite')).toHaveLength(1);
    expect((await t.exec('hypertask_set_page_lock', { viewId: 'locked', locked: false })).result).toEqual({ viewId: 'locked', locked: false });
    expect((await t.exec('hypertask_set_page_lock', { viewId: 'notes', locked: true })).binding?.card).toContainEqual({ label: 'Change', value: 'Lock page' });
    expect(t.state.calls.filter(entry => entry.event === 'LockView' || entry.event === 'UnlockView').map(entry => entry.event)).toEqual(['UnlockView', 'LockView']);
  });

  it('moves a page and its sub-pages to the trash, showing them on the card, and drops it from recent pages', async () => {
    const t = await fixture();
    const { binding, result } = await t.exec('hypertask_trash_page', { viewId: 'notes' });
    expect(binding?.card).toContainEqual(expect.objectContaining({ label: 'Also moves to the trash', tone: 'warning', value: expect.stringContaining('2 sub-pages') }));
    expect(result).toEqual({ trashed: 'notes', name: 'Notes', subPages: 2 });
    expect(t.state.calls.map(entry => entry.event)).toEqual(['DeleteView', 'UpdateRecentViews']);
    expect(t.state.calls[1]!.payload).toMatchObject({ viewIds: ['notes'], addInRecent: false });
    await refusal(t.exec('hypertask_trash_page', { viewId: 'space' }), /Spaces cannot be moved to the trash/);
    await refusal(t.exec('hypertask_trash_page', { viewId: 'locked' }), /locked/);
  });

  it('asks again when a sub-page appears after the trash approval', async () => {
    const t = await fixture();
    const trash = t.tool('hypertask_trash_page'), args = trash.parse({ viewId: 'board' });
    const approved = await trash.bind!(args, signal);
    t.state.views.push(page('late', 'Late child', 'board'));
    expect((await trash.bind!(args, signal)).fingerprint).not.toBe(approved.fingerprint);
    await refusal(trash.run(args, signal, approved.fingerprint), /changed since approval/);
    expect(t.state.calls).toEqual([]);
  });

  it('lists, restores and permanently deletes trash items', async () => {
    const t = await fixture();
    const listed = (await t.exec('hypertask_list_trash', {})).result;
    expect(listed).toMatchObject({ total: 1, items: [{ trashId: 'old', name: 'Old page', deletedAt: '2023-11-14T22:13:20.000Z' }] });
    const purge = await t.exec('hypertask_delete_page_permanently', { trashId: 'old' });
    expect(purge.binding?.card).toContainEqual(expect.objectContaining({ label: 'Permanent', tone: 'warning' }));
    expect(purge.result).toEqual({ deleted: 'old', name: 'Old page' });
    expect(t.state.calls.at(-1)).toEqual({ event: 'PermanentlyDeleteTrashItem', payload: expect.objectContaining({ items: [expect.objectContaining({ id: 'old' })] }) });
    await refusal(t.exec('hypertask_delete_page_permanently', { trashId: 'old' }), /not in the trash/);
    await refusal(t.exec('hypertask_delete_page_permanently', { trashId: 'notes' }), /not in the trash/);
    await t.exec('hypertask_trash_page', { viewId: 'board' });
    expect((await t.exec('hypertask_restore_page', { trashId: 'board' })).result).toEqual({ restored: 'board', name: 'Roadmap' });
    expect(t.state.calls.at(-1)).toEqual({ event: 'RestoreTrashItem', payload: expect.objectContaining({ id: 'board' }) });
  });

  it('opens a page in the main window', async () => {
    const t = await fixture();
    expect((await t.exec('hypertask_open_page', { viewId: 'board' })).result).toEqual({ opened: 'board', name: 'Roadmap', path: 'Team space / Roadmap' });
    expect(t.opened).toEqual([{ route: 'view', viewId: 'board' }]);
    await refusal(t.exec('hypertask_open_page', { viewId: 'missing' }), /No page/);
    const headless = hyperBotsCoreTools({ request: t.request, userKey: t.identity.key }).find(tool => tool.name === 'hypertask_open_page')!;
    await refusal(headless.run({ viewId: 'board' }, signal), /window is not available/);
  });

  it('maps core refusals and reports a lost write as an unknown outcome', async () => {
    const t = await fixture();
    t.state.fail = event => event === 'ListTrashItems' ? ErrorCode.NotEnoughPermissions : undefined;
    await refusal(t.exec('hypertask_list_trash', {}), /does not have permission/);
    t.state.fail = event => event === 'DeleteView' ? 'transport' : undefined;
    const error = await t.exec('hypertask_trash_page', { viewId: 'board' }).then(() => null, (e: unknown) => e);
    expect(error).toMatchObject({ kind: 'transport' });
  });
});

describe('workspace core tools: approvals cover exactly what the card shows', () => {
  /** Binds a call as when it is proposed, applies `change`, then runs it with the approved fingerprint. */
  const afterApproval = async (t: Awaited<ReturnType<typeof fixture>>, name: string, input: unknown, change: () => void) => {
    const tool = t.tool(name), args = tool.parse(input);
    const approved = await tool.bind!(args, signal);
    change();
    t.state.calls.length = 0;
    return { approved, run: tool.run(args, signal, approved.fingerprint) };
  };
  const writes = (t: Awaited<ReturnType<typeof fixture>>) => t.state.calls.map(entry => entry.event).filter(event => event !== 'ReadRecentViews');

  it('permanently deletes only an item still in the trash after the account and workspace checks (a restore in between wins)', async () => {
    const t = await fixture();
    const purge = t.tool('hypertask_delete_page_permanently'), args = purge.parse({ trashId: 'old' });
    const approved = await purge.bind!(args, signal);
    // The owner restores the page while the run checks the account and workspace.
    const order: string[] = [];
    t.state.before = event => {
      order.push(event);
      if (event === 'GetCurrentWorkspaceSetting' && order.filter(name => name === 'GetCurrentWorkspaceSetting').length === 3) t.state.trash = [];
    };
    await refusal(purge.run(args, signal, approved.fingerprint), /no longer in the trash/);
    expect(t.state.calls.some(entry => entry.event === 'PermanentlyDeleteTrashItem')).toBe(false);

    // Otherwise the account and workspace are checked first and the trash last, right before the delete.
    const again = await fixture();
    const tool = again.tool('hypertask_delete_page_permanently');
    const bound = await tool.bind!(args, signal);
    const events: string[] = [];
    again.state.before = event => { events.push(event); };
    await tool.run(args, signal, bound.fingerprint);
    expect(events.slice(-4)).toEqual(['GetUserProfile', 'GetCurrentWorkspaceSetting', 'ListTrashItems', 'PermanentlyDeleteTrashItem']);
  });

  it('duplicating asks again when the sub-pages it copies change after approval', async () => {
    const t = await fixture();
    const { approved, run } = await afterApproval(t, 'hypertask_duplicate_page', { viewId: 'notes' }, () => t.state.views.push(page('late', 'Late', 'grandchild')));
    expect(approved.card).toContainEqual(expect.objectContaining({ label: 'Sub-pages', value: expect.stringMatching(/^Copied \(2\)/) }));
    await refusal(run, /changed since approval/);
    expect(writes(t)).toEqual([]);
  });

  it('moving binds the sibling it goes after, shown on the card', async () => {
    const t = await fixture();
    const { approved, run } = await afterApproval(t, 'hypertask_move_page', { viewId: 'board', parentId: 'notes' }, () => t.state.views.push(page('sibling', 'New last page', 'notes')));
    expect(approved.card).toContainEqual({ label: 'Position', value: 'After ⁨Meeting notes⁩ · ID child' });
    await refusal(run, /changed since approval/);
    expect(writes(t)).toEqual([]);
    // Named sibling: renaming it changes what the card showed.
    const named = await fixture();
    const second = await afterApproval(named, 'hypertask_move_page', { viewId: 'gantt', parentId: 'notes', afterViewId: 'child' },
      () => { named.state.views.find(view => view.id === 'child')!.name = 'Renamed'; });
    await refusal(second.run, /changed since approval/);
  });

  it('locking and favorites ask again when the page’s name or path changed after approval', async () => {
    for (const [name, input] of [['hypertask_set_page_lock', { viewId: 'board', locked: true }], ['hypertask_set_favorite', { viewId: 'board', favorite: true }]] as const) {
      const t = await fixture();
      const renamed = await afterApproval(t, name, input, () => { t.state.views.find(view => view.id === 'board')!.name = 'Other'; });
      await refusal(renamed.run, /changed since approval/);
      const moved = await fixture();
      const path = await afterApproval(moved, name, input, () => { moved.state.views.find(view => view.id === 'space')!.name = 'Renamed space'; });
      await refusal(path.run, /changed since approval/);
      expect(writes(moved)).toEqual([]);
    }
  });

  it('refuses to trash a page with a locked sub-page, and shows the sub-page tree on the card', async () => {
    const t = await fixture();
    t.state.views.find(view => view.id === 'grandchild')!.oneOfIsLocked = { case: 'isLocked', value: true };
    await refusal(t.exec('hypertask_trash_page', { viewId: 'notes' }), /Agenda.*is locked/);
    expect(t.state.calls).toEqual([]);
    t.state.views.find(view => view.id === 'grandchild')!.oneOfIsLocked = { case: 'isLocked', value: false };
    const { binding } = await t.exec('hypertask_trash_page', { viewId: 'notes' });
    expect(binding?.card).toContainEqual(expect.objectContaining({ label: 'Also moves to the trash', value: '2 sub-pages:\n• ⁨Meeting notes⁩ · ID child\n  • ⁨Agenda⁩ · ID grandchild' }));
  });

  it('shows invisible and bidi characters in existing names as escapes, with the page ID', async () => {
    const t = await fixture();
    t.state.views.find(view => view.id === 'board')!.name = 'Road‮map​';
    const { binding } = await t.exec('hypertask_set_favorite', { viewId: 'board', favorite: true });
    expect(binding?.card?.[1]).toEqual({ label: 'Page', value: '⁨Road\\u{202E}map\\u{200B}⁩ · ID board' });
    expect(binding?.destination).toContain('Road\\u{202E}map');
    expect(JSON.stringify(binding)).not.toMatch(/[‮​]/);
  });

  it('pages a list by its serialized size, so nextOffset never skips an item', async () => {
    const big = Array.from({ length: 50 }, (_, index) => ({ index, text: 'x'.repeat(600) }));
    const page = hyperBotsCoreSlice(big, 0, 50);
    expect(page.items.length).toBeLessThan(50);
    expect(page.nextOffset).toBe(page.items.length);
    expect(JSON.stringify(page).length).toBeLessThan(HYPER_BOTS_MAX_RESULT);
    // The stored result keeps every item of the page and the cursor right after them.
    expect(JSON.parse(hyperBotsStoredResult('hypertask_list_pages', page))).toEqual(page);
    const next = hyperBotsCoreSlice(big, page.nextOffset!, 50);
    expect(next.items[0]).toEqual(big[page.nextOffset!]);
    expect(hyperBotsCoreSlice([1, 2, 3], 1, 1)).toEqual({ total: 3, offset: 1, items: [2], nextOffset: 2 });
  });
});
