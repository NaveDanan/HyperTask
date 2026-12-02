import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { expect, it, vi } from 'vitest';
import { CellIdPBSchema, CellPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { DatabasePBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { FieldType, RepeatedFieldPBSchema } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { CreateRowPayloadPBSchema, RowMetaPBSchema } from '@shared/protobuf/hyper-database2/row_entities_pb';
import { RepeatedViewPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { GetWorkspaceViewPBSchema, WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { hyperBotsReadIdentity } from '../HyperBotsHub';
import { Status } from '../core/protocol';
import { HyperHubMirror } from './HyperHubMirror';
import { HyperHubKanbanSync, type HyperHubKanbanTaskInput } from './HyperHubKanbanSync';
import { hyperHubEmptyState, hyperHubIndex, hyperHubOriginKey, type HyperHubInventory } from './HyperTaskHubStore';
import { record } from './HyperTaskHub.test-support';

const done = <D extends DescMessage>(schema: D, input: MessageInitShape<D>) => ({ status: Status.Ok, payload: toBinary(schema, create(schema, input)) });

it('writes the origin key, link and title atomically, then reconciles a lost acknowledgement by key across restarts and concurrent calls', async () => {
  const view = { id:'board',parentViewId:'general',layout:ViewLayoutPB.Board,name:'Hyper-Kanban',oneOfExtra:{case:'extra' as const,value:'{"hyper_general_kanban":true}'} };
  const general = create(ViewPBSchema, { id: 'general', parentViewId: 'private-space', oneOfExtra: { case: 'extra', value: '{"hyper_general_project":true}' } });
  const space = create(ViewPBSchema, { id: 'private-space', parentViewId: 'workspace', oneOfExtra: { case: 'extra', value: '{"is_space":true,"space_permission":1}' } });
  const publicBoard = { ...view, id: 'public-board', parentViewId: 'workspace' };
  const rows: Record<string,string>[] = [];
  const request = vi.fn(async (op: string, bytes: Uint8Array) => {
    switch (op) {
      case 'GetUserProfile': return done(UserProfilePBSchema,{id:1n});
      case 'GetCurrentWorkspaceSetting': return done(WorkspaceLatestPBSchema,{workspaceId:'workspace'});
      case 'GetAllViews': return done(RepeatedViewPBSchema,{items:[publicBoard,view,general,space]});
      case 'ReadPrivateViews': return done(RepeatedViewPBSchema, { items: [space, general, view] });
      case 'GetView': return done(ViewPBSchema,view);
      case 'GetDatabase': return done(DatabasePBSchema,{id:'db',rows:rows.map((_,i)=>({id:String(i)}))});
      case 'GetFields': return done(RepeatedFieldPBSchema,{items:['Title','Source link','HyperTask Hub origin'].map(name=>({id:name,name,isPrimary:name==='Title',fieldType:FieldType.RichText}))});
      case 'CreateRow': rows.push(fromBinary(CreateRowPayloadPBSchema,bytes).data); throw Error('Lost ack');
      case 'GetCell': {
        const {rowId, fieldId} = fromBinary(CellIdPBSchema,bytes);
        return done(CellPBSchema,{data:new TextEncoder().encode(rows[+rowId][fieldId])});
      }
      default: throw Error(op);
    }
  });
  const account = (await hyperBotsReadIdentity(request))!.key;
  const open = () => new HyperHubMirror(request,account,'workspace'), signal = new AbortController().signal, check = vi.fn(async()=>{});
  const input = { ...await open().destination(signal), originKey:'scoped-origin', title:'Approved title',link:'https://source.invalid/project' };
  expect(input.boardId).toBe(view.id);
  await expect(open().apply(input,signal,check)).rejects.toThrow();
  const results = await Promise.all([open().apply(input,signal,check),open().apply(input,signal,check)]);
  expect(results[0]).toEqual(results[1]); expect(results[0].rowId).toBe('0');
  expect(rows).toEqual([{Title:'Approved title','Source link':input.link,'HyperTask Hub origin':'scoped-origin'}]);
  expect(request.mock.calls.filter(([op]) => op === 'DeleteRows')).toHaveLength(0);
});
it('skips native project mirrors without a private board entry, including when privacy changes during sync', async () => {
  const board = create(ViewPBSchema, { id: 'board', parentViewId: 'general', name: 'Hyper-Kanban', layout: ViewLayoutPB.Board,
    oneOfExtra: { case: 'extra', value: '{"hyper_general_kanban":true}' } });
  const general = create(ViewPBSchema, { id: 'general', parentViewId: 'space', oneOfExtra: { case: 'extra', value: '{"hyper_general_project":true}' } });
  const space = create(ViewPBSchema, { id: 'space', parentViewId: 'workspace', oneOfExtra: { case: 'extra', value: '{"is_space":true,"space_permission":1}' } });
  let privateBoard = false, changeDuringSync = false;
  const rows: Record<string, string>[] = [];
  const request = vi.fn(async (op: string, payload: Uint8Array) => {
    switch (op) {
      case 'GetUserProfile': return done(UserProfilePBSchema, { id: 1n });
      case 'GetCurrentWorkspaceSetting': return done(WorkspaceLatestPBSchema, { workspaceId: 'workspace' });
      case 'GetAllViews': return done(RepeatedViewPBSchema, { items: [space, general, board] });
      case 'ReadPrivateViews':
        expect(fromBinary(GetWorkspaceViewPBSchema, payload)).toMatchObject({ value: 'workspace', includeNested: true });
        return done(RepeatedViewPBSchema, { items: privateBoard ? [space, general, board] : [space, general] });
      case 'GetView': return done(ViewPBSchema, board);
      case 'GetDatabase': return done(DatabasePBSchema, { id: 'db' });
      case 'GetFields':
        if (changeDuringSync) privateBoard = false;
        return done(RepeatedFieldPBSchema, { items: ['Title', 'Source link', 'HyperTask Hub origin'].map(name =>
          ({ id: name, name, isPrimary: name === 'Title', fieldType: FieldType.RichText })) });
      case 'CreateRow':
        rows.push(fromBinary(CreateRowPayloadPBSchema, payload).data);
        return done(RowMetaPBSchema, { id: 'row-1' });
      default: throw Error(op);
    }
  });
  const account = (await hyperBotsReadIdentity(request))!.key;
  const mirror = new HyperHubMirror(request, account, 'workspace');
  const signal = new AbortController().signal;
  const primary = { ...record(true), title: 'Native project row', role: 'origin' as const };
  const task: HyperHubKanbanTaskInput = { primary, originKey: 'native-origin', isNativeGeneralKanban: false,
    knownMirrorRowIds: [], hasExplicitDecisionState: false, sourceLink: 'hypertask:project-db/project-row', task: {
      id: 'task', title: primary.title, state: 'ready', stateChangedAt: primary.observedAt, firstSeenAt: primary.observedAt,
      authoritativeCompletion: 'open', sourceStatus: {}, sources: [], effortMinutes: 45, effortIsEstimate: true,
      people: [], meetingIds: [], blocks: [], blockedBy: [], pinned: false,
    } };
  const sync = new HyperHubKanbanSync(mirror, 'workspace');
  const syncNative = () => sync.sync({ trigger: 'hub', zone: 'UTC', signal, buildTasks: () => [task] });

  await expect(mirror.destination(signal, true)).rejects.toThrow('outside private General');
  await expect(syncNative()).resolves.toMatchObject({ created: 0, wroteToBoard: false });
  privateBoard = true;
  expect((await mirror.destination(signal, true)).boardId).toBe(board.id);
  changeDuringSync = true;
  await expect(syncNative()).resolves.toMatchObject({ created: 0, wroteToBoard: false });
  expect(rows).toEqual([]);

  privateBoard = true;
  const approved = await mirror.destination(signal, true);
  await expect(mirror.apply({ ...approved, title: primary.title, originKey: task.originKey, link: task.sourceLink! }, signal, async () => {}))
    .rejects.toThrow('outside private General');
  expect(rows).toEqual([]);

  const destination = await mirror.destination(signal);
  expect(destination.boardId).toBe(board.id);
  await mirror.apply({ ...destination, title: 'External row', originKey: 'external-origin', link: 'https://jira.example/ENG-9' }, signal, async () => {});
  expect(rows).toEqual([{ Title: 'External row', 'Source link': 'https://jira.example/ENG-9', 'HyperTask Hub origin': 'external-origin' }]);
});

it('rebuilds non-Jira mirror joins by scoped key, including duplicates', () => {
  const d = hyperHubEmptyState(), a = record(), b = { ...record(), id:'other' };
  for (const r of [a,b]) { r.key = {kind:'newsletter-task', connectionId:'newsletter',projectId:'p',taskId:r.id}; delete r.jiraAlias; }
  const copies = [a,b,a].map((r,i)=>({...record(true),id:'copy'+i,originKey:hyperHubOriginKey(r),jiraAlias:undefined}));
  const batch = {records:[...copies,a,b]} as HyperHubInventory;
  d.cache.one = batch; hyperHubIndex(d);
  const first = {...d.ledger.mirrorActionIds};
  d.cache = {}; d.ledger.mirrorActionIds = {}; d.cache.two = structuredClone(batch); hyperHubIndex(d);
  expect(d.ledger.mirrorActionIds).toEqual(first);
  expect(first).toEqual({copy0:d.ledger.actionIds[a.id],copy1:d.ledger.actionIds[b.id],copy2:d.ledger.actionIds[a.id]});
});
