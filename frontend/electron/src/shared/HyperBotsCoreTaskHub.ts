import { hyperBotsCoreDomain } from './HyperBotsCoreDomain';

/**
 * Core domain "Task Hub": the owner's Task Hub board (cards from every connected source, their statuses and the sync
 * status of each source), meeting briefs, and the card actions the board offers: accept or dismiss a triage card, change
 * its status, snooze, pin, rename, set its priority quadrant, prepare for a meeting, and add a card to the Hyper-Kanban
 * board. Also Settings → Task Hub, as its page edits them: the sources, the names the owner goes by, the working week,
 * the ranking weights, and what Task Hub may read and change (mail suggestions, status changes in Jira and Newsletter,
 * AI summaries of meeting briefs). Never: a Jira or Newsletter status change itself (Task Hub asks the owner in a native
 * dialog), AI summaries, or opening mail. Main side: src/main/HyperBotsCoreTaskHub.ts.
 */
export const HYPER_BOTS_CORE_TASK_HUB = hyperBotsCoreDomain('core-taskhub', 'Task Hub',
  'the owner’s Task Hub: read cards (tasks from every source) with status, rank and sources, source sync status and meeting briefs; accept, dismiss, change status, snooze, pin, rename and prioritize cards; prepare for meetings; add a card to Hyper-Kanban; read and change Settings → Task Hub (sources, names, working week, ranking, mail, status changes, AI summaries)',
  {
    hypertask_hub_list_tasks: { access: 'read', label: 'Read Task Hub cards and sources' },
    hypertask_hub_get_meeting_brief: { access: 'read', label: 'Read a meeting brief' },
    hypertask_hub_update_task: { access: 'write', label: 'Change Task Hub cards' },
    hypertask_hub_meeting_prep: { access: 'write', label: 'Prepare for meetings in Task Hub' },
    // The card becomes a row on the shared Hyper-Kanban board that other workspace members can see.
    hypertask_hub_add_to_board: { access: 'write', label: 'Add Task Hub cards to Hyper-Kanban', destructive: true },
    hypertask_hub_get_settings: { access: 'read', label: 'Read Task Hub settings' },
    // Changing a source re-imports it, and the week moves every plan: asks every time unless explicitly allowed.
    hypertask_hub_update_settings: { access: 'write', label: 'Change Task Hub sources, names and working week', requiresExplicitAllow: true },
    hypertask_hub_set_ranking: { access: 'write', label: 'Change Task Hub ranking weights' },
    // Consents (mail reading, status changes in other services, AI summaries): asks every time unless explicitly allowed.
    hypertask_hub_update_permissions: { access: 'write', label: 'Change what Task Hub may read and change', requiresExplicitAllow: true },
  });
