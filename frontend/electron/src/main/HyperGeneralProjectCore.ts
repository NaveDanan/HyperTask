import { CreateViewPayloadPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import type { HyperBotsProjectCore } from './HyperBotsProjectCore';
/** Marked CreateView is deduplicated and migrated by the main-process General guard. */
export function ensureHyperGeneralProjectCore(core: HyperBotsProjectCore, workspaceId: string) {
  return core.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, { parentViewId: workspaceId, name: 'General', layout: ViewLayoutPB.Document,
    oneOfExtra: { case: 'extra', value: JSON.stringify({ hyper_general_project: true }) } });
}
