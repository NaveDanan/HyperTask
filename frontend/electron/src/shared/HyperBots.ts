import type { HyperBotAssetUpdate, HyperBotSkillLibrary } from './HyperBotSkills';
import { HYPER_BOTS_CORE_GROUPS, HYPER_BOTS_CORE_TOOLS, hyperBotIsCoreTool, type HyperBotsCoreToolGroup, type HyperBotsCoreToolName } from './HyperBotsCoreTools';
export { HYPER_BOTS_CORE_GROUPS, HYPER_BOTS_CORE_TOOLS, hyperBotIsCoreTool, type HyperBotsCoreToolGroup, type HyperBotsCoreToolName } from './HyperBotsCoreTools';

// HyperBots: bots in rooms, inside HyperTask. Main owns the runtime, storage and connectors;
// the renderer shows rooms, approvals and bot settings over IPC (window.hypertask.hyperBots).
// Connections are the app's own: the OpenAI-compatible endpoint from Settings → AI, classic
// Outlook through HyperOutlookBridge, Jira settings, and the Newsletter connection.

import type { HyperBotArtifact, HyperBotAttachment, HyperBotFileBytes, HyperBotFileInfo, HyperBotFileTarget, HyperBotProjectFileTarget, HyperBotProjectFolder, HyperBotUpload, HyperBotVaultEntry, HyperBotVaultInput } from './HyperBotFiles';
import type { HyperBotSecretAnswer, HyperBotSecretRequest } from './HyperBotSecrets';
import type { HyperBotMemoryActivity, HyperBotNotesEdit, HyperBotNotesRemove, HyperBotNotesView } from './HyperBotNotes';
import type { HyperBotTemplateAnswer, HyperBotTemplateChoice, HyperBotTemplateItem, HyperBotTemplateOffer, HyperBotTemplatePicker, HyperBotTemplateTarget } from './HyperBotTemplates';

export const HYPER_BOT_FILE_TOOLS = ['bot_list_files', 'bot_read_file', 'bot_search_files', 'bot_create_file', 'bot_apply_patch'] as const;
/** Styled Office/PDF files through the bundled Artifact Runtime. They only add new files to the bot or project folder. */
export const HYPER_BOT_ARTIFACT_TOOLS = ['bot_artifact_schema', 'bot_artifact_create', 'bot_artifact_edit', 'bot_artifact_inspect'] as const;
/** Reusable artifact templates (Artifact Runtime template-creator), stored per account under <account>/artifact-templates. */
export const HYPER_BOT_ARTIFACT_TEMPLATE_TOOLS = ['bot_artifact_template_list', 'bot_artifact_template_create'] as const;
/** Tools that run inside the bot's own folder or a project's files folder (local rooms only). */
export const hyperBotIsFileTool = (name: string) =>
  (HYPER_BOT_FILE_TOOLS as readonly string[]).includes(name) || (HYPER_BOT_ARTIFACT_TOOLS as readonly string[]).includes(name)
  || (HYPER_BOT_ARTIFACT_TEMPLATE_TOOLS as readonly string[]).includes(name);
export const HYPER_BOT_VAULT_TOOLS = ['vault_request_secret', 'vault_list', 'vault_http_request'] as const;
export const hyperBotIsVaultTool = (name: string) => (HYPER_BOT_VAULT_TOOLS as readonly string[]).includes(name);
/**
 * Live control of workbooks open in desktop Excel (Windows). Offered only to a bot whose owner turned on
 * HyperBotConfig.liveExcel; every write asks at every permission level unless the owner allows that tool explicitly.
 */
export const HYPER_BOT_EXCEL_LIVE_TOOLS = ['excel_live_list', 'excel_live_read', 'excel_live_write', 'excel_live_save'] as const;
export const hyperBotIsExcelLiveTool = (name: string) => (HYPER_BOT_EXCEL_LIVE_TOOLS as readonly string[]).includes(name);

export type HyperBotsAccess = 'read' | 'write';
export type HyperBotsPolicy = 'ask' | 'allow';
export const HYPER_BOTS_PERMISSION_LEVELS = ['supervised', 'elevated', 'full'] as const;
export type HyperBotsPermissionLevel = typeof HYPER_BOTS_PERMISSION_LEVELS[number];
export interface HyperBotsPermissions { level: HyperBotsPermissionLevel; legacyReadOverrides: boolean }
/** Read tools: each can be pre-allowed in Bot settings. */
export type HyperBotsReadToolName = 'outlook_list_events' | 'outlook_get_event' | 'outlook_list_messages' | 'outlook_read_message' | 'outlook_search_people';
export const HYPER_BOTS_PROJECT_TOOLS = ['hypertask_list_task_views', 'hypertask_search_tasks', 'hypertask_find_people', 'hypertask_create_task', 'hypertask_update_task', 'hypertask_list_projects', 'hypertask_create_project_view', 'hypertask_move_task', 'hypertask_list_calendars', 'hypertask_search_events', 'hypertask_create_event', 'hypertask_update_event', 'hypertask_move_event', 'hypertask_create_project', 'hypertask_list_project_members', 'hypertask_share_project'] as const;
/** Project document pages (HyperDocument): Markdown, Rich Text, HTML and interactive OpenUI pages. */
export const HYPER_BOTS_PROJECT_DOCUMENT_TOOLS = ['hypertask_list_project_documents', 'hypertask_read_document', 'hypertask_create_document', 'hypertask_update_document'] as const;
/** The tools a bot needs to set up a HyperTask project: find projects, create one with its views, pages and tasks, and add its pages. */
export const HYPER_BOTS_PROJECT_SETUP_TOOLS = ['hypertask_list_projects', 'hypertask_create_project', 'hypertask_create_project_view',
  'hypertask_list_project_documents', 'hypertask_read_document', 'hypertask_create_document'] as const satisfies readonly HyperBotsToolName[];

const HYPER_BOTS_JIRA_TOOLS = ['jira_search_issues', 'jira_get_issue', 'jira_get_create_fields', 'jira_create_issue', 'jira_get_edit_fields', 'jira_update_issue', 'jira_list_transitions', 'jira_transition_issue'] as const;
type HyperBotsNewsletterToolName = 'newsletter_list_articles' | 'newsletter_get_article' | 'newsletter_create_article' | 'newsletter_update_article'
  | 'newsletter_list_gantts' | 'newsletter_get_gantt' | 'newsletter_create_gantt' | 'newsletter_update_gantt'
  | 'newsletter_create_gantt_task' | 'newsletter_update_gantt_task';
const OUTLOOK_CALENDAR_REMOVAL = ['outlook_delete_event', 'outlook_cancel_event'] as const;
/**
 * What a bot needs to organize the owner's Outlook mail: see folders, categories and messages, then move, file and mark
 * them. Nothing here deletes mail for good, sends anything, or changes rules, accounts or stores.
 */
export const HYPER_BOTS_MAIL_ORGANIZE_TOOLS = ['outlook_list_mail_folders', 'outlook_list_messages', 'outlook_read_message', 'outlook_list_categories',
  'outlook_move_messages', 'outlook_create_mail_folder', 'outlook_update_messages'] as const;
export type HyperBotsProjectToolName = typeof HYPER_BOTS_PROJECT_TOOLS[number];
/** Every tool name: tools the owner enables per bot, plus core tools (HyperBotsCoreTools.ts) every bot has. */
export type HyperBotsToolName = HyperBotsReadToolName | HyperBotsCoreToolName
  | HyperBotsProjectToolName | typeof HYPER_BOTS_PROJECT_DOCUMENT_TOOLS[number] | typeof HYPER_BOT_FILE_TOOLS[number] | typeof HYPER_BOT_ARTIFACT_TOOLS[number] | typeof HYPER_BOT_ARTIFACT_TEMPLATE_TOOLS[number] | typeof HYPER_BOT_VAULT_TOOLS[number]
  | typeof HYPER_BOTS_JIRA_TOOLS[number] | HyperBotsNewsletterToolName | typeof HYPER_BOT_EXCEL_LIVE_TOOLS[number] | typeof HYPER_BOTS_MAIL_ORGANIZE_TOOLS[number]
  | 'outlook_create_event' | 'outlook_update_event' | 'outlook_forward_event' | 'outlook_respond_meeting'
  | 'outlook_delete_event' | 'outlook_cancel_event' | 'outlook_delete_message'
  | 'outlook_send_message' | 'outlook_reply_message' | 'outlook_forward_message';
