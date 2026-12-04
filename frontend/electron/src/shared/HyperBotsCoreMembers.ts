import { hyperBotsCoreDomain } from './HyperBotsCoreDomain';

/**
 * Core domain "workspace & sharing": the current workspace's name and icon, its members and their roles, workspace
 * invitations, and sharing a page with workspace members. Invitations and page sharing reach other people, so they
 * (and every change to someone else's access) are destructive: they ask at every permission level. Never: create,
 * delete, leave or switch workspaces, accept invitations, transfer ownership, billing or subscriptions.
 * Main side: src/main/HyperBotsCoreMembers.ts.
 */
export const HYPER_BOTS_CORE_MEMBERS = hyperBotsCoreDomain('core-workspace-members', 'Workspace members & sharing',
  'the current workspace and its people: workspace info, rename or change its icon, list workspaces, members and received invitations, invite a member, change a member’s role, remove a member, and share pages with members',
  {
    hypertask_get_workspace: { access: 'read', label: 'Read workspace details' },
    hypertask_list_workspaces: { access: 'read', label: 'List the owner’s workspaces' },
    hypertask_list_workspace_members: { access: 'read', label: 'List workspace members' },
    hypertask_list_workspace_invitations: { access: 'read', label: 'List invitations the owner received' },
    hypertask_list_page_shares: { access: 'read', label: 'List who a page is shared with' },
    hypertask_list_shared_pages: { access: 'read', label: 'List pages shared with the owner' },
    hypertask_update_workspace: { access: 'write', label: 'Rename the workspace or change its icon' },
    hypertask_invite_workspace_member: { access: 'write', label: 'Invite people to the workspace', destructive: true },
    hypertask_update_member_role: { access: 'write', label: 'Change a member’s role', destructive: true },
    hypertask_remove_workspace_member: { access: 'write', label: 'Remove members from the workspace', destructive: true },
    hypertask_share_page: { access: 'write', label: 'Share pages with members', destructive: true },
    hypertask_unshare_page: { access: 'write', label: 'Remove people from a shared page', destructive: true },
  });
