import { z } from 'zod';
import { HYPER_BOTS_TOOLS, type HyperBotsToolName } from './HyperBots';

export const HyperBotAssetKind = z.enum(['skill', 'tool']);
export type HyperBotAssetKind = z.infer<typeof HyperBotAssetKind>;
const botId = z.string().regex(/^[a-z0-9-]{1,32}$/);
const details = {
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(500),
  instructions: z.string().trim().min(1).max(8000),
};
const skill = z.strictObject({ ...details, kind: z.literal('skill') });
const tool = z.strictObject({ ...details, kind: z.literal('tool'), connectorTool: z.enum(Object.keys(HYPER_BOTS_TOOLS) as HyperBotsToolName[]) });
export const HyperBotAssetDraft = z.discriminatedUnion('kind', [skill, tool]);
export type HyperBotAssetDraft = z.infer<typeof HyperBotAssetDraft>;
export const HyperBotAssetScope = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('global') }),
  z.strictObject({ kind: z.literal('dedicated'), botIds: z.array(botId).max(8) }),
]);
const assetFields = { id: z.uuid(), revision: z.int().min(1), scope: HyperBotAssetScope };
export const HyperBotAsset = z.discriminatedUnion('kind', [skill.extend(assetFields), tool.extend(assetFields)]);
export type HyperBotAsset = z.infer<typeof HyperBotAsset>;
export const HyperBotAssetUpdate = z.union([
  z.strictObject({ id: assetFields.id, revision: assetFields.revision, scope: HyperBotAssetScope, draft: HyperBotAssetDraft }),
  z.strictObject({ id: assetFields.id, revision: assetFields.revision, delete: z.literal(true) }),
]);
export type HyperBotAssetUpdate = z.infer<typeof HyperBotAssetUpdate>;
export const HYPER_BOT_ASSET_LIMIT = 50;
export type HyperBotSkillLibrary = {
  assets: HyperBotAsset[];
  bots: { id: string; name: string }[];
};

export function hyperBotUsesAsset(asset: HyperBotAsset, id: string) {
  return asset.scope.kind === 'global' || asset.scope.botIds.includes(id);
}

/** Seeded once into the owner's editable Skills library, so edits and deletion persist. */
export const HYPER_DISTRIBUTE_FROM_GENERAL: HyperBotAsset = {
  id: '6d670db5-c291-49de-b386-0035ca5967a1', revision: 1, kind: 'skill', scope: { kind: 'global' },
  name: 'Hyper Distribute from General',
  description: 'Distribute General tasks, Gantt work, native calendar events, or Outlook emails into dedicated HyperTask projects.',
  instructions: `# Hyper Distribute from General

1. Read the relevant General tasks with hypertask_search_tasks and native events with hypertask_list_calendars and hypertask_search_events. Outlook overlays need outlook_list_events; read a selected email with outlook_read_message.
2. Call hypertask_list_projects to discover dedicated project IDs and their Kanban, Gantt and Calendar views. General is the aggregate page and cannot be a target project.
3. Match each item to a project using the owner's request and the item's content. Ask the owner when several projects fit or none is clear; wait for their answer before moving ambiguous items.
4. If the chosen project lacks a needed view, use hypertask_create_project_view with board, gantt or calendar. Use the returned view ID.
5. Search the source immediately before moving. Use hypertask_move_task for Kanban or Gantt work and hypertask_move_event for native meetings. Preserve assignees and dates. Use hypertask_find_people to resolve assignments before hypertask_update_task. Task Hub mirrors retain a General aggregate card after project assignment.
6. To turn an email into a task or meeting, use hypertask_create_task or hypertask_create_event with the source subject and message ID or link. Keep the relevant email context in the description. Creating native items does not send mail or invitations. Ask for the meeting time when the email is ambiguous.
7. Read every result. For partial or uncertain moves, report both source and destination row IDs and ask the owner to inspect them before retrying. Never claim that a failed removal succeeded.
8. Summarize which items went to each project, any views created, and anything awaiting the owner's decision.`,
};