export const HYPER_BOTS_PERSONAL_TOOLS = [
  'outlook_list_events', 'outlook_get_event', 'outlook_create_event', ...OUTLOOK_CALENDAR_REMOVAL,
  'outlook_list_messages', 'outlook_read_message', 'outlook_search_people', 'outlook_send_message', 'outlook_delete_message',
  'outlook_list_mail_folders', 'outlook_list_categories', 'outlook_move_messages', 'outlook_create_mail_folder', 'outlook_update_messages',
  ...HYPER_BOTS_PROJECT_TOOLS, ...HYPER_BOTS_PROJECT_DOCUMENT_TOOLS,
] as const satisfies readonly HyperBotsToolName[];
export type HyperBotsToolGroup = 'outlook-calendar' | 'outlook-mail' | 'jira' | 'hypertask-projects' | 'newsletter' | 'bot-files' | 'vault' | 'live-excel' | HyperBotsCoreToolGroup;
export const HYPER_BOTS_TOOL_GROUPS: Record<HyperBotsToolGroup, string> = { 'outlook-calendar': 'Outlook calendar', 'outlook-mail': 'Outlook mail', jira: 'Jira', 'hypertask-projects': 'HyperTask projects', newsletter: 'Newsletter', 'bot-files': 'Bot files', vault: 'Vault', 'live-excel': 'Open Excel workbooks', ...HYPER_BOTS_CORE_GROUPS };
export const HYPER_BOTS_TOOL_CONNECTIONS = {
  outlook: { label: 'Outlook', groups: ['outlook-calendar', 'outlook-mail'] },
  jira: { label: 'Jira', groups: ['jira'] },
  newsletter: { label: 'Newsletter', groups: ['newsletter'] },
  projects: { label: 'HyperTask projects', groups: ['hypertask-projects'] },
} satisfies Record<string, { label: string; groups: HyperBotsToolGroup[] }>;
export type HyperBotsToolConnection = keyof typeof HYPER_BOTS_TOOL_CONNECTIONS;
/** What an approved mail write does: send it now, or save it in Outlook Drafts for the owner to send. */
export type HyperBotsDelivery = 'send' | 'draft';
/** Order matches Bot settings. Delivery adds a choice to the approval card. Explicit allow requires a per-call decision by default. */
/** `core`: a core tool (always available, listed in Bot settings only in Developer mode). `destructive`: hard to undo, always asks unless explicitly allowed. */
export const HYPER_BOTS_TOOLS: Record<HyperBotsToolName, { access: HyperBotsAccess; label: string; group: HyperBotsToolGroup; delivery?: true; requiresExplicitAllow?: true; core?: true; destructive?: true }> = {
  outlook_list_events: { access: 'read', label: 'Read Outlook calendar', group: 'outlook-calendar' },
  outlook_get_event: { access: 'read', label: 'Read an event in full', group: 'outlook-calendar' },
  outlook_create_event: { access: 'write', label: 'Create events and meetings', group: 'outlook-calendar' },
  outlook_update_event: { access: 'write', label: 'Edit meetings', group: 'outlook-calendar' },
  outlook_forward_event: { access: 'write', label: 'Forward meetings', group: 'outlook-calendar' },
  outlook_delete_event: { access: 'write', label: 'Delete appointments', group: 'outlook-calendar' },
  outlook_cancel_event: { access: 'write', label: 'Cancel meetings', group: 'outlook-calendar' },
  outlook_list_messages: { access: 'read', label: 'List Outlook mail', group: 'outlook-mail' },
  outlook_read_message: { access: 'read', label: 'Read Outlook mail', group: 'outlook-mail' },
  outlook_search_people: { access: 'read', label: 'Search Outlook and employee directory', group: 'outlook-mail' },
  outlook_send_message: { access: 'write', label: 'Send mail', group: 'outlook-mail', delivery: true },
  outlook_reply_message: { access: 'write', label: 'Reply to mail', group: 'outlook-mail', delivery: true },
  outlook_forward_message: { access: 'write', label: 'Forward mail', group: 'outlook-mail', delivery: true },
  outlook_delete_message: { access: 'write', label: 'Delete mail', group: 'outlook-mail' },
  outlook_list_mail_folders: { access: 'read', label: 'List mail folders', group: 'outlook-mail' },
  outlook_list_categories: { access: 'read', label: 'List mail categories', group: 'outlook-mail' },
  // Mail changes need an individual owner decision, including on older installations.
  outlook_move_messages: { access: 'write', label: 'Move mail to folders', group: 'outlook-mail', requiresExplicitAllow: true },
  outlook_create_mail_folder: { access: 'write', label: 'Create mail folders', group: 'outlook-mail', requiresExplicitAllow: true },
  outlook_update_messages: { access: 'write', label: 'Mark, flag and categorize mail', group: 'outlook-mail', requiresExplicitAllow: true },
  outlook_respond_meeting: { access: 'write', label: 'Answer meeting invitations', group: 'outlook-mail', delivery: true },
  jira_search_issues: { access: 'read', label: 'Search Jira issues', group: 'jira' },
  jira_get_issue: { access: 'read', label: 'Read Jira issues', group: 'jira' },
  jira_get_create_fields: { access: 'read', label: 'Read Jira issue creation fields', group: 'jira' },
  jira_create_issue: { access: 'write', label: 'Create Jira issues', group: 'jira' },
  jira_get_edit_fields: { access: 'read', label: 'Read Jira issue editing fields', group: 'jira' },
  jira_update_issue: { access: 'write', label: 'Edit Jira issues', group: 'jira' },
  jira_list_transitions: { access: 'read', label: 'Read Jira status transitions', group: 'jira' },
  jira_transition_issue: { access: 'write', label: 'Change Jira issue status', group: 'jira' },
  hypertask_create_project: { access: 'write', label: 'Create HyperTask projects', group: 'hypertask-projects', requiresExplicitAllow: true },
  hypertask_list_project_members: { access: 'read', label: 'List project and workspace members', group: 'hypertask-projects' },
  hypertask_share_project: { access: 'write', label: 'Share projects and invite people', group: 'hypertask-projects', delivery: true },
  hypertask_list_projects: { access: 'read', label: 'List HyperTask projects', group: 'hypertask-projects' },
  hypertask_list_task_views: { access: 'read', label: 'Find Kanban and Gantt views', group: 'hypertask-projects' },
  hypertask_search_tasks: { access: 'read', label: 'Search HyperTask tasks', group: 'hypertask-projects' },
  hypertask_find_people: { access: 'read', label: 'Find workspace coworkers', group: 'hypertask-projects' },
  hypertask_create_task: { access: 'write', label: 'Create HyperTask tasks', group: 'hypertask-projects' },
  hypertask_update_task: { access: 'write', label: 'Edit and assign HyperTask tasks', group: 'hypertask-projects' },
  hypertask_move_task: { access: 'write', label: 'Move tasks to projects', group: 'hypertask-projects', requiresExplicitAllow: true },
  hypertask_create_project_view: { access: 'write', label: 'Add views to projects', group: 'hypertask-projects', requiresExplicitAllow: true },
  hypertask_list_project_documents: { access: 'read', label: 'List project document pages', group: 'hypertask-projects' },
  hypertask_read_document: { access: 'read', label: 'Read project document pages', group: 'hypertask-projects' },
  // A new page cannot overwrite anything, so creating follows the bot's write policy (Full access runs it).
  hypertask_create_document: { access: 'write', label: 'Create project document pages', group: 'hypertask-projects' },
  // An edit can overwrite the owner's writing, so it asks at every permission level and is never covered by a
  // turn approval; only the owner's explicit per-tool Allow for it runs it without asking.
  hypertask_update_document: { access: 'write', label: 'Edit project document pages', group: 'hypertask-projects', requiresExplicitAllow: true },
  hypertask_list_calendars: { access: 'read', label: 'List HyperTask calendars', group: 'hypertask-projects' },
  hypertask_search_events: { access: 'read', label: 'Search HyperTask events', group: 'hypertask-projects' },
  hypertask_create_event: { access: 'write', label: 'Create HyperTask events', group: 'hypertask-projects', requiresExplicitAllow: true },
  hypertask_update_event: { access: 'write', label: 'Edit HyperTask events', group: 'hypertask-projects', requiresExplicitAllow: true },
  hypertask_move_event: { access: 'write', label: 'Move events to projects', group: 'hypertask-projects', requiresExplicitAllow: true },
  newsletter_list_articles: { access: 'read', label: 'Search newsletters', group: 'newsletter' },
  newsletter_get_article: { access: 'read', label: 'Read a newsletter', group: 'newsletter' },
  newsletter_create_article: { access: 'write', label: 'Create newsletters', group: 'newsletter' },
  newsletter_update_article: { access: 'write', label: 'Edit newsletters', group: 'newsletter' },
  newsletter_list_gantts: { access: 'read', label: 'List Newsletter Gantt projects', group: 'newsletter' },
  newsletter_get_gantt: { access: 'read', label: 'Read a Newsletter Gantt', group: 'newsletter' },
  newsletter_create_gantt: { access: 'write', label: 'Create Newsletter Gantt projects', group: 'newsletter' },
  newsletter_update_gantt: { access: 'write', label: 'Edit Newsletter Gantt projects', group: 'newsletter' },
  newsletter_create_gantt_task: { access: 'write', label: 'Add Newsletter Gantt tasks', group: 'newsletter' },
  newsletter_update_gantt_task: { access: 'write', label: 'Edit Newsletter Gantt tasks', group: 'newsletter' },
  bot_list_files: { access: 'read', label: 'List bot files', group: 'bot-files' },
  bot_read_file: { access: 'read', label: 'Read bot files', group: 'bot-files' },
  bot_search_files: { access: 'read', label: 'Search bot files', group: 'bot-files' },
  bot_create_file: { access: 'write', label: 'Create bot files', group: 'bot-files' },
  bot_apply_patch: { access: 'write', label: 'Edit bot files', group: 'bot-files' },
  bot_artifact_schema: { access: 'read', label: 'Read styled file specs', group: 'bot-files' },
  bot_artifact_create: { access: 'write', label: 'Create styled Word, PDF, PowerPoint and Excel files', group: 'bot-files' },
  bot_artifact_edit: { access: 'write', label: 'Convert, merge and edit Office and PDF files into new files', group: 'bot-files' },
  bot_artifact_inspect: { access: 'read', label: 'Inspect Office and PDF files', group: 'bot-files' },
  bot_artifact_template_list: { access: 'read', label: 'List saved file templates', group: 'bot-files' },
  // A saved template keeps a full copy of the reference file for every bot of the account, so each save asks unless explicitly allowed.
  bot_artifact_template_create: { access: 'write', label: 'Save Office and PDF files as reusable templates', group: 'bot-files', requiresExplicitAllow: true },
  vault_request_secret: { access: 'write', label: 'Request a credential', group: 'vault' },
  vault_list: { access: 'read', label: 'List shared vault entries', group: 'vault' },
  vault_http_request: { access: 'write', label: 'Use a vault credential', group: 'vault', requiresExplicitAllow: true },
  excel_live_list: { access: 'read', label: 'List open Excel workbooks', group: 'live-excel' },
  excel_live_read: { access: 'read', label: 'Read ranges in open Excel workbooks', group: 'live-excel' },
  // Writes change the owner's open workbook (and saving overwrites the file), so each asks unless explicitly allowed.
  excel_live_write: { access: 'write', label: 'Change cells in open Excel workbooks', group: 'live-excel', requiresExplicitAllow: true },
  excel_live_save: { access: 'write', label: 'Save open Excel workbooks', group: 'live-excel', requiresExplicitAllow: true },
  // Core tools come last so Bot settings lists them after the owner's connections.
  ...HYPER_BOTS_CORE_TOOLS,
};
// A core tool name must never shadow a tool above (the spread would silently replace it): HyperBotsCoreTools.test.ts checks this.
/** Whether the bot can use a tool: enabled in its settings, or a core tool (every bot has those). */
export const hyperBotHasTool = (bot: Pick<HyperBotConfig, 'tools'>, name: string) => hyperBotIsCoreTool(name) || (bot.tools as readonly string[]).includes(name);
/** Core tools are implicit; a stored list never keeps them, so removing a domain never leaves an unknown tool behind. */
export const hyperBotWithoutCoreTools = <T extends Pick<HyperBotConfig, 'tools'>>(bot: T): T =>
  bot.tools.some(hyperBotIsCoreTool) ? { ...bot, tools: bot.tools.filter(name => !hyperBotIsCoreTool(name)) } : bot;
