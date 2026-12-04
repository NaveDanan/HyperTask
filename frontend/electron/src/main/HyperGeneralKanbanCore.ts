import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { hyperGeneralInitialData, hyperGeneralKind } from '@shared/HyperGeneralProject';
import { hyperTaskViewExtra } from '@shared/HyperTaskView';
import { CreateViewPayloadPBSchema, MoveNestedViewPayloadPBSchema, RepeatedViewPBSchema, ViewLayoutPB, ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { UpdateViewIconPayloadPBSchema } from '@shared/protobuf/hyper-folder/icon_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { hyperIsSharedWorkspace } from './HyperSharedWorkspace';
import type { CoreProcess, CoreReply } from './core/process';
import { Status } from './core/protocol';

/** A single main-process queue covers Home, General calendar initialization, Task Hub and every bot. */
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
      const profile = await request('GetUserProfile', empty);
      if (profile.status !== Status.Ok) return profile;
      const sharedWorkspace = hyperIsSharedWorkspace(fromBinary(UserProfilePBSchema, profile.payload));
      const current = await request('GetCurrentWorkspaceSetting', empty);
      if (current.status !== Status.Ok) return current;
      if (!workspaceId || fromBinary(WorkspaceLatestPBSchema, current.payload).workspaceId !== workspaceId) {
        return { status: Status.Internal, payload: new TextEncoder().encode('The workspace changed before General could be initialized.') };
      }
      const all = await request('GetAllViews', empty);
      if (all.status !== Status.Ok) return all;
      const views = fromBinary(RepeatedViewPBSchema, all.payload).items;
      let general = views.find(view => hyperGeneralKind(view) === 'project');
      if (!general) {
        const preferred = await currentSpace?.();
        const requested = views.find(view => view.id === input.parentViewId && hyperTaskViewExtra(view)?.is_space === true) ?? views.find(view => view.id === preferred && hyperTaskViewExtra(view)?.is_space === true);
        const space = requested && hyperTaskViewExtra(requested)?.is_space === true ? requested : views.find(view => hyperTaskViewExtra(view)?.is_space === true);
        const reply = await request('CreateView', toBinary(CreateViewPayloadPBSchema, create(CreateViewPayloadPBSchema, {
          parentViewId: space?.id ?? workspaceId, name: 'General', layout: ViewLayoutPB.Document, initialData: hyperGeneralInitialData(),
          oneOfExtra: { case: 'extra', value: JSON.stringify({ hyper_general_project: true }) },
        })));
        if (reply.status !== Status.Ok) return reply;
        general = fromBinary(ViewPBSchema, reply.payload);
        // Emoji icons use the existing view icon API. Failure does not hide a created page.
        await request('UpdateViewIcon', toBinary(UpdateViewIconPayloadPBSchema, create(UpdateViewIconPayloadPBSchema, {
          viewId: general.id, oneOfIcon: { case: 'icon', value: { ty: 0, value: '🌐' } },
        })));
      }
      if (!sharedWorkspace) {
        // Moving preserves view IDs, database IDs, favorites, extras and user-selected names.
        for (const view of views) {
          if (!['kanban', 'calendar'].includes(hyperGeneralKind(view) ?? '') || view.parentViewId === general.id) continue;
          const moved = await request('MoveNestedView', toBinary(MoveNestedViewPayloadPBSchema, create(MoveNestedViewPayloadPBSchema, { viewId: view.id, newParentId: general.id })));
          if (moved.status !== Status.Ok) return moved;
          view.parentViewId = general.id;
        }
      }
      const existing: ViewPB | undefined = kind === 'project' ? general : views.find(view => hyperGeneralKind(view) === kind);
      if (existing) return { status: Status.Ok, payload: toBinary(ViewPBSchema, existing) };
      return request('CreateView', toBinary(CreateViewPayloadPBSchema, { ...input, parentViewId: general.id }));
    });
    queue = work.catch(() => {});
    return work;
  };
}
