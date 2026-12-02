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
export const HYPER_DISTRIBUTE_FROM_GENERAL_V1: HyperBotAsset = {
  id: '6d670db5-c291-49de-b386-0035ca5967a1', revision: 1, kind: 'skill', scope: { kind: 'global' },
  name: 'Hyper Distribute from General',
  description: 'Sort tasks, Gantt work, meetings and emails from General into dedicated projects.',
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

/** Default upgrades only replace the untouched v1 asset; owner edits and deletions persist. */
export const HYPER_DISTRIBUTE_FROM_GENERAL: HyperBotAsset = {
  ...HYPER_DISTRIBUTE_FROM_GENERAL_V1, revision: 2,
  instructions: HYPER_DISTRIBUTE_FROM_GENERAL_V1.instructions
    .replace("3. Match each item to a project using the owner's request and the item's content. Ask the owner when several projects fit or none is clear; wait for their answer before moving ambiguous items.", "3. Match each item to a project using the owner's request and content. Ask when several projects fit. If none fits, propose a new project with its name, description and needed views; wait for the owner before hypertask_create_project. If a duplicate is returned, ask whether to reuse the existing ID or create another; never set allowDuplicate without that answer.")
    .replace('5. Search the source immediately before moving.', '5. Before distributing, resolve involved people with hypertask_find_people or outlook_search_people; use only their verified email or the owner’s own words. Check hypertask_list_project_members, ask the owner before inviting anyone, then hypertask_share_project at the agreed access level. A separate Share and invite approval covers the listed workspace Member invitations and page access. Sharing needs HyperCloud sign-in; local mode supports creation and distribution only. Report pending acceptance or delivery failures and never blindly resend. Search the source immediately before moving.')
    .replace('any views created, and anything awaiting', 'any projects and views created, people shared with, pending invitations, and anything awaiting'),
};
export const HYPER_NEW_SHARED_PROJECT: HyperBotAsset = {
  id: '98f4ccaa-95af-4711-b87f-452a9720731d', revision: 1, kind: 'skill', scope: { kind: 'global' },
  name: 'Hyper New Shared Project', description: 'Create a project with native views, share it with verified people, then organize its tasks and meetings.',
  instructions: `# Hyper New Shared Project

1. Discover fitting projects with hypertask_list_projects. Agree the name and purpose with the owner before creating. Use hypertask_create_project with an initial description, optional emoji and kanban/gantt/calendar views. A duplicate result contains existing project IDs: ask whether to reuse one or create another. Only set allowDuplicate after the owner confirms the duplicate.
2. Resolve people with hypertask_find_people or outlook_search_people, or use exact emails from the owner’s words. Never guess addresses. Inspect hypertask_list_project_members and agree the access level (readOnly, readAndComment, readAndWrite or fullAccess). Ask before inviting non-members.
3. Use hypertask_share_project. Its Share and invite card lets the owner approve the listed workspace Member invitations and page access. Sharing needs HyperCloud sign-in and a cloud workspace; explain the local-mode refusal accurately.
4. Read each per-person result. Report invitation acceptance still pending, any failed sharing step and unknown outcomes. Never resend an uncertain invitation. Reuse the created project and view IDs, add missing views with hypertask_create_project_view, then distribute tasks and native meetings with the Hyper Distribute from General workflow. Summarize actual changes and remaining work.`,
};