/** A mail write the bot asked to save as a draft only: Save to Drafts is the only way it can be approved or run. */
export function hyperBotsDraftOnly(tool: string, args: unknown): boolean {
  return !!HYPER_BOTS_TOOLS[tool as HyperBotsToolName]?.delivery && (args as { draftOnly?: unknown } | null)?.draftOnly === true;
}
export function hyperBotsMailDelivery(tool: string, args: unknown, choice: HyperBotsDelivery): HyperBotsDelivery | null {
  if (!HYPER_BOTS_TOOLS[tool as HyperBotsToolName]?.delivery) return null;
  return hyperBotsDraftOnly(tool, args) ? 'draft' : choice;
}
/** Pre-allowing reads is set per kind in Bot settings: calendar reads, mail reads, and people directory search. */
export const HYPER_BOTS_READ_POLICIES: { label: string; allow: string; tools: HyperBotsReadToolName[] }[] = [
  { label: 'Outlook calendar reads', allow: 'Allow calendar reads without asking', tools: ['outlook_list_events', 'outlook_get_event'] },
  { label: 'Outlook mail reads', allow: 'Allow mail reads without asking', tools: ['outlook_list_messages', 'outlook_read_message'] },
  { label: 'Directory & Outlook people search', allow: 'Allow employee & Outlook contact search without asking', tools: ['outlook_search_people'] },
];
/** A line of an approval card, built in main from the call and what it acts on (sender account, recipients, the message). */
export interface HyperBotsCardRow {
  label: string; value: string; tone?: 'warning'; long?: boolean;
  /**
   * A stable id the renderer translates the label by (hyperBots.approval.row.<id>); `label` stays the English fallback.
   * Rows whose label carries data use it with `count` ("Messages (12)" is id "messages", count 12).
   */
  id?: string; count?: number;
  /** A long value shown folded, for the owner to open (every value of an Excel write). */
  folded?: boolean;
}
/**
 * Text the renderer builds in the owner's language from a catalog template (hyperBots.approval.text.<key>) and these
 * values; the English text it accompanies stays the fallback. Values are names, paths and addresses, never translated.
 */
export interface HyperBotsDisplayText { key: string; values?: Record<string, string | number> }

