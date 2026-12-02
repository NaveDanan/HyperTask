import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { expect, it } from 'vitest';
import { hyperGeneralKind } from '@shared/HyperGeneralProject';
import { CreateViewPayloadPBSchema, MoveNestedViewPayloadPBSchema, RepeatedViewPBSchema, UpdateViewVisibilityStatusPayloadPBSchema, ViewLayoutPB, ViewPBSchema, ViewSectionPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { hyperCoreWithGeneralKanban } from './HyperGeneralKanbanCore';
import type { CoreProcess } from './core/process';
import { Status } from './core/protocol';
const marked = (id: string, layout: ViewLayoutPB, key: string, parentViewId = 'space') => create(ViewPBSchema, { id, name: `Renamed ${id}`, parentViewId, layout, oneOfExtra: { case: 'extra', value: JSON.stringify({ [key]: true, retained: 'yes' }) } });
const space = (id: string, permission: number) => create(ViewPBSchema, {
  id, parentViewId: 'workspace', oneOfExtra: { case: 'extra', value: JSON.stringify({ is_space: true, space_permission: permission }) },
});
function fixture(views: ViewPB[] = [], privateSpaces: ViewPB[] = []) {
  const created: ReturnType<typeof create<typeof CreateViewPayloadPBSchema>>[] = [], moves: string[] = [], hidden: string[] = [];
  let workspace = 'workspace', scopes = 0, failMove = false, changeWorkspace = false;
  const raw: CoreProcess['request'] = async (event, payload) => {
    if (event === 'GetCurrentWorkspaceSetting') { scopes++; if (changeWorkspace && scopes > 1) workspace = 'other'; return { status: Status.Ok, payload: toBinary(WorkspaceLatestPBSchema, create(WorkspaceLatestPBSchema, { workspaceId: workspace })) }; }
    if (event === 'GetUserProfile') return { status: Status.Ok, payload: toBinary(UserProfilePBSchema, create(UserProfilePBSchema, { id: 1n })) };
    if (event === 'GetAllViews') return { status: Status.Ok, payload: toBinary(RepeatedViewPBSchema, create(RepeatedViewPBSchema, { items: views })) };
    if (event === 'ReadPrivateViews') return { status: Status.Ok, payload: toBinary(RepeatedViewPBSchema, create(RepeatedViewPBSchema, { items: privateSpaces })) };
    if (event === 'UpdateViewVisibilityStatus') {
      const input = fromBinary(UpdateViewVisibilityStatusPayloadPBSchema, payload);
      expect(input.isPublic).toBe(false);
      hidden.push(...input.viewIds);
    }
    if (event === 'CreateView') {
      const input = fromBinary(CreateViewPayloadPBSchema, payload); created.push(input);
      const view = create(ViewPBSchema, { id: 'created-' + created.length, name: input.name, layout: input.layout, parentViewId: input.parentViewId, oneOfExtra: input.oneOfExtra });
      views.push(view);
      if (input.parentViewId === workspace && input.oneOfSection.value === ViewSectionPB.Private) privateSpaces.push(view);
      return { status: Status.Ok, payload: toBinary(ViewPBSchema, view) };
    }
    if (event === 'MoveNestedView') {
      const input = fromBinary(MoveNestedViewPayloadPBSchema, payload);
      expect(input.oneOfToSection).toEqual({ case: 'toSection', value: ViewSectionPB.Private });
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
  return { views, created, moves, hidden, ensure, failMove: () => { failMove = true; }, allowMove: () => { failMove = false; }, changeWorkspace: () => { changeWorkspace = true; } };
}
it('deduplicates all three marked views across concurrent renderer, bot and Task Hub creators', async () => {
  const personal = space('personal', 1);
  const f = fixture([space('space', 0), personal], [personal]);
  await Promise.all(Array.from({ length: 5 }, () => Promise.all([
    f.ensure(ViewLayoutPB.Document, 'hyper_general_project'), f.ensure(ViewLayoutPB.Board, 'hyper_general_kanban'), f.ensure(ViewLayoutPB.Calendar, 'hyper_general_calendar'),
  ])));
  expect(f.created).toHaveLength(3);
  const general = f.views.find(view => hyperGeneralKind(view) === 'project')!;
  expect(general.parentViewId).toBe('personal');
  expect(f.created.map(input => input.oneOfSection.value)).toEqual(Array(3).fill(ViewSectionPB.Private));
  expect(f.views.filter(view => ['kanban', 'calendar'].includes(hyperGeneralKind(view) ?? '')).map(view => view.parentViewId)).toEqual([general.id, general.id]);
  expect(f.created.find(view => hyperGeneralKind(view) === 'project')!.initialData.length).toBeGreaterThan(0);
});
it('migrates existing widgets with their IDs and extras, respects renamed General and does not reseed it', async () => {
  const personal = space('space', 1);
  const general = marked('general', ViewLayoutPB.Document, 'hyper_general_project');
  const board = marked('board', ViewLayoutPB.Board, 'hyper_general_kanban'), calendar = marked('calendar', ViewLayoutPB.Calendar, 'hyper_general_calendar');
  const extra = board.oneOfExtra.value;
  const f = fixture([personal, general, board, calendar], [personal]);
  const reused = await f.ensure(ViewLayoutPB.Document, 'hyper_general_project');
  expect(reused).toMatchObject({ id: general.id, name: general.name }); expect(f.created).toEqual([]);
  expect(f.moves).toEqual(['board', 'calendar']); expect(board.oneOfExtra.value).toBe(extra);
  await f.ensure(ViewLayoutPB.Document, 'hyper_general_project'); expect(f.moves).toHaveLength(2);
});
it('creates a private space and moves the owner’s public General while leaving standalone public widgets in place', async () => {
  const general = marked('general', ViewLayoutPB.Document, 'hyper_general_project');
  general.oneOfCreatedBy = { case: 'createdBy', value: 1n };
  const publicBoard = marked('public-board', ViewLayoutPB.Board, 'hyper_general_kanban');
  const attachedCalendar = marked('calendar', ViewLayoutPB.Calendar, 'hyper_general_calendar', general.id);
  const f = fixture([space('space', 0), general, publicBoard, attachedCalendar]);
  const board = await f.ensure(ViewLayoutPB.Board, 'hyper_general_kanban');
  expect(f.created).toHaveLength(2);
  const privateSpace = f.created[0]!;
  expect(privateSpace).toMatchObject({ parentViewId: 'workspace', oneOfSection: { case: 'section', value: ViewSectionPB.Private } });
  expect(JSON.parse(privateSpace.oneOfExtra.value!)).toMatchObject({
    is_space: true, space_permission: 1, space_created_at: expect.any(Number), space_icon: 'interface_essential/home-3', space_icon_color: '0xFFA34AFD',
  });
  expect(f.moves).toEqual(['general']);
  expect(f.hidden).toEqual(['calendar']);
  expect(general.parentViewId).toBe('created-1');
  expect(publicBoard.parentViewId).toBe('space');
  expect(attachedCalendar.parentViewId).toBe('general');
  expect(board).toMatchObject({ id: 'created-2', parentViewId: 'general' });
});
it('ignores General pages owned by other members even if the flat index returns them', async () => {
  const publicGeneral = marked('public-general', ViewLayoutPB.Document, 'hyper_general_project');
  publicGeneral.oneOfCreatedBy = { case: 'createdBy', value: 2n };
  const privateGeneral = marked('other-private-general', ViewLayoutPB.Document, 'hyper_general_project', 'hidden-space');
  const personal = space('personal', 1);
  const f = fixture([publicGeneral, privateGeneral, space('space', 0), personal], [personal]);
  expect(await f.ensure(ViewLayoutPB.Document, 'hyper_general_project')).toMatchObject({ id: 'created-1', parentViewId: personal.id });
  expect(f.moves).toEqual([]);
});
it('returns migration errors and safely retries without creating another General', async () => {
  const personal = space('space', 1);
  const f = fixture([personal, marked('board', ViewLayoutPB.Board, 'hyper_general_kanban')], [personal]); f.failMove();
  expect(await f.ensure(ViewLayoutPB.Document, 'hyper_general_project')).toMatchObject({ status: Status.Internal });
  f.allowMove(); await f.ensure(ViewLayoutPB.Document, 'hyper_general_project');
  expect(f.created).toHaveLength(1); expect(f.moves).toEqual(['board']);
});
it('refuses a workspace switch before creation', async () => {
  const f = fixture(); f.changeWorkspace();
  expect(await f.ensure(ViewLayoutPB.Document, 'hyper_general_project')).toMatchObject({ status: Status.Internal }); expect(f.created).toEqual([]);
});
