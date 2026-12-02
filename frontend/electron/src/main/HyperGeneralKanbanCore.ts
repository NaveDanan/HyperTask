import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { hyperGeneralInitialData, hyperGeneralKind, hyperGeneralSpace } from '@shared/HyperGeneralProject';
import { hyperTaskViewExtra } from '@shared/HyperTaskView';
import { CreateViewPayloadPBSchema, MoveNestedViewPayloadPBSchema, RepeatedViewPBSchema, UpdateViewVisibilityStatusPayloadPBSchema, ViewLayoutPB, ViewPBSchema, ViewSectionPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { UpdateViewIconPayloadPBSchema } from '@shared/protobuf/hyper-folder/icon_pb';
import { GetWorkspaceViewPBSchema, WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import type { CoreProcess, CoreReply } from './core/process';
import { Status } from './core/protocol';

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
    const work = queue.then(async (): Promise<CoreReply> => {
      const current = await request('GetCurrentWorkspaceSetting', empty);
      if (current.status !== Status.Ok) return current;
      if (!workspaceId || fromBinary(WorkspaceLatestPBSchema, current.payload).workspaceId !== workspaceId) {
        return { status: Status.Internal, payload: new TextEncoder().encode('The workspace changed before General could be initialized.') };
      }
      const all = await request('GetAllViews', empty);
      if (all.status !== Status.Ok) return all;
      const views = fromBinary(RepeatedViewPBSchema, all.payload).items;
      const byId = new Map(views.map(view => [view.id, view]));
      const privateViews = await request('ReadPrivateViews', toBinary(GetWorkspaceViewPBSchema, create(GetWorkspaceViewPBSchema, { value: workspaceId })));
      if (privateViews.status !== Status.Ok) return privateViews;
      const privateSpaces = fromBinary(RepeatedViewPBSchema, privateViews.payload).items.filter(view => {
        const extra = hyperTaskViewExtra(view);
        return extra?.is_space === true && extra.space_permission === 1;
      });
      const privateIds = new Set(privateSpaces.map(space => space.id));
      const inPrivateSpace = (view: ViewPB) => privateIds.has(hyperGeneralSpace(view, byId)?.id ?? '');
      const projects = views.filter(view => hyperGeneralKind(view) === 'project');
      let general = projects.find(inPrivateSpace);
      if (!general) {
        const publicProjects = projects.filter(view => {
          const space = hyperGeneralSpace(view, byId);
          return space ? hyperTaskViewExtra(space)?.space_permission !== 1 : view.parentViewId === workspaceId;
        });
        if (publicProjects.length) {
          const user = await request('GetUserProfile', empty);
          if (user.status !== Status.Ok) return user;
          const { id } = fromBinary(UserProfilePBSchema, user.payload);
          general = publicProjects.find(view => view.oneOfCreatedBy.value === id) ?? publicProjects.find(view => view.oneOfCreatedBy.value === undefined);
        }
      }
      const move = async (view: ViewPB, newParentId: string) => {
        const reply = await request('MoveNestedView', toBinary(MoveNestedViewPayloadPBSchema, create(MoveNestedViewPayloadPBSchema, {
          viewId: view.id, newParentId, oneOfToSection: { case: 'toSection', value: ViewSectionPB.Private },
        })));
        if (reply.status === Status.Ok) view.parentViewId = newParentId;
        return reply;
      };
      if (!general || !inPrivateSpace(general)) {
        const preferred = await currentSpace?.();
        let space = privateSpaces.find(view => view.id === input.parentViewId) ?? privateSpaces.find(view => view.id === preferred) ?? privateSpaces[0];
        if (!space) {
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
        }
        if (general) {
          // The flat folder index filters private section entries by ID, even for nested widgets.
          const children = views.filter(view => view.parentViewId === general!.id && ['kanban', 'calendar'].includes(hyperGeneralKind(view) ?? ''));
          if (children.length) {
            const hidden = await request('UpdateViewVisibilityStatus', toBinary(UpdateViewVisibilityStatusPayloadPBSchema, create(UpdateViewVisibilityStatusPayloadPBSchema, {
              viewIds: children.map(view => view.id), isPublic: false,
            })));
            if (hidden.status !== Status.Ok) return hidden;
          }
          const moved = await move(general, space.id);
          if (moved.status !== Status.Ok) return moved;
        } else {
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
      }
      // Moving preserves view IDs, database IDs, favorites, extras and user-selected names.
      for (const view of views) {
        if (!['kanban', 'calendar'].includes(hyperGeneralKind(view) ?? '') || view.parentViewId === general.id || !inPrivateSpace(view)) continue;
        const moved = await move(view, general.id);
        if (moved.status !== Status.Ok) return moved;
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