export const HYPER_BOT_AVATAR_SHAPES = ['blob', 'cloud', 'square', 'sparkle', 'clover', 'heart', 'flower', 'teardrop', 'tablet', 'wedge', 'house', 'star', 'hex'] as const;
export const HYPER_BOT_AVATAR_COLORS = ['black', 'brown', 'red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'violet', 'magenta', 'gray'] as const;
export type HyperBotAvatarShape = typeof HYPER_BOT_AVATAR_SHAPES[number];
export type HyperBotAvatarColor = typeof HYPER_BOT_AVATAR_COLORS[number];
export type HyperBotMode = 'personal' | 'teammate';

export interface HyperBotConfig {
  avatar?: { shape: HyperBotAvatarShape; color: HyperBotAvatarColor };
  mode?: HyperBotMode;
  id: string;           // ^[a-z0-9-]{1,32}$, used in @mentions
  name: string;         // 1..40
  instructions: string; // 0..4000, system prompt
  model: string;        // '' = the endpoint's default model from Settings → AI
  tools: HyperBotsToolName[];
  permissionLevel?: HyperBotsPermissionLevel;
  toolPolicies?: Partial<Record<HyperBotsToolName, HyperBotsPolicy>>;
  /** "Allow this bot to control open Excel workbooks": off unless the owner turns it on (see hyperBotsWithLiveExcel). */
  liveExcel?: boolean;
}
export interface HyperBotsRoom { id: string; name: string; botIds: string[]; kind?: 'direct' | 'group' }
export interface HyperBotsSettings {
  version: 1;
  projectToolsVersion?: 1;
  projectDistributionVersion?: 1;
  projectSharingVersion?: 1;
  outlookRemovalVersion?: 1;
  fileToolsVersion?: 1;
  /** Set once Artifact Runtime tools were added to every bot; the owner's later choices then stay. */
  artifactToolsVersion?: 1;
  /** Set once the artifact template tools were added to bots that already had styled file tools. */
  artifactTemplateToolsVersion?: 1;
  projectDocumentsVersion?: 1;
  /** Set once live Excel control was reset to off for every bot; later only the owner turns it on. */
  liveExcelVersion?: 1;
  /** Set once every bot was given project setup (hyperBotsWithProjectCreation); the owner's later choices then stay. */
  projectCreationVersion?: 1;
  /** Set once every bot was given the mail organizing tools (hyperBotsWithMailOrganizing); the owner's later choices then stay. */
  mailOrganizeVersion?: 1;
  bots: HyperBotConfig[];      // 1..8
  rooms: HyperBotsRoom[];      // 1..24 (8 direct rooms plus up to 16 groups)
  permissionLevel?: HyperBotsPermissionLevel;
  /** Legacy read overrides, honored until the owner selects a permission level. */
  policy: Partial<Record<HyperBotsReadToolName, HyperBotsPolicy>>;
  /** Most model steps one run may take (HYPER_BOTS_STEP_LIMIT). Only the owner sets it, in Hyper-Bot settings; no bot tool reads or changes it. */
  stepLimit?: number;
}

/** Bounds of the owner's per-run step limit; a missing or invalid value means the default. */
export const HYPER_BOTS_STEP_LIMIT = { default: 50, min: 1, max: 200 } as const;
export function hyperBotsStepLimit(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= HYPER_BOTS_STEP_LIMIT.min && value <= HYPER_BOTS_STEP_LIMIT.max ? value : HYPER_BOTS_STEP_LIMIT.default;
}

const elevatedTools = new Set<HyperBotsToolName>(['outlook_list_events', 'outlook_get_event', 'outlook_list_messages', 'outlook_read_message', 'outlook_list_mail_folders', 'outlook_list_categories']);

export function hyperBotsPermissions(settings: HyperBotsSettings, bot?: HyperBotConfig): HyperBotsPermissions {
  const level = bot?.permissionLevel ?? settings.permissionLevel;
  return { level: level ?? 'supervised', legacyReadOverrides: level === undefined && Object.values(settings.policy).includes('allow') };
}

/** File effects of a bound tool, including CSV exports and project setup. */
export type HyperBotsFileWrite = { newFilesOnly?: boolean; project?: boolean };

/** Never let Full access or a saved per-tool Allow stand in for review of an Outlook change. */
export function hyperBotsAlwaysAsk(tool: HyperBotsToolName): boolean {
  const { access, group } = HYPER_BOTS_TOOLS[tool];
  return tool === 'hypertask_share_project' || (access === 'write' && (group === 'outlook-mail' || group === 'outlook-calendar'));
}

export function hyperBotsToolPolicy(settings: HyperBotsSettings, bot: HyperBotConfig, tool: HyperBotsToolName, write?: HyperBotsFileWrite): HyperBotsPolicy {
  if (hyperBotsAlwaysAsk(tool)) return 'ask';
  // A tool's saved permission never authorizes publishing files in a project folder.
  if (write?.project && HYPER_BOTS_TOOLS[tool].access === 'write') return 'ask';
  if (hyperBotIsVaultTool(tool)) return tool === 'vault_http_request' ? 'ask' : 'allow';
  const override = bot.toolPolicies?.[tool];
  if (hyperBotIsFileTool(tool)) {
    // A file tool that requires an explicit allow asks at every permission level and for every folder.
    if (HYPER_BOTS_TOOLS[tool].requiresExplicitAllow) return override === 'allow' ? 'allow' : 'ask';
    // The owner's choice for a tool comes first; reads and new files in the bot folder are allowed by default.
    if (tool !== 'bot_apply_patch') return override ?? 'allow';
    // "Ask before changing existing files" covers existing files only.
    if (write?.newFilesOnly) return 'allow';
  }
  if (override) return override;
  if (HYPER_BOTS_TOOLS[tool].requiresExplicitAllow) return 'ask';
  const level = bot.permissionLevel ?? settings.permissionLevel;
  // Core reads (app data such as the page tree) follow Elevated like Outlook reads; core writes run only at Full.
  const elevatedRead = elevatedTools.has(tool) || (hyperBotIsCoreTool(tool) && HYPER_BOTS_TOOLS[tool].access === 'read');
  if (level === 'full' || (level === 'elevated' && elevatedRead)) return 'allow';
  if (level === undefined && settings.policy[tool as HyperBotsReadToolName] === 'allow') return 'allow';
  return 'ask';
}

/**
 * A new permission level clears the owner's per-tool Allow choices (an old Allow never carries into another level) but
 * keeps every explicit per-tool Ask: a level change never loosens a tool the owner chose to be asked about.
 */
export function hyperBotSetPermissionLevel(bot: HyperBotConfig, level: HyperBotsPermissionLevel): HyperBotConfig {
  return { ...bot, permissionLevel: level, toolPolicies: hyperBotsAskPolicies(bot.toolPolicies) };
}
/** The explicit per-tool Ask choices of a bot, or undefined when it has none. */
export function hyperBotsAskPolicies(policies: HyperBotConfig['toolPolicies']): HyperBotConfig['toolPolicies'] {
  const asks = Object.entries(policies ?? {}).filter(([, policy]) => policy === 'ask');
  return asks.length ? Object.fromEntries(asks) as HyperBotConfig['toolPolicies'] : undefined;
}

export function hyperBotFindGroup(rooms: readonly HyperBotsRoom[], botIds: readonly string[]) {
  return rooms.find(room => room.kind !== 'direct' && room.botIds.length === botIds.length &&
    botIds.every(id => room.botIds.includes(id)));
}

export function hyperBotUniqueId(name: string, ids: string[], max = 24, fallback = 'bot') {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/g, '') || fallback;
  let id = base, n = 2;
  while (ids.includes(id)) { const tail = '-' + n++; id = base.slice(0, max - tail.length).replace(/-+$/g, '') + tail; }
  return id;
}

/**
 * `used`: IDs of earlier rooms (HyperBotsSnapshot.usedRoomIds). A new group never takes one, so a group deleted and
 * created again under the same name gets a fresh ID and none of the earlier group's history or pending work.
 */
export function hyperBotCreateGroup(settings: HyperBotsSettings, name: string, picked: readonly string[], idBase = name, used: readonly string[] = []) {
  const botIds = settings.bots.filter(bot => picked.includes(bot.id)).map(bot => bot.id);
  if (botIds.length < 2) throw new Error('Choose at least 2 bots for a new group.');
  if (!name.trim() || name.trim().length > 40) throw new Error('Give the group a name (up to 40 characters).');
  if (settings.rooms.filter(room => room.kind !== 'direct').length >= 16) throw new Error('You can have up to 16 group chats.');
  const room = { id: hyperBotUniqueId(idBase, [...settings.rooms.map(room => room.id), ...used], 32, 'group'), name: name.trim(), kind: 'group' as const, botIds };
  return { room, settings: { ...settings, rooms: [...settings.rooms, room] } };
}

