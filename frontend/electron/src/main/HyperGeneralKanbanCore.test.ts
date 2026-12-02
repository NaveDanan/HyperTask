import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { expect, it } from 'vitest';
import { hyperGeneralKind } from '@shared/HyperGeneralProject';
import { CreateViewPayloadPBSchema, MoveNestedViewPayloadPBSchema, RepeatedViewPBSchema, ViewLayoutPB, ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperCoreWithGeneralKanban } from './HyperGeneralKanbanCore';
import type { CoreProcess } from './core/process';
import { Status } from './core/protocol';
const marked = (id: string, layout: ViewLayoutPB, key: string, parentViewId = 'space') => create(ViewPBSchema, { id, name: `Renamed ${id}`, parentViewId, layout, oneOfExtra: { case: 'extra', value: JSON.stringify({ [key]: true, retained: 'yes' }) } });
function fixture(views: ViewPB[] = [], userAuthType = AuthTypePB.Local) {
  const created: ReturnType<typeof create<typeof CreateViewPayloadPBSchema>>[] = [], moves: string[] = [];
  let workspace = 'workspace', scopes = 0, failMove = false, changeWorkspace = false;
  const raw: CoreProcess['request'] = async (event, payload) => {
    if (event === 'GetUserProfile') return { status: Status.Ok, payload: toBinary(UserProfilePBSchema, create(UserProfilePBSchema, { id: 1n, userAuthType })) };
    if (event === 'GetCurrentWorkspaceSetting') { scopes++; if (changeWorkspace && scopes > 1) workspace = 'other'; return { status: Status.Ok, payload: toBinary(WorkspaceLatestPBSchema, create(WorkspaceLatestPBSchema, { workspaceId: workspace })) }; }
    if (event === 'GetAllViews') return { status: Status.Ok, payload: toBinary(RepeatedViewPBSchema, create(RepeatedViewPBSchema, { items: views })) };
    if (event === 'CreateView') {
      const input = fromBinary(CreateViewPayloadPBSchema, payload); created.push(input);
      const view = create(ViewPBSchema, { id: 'created-' + created.length, name: input.name, layout: input.layout, parentViewId: input.parentViewId, oneOfExtra: input.oneOfExtra });
      views.push(view); return { status: Status.Ok, payload: toBinary(ViewPBSchema, view) };
    }
    if (event === 'MoveNestedView') {
      const input = fromBinary(MoveNestedViewPayloadPBSchema, payload);
      if (failMove) return { status: Status.Internal, payload: new Uint8Array() };
      views.find(view => view.id === input.viewId)!.parentViewId = input.newParentId; moves.push(input.viewId);
    }
    return { status: Status.Ok, payload: new Uint8Array() };
  };
  const request = hyperCoreWithGeneralKanban(raw);
  const ensure = async (layout: ViewLayoutPB, marker: string) => {
    const reply = await request('CreateView', toBinary(CreateViewPayloadPBSchema, create(CreateViewPayloadPBSchema, { name: 'General', layout, parentViewId: 'space', oneOfExtra: { case: 'extra', value: JSON.stringify({ [marker]: true }) } })));
    return reply.status === Status.Ok ? fromBinary(ViewPBSchema, reply.payload) : reply;
  };
  return { views, created, moves, ensure, failMove: () => { failMove = true; }, allowMove: () => { failMove = false; }, changeWorkspace: () => { changeWorkspace = true; } };
}
it('deduplicates all three marked views across concurrent renderer, bot and Task Hub creators', async () => {
  const f = fixture([marked('space', ViewLayoutPB.Document, 'is_space', 'workspace')]);
  await Promise.all(Array.from({ length: 5 }, () => Promise.all([
    f.ensure(ViewLayoutPB.Document, 'hyper_general_project'), f.ensure(ViewLayoutPB.Board, 'hyper_general_kanban'), f.ensure(ViewLayoutPB.Calendar, 'hyper_general_calendar'),
  ])));
  expect(f.created).toHaveLength(3);
  const general = f.views.find(view => hyperGeneralKind(view) === 'project')!;
  expect(general.parentViewId).toBe('space');
  expect(f.views.filter(view => ['kanban', 'calendar'].includes(hyperGeneralKind(view) ?? '')).map(view => view.parentViewId)).toEqual([general.id, general.id]);
  expect(f.created.find(view => hyperGeneralKind(view) === 'project')!.initialData.length).toBeGreaterThan(0);
});
it('reparents existing widgets in a local workspace with their IDs and extras', async () => {
  const general = marked('general', ViewLayoutPB.Document, 'hyper_general_project');
  const board = marked('board', ViewLayoutPB.Board, 'hyper_general_kanban'), calendar = marked('calendar', ViewLayoutPB.Calendar, 'hyper_general_calendar');
  const extra = board.oneOfExtra.value;
  const f = fixture([general, board, calendar]);
  const reused = await f.ensure(ViewLayoutPB.Document, 'hyper_general_project');
  expect(reused).toMatchObject({ id: general.id, name: general.name }); expect(f.created).toEqual([]);
  expect(f.moves).toEqual(['board', 'calendar']); expect(board.oneOfExtra.value).toBe(extra);
  await f.ensure(ViewLayoutPB.Document, 'hyper_general_project'); expect(f.moves).toHaveLength(2);
});
it('creates visible General and reuses widgets in place in a shared workspace', async () => {
  const space = marked('space', ViewLayoutPB.Document, 'is_space', 'workspace');
  const board = marked('board', ViewLayoutPB.Board, 'hyper_general_kanban');
  const calendar = marked('calendar', ViewLayoutPB.Calendar, 'hyper_general_calendar');
  const f = fixture([space, board, calendar], AuthTypePB.Server);

  expect(await f.ensure(ViewLayoutPB.Board, 'hyper_general_kanban')).toMatchObject({ id: board.id, parentViewId: space.id });
  expect(await f.ensure(ViewLayoutPB.Calendar, 'hyper_general_calendar')).toMatchObject({ id: calendar.id, parentViewId: space.id });
  expect(f.created).toHaveLength(1);
  expect(f.created[0]).toMatchObject({ name: 'General', parentViewId: space.id, oneOfSection: { case: undefined } });
  expect(f.moves).toEqual([]);
});
it('returns migration errors and safely retries without creating another General', async () => {
  const f = fixture([marked('board', ViewLayoutPB.Board, 'hyper_general_kanban')]); f.failMove();
  expect(await f.ensure(ViewLayoutPB.Document, 'hyper_general_project')).toMatchObject({ status: Status.Internal });
  f.allowMove(); await f.ensure(ViewLayoutPB.Document, 'hyper_general_project');
  expect(f.created).toHaveLength(1); expect(f.moves).toEqual(['board']);
});
it('refuses a workspace switch before creation', async () => {
  const f = fixture(); f.changeWorkspace();
  expect(await f.ensure(ViewLayoutPB.Document, 'hyper_general_project')).toMatchObject({ status: Status.Internal }); expect(f.created).toEqual([]);
});
