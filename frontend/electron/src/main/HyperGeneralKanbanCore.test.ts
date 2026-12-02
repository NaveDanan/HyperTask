import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { expect, it } from 'vitest';
import { hyperGeneralKind } from '@shared/HyperGeneralProject';
import { ErrorCode } from '@shared/protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { DatabasePBSchema, DatabaseViewIdPBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { CreateViewPayloadPBSchema, MoveNestedViewPayloadPBSchema, RepeatedViewPBSchema, ViewLayoutPB, ViewPBSchema, ViewSectionPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { GetWorkspaceViewPBSchema, WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { hyperCoreWithGeneralKanban } from './HyperGeneralKanbanCore';
import type { CoreProcess } from './core/process';
import { Status } from './core/protocol';

const project = 'hyper_general_project', kanban = 'hyper_general_kanban', calendar = 'hyper_general_calendar';
const marked = (id: string, layout: ViewLayoutPB, key: string, parentViewId = 'space', creator = 1n) => create(ViewPBSchema, {
  id, name: `Renamed ${id}`, parentViewId, layout, oneOfCreatedBy: { case: 'createdBy', value: creator },
  oneOfExtra: { case: 'extra', value: JSON.stringify({ [key]: true, retained: 'yes' }) },
});
const space = (id: string, permission: number) => create(ViewPBSchema, {
  id, parentViewId: 'workspace', oneOfExtra: { case: 'extra', value: JSON.stringify({ is_space: true, space_permission: permission }) },
});
const ok = <D extends DescMessage>(schema: D, input: MessageInitShape<D>) => ({ status: Status.Ok, payload: toBinary(schema, create(schema, input)) });

function fixture(views: ViewPB[] = [], privateIds = new Set<string>()) {
  const created: ReturnType<typeof create<typeof CreateViewPayloadPBSchema>>[] = [], moves: string[] = [], attempts: string[] = [];
  const privateReads: string[] = [];
  const refusedMoves = new Set<string>();
  const databases = new Map<string, { id: string; rows: { id: string }[] }>();
  let workspace = 'workspace', failMove = false, changeWorkspaceAfterRead = false;
  const raw: CoreProcess['request'] = async (event, payload) => {
    switch (event) {
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: workspace });
      case 'GetUserProfile': return ok(UserProfilePBSchema, { id: 1n });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: views });
      case 'ReadPrivateViews': {
        const input = fromBinary(GetWorkspaceViewPBSchema, payload);
        expect(input.includeNested).toBe(true);
        privateReads.push(input.value);
        if (changeWorkspaceAfterRead) workspace = 'other';
        return ok(RepeatedViewPBSchema, { items: views.filter(view => privateIds.has(view.id)) });
      }
      case 'CreateView': {
        const input = fromBinary(CreateViewPayloadPBSchema, payload);
        created.push(input);
        const view = create(ViewPBSchema, {
          id: 'created-' + created.length, name: input.name, layout: input.layout, parentViewId: input.parentViewId, oneOfExtra: input.oneOfExtra,
          oneOfCreatedBy: { case: 'createdBy', value: 1n },
        });
        views.push(view);
        if (input.oneOfSection.value === ViewSectionPB.Private) privateIds.add(view.id);
        return ok(ViewPBSchema, view);
      }
      case 'MoveNestedView': {
        const input = fromBinary(MoveNestedViewPayloadPBSchema, payload);
        expect(input.oneOfToSection).toEqual({ case: 'toSection', value: ViewSectionPB.Private });
        expect(input.guardPrivateMove).toBe(true);
        attempts.push(input.viewId);
        if (failMove) return { status: Status.Internal, payload: new Uint8Array() };
        if (refusedMoves.has(input.viewId)) return { ...ok(HyperErrorSchema, { code: ErrorCode.NotEnoughPermissions }), status: Status.Err };
        views.find(view => view.id === input.viewId)!.parentViewId = input.newParentId;
        privateIds.add(input.viewId);
        moves.push(input.viewId);
        return { status: Status.Ok, payload: new Uint8Array() };
      }
      case 'GetDatabase': return ok(DatabasePBSchema, databases.get(fromBinary(DatabaseViewIdPBSchema, payload).value)!);
      case 'UpdateViewIcon': return { status: Status.Ok, payload: new Uint8Array() };
      default: throw Error(event);
    }
  };
  const request = hyperCoreWithGeneralKanban(raw);
  const ensure = async (layout: ViewLayoutPB, marker: string) => {
    const reply = await request('CreateView', toBinary(CreateViewPayloadPBSchema, create(CreateViewPayloadPBSchema, {
      name: 'General', layout, parentViewId: 'space', oneOfExtra: { case: 'extra', value: JSON.stringify({ [marker]: true }) },
    })));
    return reply.status === Status.Ok ? fromBinary(ViewPBSchema, reply.payload) : reply;
  };
  return { request, views, created, moves, attempts, databases, privateReads, privateIds, refusedMoves, ensure,
    failMove: () => { failMove = true; }, allowMove: () => { failMove = false; }, changeWorkspace: () => { changeWorkspaceAfterRead = true; } };
}