export const HYPER_BOTS_DEFAULT_SETTINGS: HyperBotsSettings = {
  version: 1,
  projectToolsVersion: 1,
  projectDistributionVersion: 1,
  projectSharingVersion: 1,
  outlookRemovalVersion: 1,
  projectDocumentsVersion: 1,
  liveExcelVersion: 1,
  projectCreationVersion: 1,
  mailOrganizeVersion: 1,
  permissionLevel: 'supervised',
  bots: [
    // The personal assistant defaults include Outlook and HyperTask project tools.
    { id: 'scout', name: 'Scout', avatar: { shape: 'sparkle', color: 'blue' }, mode: 'personal', model: '',
      tools: [...HYPER_BOTS_PERSONAL_TOOLS],
      instructions: 'You are Scout. Manage the owner\'s HyperTask tasks and assignments, Outlook calendar and mail, and employee directory. Summarize your work clearly. When something needs a Jira ticket, hand it to @scribe with the exact details.' },
    { id: 'scribe', name: 'Scribe', avatar: { shape: 'tablet', color: 'green' }, mode: 'personal', model: '', tools: [...HYPER_BOTS_JIRA_TOOLS, ...HYPER_BOTS_PROJECT_SETUP_TOOLS, ...HYPER_BOTS_MAIL_ORGANIZE_TOOLS],
      instructions: 'You are Scribe. Find, create, and edit Jira issues when asked. Include the relevant issue keys in your reply.' },
  ],
  rooms: [{ id: 'ops', name: 'Ops', kind: 'group', botIds: ['scout', 'scribe'] }],
  policy: { outlook_list_events: 'ask', outlook_get_event: 'ask', outlook_list_messages: 'ask', outlook_read_message: 'ask', outlook_search_people: 'ask' },
};

/** Add the original project tools once to the existing default assistant. Later tool choices are retained. */
export function hyperBotsWithProjectTools(settings: HyperBotsSettings): HyperBotsSettings {
  if (settings.projectToolsVersion === 1 && settings.projectDistributionVersion === 1 && settings.projectSharingVersion === 1) return settings;
  // Distribution and sharing tools read members and events or write projects, so existing installs gain them only when the owner enables them.
  const original = HYPER_BOTS_PROJECT_TOOLS.slice(0, 5);
  return { ...settings, projectToolsVersion: 1, projectDistributionVersion: 1, projectSharingVersion: 1, bots: settings.bots.map(bot => bot.id === 'scout' && settings.projectToolsVersion !== 1
    ? { ...bot, tools: [...new Set([...bot.tools, ...original])] }
    : bot) };
}

/**
 * Adds tools to an existing bot during an upgrade without widening it: a tool is added only when the bot already has
 * one of the tools it follows from, and it asks wherever any of those would ask (an owner's "Ask" carries over), so an
 * upgrade never grants a write or an auto-approval the bot did not already have. `origin` is the bot as it was before
 * this upgrade (default: `bot`): only its tools and choices count, never a tool another step of the same upgrade added.
 */
function hyperBotsGrant(settings: HyperBotsSettings, bot: HyperBotConfig, grants: ReadonlyArray<{ tool: HyperBotsToolName; from: readonly HyperBotsToolName[] }>, origin: HyperBotConfig = bot): HyperBotConfig {
  let next = bot;
  for (const { tool, from } of grants) {
    const sources = from.filter(source => origin.tools.includes(source));
    if (!sources.length || next.tools.includes(tool)) continue;
    next = { ...next, tools: [...next.tools, tool] };
    // Granted file tools only add new files (in the bot folder or a project folder); other tools ignore the context.
    const contexts: HyperBotsFileWrite[] = [{ newFilesOnly: true }, { newFilesOnly: true, project: true }];
    const widened = contexts.some(write => hyperBotsToolPolicy(settings, next, tool, write) === 'allow' &&
      sources.some(source => hyperBotsToolPolicy(settings, origin, source, write) !== 'allow'));
    if (widened) next = { ...next, toolPolicies: { ...next.toolPolicies, [tool]: 'ask' } };
  }
  return next;
}

/** Artifact Runtime tools follow the bot's file tools: creating or editing files → styled files; reading → inspection. */
export function hyperBotsWithArtifactTools(settings: HyperBotsSettings, bot: HyperBotConfig): HyperBotConfig {
  const writes = ['bot_create_file', 'bot_apply_patch'] as const;
  return hyperBotsGrant(settings, bot, [
    { tool: 'bot_artifact_schema', from: writes },
    { tool: 'bot_artifact_create', from: writes },
    { tool: 'bot_artifact_edit', from: writes },
    { tool: 'bot_artifact_inspect', from: ['bot_read_file'] },
  ]);
}

/**
 * Template tools follow the styled file tools: saving a template from creating styled files; listing from either.
 * `origin` is the bot before this upgrade: a bot that gains styled file tools in the same upgrade gets no template tools.
 */
export function hyperBotsWithArtifactTemplateTools(settings: HyperBotsSettings, bot: HyperBotConfig, origin: HyperBotConfig = bot): HyperBotConfig {
  return hyperBotsGrant(settings, bot, [
    { tool: 'bot_artifact_template_list', from: ['bot_artifact_create', 'bot_artifact_inspect'] },
    { tool: 'bot_artifact_template_create', from: ['bot_artifact_create'] },
  ], origin);
}

/**
 * Bots that already work with HyperTask projects gain the project document page tools once: reading pages with project
 * access, creating pages only with a project create tool, and editing pages only when the bot edits tasks.
 */
export function hyperBotsWithProjectDocuments(settings: HyperBotsSettings): HyperBotsSettings {
  if (settings.projectDocumentsVersion === 1) return settings;
  return { ...settings, projectDocumentsVersion: 1, bots: settings.bots.map(bot => !bot.tools.includes('hypertask_list_projects') ? bot : hyperBotsGrant(settings, bot, [
    { tool: 'hypertask_list_project_documents', from: ['hypertask_list_projects'] },
    { tool: 'hypertask_read_document', from: ['hypertask_list_projects'] },
    { tool: 'hypertask_create_document', from: ['hypertask_create_task', 'hypertask_create_project', 'hypertask_create_project_view'] },
    { tool: 'hypertask_update_document', from: ['hypertask_update_task'] },
  ])) };
}

/**
 * Every bot can set up a HyperTask project, as the owner can: an older settings file gains the project setup tools once
 * for every bot. Each added tool that changes something asks before it runs, at every permission level, until the owner
 * changes that tool's choice, so the upgrade never lets a bot create anything without the owner's approval.
 */
export function hyperBotsWithProjectCreation(settings: HyperBotsSettings): HyperBotsSettings {
  if (settings.projectCreationVersion === 1) return settings;
  return { ...settings, projectCreationVersion: 1, bots: settings.bots.map(bot => {
    const added = HYPER_BOTS_PROJECT_SETUP_TOOLS.filter(tool => !bot.tools.includes(tool));
    if (!added.length) return bot;
    const asks = added.filter(tool => HYPER_BOTS_TOOLS[tool].access === 'write' && !bot.toolPolicies?.[tool]);
    return { ...bot, tools: [...bot.tools, ...added],
      ...(asks.length > 0 && { toolPolicies: { ...bot.toolPolicies, ...Object.fromEntries(asks.map(tool => [tool, 'ask' as const])) } }) };
  }) };
}

/**
 * Every bot can organize the owner's Outlook mail, as the owner can: an older settings file gains the mail organizing
 * tools once for every bot. Each tool the upgrade adds asks before it runs, reads included (at Elevated, mail reads would
 * otherwise run without asking for a bot that never had them), until the owner changes that tool's choice. A choice the
 * owner already made for a tool stays, and a tool the bot already had keeps its choice. A read the owner already allowed
 * through the legacy read policy (settings.policy, honored until a permission level is chosen) gets no per-bot Ask,
 * which would otherwise override that choice.
 */
