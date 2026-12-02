import { hyperAggregateSources, hyperMapProjects } from '@shared/HyperGeneralAggregation';
import { hyperPrivateGeneralWidget } from '@shared/HyperGeneralProject';
import { DatabasePBSchema, DatabaseViewIdPBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { HyperBotsProjectCore, type HyperBotsProjectRequest } from '../HyperBotsProjectCore';
import { hyperReadProjectViews } from '../HyperGeneralAggregation';
import { HyperHubProjectSource } from './HyperHubProjectSource';

/** Automatic Home sources, independent of Task Hub's optional external-service setup. */
export async function hyperReadGeneralTaskSources(request: HyperBotsProjectRequest, accountId: string, workspaceId: string,
  signal: AbortSignal, zone: string, jiraInstance?: string) {
  const core = new HyperBotsProjectCore(request, accountId, signal);
  await core.scope(workspaceId);
  const views = await hyperReadProjectViews(core);
  const candidates = hyperAggregateSources(views, 'tasks').map(source => source.view);
  const board = hyperPrivateGeneralWidget(views, 'kanban');
  if (board) candidates.push(board);
  const sources = await hyperMapProjects(candidates, async view => {
    try {
      const database = await core.read('GetDatabase', DatabasePBSchema, DatabaseViewIdPBSchema, { value: view.id });
      return new HyperHubProjectSource(request, database.id, view.id, zone, jiraInstance);
    } catch { signal.throwIfAborted(); return undefined; }
  });
  await core.scope(workspaceId);
  return [...new Map(sources.filter(source => source !== undefined).map(source => [source.databaseId, source])).values()];
}
