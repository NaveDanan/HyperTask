import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { describe, expect, it, vi } from 'vitest';
import { HYPER_BOTS_CORE_LOADER, HYPER_BOTS_CORE_TOOL_NAMES } from '@shared/HyperBotsCoreTools';
import { ErrorCode } from '@shared/protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { UpdateViewIconPayloadPBSchema, ViewIconTypePB } from '@shared/protobuf/hyper-folder/icon_pb';
import { RepeatedTrashIdPBSchema, RepeatedTrashPBSchema, TrashIdPBSchema, type TrashPB } from '@shared/protobuf/hyper-folder/trash_pb';
import {
  CreateViewPayloadPBSchema, DuplicateViewPayloadPBSchema, MoveNestedViewPayloadPBSchema, ReadRecentViewsPBSchema, RepeatedFavoriteViewPBSchema,
  RepeatedRecentViewPBSchema, RepeatedViewIdPBSchema, RepeatedViewPBSchema, UpdateRecentViewPayloadPBSchema, UpdateViewPayloadPBSchema,
  ViewIdPBSchema, ViewLayoutPB, ViewPBSchema, type ViewPB,
} from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import type { HyperDesktopOpenMainTarget } from '@shared/HyperDesktop';
import { hyperBotsReadIdentity } from '../src/main/HyperBotsHub';
import { hyperBotsCoreLoad, hyperBotsCoreLoaded, hyperBotsCoreLoaderSpec, hyperBotsCorePrompt } from '../src/main/HyperBotsCoreLoader';
import { hyperBotsCoreMissing, hyperBotsCoreTools } from '../src/main/HyperBotsCoreTools';
import type { HyperBotsProjectRequest } from '../src/main/HyperBotsProjectCore';
import { HyperBotsToolError, type HyperBotsTool } from '../src/main/HyperBotsRuntime';
import { HyperBotsTools } from '../src/main/HyperBotsConnectors';
import { Status } from '../src/main/core/protocol';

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
  };
  const profile = create(UserProfilePBSchema, { id: 7n, email: 'owner@example.com', name: 'Owner', userAuthType: AuthTypePB.Server });
  const record = <D extends DescMessage>(event: string, schema: D, payload: Uint8Array) => { const value = fromBinary(schema, payload); state.calls.push({ event, payload: value }); return value; };
  const children = (id: string) => state.views.filter(view => view.parentViewId === id && view.id !== id);
  const request: HyperBotsProjectRequest = vi.fn(async (event: string, payload: Uint8Array) => {
    const failure = state.fail?.(event);
    if (failure === 'transport') throw new Error('lost');
    if (failure !== undefined) return failed(failure);
    switch (event) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, profile);
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: state.workspaceId });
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


it('the trash operation accepts an unlocked parent with a locked child',async()=>{
  const f=await fixture();
  f.state.views.find(view=>view.id==='child')!.oneOfIsLocked={case:'isLocked',value:true};
  const tool=f.tool('hypertask_trash_page');
  const args={viewId:'notes'};
  const bound=await tool.bind!(args,signal);
  await tool.run(args,signal,bound.fingerprint);
  expect(f.state.calls.some(call=>call.event==='DeleteView')).toBe(true);
  expect(f.state.views.some(view=>view.id==='child')).toBe(false);
});
it('a duplicate card keeps the fingerprint after a new child is added',async()=>{
  const f=await fixture();
  const tool=f.tool('hypertask_duplicate_page');
  const args={viewId:'notes'};
  const bound=await tool.bind!(args,signal);
  f.state.views.push(page('added','Added','notes'));
  const rebound=await tool.bind!(args,signal);
  expect(rebound.card).not.toEqual(bound.card);
  expect(rebound.fingerprint).toBe(bound.fingerprint);
});
it('a refused icon update leaves the rename committed',async()=>{
  const f=await fixture();
  const tool=f.tool('hypertask_update_page');
  const args={viewId:'notes',name:'Renamed',icon:'🧾'};
  const bound=await tool.bind!(args,signal);
  f.state.fail=event=>event==='UpdateViewIcon'?ErrorCode.NotEnoughPermissions:undefined;
  await expect(tool.run(args,signal,bound.fingerprint)).rejects.toMatchObject({kind:'refused'});
  expect(f.state.views.find(view=>view.id==='notes')?.name).toBe('Renamed');
});
