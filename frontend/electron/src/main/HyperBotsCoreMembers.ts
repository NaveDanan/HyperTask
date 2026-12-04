import { z } from 'zod';
import type { HyperBotsCardRow } from '@shared/HyperBots';
import {
  AFAccessLevelPB, GetSharedUsersPayloadPBSchema, GetSharedViewSectionResponsePBSchema, RemoveUserFromSharedPagePayloadPBSchema, RepeatedSharedUserPBSchema,
  RepeatedSharedViewResponsePBSchema, RepeatedViewPBSchema, SharedViewSectionPB, SharePageWithUserPayloadPBSchema, ViewIdPBSchema, type ViewPB,
} from '@shared/protobuf/hyper-folder/view_pb';
import { RepeatedUserWorkspacePBSchema, UserProfilePBSchema, type UserWorkspacePB } from '@shared/protobuf/hyper-user/user_profile_pb';
import {
  AFRolePB, AuthTypePB, ChangeWorkspaceIconPBSchema, QueryWorkspacePBSchema, RemoveWorkspaceMemberPBSchema, RenameWorkspacePBSchema,
  RepeatedWorkspaceInvitationPBSchema, RepeatedWorkspaceMemberPBSchema, UpdateWorkspaceMemberPBSchema, WorkspaceMemberInvitationPBSchema, WorkspaceTypePB,
  type WorkspaceMemberPB,
} from '@shared/protobuf/hyper-user/workspace_pb';
import {
  hyperBotsCoreEmoji, hyperBotsCoreEvents, hyperBotsCoreFingerprint, hyperBotsCoreId, hyperBotsCoreIsolate, hyperBotsCoreLine, hyperBotsCorePage,
  hyperBotsCoreSlice, hyperBotsCoreTool, hyperBotsCoreVerify, hyperBotsCoreWorkspaceBinding, type HyperBotsCoreContext, type HyperBotsCoreFactory,
} from './HyperBotsCoreKit';
import { hyperBotsCoreLayout } from './HyperBotsCoreWorkspace';
import type { HyperBotsProjectDeliveryJournal, HyperBotsProjectDeliveryState } from './HyperBotsProjectManagement';
import { HyperBotsToolError, type HyperBotsBinding, type HyperBotsTool } from './HyperBotsRuntime';

// Core domain "workspace members & sharing" (catalog: src/shared/HyperBotsCoreMembers.ts). The same user and folder
// events as Settings → Workspace / Members and the shared-page section, for the runtime's account and current workspace.
// - Owner-only actions (rename, invite, role, remove) are checked here as the Members page does, and again by HyperCloud.
// - Every address a write acts on (invite, role, removal, share, unshare) must be verified (tool.emails: the owner's own
//   words, a people-search result or this workspace's member/page-share list, checked by the runtime). Invitations and page shares notify other people and,
//   like every change to someone else's access, are destructive: they ask at every permission level.
// - An invitation is recorded in the bot account's delivery journal before it is sent; one with an unknown outcome (or
//   already sent) is never sent again until the person is a member or the owner asks for another (resend: true).
// - Sharing changes are confirmed against HyperCloud's own list (GetCloudSharedUsers), read again right before the write.
// - Pages are shared only with people already in the workspace; inviting someone new is a separate approval.
// Never: create, delete, leave or switch workspaces, accept invitations, transfer ownership, billing or subscriptions.

/** Every core event this domain sends (a test checks the tools never send anything else). */
export const HYPER_BOTS_CORE_MEMBERS_EVENTS = [
  'GetUserProfile', 'GetCurrentWorkspaceSetting', 'ReadCurrentWorkspace', 'GetAllWorkspace', 'GetWorkspaceMembers', 'ListWorkspaceInvitations', 'GetAllViews',
  'GetSharedUsers', 'GetCloudSharedUsers', 'GetSharedViews', 'GetSharedViewSection', 'RenameWorkspace', 'ChangeWorkspaceIcon', 'InviteWorkspaceMember',
  'UpdateWorkspaceMember', 'RemoveWorkspaceMember', 'SharePageWithUser', 'RemoveUserFromSharedPage',
] as const;

