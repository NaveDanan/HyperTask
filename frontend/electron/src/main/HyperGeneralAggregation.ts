import { hyperAccessibleProjectViews } from '@shared/HyperGeneralAggregation';
import { RepeatedViewPBSchema, ViewIdPBSchema, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import type { HyperBotsProjectCore } from './HyperBotsProjectCore';

export async function hyperReadProjectViews(core: HyperBotsProjectCore) {
  const { items } = await core.read('GetAllViews', RepeatedViewPBSchema);
  // The folder index filters trashed/private views. Verify the remaining access and locks live.
  return hyperAccessibleProjectViews(items, id => core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: id }).catch(() => undefined));
}