export function hyperBotsWithMailOrganizing(settings: HyperBotsSettings): HyperBotsSettings {
  if (settings.mailOrganizeVersion === 1) return settings;
  return { ...settings, mailOrganizeVersion: 1, bots: settings.bots.map(bot => {
    const added = HYPER_BOTS_MAIL_ORGANIZE_TOOLS.filter(tool => !bot.tools.includes(tool));
    if (!added.length) return bot;
    const legacyAllowed = (tool: HyperBotsToolName) => HYPER_BOTS_TOOLS[tool].access === 'read' && (bot.permissionLevel ?? settings.permissionLevel) === undefined
      && settings.policy[tool as HyperBotsReadToolName] === 'allow';
    const asks = added.filter(tool => !bot.toolPolicies?.[tool] && !legacyAllowed(tool));
    return { ...bot, tools: [...bot.tools, ...added],
      ...(asks.length > 0 && { toolPolicies: { ...bot.toolPolicies, ...Object.fromEntries(asks.map(tool => [tool, 'ask' as const])) } }) };
  }) };
}

/**
 * Live Excel control is opt-in per bot. A settings file from before the switch (no liveExcelVersion) starts with it off
 * for every bot. Afterwards, a bot without the switch never has a live Excel tool, and none of those tools keeps an
 * owner's per-tool choice, so turning the switch off removes them and turning it on again asks before every write.
 */
export function hyperBotsWithLiveExcel(settings: HyperBotsSettings): HyperBotsSettings {
  const reset = settings.liveExcelVersion !== 1;
  const bots = settings.bots.map(bot => {
    if (!reset && bot.liveExcel === true) return bot;
    const tools = bot.tools.filter(tool => !hyperBotIsExcelLiveTool(tool));
    const policies = Object.entries(bot.toolPolicies ?? {}).filter(([tool]) => !hyperBotIsExcelLiveTool(tool));
    if (bot.liveExcel === undefined && tools.length === bot.tools.length && policies.length === Object.keys(bot.toolPolicies ?? {}).length) return bot;
    const { liveExcel: _off, toolPolicies: _policies, ...rest } = bot;
    return { ...rest, tools, ...(bot.toolPolicies && { toolPolicies: Object.fromEntries(policies) as HyperBotConfig['toolPolicies'] }) };
  });
  return { ...settings, liveExcelVersion: 1, bots };
}

/** The Bot settings switch: on adds every live Excel tool (each write still asks); off removes them all. */
export function hyperBotSetLiveExcel(bot: HyperBotConfig, on: boolean): HyperBotConfig {
  const { liveExcel: _was, ...rest } = bot;
  const tools = bot.tools.filter(tool => !hyperBotIsExcelLiveTool(tool));
  const toolPolicies = bot.toolPolicies && Object.fromEntries(Object.entries(bot.toolPolicies).filter(([tool]) => !hyperBotIsExcelLiveTool(tool))) as HyperBotConfig['toolPolicies'];
  return { ...rest, ...(toolPolicies && { toolPolicies }), ...(on
    ? { liveExcel: true, tools: [...tools, ...HYPER_BOT_EXCEL_LIVE_TOOLS] }
    : { tools }) };
}

/** Upgrade Scout when the matching Outlook integration was already enabled. */
export function hyperBotsWithOutlookRemoval(settings: HyperBotsSettings): HyperBotsSettings {
  if (settings.outlookRemovalVersion === 1) return settings;
  return { ...settings, outlookRemovalVersion: 1, bots: settings.bots.map(bot => {
    if (bot.id !== 'scout') return bot;
    const tools = new Set(bot.tools);
    if (tools.has('outlook_list_events') && tools.has('outlook_create_event')) OUTLOOK_CALENDAR_REMOVAL.forEach(tool => tools.add(tool));
    if (tools.has('outlook_list_messages') && tools.has('outlook_send_message')) tools.add('outlook_delete_message');
    return { ...bot, tools: [...tools] };
  }) };
}

/**
 * Every one-time settings upgrade, in order. Each reacts only to tools a bot had before it: the mail organizing upgrade
 * runs after the Outlook removal upgrade, so mail reading it adds never earns a bot "Delete mail".
 */
export function hyperBotsUpgraded(settings: HyperBotsSettings): HyperBotsSettings {
  return hyperBotsWithLiveExcel(hyperBotsWithMailOrganizing(hyperBotsWithOutlookRemoval(hyperBotsWithProjectCreation(hyperBotsWithProjectDocuments(hyperBotsWithProjectTools(hyperBotsWithDirectRooms(settings)))))));
}

/** Add direct rooms without mutating settings. Legacy rooms remain group conversations. */
export function hyperBotsWithDirectRooms(settings: HyperBotsSettings): HyperBotsSettings {
  const rooms: HyperBotsRoom[] = settings.rooms.map(room => ({ ...room, kind: room.kind ?? 'group' }));
  const ids = new Set(rooms.map(room => room.id));
  for (const bot of settings.bots) {
    if (rooms.some(room => room.kind === 'direct' && room.botIds.length === 1 && room.botIds[0] === bot.id)) continue;
    const base = ('dm-' + bot.id).slice(0, 32);
    let id = base, suffix = 2;
    while (ids.has(id)) { const tail = '-' + suffix++; id = base.slice(0, 32 - tail.length) + tail; }
    ids.add(id);
    rooms.push({ id, name: bot.name, kind: 'direct', botIds: [bot.id] });
  }
  return { ...settings, rooms };
}

export type HyperBotsAuthor = { kind: 'user' } | { kind: 'bot'; botId: string };
export interface HyperBotsMessage {
  id: string; roomId: string; clientMessageId: string; author: HyperBotsAuthor; text: string;
  model: string | null; runId: string | null; hop: number; createdAt: string;
  openui?: string;
  /** A click on an interactive reply; files written before OpenUI hold A2UI-era clicks. */
  interaction?: import('./HyperOpenUiSpec').HyperBotOpenUiInteraction | import('./HyperOpenUiSpec').HyperBotLegacyA2uiInteraction;
  attachments?: HyperBotAttachment[];
  artifacts?: HyperBotArtifact[];
  secretRequest?: HyperBotSecretRequest;
  templateOffers?: HyperBotTemplateOffer[];
  /** Set on the message HyperTask itself posts for a run that failed or was stopped; the renderer words it in the owner's language. */
  runEnd?: HyperBotsRunEnd;
  /** What HyperTask itself checked in the Word files this reply hands over; the renderer words it in the owner's language. */
  fileChecks?: HyperBotsFileCheck[];
  /** The model's own reply, kept apart when a handed-over file has faults: `text` is then HyperTask's own message. */
  botDraft?: string;
  /** Read only: the bot instance that wrote a local reply. A bot deleted and created again under the same id has another. */
  botInstance?: string;
}
/**
 * HyperTask's check of one Word file a reply hands over (its review receipt). `faults`: what is wrong for sure, at most
 * a few, each with its kind (`design_missing` with the design item in `value`, `untranslated`, or another review code),
 * the line id and its text. `designSource`: the original whose design it was compared with. `unchecked`: the file
 * check could not run. `framedLeft`: translated lines in frames that kept left-to-right paragraph direction so Word
 * keeps their frames in place. `newFrom`: the file is a new document, and this attached file (whose logo or layout it
 * does not carry) was not changed.
 */
/** File checks one message keeps: one per file it hands over (128 attachments, 12 links) and per attached file left unedited. */
export const HYPER_BOTS_FILE_CHECKS_MAX = 200;
export interface HyperBotsFileCheck {
  name: string; digest: string; projectId?: string;
  faults: { code: string; block?: string; text?: string; value?: string }[];
  more: number;
  designSource?: string;
  unchecked?: true;
  framedLeft?: number;
  newFrom?: string;
}
/** Why a run ended without its answer, in words the owner can act on. The internal error text stays on the run. */
export const HYPER_BOTS_RUN_END_CAUSES = ['stopped', 'failedSteps', 'limit', 'rewriteCheck', 'noModelAnswer', 'other'] as const;
export type HyperBotsRunEndCause = typeof HYPER_BOTS_RUN_END_CAUSES[number];
export interface HyperBotsRunEnd { cause: HyperBotsRunEndCause }
export type HyperBotsRunStatus = 'queued' | 'running' | 'waiting_approval' | 'done' | 'failed';
/** A run keeps its last this many trace entries (steps and thoughts); a longer run's first ones are gone. */
export const HYPER_BOTS_MAX_TRACE_ENTRIES = 120;
export interface HyperBotsRunSummary {
  workPlan?: import('./HyperAgent').HyperAgentPlan;
  stopReason?: 'owner';
  templatePicker?: HyperBotTemplatePicker;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  trace?: import('./HyperAgent').HyperAgentTraceEntry[];
  id: string; roomId: string; botId: string; triggerMessageId: string; model: string;
  status: HyperBotsRunStatus; steps: number; error: string | null; createdAt: string; updatedAt: string;
}
// 'skipped': the call was never made because the bot lost the tool or the request no longer applies.
export const HYPER_CLOUD_RUN_APPROVAL = 'hypercloud_run';
export const HYPER_CLOUD_REPLY_APPROVAL = 'hypercloud_reply';