it('deduplicates all three marked views across concurrent renderer, bot and Task Hub creators', async () => {
  const personal = space('personal', 1);
  const f = fixture([space('space', 0), personal], new Set([personal.id]));
  await Promise.all(Array.from({ length: 5 }, () => Promise.all([
    f.ensure(ViewLayoutPB.Document, project), f.ensure(ViewLayoutPB.Board, kanban), f.ensure(ViewLayoutPB.Calendar, calendar),
  ])));
  expect(f.created).toHaveLength(3);
  const general = f.views.find(view => hyperGeneralKind(view) === 'project')!;
  expect(general.parentViewId).toBe('personal');
  expect(f.created.map(input => input.oneOfSection.value)).toEqual(Array(3).fill(ViewSectionPB.Private));
  expect(f.views.filter(view => ['kanban', 'calendar'].includes(hyperGeneralKind(view) ?? '')).map(view => view.parentViewId)).toEqual([general.id, general.id]);
  expect(f.created.find(view => hyperGeneralKind(view) === 'project')!.initialData.length).toBeGreaterThan(0);
  expect([...f.privateIds]).toEqual(['personal', 'created-1', 'created-2', 'created-3']);
});

it('registers General and every nested view by ID in parent order, including under an already private space', async () => {
  const personal = space('space', 1);
  const general = marked('general', ViewLayoutPB.Document, project);
  const board = marked('board', ViewLayoutPB.Board, kanban, general.id);
  const event = marked('event', ViewLayoutPB.Calendar, calendar, general.id);
  const notes = marked('notes', ViewLayoutPB.Document, 'notes', board.id);
  const f = fixture([notes, event, board, general, personal], new Set([personal.id, event.id]));

  expect(await f.ensure(ViewLayoutPB.Document, project)).toMatchObject({ id: general.id, name: general.name });
  expect(f.moves).toEqual([general.id, board.id, notes.id]);
  expect([...f.privateIds]).toEqual([personal.id, event.id, general.id, board.id, notes.id]);
  expect([general.parentViewId, board.parentViewId, notes.parentViewId]).toEqual([personal.id, general.id, board.id]);
  await f.ensure(ViewLayoutPB.Document, project);
  expect(f.attempts).toEqual(f.moves);
  expect(f.created).toEqual([]);
});

it('leaves other creators, unknown creators and mixed-owner General subtrees untouched', async () => {
  const personal = space('personal', 1), publicSpace = space('space', 0);
  const other = marked('other-general', ViewLayoutPB.Document, project, publicSpace.id, 2n);
  const unknown = marked('unknown-general', ViewLayoutPB.Document, project);
  unknown.oneOfCreatedBy = { case: undefined };
  const mixed = marked('mixed-general', ViewLayoutPB.Document, project);
  const board = marked('board', ViewLayoutPB.Board, kanban, mixed.id);
  const notes = marked('notes', ViewLayoutPB.Document, 'notes', board.id, 2n);
  const f = fixture([personal, publicSpace, other, unknown, mixed, board, notes], new Set([personal.id]));

  expect(await f.ensure(ViewLayoutPB.Board, kanban)).toMatchObject({ id: 'created-2', parentViewId: 'created-1' });
  expect(f.attempts).toEqual([]);
  expect([other.parentViewId, unknown.parentViewId, mixed.parentViewId, board.parentViewId, notes.parentViewId])
    .toEqual([publicSpace.id, publicSpace.id, publicSpace.id, mixed.id, board.id]);
  expect([...f.privateIds]).toEqual([personal.id, 'created-1', 'created-2']);
});

