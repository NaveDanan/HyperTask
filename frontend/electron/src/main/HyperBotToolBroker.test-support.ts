// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { fromBinary } from '@bufbuild/protobuf';
import { HYPER_BOTS_DEFAULT_SETTINGS } from '@shared/HyperBots';
import { buildHyperDocumentInitialData, hyperDocumentDefaultPayload } from '@shared/HyperDocumentModel';
import { DocumentDataPBSchema, OpenDocumentPayloadPBSchema } from '@shared/protobuf/hyper-document/entities_pb';
import { RepeatedViewPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspacePBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { hyperCoreFake, hyperCoreView, ok } from './HyperBotsCoreHost.test-support';
import { HyperBotsTools } from './HyperBotsConnectors';
import { hyperBotsCoreSearchTools } from './HyperBotsCoreSearch';
import { HyperBotsProjectDocuments, hyperBotsProjectDocumentTools } from './HyperBotsProjectDocuments';
import type { HyperBotReadHost, HyperBotReadSpec } from './HyperBotToolBroker';

export const list = 'hypertask_list_project_documents';
export const search = 'hypertask_search_workspace';

export async function hyperReadFixture(unreadable = false) {
  const page = (id: string, name: string, parentViewId: string, extra = { hyper_doc_mode: 'markdown' } as object) =>
    hyperCoreView(id, name, { parentViewId, layout: ViewLayoutPB.Document, oneOfExtra: { case: 'extra', value: JSON.stringify(extra) } });
  const items = [
    page('space', 'Private parent', 'ws-1', { is_space: true }),
    page('project', 'Release', 'space'), page('child', 'Schedule', 'project'),
    page('other', 'Budget secret', 'space'), page('sibling', 'Budget secret', 'other'),
  ];
  const reads: string[] = [];
  const core = await hyperCoreFake((event, payload) => {
    if (event === 'ReadCurrentWorkspace') return ok(WorkspacePBSchema, { id: 'ws-1' });
    if (event === 'GetAllViews') return ok(RepeatedViewPBSchema, { items });
    if (event === 'GetView') return ok(ViewPBSchema, items.find(v => v.id === fromBinary(ViewIdPBSchema, payload).value)!);
    if (event === 'GetDocumentData') {
      reads.push(fromBinary(OpenDocumentPayloadPBSchema, payload).documentId);
      if (unreadable) throw new Error('Page unavailable.');
      return ok(DocumentDataPBSchema, buildHyperDocumentInitialData(hyperDocumentDefaultPayload('markdown', { markdown: 'Budget meeting' })));
    }
  });
  const tools = new HyperBotsTools([
    ...hyperBotsCoreSearchTools(core),
    ...hyperBotsProjectDocumentTools(new HyperBotsProjectDocuments(core.request, core.userKey)),
  ]);
  const settings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS);
  const bot = settings.bots[0]!;
  bot.toolPolicies = { [list]: 'allow', [search]: 'allow' };
  bot.tools = [list];
  const state: NonNullable<ReturnType<HyperBotReadHost['current']>> = {
    settings,
    grant: {
      localOwnerOptIn: true, ownerKey: core.userKey, workspaceId: 'ws-1', projectId: 'project',
      botId: bot.id, botInstance: 'instance', runId: 'run', attempt: 1, leaseEpoch: 1, credentialsRevision: '1',
      modelId: 'fixture:reader', verifiedContextTokens: 120_000, tools: [list, search], expiresAt: Date.now() + 60_000,
    },
  };
  const host: HyperBotReadHost = { tools, current: () => state };
  function attest(effectiveTools: HyperBotReadSpec[]) {
    state.session = { sessionId: 'turn', modelId: state.grant.modelId, isolatedNoDelegationOrForks: true, effectiveTools };
  }
  return { host, state, reads, core, attest, bot };
}