export type HyperBotsApprovalStatus = 'pending' | 'approved' | 'denied' | 'executing' | 'done' | 'failed' | 'unknown' | 'skipped';
export interface HyperBotsApproval {
  id: string; runId: string; roomId: string; botId: string; toolCallId: string; tool: string; access: HyperBotsAccess;
  /** Original owner message for transcript placement. Read decisions only cover one bot run. */
  turnId?: string;
  args: unknown; summary: string;
  /** Where the call goes, captured when it was proposed (e.g. 'Jira project OPS at https://jira.example as nave'). */
  destination: string | null;
  /** The destination as a template, for showing it in the owner's language; `destination` is the English fallback. */
  destinationText?: HyperBotsDisplayText | null;
  /** What the owner approves, line by line (sender, recipients, the text, the message acted on); null for tools without one. */
  card: HyperBotsCardRow[] | null;
  /** For mail writes: Send or Save to Drafts, chosen by the owner when approving. */
  delivery: HyperBotsDelivery | null;
  status: HyperBotsApprovalStatus; decidedBy: 'policy' | 'owner' | null;
  result: string | null; error: string | null; createdAt: string; updatedAt: string;
}

/** Keep the visible cards and pending counts aligned with the scope of the owner's decision. */
export function hyperBotApprovalGroupKey(approval: HyperBotsApproval): string {
  return approval.turnId ? approval.runId : approval.id;
}

export type HyperBotsConnectionState = { ready: true; detail: string } | { ready: false; problem: string; checking?: boolean };
export interface HyperBotsConnections {
  model: HyperBotsConnectionState & { defaultModel?: string };  // detail e.g. 'gpt-x at https://host/v1'
  outlook: HyperBotsConnectionState;
  jira: HyperBotsConnectionState & { projectKey?: string };
  newsletter?: HyperBotsConnectionState;
  /** Desktop Excel on Windows for live workbook control; absent where the build does not offer it. */
  excel?: HyperBotsConnectionState;
}

export interface HyperNewsletterConnectionState { baseUrl: string; gantt: boolean }
export interface HyperNewsletterConnectionInput { baseUrl: string; token: string }

export interface HyperBotsSnapshot {
  settings: HyperBotsSettings;
  connections: HyperBotsConnections;
  roomId: string;
  messages: HyperBotsMessage[];      // oldest first
  hasEarlier?: boolean;

  roomSummaries?: Record<string, { preview: string; activeRun: boolean; pendingApprovals: number }>;
  runs: HyperBotsRunSummary[];       // active runs and completed runs in the requested window
  approvals: HyperBotsApproval[];    // pending requests and decisions associated with the window
  memoryActivity?: HyperBotMemoryActivity[];
  /** IDs of earlier rooms (deleted, or with stored history) that a new room must not take; left out when none. */
  usedRoomIds?: string[];
}

export interface HyperBotsPostInput { roomId: string; clientMessageId: string; text: string; model?: string | null; uploads?: HyperBotUpload[] }
export interface HyperBotsPosted { message: HyperBotsMessage; created: boolean; runs: HyperBotsRunSummary[] }
/**
 * Replaces one of the owner's sent messages: it and everything after it in the room (replies, hand-offs, tool calls and
 * their approvals) are removed in one write, and the new text is stored in its place and answered again from scratch.
 * `clientMessageId` is the new message's ID, so an identical retry is recognised. `seenMessageId` is the newest message of
 * the room the owner saw when the editor opened; the edit is refused if the room has any other newest message when it
 * commits, so a message posted while the editor was open is never erased.
 */
export interface HyperBotsEditInput { roomId: string; messageId: string; clientMessageId: string; seenMessageId: string; text: string }
/**
 * Why an edit is refused when the room got a message after the owner opened the editor or started saving. The renderer
 * recognises it, keeps the editor open with the draft and takes the newest message now shown as seen, so a second,
 * deliberate Save applies the edit against the newer history.
 */
export const HYPER_BOTS_EDIT_CHANGED = 'The chat changed after you started editing. Review the newer messages, then press Save again to apply your edit and drop everything after the edited message.';

/**
 * What starting a new conversation did: per bot, the summary of what its brain recorded; the bots whose review failed;
 * the bots whose memory updates are off (nothing reviewed); and whether the history was cleared. A failed review keeps
 * the history (`cleared` false) unless the owner chose to clear anyway.
 */
export type HyperBotsRoomReset = { roomId: string; remembered: Array<{ botId: string; summary: string }>; failed: string[]; skipped: string[]; cleared: boolean };

export type HyperBotsEvent =
  | { type: 'agent'; roomId: string; runId: string; event: import('./HyperAgent').HyperAgentEvent }
  | { type: 'message'; roomId: string; messageId: string }
  | { type: 'run'; roomId: string; runId: string; status: HyperBotsRunStatus }
  | { type: 'approval'; roomId: string; approvalId: string; status: HyperBotsApprovalStatus }
  | { type: 'settings' }
  | { type: 'skills' }
  | { type: 'templates' }
  | { type: 'personalization'; botId: string }
  | { type: 'memory'; roomId: string; botId: string }
  /** The room started a new conversation: its history was cleared. */
  | { type: 'reset'; roomId: string }
  | { type: 'connections' };