it('creates a fresh General when the core finds an ineligible descendant excluded from the view index', async () => {
  const personal = space('personal', 1), publicSpace = space('space', 0);
  const general = marked('public-general', ViewLayoutPB.Document, project);
  const board = marked('board', ViewLayoutPB.Board, kanban, general.id);
  const f = fixture([personal, publicSpace, general, board], new Set([personal.id]));
  f.refusedMoves.add(general.id);

  expect(await f.ensure(ViewLayoutPB.Board, kanban)).toMatchObject({ id: 'created-2', parentViewId: 'created-1' });
  expect(f.attempts).toEqual([general.id]);
  expect(f.moves).toEqual([]);
  expect([...f.privateIds]).toEqual([personal.id, 'created-1', 'created-2']);
});

it('moves the owner’s public legacy widget with its database and rows and creates a fresh widget for an ineligible legacy view', async () => {
  const publicSpace = space('space', 0);
  const board = marked('board', ViewLayoutPB.Board, kanban, 'workspace');
  const otherEvent = marked('other-event', ViewLayoutPB.Calendar, calendar, publicSpace.id, 2n);
  const mixedEvent = marked('mixed-event', ViewLayoutPB.Calendar, calendar, publicSpace.id);
  const notes = marked('notes', ViewLayoutPB.Document, 'notes', mixedEvent.id, 2n);
  const f = fixture([publicSpace, board, otherEvent, mixedEvent, notes]);
  f.databases.set(board.id, { id: 'original-database', rows: [{ id: 'original-row' }] });

  const moved = await f.ensure(ViewLayoutPB.Board, kanban);
  expect(moved).toMatchObject({ id: board.id, parentViewId: 'created-2', oneOfExtra: board.oneOfExtra });
  const reply = await f.request('GetDatabase', toBinary(DatabaseViewIdPBSchema, create(DatabaseViewIdPBSchema, { value: board.id })));
  expect(fromBinary(DatabasePBSchema, reply.payload)).toMatchObject({ id: 'original-database', rows: [{ id: 'original-row' }] });
  expect(await f.ensure(ViewLayoutPB.Calendar, calendar)).toMatchObject({ id: 'created-3', parentViewId: 'created-2' });
  expect(f.created.map(input => input.oneOfSection.value)).toEqual(Array(3).fill(ViewSectionPB.Private));
  expect(f.attempts).toEqual([board.id]);
  expect([otherEvent.parentViewId, mixedEvent.parentViewId, notes.parentViewId]).toEqual([publicSpace.id, publicSpace.id, mixedEvent.id]);
});

it('leaves descendants public when the parent move fails and registers them after the parent on retry', async () => {
  const personal = space('personal', 1), publicSpace = space('space', 0);
  const general = marked('general', ViewLayoutPB.Document, project);
  const event = marked('event', ViewLayoutPB.Calendar, calendar, general.id);
  const f = fixture([personal, publicSpace, general, event], new Set([personal.id]));
  f.failMove();

  expect(await f.ensure(ViewLayoutPB.Document, project)).toMatchObject({ status: Status.Internal });
  expect(f.attempts).toEqual([general.id]);
  expect(general.parentViewId).toBe(publicSpace.id);
  expect([...f.privateIds]).toEqual([personal.id]);
  f.allowMove();
  expect(await f.ensure(ViewLayoutPB.Document, project)).toMatchObject({ id: general.id, parentViewId: personal.id });
  expect(f.moves).toEqual([general.id, event.id]);
  expect(f.created).toEqual([]);
});

it('aborts on a workspace switch after the view reads and before any mutation', async () => {
  const f = fixture([space('space', 0), marked('general', ViewLayoutPB.Document, project)]);
  f.changeWorkspace();
  expect(await f.ensure(ViewLayoutPB.Document, project)).toEqual({
    status: Status.Internal, payload: new TextEncoder().encode('The workspace changed before General could be initialized.'),
  });
  expect(f.privateReads).toEqual(['workspace']);
  expect(f.created).toEqual([]);
  expect(f.attempts).toEqual([]);
});
