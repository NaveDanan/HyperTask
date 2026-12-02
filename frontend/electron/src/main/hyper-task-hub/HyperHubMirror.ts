import { HYPER_HUB_ORIGIN_FIELD_NAME, HYPER_HUB_SOURCE_LINK_FIELD_NAME } from '@shared/HyperHubSyncFields';
import { hyperGeneralKind } from '@shared/HyperGeneralProject';
import { GetWorkspaceViewPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { ensureHyperGeneralProjectCore } from '../HyperGeneralProjectCore';
import { AFRolePB, AuthTypePB, WorkspaceTypePB, UserWorkspaceIdPBSchema } from '@shared/protobuf/hyper-user/workspace_pb';
import { UserProfilePBSchema, UserWorkspacePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AFAccessLevelPB, SharedViewSectionPB, GetSharedViewSectionResponsePBSchema,
  RepeatedSharedUserPBSchema, GetSharedUsersPayloadPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { hyperIsGeneralKanban } from '@shared/HyperTaskView';
import { CreateViewPayloadPBSchema, RepeatedViewPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { DatabasePBSchema, DatabaseViewIdPBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { CreateFieldPayloadPBSchema, FieldPBSchema, FieldType, GetFieldPayloadPBSchema, RepeatedFieldPBSchema } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { CellIdPBSchema, CellPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { CreateRowPayloadPBSchema, RowMetaPBSchema } from '@shared/protobuf/hyper-database2/row_entities_pb';
import { OrderObjectPositionTypePB } from '@shared/protobuf/hyper-database2/position_entities_pb';
import { HyperBotsProjectCore, type HyperBotsProjectRequest } from '../HyperBotsProjectCore';

const queues = new Map<string, Promise<unknown>>();
export class HyperHubMirror {
  constructor(private readonly request: HyperBotsProjectRequest, private readonly account: string, private readonly workspace: string) {}
  private async writable(core: HyperBotsProjectCore, view?: ViewPB) {
    const user = await core.read('GetUserProfile', UserProfilePBSchema);
    if (user.userAuthType === AuthTypePB.Local || user.workspaceType === WorkspaceTypePB.LocalW) return;
    if (view?.oneOfCreatedBy.value === user.id) return;
    const workspace = await core.read('GetUserWorkspace', UserWorkspacePBSchema, UserWorkspaceIdPBSchema, { workspaceId: this.workspace });
    if (workspace.workspaceId !== this.workspace) throw new Error('Workspace changed.');
    const member = workspace.oneOfRole.case === 'role' && workspace.oneOfRole.value !== AFRolePB.Guest;
    if (member && (!view || (await core.read('GetSharedViewSection', GetSharedViewSectionResponsePBSchema,
      ViewIdPBSchema, { value: view.id })).section === SharedViewSectionPB.PublicSection)) return;
    if (view && user.email) {
      const users = await core.read('GetSharedUsers', RepeatedSharedUserPBSchema, GetSharedUsersPayloadPBSchema, { viewId: view.id });
      if (users.items.some(u => u.email === user.email && [AFAccessLevelPB.FullAccess, AFAccessLevelPB.ReadAndWrite].includes(u.accessLevel))) return;
    }
    throw new Error('Board write access denied.');
  }
  private async privateViewIds(core: HyperBotsProjectCore) {
    const result = await core.read('ReadPrivateViews', RepeatedViewPBSchema, GetWorkspaceViewPBSchema, {
      value: this.workspace, includeNested: true,
    }).catch(() => undefined);
    return new Set(result?.items.map(view => view.id));
  }
  private async board(signal: AbortSignal, create: boolean, requirePrivate = false) {
    const core = new HyperBotsProjectCore(this.request, this.account, signal);
    if (await core.pin() !== this.workspace) throw new Error('Workspace changed.');
    const boards = await core.read('GetAllViews', RepeatedViewPBSchema);
    const privateIds = await this.privateViewIds(core);
    const marked = boards.items.filter(view => hyperGeneralKind(view) === 'kanban');
    const projects = new Set(boards.items.filter(view => hyperGeneralKind(view) === 'project').map(view => view.id));
    const privateBoard = marked.find(view => privateIds.has(view.id) && projects.has(view.parentViewId));
    if (requirePrivate && !privateBoard && marked.length) throw new Error('The board is outside private General.');
    const board = privateBoard ?? marked[0];
    if (!board) await this.writable(core);
    const view = board ? await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: board.id }) :
      create ? await core.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, { parentViewId: (await ensureHyperGeneralProjectCore(core, this.workspace)).id, layout: ViewLayoutPB.Board,
        name: 'Hyper-Kanban', oneOfExtra: { case: 'extra', value: JSON.stringify({ hyper_general_kanban: true }) } }) : undefined;
    if (view && (!hyperIsGeneralKanban(view) || view.oneOfIsLocked.value)) throw new Error('Board is unavailable.');
    const isPrivate = view !== undefined && (board ? privateBoard?.id === view.id : (await this.privateViewIds(core)).has(view.id));
    if (requirePrivate && view && !isPrivate) throw new Error('The board is outside private General.');
    if (view) await this.writable(core, view);
    await core.pin();
    return { core, view, views: boards.items, isPrivate };
  }
  enqueue<T>(run: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([this.account, this.workspace]);
    const work = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(run);
    queues.set(key, work);
    return work.finally(() => { if (queues.get(key) === work) queues.delete(key); });
  }
  withBoard<T>(signal: AbortSignal, create: boolean, run: (ctx: {
    core: HyperBotsProjectCore; view: ViewPB | undefined; views: ViewPB[];
    isPrivate: boolean;
    verifyPrivate: () => Promise<boolean>;
    verifyWritable: (view: ViewPB) => Promise<void>;
  }) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      const { core, view, views, isPrivate } = await this.board(signal, create);
      return run({ core, view, views, isPrivate, verifyPrivate: async () => !!view && (await this.privateViewIds(core)).has(view.id),
        verifyWritable: current => this.writable(core, current) });
    });
  }
  async destination(signal: AbortSignal, requirePrivate = false) {
    const { view } = await this.board(signal, false, requirePrivate);
    return { boardId: view?.id, destination: view?.name || 'Hyper-Kanban', audience: this.workspace };
  }
  apply(input: { boardId?: string; destination: string; title: string; link: string; originKey: string }, signal: AbortSignal, check: () => Promise<void>) {
    return this.enqueue(async () => {
      await check();
      const requirePrivate = input.link.startsWith('hypertask:');
      const { core, view } = await this.board(signal, true, requirePrivate);
      if (!view || input.boardId && input.boardId !== view.id || (view.name || 'Hyper-Kanban') !== input.destination) throw new Error('Board changed.');
      const viewId = view.id;
      const db = await core.read('GetDatabase', DatabasePBSchema, DatabaseViewIdPBSchema, { value: viewId });
      const { items } = await core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, { viewId });
      const title = items.find(f => f.isPrimary && f.fieldType === FieldType.RichText);
      if (!title) throw new Error('Board has no title field.');
      const verifyPrivacy = async () => {
        if (requirePrivate && !(await this.privateViewIds(core)).has(viewId)) throw new Error('The board is outside private General.');
      };
      const ensure = async (name: string) => {
        const fields = items.filter(f => f.name === name);
        if (fields.length > 1 || fields[0] && (fields[0].isPrimary || fields[0].fieldType !== FieldType.RichText)) throw new Error('Ambiguous board fields.');
        if (fields[0]) return fields[0];
        await verifyPrivacy();
        return core.write('CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, {
          viewId, fieldType: FieldType.RichText, oneOfFieldName: { case: 'fieldName', value: name } });
      };
      const origin = await ensure(HYPER_HUB_ORIGIN_FIELD_NAME);
      const target = (rowId: string) => ({ kind: 'hypertask' as const, rowId, viewId, databaseId: db.id, workspaceId: this.workspace });
      for (const row of db.rows) {
        const cell = await core.read('GetCell', CellPBSchema, CellIdPBSchema, { viewId, rowId: row.id, fieldId: origin.id });
        if (new TextDecoder().decode(cell.data) === input.originKey) { await check(); return target(row.id); }
      }
      const link = await ensure(HYPER_HUB_SOURCE_LINK_FIELD_NAME);
      await check();
      const current = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: viewId });
      if (current.id !== viewId || current.oneOfIsLocked.value || !hyperIsGeneralKanban(current)) throw new Error('Board changed.');
      await this.writable(core, current);
      await verifyPrivacy();
      const row = await core.write('CreateRow', RowMetaPBSchema, CreateRowPayloadPBSchema, { viewId, rowPosition: { position: OrderObjectPositionTypePB.End },
        data: { [title.id]: input.title, [link.id]: input.link, [origin.id]: input.originKey } });
      if (!row.id) throw new Error('Missing row receipt.');
      return target(row.id);
    });
  }
}
