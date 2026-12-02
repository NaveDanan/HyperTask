import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { hyperGeneralInitialData, hyperGeneralKind, hyperGeneralSpace } from '@shared/HyperGeneralProject';
import { hyperTaskViewExtra } from '@shared/HyperTaskView';
import { ErrorCode } from '@shared/protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { CreateViewPayloadPBSchema, MoveNestedViewPayloadPBSchema, RepeatedViewPBSchema, ViewLayoutPB, ViewPBSchema, ViewSectionPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { UpdateViewIconPayloadPBSchema } from '@shared/protobuf/hyper-folder/icon_pb';
import { GetWorkspaceViewPBSchema, WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import type { CoreProcess, CoreReply } from './core/process';
import { Status } from './core/protocol';

function refusedOwnership(reply: CoreReply): boolean {
  if (reply.status !== Status.Err) return false;
  try { return fromBinary(HyperErrorSchema, reply.payload).code === ErrorCode.NotEnoughPermissions; }
  catch { return false; }
}

/** A single main-process queue covers Home, the calendar pin, Task Hub and every bot. */
export function hyperCoreWithGeneralKanban(request: CoreProcess['request'], currentSpace?: () => Promise<unknown>): CoreProcess['request'] {
  const empty = new Uint8Array();
  let queue: Promise<unknown> = Promise.resolve();
  return async (event, payload) => {
    if (event !== 'CreateView') return request(event, payload);
    let input;
    try { input = fromBinary(CreateViewPayloadPBSchema, payload); } catch { return request(event, payload); }
    const kind = hyperGeneralKind(input);
    if (!kind) return request(event, payload);
    const initial = await request('GetCurrentWorkspaceSetting', empty);
    if (initial.status !== Status.Ok) return initial;
    const { workspaceId } = fromBinary(WorkspaceLatestPBSchema, initial.payload);
    const checkWorkspace = async () => {
      const current = await request('GetCurrentWorkspaceSetting', empty);
      if (current.status !== Status.Ok) return current;
      if (!workspaceId || fromBinary(WorkspaceLatestPBSchema, current.payload).workspaceId !== workspaceId) {
        return { status: Status.Internal, payload: new TextEncoder().encode('The workspace changed before General could be initialized.') };
      }
    };
    const work = queue.then(async (): Promise<CoreReply> => {
      const beforeRead = await checkWorkspace();
      if (beforeRead) return beforeRead;
      const user = await request('GetUserProfile', empty);
      if (user.status !== Status.Ok) return user;
      const { id: userId } = fromBinary(UserProfilePBSchema, user.payload);
      const preferred = await currentSpace?.();
      const all = await request('GetAllViews', empty);
      if (all.status !== Status.Ok) return all;
      const privateViews = await request('ReadPrivateViews', toBinary(GetWorkspaceViewPBSchema, create(GetWorkspaceViewPBSchema, {
        value: workspaceId, includeNested: true,
      })));
      const beforeWrite = await checkWorkspace();
      if (beforeWrite) return beforeWrite;
      if (privateViews.status !== Status.Ok) return privateViews;

      const views = fromBinary(RepeatedViewPBSchema, all.payload).items;
      const byId = new Map(views.map(view => [view.id, view]));
      const privateEntries = fromBinary(RepeatedViewPBSchema, privateViews.payload).items;
      const privateIds = new Set(privateEntries.map(view => view.id));
      const privateSpaces = privateEntries.filter(view => {
        const extra = hyperTaskViewExtra(view);
        return view.parentViewId === workspaceId && extra?.is_space === true && extra.space_permission === 1;
      });
      const spaceIds = new Set(privateSpaces.map(space => space.id));
      const inPrivateSpace = (view: ViewPB) => spaceIds.has(hyperGeneralSpace(view, byId)?.id ?? '');

      const children = new Map<string, ViewPB[]>();
      for (const view of views) {
        const siblings = children.get(view.parentViewId);
        if (siblings) siblings.push(view);
        else children.set(view.parentViewId, [view]);
      }
      const subtree = (root: ViewPB) => {
        const tree = new Map([[root.id, root]]);
        for (const view of tree.values()) {
          for (const child of children.get(view.id) ?? []) {
            if (!tree.has(child.id)) tree.set(child.id, child);
          }
        }
        return [...tree.values()];
      };
      const canRegister = (view: ViewPB) => privateIds.has(view.id) ||
        subtree(view).every(child => child.oneOfCreatedBy.value === userId);
      const move = async (view: ViewPB, newParentId: string) => {
        const reply = await request('MoveNestedView', toBinary(MoveNestedViewPayloadPBSchema, create(MoveNestedViewPayloadPBSchema, {
          viewId: view.id, newParentId, guardPrivateMove: true,
          oneOfToSection: { case: 'toSection', value: ViewSectionPB.Private },
        })));
        if (reply.status === Status.Ok) {
          view.parentViewId = newParentId;
          privateIds.add(view.id);
        }
        return reply;
      };

      // Register each descendant only after its parent is private. The flat index filters by ID.
      const registerDescendants = async (root: ViewPB) => {
        for (const child of subtree(root).slice(1)) {
          if (privateIds.has(child.id)) continue;
          const registered = await move(child, child.parentViewId);
          if (registered.status !== Status.Ok) return registered;
        }
      };
      const projects = views.filter(view => hyperGeneralKind(view) === 'project' && subtree(view).every(canRegister));
      const inSpace = projects.filter(inPrivateSpace);
      const candidates = [...inSpace.filter(view => privateIds.has(view.id)), ...inSpace.filter(view => !privateIds.has(view.id)),
        ...projects.filter(view => !inPrivateSpace(view))];
      let space = privateSpaces.find(view => view.id === input.parentViewId) ?? privateSpaces.find(view => view.id === preferred) ?? privateSpaces[0];
      const ensureSpace = async () => {
        if (space) return;
        const reply = await request('CreateView', toBinary(CreateViewPayloadPBSchema, create(CreateViewPayloadPBSchema, {
          parentViewId: workspaceId, name: 'Private', layout: ViewLayoutPB.Document,
          oneOfSection: { case: 'section', value: ViewSectionPB.Private },
          oneOfExtra: { case: 'extra', value: JSON.stringify({
            is_space: true, space_permission: 1, space_created_at: Date.now(),
            space_icon: 'interface_essential/home-3', space_icon_color: '0xFFA34AFD',
          }) },
        })));
        if (reply.status !== Status.Ok) return reply;
        space = fromBinary(ViewPBSchema, reply.payload);
      };
      let general: ViewPB | undefined;
      for (const candidate of candidates) {
        let parentId = candidate.parentViewId;
        if (!inPrivateSpace(candidate)) {
          const error = await ensureSpace();
          if (error) return error;
          parentId = space.id;
        }
        if (!privateIds.has(candidate.id) || candidate.parentViewId !== parentId) {
          const moved = await move(candidate, parentId);
          if (refusedOwnership(moved)) continue;
          if (moved.status !== Status.Ok) return moved;
        }
        general = candidate;
        break;
      }
      if (!general) {
        const error = await ensureSpace();
        if (error) return error;
        const reply = await request('CreateView', toBinary(CreateViewPayloadPBSchema, create(CreateViewPayloadPBSchema, {
          parentViewId: space.id, name: 'General', layout: ViewLayoutPB.Document, initialData: hyperGeneralInitialData(),
          oneOfSection: { case: 'section', value: ViewSectionPB.Private },
          oneOfExtra: { case: 'extra', value: JSON.stringify({ hyper_general_project: true }) },
        })));
        if (reply.status !== Status.Ok) return reply;
        general = fromBinary(ViewPBSchema, reply.payload);
        // Emoji icons use the existing view icon API. Failure does not hide a created page.
        await request('UpdateViewIcon', toBinary(UpdateViewIconPayloadPBSchema, create(UpdateViewIconPayloadPBSchema, {
          viewId: general.id, oneOfIcon: { case: 'icon', value: { ty: 0, value: '🌐' } },
        })));
      }

      const generalRegistration = await registerDescendants(general);
      if (generalRegistration) return generalRegistration;
      // Legacy widgets lived directly in a space or the workspace. Moving preserves their databases.
      for (const view of views) {
        const widget = hyperGeneralKind(view);
        if (widget !== 'kanban' && widget !== 'calendar') continue;
        const parent = byId.get(view.parentViewId);
        const standalone = view.parentViewId === workspaceId || parent && hyperTaskViewExtra(parent)?.is_space === true;
        if (!standalone || !subtree(view).every(canRegister)) continue;
        const moved = await move(view, general.id);
        if (refusedOwnership(moved)) continue;
        if (moved.status !== Status.Ok) return moved;
        const widgetRegistration = await registerDescendants(view);
        if (widgetRegistration) return widgetRegistration;
      }
      const existing = kind === 'project' ? general : views.find(view => view.parentViewId === general.id && hyperGeneralKind(view) === kind);
      if (existing) return { status: Status.Ok, payload: toBinary(ViewPBSchema, existing) };
      return request('CreateView', toBinary(CreateViewPayloadPBSchema, {
        ...input, parentViewId: general.id, oneOfSection: { case: 'section', value: ViewSectionPB.Private },
      }));
    });
    queue = work.catch(() => {});
    return work;
  };
}