/** Renderer API. Every call is refused unless it comes from the main window's top frame. */
export interface HyperBotsApi {
  stopRun?(args: { runId: string }): Promise<import('./api').IpcResult<void>>;
  /** Main reads the signed-in user from the core (never from the renderer) and returns that user's room. */
  open(args: { roomId?: string; limit?: number }): Promise<import('./api').IpcResult<HyperBotsSnapshot>>;
  snapshot(args: { roomId: string; limit?: number; fromMessageId?: string }): Promise<import('./api').IpcResult<HyperBotsSnapshot>>;
  post(input: HyperBotsPostInput): Promise<import('./api').IpcResult<HyperBotsPosted>>;
  act(input: import('./HyperOpenUiSpec').HyperBotOpenUiInteraction & { roomId: string; clientMessageId: string }): Promise<import('./api').IpcResult<HyperBotsPosted>>;
  /**
   * Refused while any bot in the room is still answering, when a bot answered an earlier message after this one, when
   * the room got a new message after the editor opened or while the edit was saving, and when the edit names a bot the
   * message's files never went to.
   */
  edit(input: HyperBotsEditInput): Promise<import('./api').IpcResult<HyperBotsPosted>>;
  /** Decides one card. Eligible reads can share a decision within one bot's run. */
  decide(args: { approvalId: string; approved: boolean; delivery?: HyperBotsDelivery }): Promise<import('./api').IpcResult<HyperBotsApproval>>;
  saveSettings(settings: HyperBotsSettings): Promise<import('./api').IpcResult<HyperBotsSettings>>;
  permissions(input?: HyperBotsPermissionLevel | { botId: string; level?: HyperBotsPermissionLevel }): Promise<import('./api').IpcResult<HyperBotsPermissions>>;
  skills(): Promise<import('./api').IpcResult<HyperBotSkillLibrary>>;
  saveSkill(input: HyperBotAssetUpdate): Promise<import('./api').IpcResult<HyperBotSkillLibrary>>;
  personalization(input: { botId: string }): Promise<import('./api').IpcResult<import('./HyperBotPersonalization').HyperBotPersonalizationView>>;
  savePersonalization(input: import('./HyperBotPersonalization').HyperBotPersonalizationUpdate): Promise<import('./api').IpcResult<import('./HyperBotPersonalization').HyperBotPersonalizationView>>;
  listVault(): Promise<import('./api').IpcResult<HyperBotVaultEntry[]>>;
  addVault(input: HyperBotVaultInput): Promise<import('./api').IpcResult<HyperBotVaultEntry[]>>;
  removeVault(input: { id: string }): Promise<import('./api').IpcResult<HyperBotVaultEntry[]>>;
  copyVault(input: { id: string }): Promise<import('./api').IpcResult<boolean>>;
  setVaultBotAccess(input: { id: string; botsMayUse: boolean }): Promise<import('./api').IpcResult<HyperBotVaultEntry[]>>;
  answerSecretRequest(input: HyperBotSecretAnswer): Promise<import('./api').IpcResult<void>>;
  openSecretSite(input: { requestId: string }): Promise<import('./api').IpcResult<void>>;
  /** With projectId: that project's files folder (shared by all bots), never the bot folder. */
  listFiles(input: { botId: string; projectId?: string; botInstance?: string }): Promise<import('./api').IpcResult<HyperBotFileInfo[]>>;
  listTemplates(input: { botId: string }): Promise<import('./api').IpcResult<HyperBotTemplateItem[]>>;
  openTemplate(input: HyperBotTemplateTarget): Promise<import('./api').IpcResult<string | null>>;
  exportTemplate(input: HyperBotTemplateTarget): Promise<import('./api').IpcResult<boolean>>;
  answerTemplate(input: HyperBotTemplateAnswer): Promise<import('./api').IpcResult<void>>;
  chooseTemplate(input: HyperBotTemplateChoice): Promise<import('./api').IpcResult<void>>;
  openFolder(input: { botId: string; projectId?: string }): Promise<import('./api').IpcResult<void>>;
  /** Projects that have a files folder, newest change first. Names come from the renderer's project list. */
  listProjectFolders(): Promise<import('./api').IpcResult<HyperBotProjectFolder[]>>;
  deleteFile(input: HyperBotFileTarget): Promise<import('./api').IpcResult<HyperBotFileInfo[]>>;
  saveFile(input: HyperBotFileTarget): Promise<import('./api').IpcResult<boolean>>;
  openFile(input: HyperBotFileTarget): Promise<import('./api').IpcResult<string | null>>;
  /** The stored file's bytes for the in-app preview (same target, project and digest checks as openFile), up to the file size limit. */
  readFile(input: HyperBotFileTarget): Promise<import('./api').IpcResult<HyperBotFileBytes>>;
  /** Opens the stored file in its default app from a temporary copy; a type HyperTask does not open is shown in its folder. */
  launchFile(input: HyperBotFileTarget): Promise<import('./api').IpcResult<void>>;
  /** Shows the stored file in the system file manager (a memory or soul file: its bot folder). */
  revealFile(input: HyperBotFileTarget): Promise<import('./api').IpcResult<void>>;
  /** A project's files folder without any bot (the project page), only while the owner can access the project. */
  listProjectFiles(input: { projectId: string }): Promise<import('./api').IpcResult<HyperBotFileInfo[]>>;
  openProjectFolder(input: { projectId: string }): Promise<import('./api').IpcResult<void>>;
  openProjectFile(input: HyperBotProjectFileTarget): Promise<import('./api').IpcResult<string | null>>;
  saveProjectFile(input: HyperBotProjectFileTarget): Promise<import('./api').IpcResult<boolean>>;
  deleteProjectFile(input: HyperBotProjectFileTarget): Promise<import('./api').IpcResult<HyperBotFileInfo[]>>;
  notes(input: { botId: string }): Promise<import('./api').IpcResult<HyperBotNotesView>>;
  /** Saves one brain file (MEMORY.md, SOUL.md, memory/<area>.md or soul/<area>.md); a new area joins its index. */
  saveNotes(input: HyperBotNotesEdit): Promise<import('./api').IpcResult<HyperBotNotesView>>;
  /** Deletes one brain file; an area leaves its index, and a deleted index is rebuilt from the areas. */
  removeNote(input: HyperBotNotesRemove): Promise<import('./api').IpcResult<HyperBotNotesView>>;
  undoNotes(input: { botId: string; revision: string }): Promise<import('./api').IpcResult<HyperBotNotesView>>;
  /**
   * Starts a new conversation: each bot of the room first records what is important from the thread in its brain
   * (unless its memory updates are off), then the room's history is cleared for good. Refused while a bot is working.
   */
  resetRoom(input: { roomId: string; force?: boolean }): Promise<import('./api').IpcResult<HyperBotsRoomReset>>;
  /** Model IDs offered by the configured endpoint (/models); [] when discovery is unavailable. */
  models(): Promise<import('./api').IpcResult<string[]>>;
  newsletterConnection(): Promise<import('./api').IpcResult<HyperNewsletterConnectionState | null>>;
  saveNewsletterConnection(connection: HyperNewsletterConnectionInput | null): Promise<import('./api').IpcResult<HyperNewsletterConnectionState | null>>;
  onEvent(listener: (event: HyperBotsEvent) => void): () => void;
}

export const HyperBotsChannel = {
  StopRun: 'hyper-agent:stop',
  Open: 'hyper-bots:open',
  Snapshot: 'hyper-bots:snapshot',
  Post: 'hyper-bots:post',
  Act: 'hyper-bots:act',
  Edit: 'hyper-bots:edit',
  Decide: 'hyper-bots:decide',
  SaveSettings: 'hyper-bots:save-settings',
  Permissions: 'hyper-bots:permissions',
  Skills: 'hyper-bots:skills',
  SaveSkill: 'hyper-bots:save-skill',
  Personalization: 'hyper-bots:personalization',
  SavePersonalization: 'hyper-bots:save-personalization',
  ListVault: 'hyper-bots:list-vault',
  AddVault: 'hyper-bots:add-vault',
  RemoveVault: 'hyper-bots:remove-vault',
  CopyVault: 'hyper-bots:copy-vault',
  SetVaultBotAccess: 'hyper-bots:set-vault-bot-access',
  AnswerSecretRequest: 'hyper-bots:answer-secret-request',
  OpenSecretSite: 'hyper-bots:open-secret-site',
  ListFiles: 'hyper-bots:list-files',
  ListTemplates: 'hyper-bots:list-templates',
  OpenTemplate: 'hyper-bots:open-template',
  ExportTemplate: 'hyper-bots:export-template',
  AnswerTemplate: 'hyper-bots:answer-template',
  ChooseTemplate: 'hyper-bots:choose-template',
  OpenFolder: 'hyper-bots:open-folder',
  ListProjectFolders: 'hyper-bots:list-project-folders',
  DeleteFile: 'hyper-bots:delete-file',
  SaveFile: 'hyper-bots:save-file',
  OpenFile: 'hyper-bots:open-file',
  ReadFile: 'hyper-bots:read-file',
  LaunchFile: 'hyper-bots:launch-file',
  RevealFile: 'hyper-bots:reveal-file',
  ListProjectFiles: 'hyper-bots:list-project-files',
  OpenProjectFolder: 'hyper-bots:open-project-folder',
  OpenProjectFile: 'hyper-bots:open-project-file',
  SaveProjectFile: 'hyper-bots:save-project-file',
  DeleteProjectFile: 'hyper-bots:delete-project-file',
  Notes: 'hyper-bots:notes',
  SaveNotes: 'hyper-bots:save-notes',
  UndoNotes: 'hyper-bots:undo-notes',
  RemoveNote: 'hyper-bots:remove-note',
  ResetRoom: 'hyper-bots:reset-room',
  Models: 'hyper-bots:models',
  NewsletterConnection: 'hyper-bots:newsletter-connection',
  SaveNewsletterConnection: 'hyper-bots:save-newsletter-connection',
  Event: 'hyper-bots:event',
} as const;