const ROLES = { owner: AFRolePB.Owner, member: AFRolePB.Member, guest: AFRolePB.Guest } as const;
const ROLE_LABEL: Record<AFRolePB, string> = { [AFRolePB.Owner]: 'Owner', [AFRolePB.Member]: 'Member', [AFRolePB.Guest]: 'Guest' };
const LEVELS = { readOnly: AFAccessLevelPB.ReadOnly, readAndComment: AFAccessLevelPB.ReadAndComment, readAndWrite: AFAccessLevelPB.ReadAndWrite, fullAccess: AFAccessLevelPB.FullAccess } as const;
type Level = keyof typeof LEVELS;
const LEVEL_LABEL: Record<Level, string> = { readOnly: 'Can view', readAndComment: 'Can comment', readAndWrite: 'Can edit', fullAccess: 'Full access' };
const CLOUD_ONLY = 'Members and sharing need a HyperCloud sign-in and a cloud workspace. They are not available in local mode.';

const roleName = (role: AFRolePB) => (Object.keys(ROLES) as (keyof typeof ROLES)[]).find(key => ROLES[key] === role) ?? 'guest';
const levelName = (level: AFAccessLevelPB) => (Object.keys(LEVELS) as Level[]).find(key => LEVELS[key] === level) ?? 'readOnly';
const clip = (text: string, max = 200) => text.length > max ? text.slice(0, max) + '…' : text;
const fold = (text: string) => text.normalize('NFKC').toLocaleLowerCase();
function time(value: bigint | undefined): string | undefined {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const date = new Date(n < 1e11 ? n * 1000 : n);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
const row = (label: string, value: string, extra?: Partial<HyperBotsCardRow>): HyperBotsCardRow => ({ label, value, ...extra });
const person = (name: string, email: string) => `${hyperBotsCoreIsolate(clip(name || email, 100))} <${email}>`;

const emailArg = z.email().max(320).toLowerCase();
const emailsArg = z.array(emailArg).min(1).max(10).refine(list => new Set(list).size === list.length, 'List each email once.');
const viewId = hyperBotsCoreId('Page ID returned by hypertask_list_pages or another HyperTask tool.');
const listArgs = z.strictObject({ query: hyperBotsCoreLine(100).optional().describe('Only entries whose name or email contains this text.'), ...hyperBotsCorePage });
const updateWorkspaceArgs = z.strictObject({ name: hyperBotsCoreLine(100).optional(), icon: hyperBotsCoreEmoji.optional() })
  .refine(args => args.name !== undefined || args.icon !== undefined, 'Give a new name or icon.');
const VERIFIED = 'from the owner’s own words, hypertask_find_people, outlook_search_people, hypertask_list_workspace_members or hypertask_list_page_shares';
const inviteArgs = z.strictObject({
  email: emailArg.describe(`Verified email: ${VERIFIED}.`),
  resend: z.literal(true).optional().describe('Only after an earlier invitation to this address is unresolved and the owner, told so, asks to send another.'),
});
const roleArgs = z.strictObject({ email: emailArg.describe(`Verified email of a current member: ${VERIFIED}.`), role: z.enum(['member', 'guest']) });
const removeArgs = z.strictObject({ email: emailArg.describe(`Verified email of a current member: ${VERIFIED}.`) });
const pageArgs = z.strictObject({ viewId, ...hyperBotsCorePage });
const shareArgs = z.strictObject({
  viewId, emails: emailsArg.describe(`Verified emails of current workspace members: ${VERIFIED}.`),
  accessLevel: z.enum(Object.keys(LEVELS) as [Level, ...Level[]]),
});
const unshareArgs = z.strictObject({ viewId, emails: emailsArg.describe(`Verified emails of people the page is shared with: ${VERIFIED}.`) });

/** UserWorkspacePB.role is a one_of whose default is Owner (as the Members page reads it); a cloud workspace's own member list wins. */
const workspaceRole = (workspace: UserWorkspacePB) => workspace.oneOfRole.case === 'role' ? workspace.oneOfRole.value : AFRolePB.Owner;

export const hyperBotsCoreMembersTools: HyperBotsCoreFactory = (context: HyperBotsCoreContext) => {
  const fingerprintOf = (workspaceId: string) => hyperBotsCoreFingerprint([context.userKey, workspaceId]);
  /** Reads are bound to the account and workspace (shown by name), as in every core domain. */
  const bindWorkspace = (_: unknown, signal: AbortSignal): Promise<HyperBotsBinding> => hyperBotsCoreWorkspaceBinding(context, signal);

  /** The account, the current workspace and whether both are on HyperCloud. */
  const base = async (signal: AbortSignal) => {
    const core = hyperBotsCoreEvents(context, signal);
    const workspaceId = await core.pin();
    const profile = await core.read('GetUserProfile', UserProfilePBSchema);
    const { items } = await core.read('GetAllWorkspace', RepeatedUserWorkspacePBSchema);
    const workspace = items.find(item => item.workspaceId === workspaceId);
    if (!workspace) throw new HyperBotsToolError('refused', 'HyperTask could not read the current workspace.');
    const cloud = profile.userAuthType === AuthTypePB.Server && workspace.workspaceType === WorkspaceTypePB.ServerW;
    return { core, workspaceId, workspace, workspaces: items, cloud, self: profile.email.toLowerCase() };
  };
  /** A cloud workspace with its members and the owner's role in it. */
  const cloudScope = async (signal: AbortSignal) => {
    const found = await base(signal);
    if (!found.cloud) throw new HyperBotsToolError('refused', CLOUD_ONLY);
    const members = (await found.core.read('GetWorkspaceMembers', RepeatedWorkspaceMemberPBSchema, QueryWorkspacePBSchema, { workspaceId: found.workspaceId })).items;
    const role = members.find(member => member.email.toLowerCase() === found.self)?.role ?? AFRolePB.Guest;
    return { ...found, members, role };
  };
  const readCloud = async (signal: AbortSignal, approved?: string | null) => {
    const found = await cloudScope(signal);
    hyperBotsCoreVerify(approved, fingerprintOf(found.workspaceId));
    return found;
  };
  const owner = (role: AFRolePB, action: string) => {
    if (role !== AFRolePB.Owner) throw new HyperBotsToolError('refused', `Only a workspace owner can ${action}.`);
  };
  const member = (members: WorkspaceMemberPB[], email: string) => {
    const found = members.find(item => item.email.toLowerCase() === email);
    if (!found) throw new HyperBotsToolError('refused', 'That person is not a member of this workspace. Use an email from hypertask_list_workspace_members.');
    return found;
  };
  /** Someone else, not an owner: the account's own access and owners are never changed by a bot. */
  const otherMember = (scope: { members: WorkspaceMemberPB[]; self: string }, email: string, action: string) => {
    if (email === scope.self) throw new HyperBotsToolError('refused', `A bot cannot ${action} the owner’s own account.`);
    const found = member(scope.members, email);
    if (found.role === AFRolePB.Owner) throw new HyperBotsToolError('refused', `Workspace owners cannot be ${action === 'remove' ? 'removed' : 'changed'} by a bot.`);
    return found;
  };
  const page = async (scope: { core: ReturnType<typeof hyperBotsCoreEvents>; workspaceId: string }, id: string): Promise<ViewPB> => {
    const { items } = await scope.core.read('GetAllViews', RepeatedViewPBSchema);
    const view = items.find(item => item.id === id && item.id !== scope.workspaceId);
    if (!view) throw new HyperBotsToolError('refused', 'No page with that ID in the current workspace. Use an ID from hypertask_list_pages.');
    return view;
  };
  /** The page's sharing as HyperTask cached it (GetSharedUsers refreshes the cache from HyperCloud in the background). */
  const sharedUsers = async (core: ReturnType<typeof hyperBotsCoreEvents>, view: ViewPB) =>
    (await core.read('GetSharedUsers', RepeatedSharedUserPBSchema, GetSharedUsersPayloadPBSchema, { viewId: view.id })).items;
  /** The page's sharing as HyperCloud has it now; a sharing change is confirmed against this, never the cache. */
  const cloudSharedUsers = async (core: ReturnType<typeof hyperBotsCoreEvents>, view: ViewPB, signal: AbortSignal) => {
    try { return (await core.read('GetCloudSharedUsers', RepeatedSharedUserPBSchema, GetSharedUsersPayloadPBSchema, { viewId: view.id })).items; }
    catch (error) {
      if (signal.aborted) throw error;
      throw new HyperBotsToolError('refused', 'HyperCloud could not confirm who has access to this page right now, so nothing was changed. Try again when HyperTask is online.');
    }
  };
  /**
   * The approval covers every fact the owner sees: the card and destination are part of the fingerprint, so a renamed
   * workspace, member or page (or any other change to the card) asks again.
   */
  const seal = (parts: readonly unknown[], destination: string, card: HyperBotsCardRow[]) => {
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, ...parts, destination, card]);
    return { fingerprint, binding: { destination, fingerprint, card } };
  };

  // Invitations: the bot account's delivery journal (the same keys as hypertask_share_project). 'started' is an
  // attempt whose outcome is unknown, 'done' one HyperCloud accepted; neither is sent again unless the owner asks.
  const memory = new Map<string, HyperBotsProjectDeliveryState>();
  const journal: HyperBotsProjectDeliveryJournal = context.deliveries ?? {
    projectDelivery: key => memory.get(key),
    saveProjectDelivery: (key, state, clearKey) => {
      if (state) memory.set(key, state); else memory.delete(key);
      if (clearKey) memory.delete(clearKey);
    },
  };
  const inviteKey = (workspaceId: string, email: string) => hyperBotsCoreFingerprint([context.userKey, workspaceId, 'invite', email]);

  const updateScope = async (args: z.output<typeof updateWorkspaceArgs>, signal: AbortSignal) => {
    const found = await base(signal);
    const role = found.cloud
      ? (await found.core.read('GetWorkspaceMembers', RepeatedWorkspaceMemberPBSchema, QueryWorkspacePBSchema, { workspaceId: found.workspaceId })).items
        .find(item => item.email.toLowerCase() === found.self)?.role ?? AFRolePB.Guest
      : workspaceRole(found.workspace);
    owner(role, 'rename the workspace or change its icon');
    const { workspace } = found;
    const card = [row('Workspace', hyperBotsCoreIsolate(clip(workspace.name))), ...(args.name !== undefined ? [row('New name', hyperBotsCoreIsolate(args.name))] : []),
      ...(args.icon !== undefined ? [row('New icon', args.icon)] : [])];
    return { ...found, ...seal([found.workspaceId, 'workspace', workspace.name, workspace.icon, args.name, args.icon], hyperBotsCoreIsolate(clip(workspace.name)), card) };
  };
  const inviteScope = async (args: z.output<typeof inviteArgs>, signal: AbortSignal) => {
    const found = await cloudScope(signal);
    owner(found.role, 'invite people to the workspace');
    const key = inviteKey(found.workspaceId, args.email);
    if (found.members.some(item => item.email.toLowerCase() === args.email)) {
      // Reconciled: an earlier invitation was accepted, so the journal no longer holds this address.
      if (journal.projectDelivery(key)) journal.saveProjectDelivery(key, null);
      throw new HyperBotsToolError('refused', 'That person is already a member of this workspace.');
    }
    const earlier = journal.projectDelivery(key);
    if (earlier && !args.resend) {
      throw new HyperBotsToolError('refused', `${earlier === 'started' ? 'An earlier invitation to this address has an unknown outcome (it may have been delivered)' : 'An invitation was already sent to this address'}, and they are not a member yet (checked just now). Nothing was sent. Tell the owner; only if they ask to send another, call again with resend: true.`);
    }
    const card = [row('Workspace', hyperBotsCoreIsolate(clip(found.workspace.name))), row('Invite', args.email), row('Role', 'Member'),
      ...(earlier ? [row('Earlier invitation', `${earlier === 'started' ? 'Outcome unknown; it may have been delivered.' : 'Already sent.'} Not a member yet (checked just now). This sends another invitation.`, { tone: 'warning', long: true })] : []),
      row('Delivery', 'HyperCloud emails an invitation to this address. Members can open the workspace’s public pages.', { tone: 'warning', long: true })];
    return { ...found, key, earlier, ...seal([found.workspaceId, 'invite', args.email, found.members.length, earlier ?? null], hyperBotsCoreIsolate(clip(found.workspace.name)), card) };
  };
  const roleScope = async (args: z.output<typeof roleArgs>, signal: AbortSignal) => {
    const found = await cloudScope(signal);
    owner(found.role, 'change member roles');
    const target = otherMember(found, args.email, 'change');
    if (target.role === ROLES[args.role]) throw new HyperBotsToolError('refused', `That person is already a ${ROLE_LABEL[target.role]}.`);
    const card = [row('Workspace', hyperBotsCoreIsolate(clip(found.workspace.name))), row('Member', person(target.name, args.email)),
      row('Role', `${ROLE_LABEL[target.role]} → ${ROLE_LABEL[ROLES[args.role]]}`, args.role === 'guest' ? { tone: 'warning' } : undefined)];
    return { ...found, target, ...seal([found.workspaceId, 'role', args.email, target.role, args.role], hyperBotsCoreIsolate(clip(found.workspace.name)), card) };
  };
  const removeScope = async (args: z.output<typeof removeArgs>, signal: AbortSignal) => {
    const found = await cloudScope(signal);
    owner(found.role, 'remove members');
    const target = otherMember(found, args.email, 'remove');
    const card = [row('Workspace', hyperBotsCoreIsolate(clip(found.workspace.name))), row('Member', `${person(target.name, args.email)} · ${ROLE_LABEL[target.role]}`),
      row('Remove', 'They lose access to this workspace and its pages.', { tone: 'warning' })];
    return { ...found, target, ...seal([found.workspaceId, 'remove', args.email, target.role], hyperBotsCoreIsolate(clip(found.workspace.name)), card) };
  };
  const shareScope = async (args: z.output<typeof shareArgs>, signal: AbortSignal) => {
    const found = await cloudScope(signal);
    const view = await page(found, args.viewId);
    const shared = await cloudSharedUsers(found.core, view, signal);
    const { section } = await found.core.read('GetSharedViewSection', GetSharedViewSectionResponsePBSchema, ViewIdPBSchema, { value: view.id });
    const people = args.emails.map(email => {
      if (email === found.self) throw new HyperBotsToolError('refused', 'The owner already has access to their own pages. Remove their email.');
      const entry = found.members.find(item => item.email.toLowerCase() === email);
      if (!entry) throw new HyperBotsToolError('refused', `${email} is not a member of this workspace. Invite them with hypertask_invite_workspace_member first (a separate approval), or remove them.`);
      const current = shared.find(item => item.email.toLowerCase() === email);
      return { email, name: entry.name, role: entry.role, current: current ? levelName(current.accessLevel) : null };
    });
    if (args.accessLevel !== 'fullAccess' && section === SharedViewSectionPB.PublicSection && people.some(item => item.role !== AFRolePB.Guest)) {
      throw new HyperBotsToolError('refused', 'Workspace Owners and Members already have Full access to this public page. Choose fullAccess, or share a private page.');
    }
    const changes = people.filter(item => item.current !== args.accessLevel);
    if (!changes.length) throw new HyperBotsToolError('refused', 'Everyone listed already has that access to the page.');
    const card = [row('Page', hyperBotsCoreIsolate(clip(view.name))), row('Access', LEVEL_LABEL[args.accessLevel]),
      ...changes.map(item => row('Person', `${person(item.name, item.email)}${item.current ? ` · now ${LEVEL_LABEL[item.current]}` : ''}`)),
      row('Delivery', 'HyperCloud notifies each person that the page was shared with them.', { tone: 'warning', long: true })];
    return { ...found, view, changes, ...seal([found.workspaceId, 'share', view.id, view.name, section, args.accessLevel, changes], hyperBotsCoreIsolate(clip(view.name)), card) };
  };
  const unshareScope = async (args: z.output<typeof unshareArgs>, signal: AbortSignal) => {
    const found = await cloudScope(signal);
    const view = await page(found, args.viewId);
    const shared = await cloudSharedUsers(found.core, view, signal);
    const people = args.emails.map(email => {
      if (email === found.self) throw new HyperBotsToolError('refused', 'A bot cannot remove the owner’s own access. Remove their email.');
      const entry = shared.find(item => item.email.toLowerCase() === email);
      if (!entry) throw new HyperBotsToolError('refused', `${email} is not shared on this page (checked with HyperCloud). Use an email from hypertask_list_page_shares.`);
      return { email, name: entry.name, level: levelName(entry.accessLevel) };
    });
    const card = [row('Page', hyperBotsCoreIsolate(clip(view.name))),
      ...people.map(item => row('Remove', `${person(item.name, item.email)} · ${LEVEL_LABEL[item.level]}`, { tone: 'warning' })),
      row('Note', 'Workspace members may keep access to public pages through the workspace.')];
    return { ...found, view, people, ...seal([found.workspaceId, 'unshare', view.id, view.name, people], hyperBotsCoreIsolate(clip(view.name)), card) };
  };

  const workspaceItem = (workspace: UserWorkspacePB, current: string) => ({
    id: workspace.workspaceId, name: clip(workspace.name), ...(workspace.icon && { icon: workspace.icon }),
    type: workspace.workspaceType === WorkspaceTypePB.ServerW ? 'cloud' : 'local', role: roleName(workspaceRole(workspace)),
    memberCount: Number(workspace.memberCount), ...(workspace.workspaceId === current && { current: true }),
  });

  const tools: HyperBotsTool[] = [
    hyperBotsCoreTool('hypertask_get_workspace', z.strictObject({}),
      'Read the current workspace: name, icon, cloud or local, member count, the owner’s role and when it was created.',
      () => 'Read workspace details',
      async (_, signal, fingerprint) => {
        const found = await base(signal);
        hyperBotsCoreVerify(fingerprint, fingerprintOf(found.workspaceId));
        const item = workspaceItem(found.workspace, found.workspaceId);
        if (found.cloud) {
          const members = (await found.core.read('GetWorkspaceMembers', RepeatedWorkspaceMemberPBSchema, QueryWorkspacePBSchema, { workspaceId: found.workspaceId })).items;
          item.role = roleName(members.find(entry => entry.email.toLowerCase() === found.self)?.role ?? AFRolePB.Guest);
          item.memberCount = members.length;
        }
        return { ...item, createdAt: time(found.workspace.createdAtTimestamp) };
      }, { bind: bindWorkspace }),
    hyperBotsCoreTool('hypertask_list_workspaces', z.strictObject({}),
      'List the owner’s workspaces (name, cloud or local, role, which one is current). Bots cannot switch workspaces.',
      () => 'List your workspaces',
      async (_, signal, fingerprint) => {
        const found = await base(signal);
        hyperBotsCoreVerify(fingerprint, fingerprintOf(found.workspaceId));
        return { items: found.workspaces.slice(0, 100).map(workspace => workspaceItem(workspace, found.workspaceId)) };
      }, { bind: bindWorkspace }),
    hyperBotsCoreTool('hypertask_list_workspace_members', listArgs,
      'List the current workspace’s members with name, email, role and join date. Cloud workspaces only. Paged.',
      args => args.query ? `Find workspace members matching “${args.query}”` : 'List workspace members',
      async (args, signal, fingerprint) => {
        const found = await readCloud(signal, fingerprint);
        const query = args.query && fold(args.query);
        const rows = found.members.filter(item => !query || fold(item.name).includes(query) || item.email.toLowerCase().includes(query))
          .map(item => ({ name: clip(item.name), email: item.email, role: roleName(item.role), joinedAt: time(item.oneOfJoinedAt.value), ...(item.email.toLowerCase() === found.self && { you: true }) }));
        return { ...hyperBotsCoreSlice(rows, args.offset, args.limit), yourRole: roleName(found.role) };
      }, { bind: bindWorkspace }),
    hyperBotsCoreTool('hypertask_list_workspace_invitations', z.strictObject({}),
      'List invitations the owner received to join other workspaces (workspace, inviter, status). Bots cannot accept them.',
      () => 'List workspace invitations you received',
      async (_, signal, fingerprint) => {
        const found = await base(signal);
        hyperBotsCoreVerify(fingerprint, fingerprintOf(found.workspaceId));
        if (!found.cloud) throw new HyperBotsToolError('refused', CLOUD_ONLY);
        const { items } = await found.core.read('ListWorkspaceInvitations', RepeatedWorkspaceInvitationPBSchema);
        return { items: items.slice(0, 100).map(item => ({ workspaceName: clip(item.workspaceName), inviterName: clip(item.inviterName), inviterEmail: item.inviterEmail, status: clip(item.status, 40), updatedAt: time(item.updatedAtTimestamp) })) };
      }, { bind: bindWorkspace }),
    hyperBotsCoreTool('hypertask_list_page_shares', pageArgs,
      'List the people a page is explicitly shared with and their access (from HyperTask’s cache; sharing changes are checked with HyperCloud). Workspace members may also have access through the workspace. Paged.',
      () => 'List who a page is shared with',
      async (args, signal, fingerprint) => {
        const found = await readCloud(signal, fingerprint);
        const view = await page(found, args.viewId);
        const { section } = await found.core.read('GetSharedViewSection', GetSharedViewSectionResponsePBSchema, ViewIdPBSchema, { value: view.id });
        const shared = await sharedUsers(found.core, view);
        // Paged before serialization, so the runtime never cuts the list and nextOffset continues it.
        const { items: people, ...paging } = hyperBotsCoreSlice(shared.map(item => ({ name: clip(item.name), email: item.email, role: roleName(item.role), access: levelName(item.accessLevel) })), args.offset, args.limit);
        return { viewId: view.id, name: clip(view.name), section: SharedViewSectionPB[section] ?? 'unknown', people, ...paging };
      }, { bind: bindWorkspace }),
    hyperBotsCoreTool('hypertask_list_shared_pages', listArgs,
      'List pages other people shared with the owner, with the owner’s access level. Paged.',
      () => 'List pages shared with you',
      async (args, signal, fingerprint) => {
        const found = await readCloud(signal, fingerprint);
        const { sharedViews } = await found.core.read('GetSharedViews', RepeatedSharedViewResponsePBSchema);
        const query = args.query && fold(args.query);
        const rows = sharedViews.filter(item => item.view && (!query || fold(item.view.name).includes(query)))
          .map(item => ({ id: item.view!.id, name: clip(item.view!.name), layout: hyperBotsCoreLayout(item.view!), access: levelName(item.accessLevel) }));
        return hyperBotsCoreSlice(rows, args.offset, args.limit);
      }, { bind: bindWorkspace }),
    hyperBotsCoreTool('hypertask_update_workspace', updateWorkspaceArgs,
      'Rename the current workspace or set its emoji icon. Workspace owners only.',
      args => args.name !== undefined ? `Rename the workspace to “⁨${args.name}⁩”` : `Set the workspace icon to ${args.icon}`,
      async (args, signal, approved) => {
        const found = await updateScope(args, signal);
        hyperBotsCoreVerify(approved, found.fingerprint);
        // Two separate core events: report each one's outcome, so a rename that went through is never reported as failed.
        const steps = [
          ...(args.name !== undefined ? [{ field: 'name' as const, run: () => found.core.writeVoid('RenameWorkspace', RenameWorkspacePBSchema, { workspaceId: found.workspaceId, newName: args.name! }) }] : []),
          ...(args.icon !== undefined ? [{ field: 'icon' as const, run: () => found.core.writeVoid('ChangeWorkspaceIcon', ChangeWorkspaceIconPBSchema, { workspaceId: found.workspaceId, newIcon: args.icon! }) }] : []),
        ];
        const outcome: Partial<Record<'name' | 'icon', 'changed' | 'failed' | 'unknown' | 'notAttempted'>> = {};
        let error: unknown;
        for (const step of steps) {
          if (error !== undefined) { outcome[step.field] = 'notAttempted'; continue; }
          try { await step.run(); outcome[step.field] = 'changed'; }
          catch (e) { error = e; outcome[step.field] = e instanceof HyperBotsToolError && e.kind === 'refused' ? 'failed' : 'unknown'; }
        }
        // Nothing changed: the error is the whole outcome (refused, or unknown for a lost reply).
        if (error !== undefined && !Object.values(outcome).includes('changed')) throw error;
        return { workspaceId: found.workspaceId, name: clip(outcome.name === 'changed' ? args.name! : found.workspace.name), ...(outcome.icon === 'changed' && { icon: args.icon }),
          ...(error !== undefined && { partial: true, outcome, error: error instanceof Error ? error.message : String(error) }) };
      }, { bind: async (args, signal) => (await updateScope(args, signal)).binding }),
    {
      ...hyperBotsCoreTool('hypertask_invite_workspace_member', inviteArgs,
        'Invite a person to the current cloud workspace as a Member; HyperCloud emails them. Owners only. Use a verified email and ask the owner first. If the outcome is unknown, check hypertask_list_workspace_members and tell the owner; never resend automatically (another invitation to an unresolved address needs resend: true, at the owner’s request).',
        args => args.resend ? `Invite ${args.email} to the workspace again` : `Invite ${args.email} to the workspace`,
        async (args, signal, approved) => {
          const found = await inviteScope(args, signal);
          hyperBotsCoreVerify(approved, found.fingerprint);
          // Recorded before the event: a lost reply leaves 'started', which blocks another send until reconciled.
          journal.saveProjectDelivery(found.key, 'started');
          try {
            await found.core.writeVoid('InviteWorkspaceMember', WorkspaceMemberInvitationPBSchema, { workspaceId: found.workspaceId, inviteeEmail: args.email, role: AFRolePB.Member });
          } catch (error) {
            // Refused: definitely not sent; the journal keeps what it knew before.
            if (error instanceof HyperBotsToolError && error.kind === 'refused') journal.saveProjectDelivery(found.key, found.earlier ?? null);
            throw error;
          }
          journal.saveProjectDelivery(found.key, 'done');
          return { invited: args.email, role: 'member', pending: 'The person must accept the emailed invitation before they appear as a member.' };
        }, { bind: async (args, signal) => (await inviteScope(args, signal)).binding }),
      emails: args => [(args as z.output<typeof inviteArgs>).email],
    },
    {
      ...hyperBotsCoreTool('hypertask_update_member_role', roleArgs,
        'Change another member’s role between member and guest. Owners only; owners and the owner’s own role cannot be changed. Use a verified email.',
        args => `Make ${args.email} a ${args.role}`,
        async (args, signal, approved) => {
          const found = await roleScope(args, signal);
          hyperBotsCoreVerify(approved, found.fingerprint);
          await found.core.writeVoid('UpdateWorkspaceMember', UpdateWorkspaceMemberPBSchema, { workspaceId: found.workspaceId, email: args.email, role: ROLES[args.role] });
          return { email: args.email, role: args.role, previousRole: roleName(found.target.role) };
        }, { bind: async (args, signal) => (await roleScope(args, signal)).binding }),
      emails: args => [(args as z.output<typeof roleArgs>).email],
    },
    {
      ...hyperBotsCoreTool('hypertask_remove_workspace_member', removeArgs,
        'Remove a member from the current workspace. Owners only; never an owner or the owner’s own account. Only when the owner explicitly asks; use a verified email.',
        args => `Remove ${args.email} from the workspace`,
        async (args, signal, approved) => {
          const found = await removeScope(args, signal);
          hyperBotsCoreVerify(approved, found.fingerprint);
          await found.core.writeVoid('RemoveWorkspaceMember', RemoveWorkspaceMemberPBSchema, { workspaceId: found.workspaceId, email: args.email });
          return { removed: args.email };
        }, { bind: async (args, signal) => (await removeScope(args, signal)).binding }),
      emails: args => [(args as z.output<typeof removeArgs>).email],
    },
    {
      ...hyperBotsCoreTool('hypertask_share_page', shareArgs,
        'Share a page with workspace members at readOnly, readAndComment, readAndWrite or fullAccess; HyperCloud notifies them. Invite non-members first with hypertask_invite_workspace_member.',
        args => `Share a page with ${args.emails.length} ${args.emails.length === 1 ? 'person' : 'people'}`,
        async (args, signal, approved) => {
          const found = await shareScope(args, signal);
          hyperBotsCoreVerify(approved, found.fingerprint);
          await found.core.writeVoid('SharePageWithUser', SharePageWithUserPayloadPBSchema, {
            viewId: found.view.id, emails: found.changes.map(item => item.email), accessLevel: LEVELS[args.accessLevel], autoConfirm: false,
          });
          return { viewId: found.view.id, accessLevel: args.accessLevel, shared: found.changes.map(item => item.email),
            ...(found.changes.length < args.emails.length && { alreadyHadAccess: args.emails.filter(email => !found.changes.some(item => item.email === email)) }) };
        }, { bind: async (args, signal) => (await shareScope(args, signal)).binding }),
      emails: args => (args as z.output<typeof shareArgs>).emails,
    },
    {
      ...hyperBotsCoreTool('hypertask_unshare_page', unshareArgs,
        'Remove people from a page’s explicit sharing list. Only when the owner asks; use verified emails.',
        args => `Remove ${args.emails.length} ${args.emails.length === 1 ? 'person' : 'people'} from a shared page`,
        async (args, signal, approved) => {
          const found = await unshareScope(args, signal);
          hyperBotsCoreVerify(approved, found.fingerprint);
          await found.core.writeVoid('RemoveUserFromSharedPage', RemoveUserFromSharedPagePayloadPBSchema, { viewId: found.view.id, emails: found.people.map(item => item.email) });
          return { viewId: found.view.id, removed: found.people.map(item => item.email) };
        }, { bind: async (args, signal) => (await unshareScope(args, signal)).binding }),
      emails: args => (args as z.output<typeof unshareArgs>).emails,
    },
  ];
  return tools;
};
