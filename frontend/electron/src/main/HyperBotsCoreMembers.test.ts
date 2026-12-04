import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { describe, expect, it, vi } from 'vitest';
import { HYPER_BOTS_CORE_MEMBERS } from '@shared/HyperBotsCoreMembers';
import { ErrorCode } from '@shared/protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import {
  AFAccessLevelPB, GetSharedUsersPayloadPBSchema, GetSharedViewSectionResponsePBSchema, RemoveUserFromSharedPagePayloadPBSchema, RepeatedSharedUserPBSchema,
  RepeatedSharedViewResponsePBSchema, RepeatedViewPBSchema, SharedUserPBSchema, SharedViewSectionPB, SharePageWithUserPayloadPBSchema, ViewIdPBSchema,
  ViewLayoutPB, ViewPBSchema, type SharedUserPB,
} from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { RepeatedUserWorkspacePBSchema, UserProfilePBSchema, UserWorkspacePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import {
  AFRolePB, AuthTypePB, ChangeWorkspaceIconPBSchema, QueryWorkspacePBSchema, RemoveWorkspaceMemberPBSchema, RenameWorkspacePBSchema,
  RepeatedWorkspaceInvitationPBSchema, RepeatedWorkspaceMemberPBSchema, UpdateWorkspaceMemberPBSchema, WorkspaceMemberInvitationPBSchema,
  WorkspaceMemberPBSchema, WorkspaceTypePB, type WorkspaceMemberPB,
} from '@shared/protobuf/hyper-user/workspace_pb';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import { HYPER_BOTS_CORE_MEMBERS_EVENTS, hyperBotsCoreMembersTools } from './HyperBotsCoreMembers';
import type { HyperBotsProjectRequest } from './HyperBotsProjectCore';
import type { HyperBotsProjectDeliveryJournal, HyperBotsProjectDeliveryState } from './HyperBotsProjectManagement';
import { HyperBotsToolError, hyperBotsVerifiedEmails } from './HyperBotsRuntime';
import type { HyperBotsChatMessage } from './HyperBotsStore';
import { Status } from './core/protocol';

const signal = new AbortController().signal;
const ok = <D extends DescMessage>(schema: D, value: MessageInitShape<D>) => ({ status: Status.Ok, payload: toBinary(schema, create(schema, value)) });
const empty = () => ({ status: Status.Ok, payload: new Uint8Array() });
const failed = (code: ErrorCode) => ({ ...ok(HyperErrorSchema, { code, msg: 'raw diagnostic' }), status: Status.Err });
const member = (name: string, email: string, role: AFRolePB) => create(WorkspaceMemberPBSchema, { name, email, role, oneOfJoinedAt: { case: 'joinedAt', value: 1_700_000_000n } });
const shared = (name: string, email: string, accessLevel: AFAccessLevelPB) => create(SharedUserPBSchema, { name, email, accessLevel, role: AFRolePB.Member });

async function fixture(options: { cloud?: boolean; role?: AFRolePB; deliveries?: HyperBotsProjectDeliveryJournal } = {}) {
  const cloud = options.cloud ?? true;
  const state = {
    workspaceId: 'ws-1',
    workspaces: [
      create(UserWorkspacePBSchema, { workspaceId: 'ws-1', name: 'Team', icon: '🚀', memberCount: 3n, createdAtTimestamp: 1_600_000_000n, workspaceType: cloud ? WorkspaceTypePB.ServerW : WorkspaceTypePB.LocalW }),
      create(UserWorkspacePBSchema, { workspaceId: 'ws-2', name: 'Side', workspaceType: WorkspaceTypePB.ServerW, oneOfRole: { case: 'role', value: AFRolePB.Guest } }),
    ],
    members: [
      member('Owner', 'owner@example.com', options.role ?? AFRolePB.Owner),
      member('Dana', 'dana@example.com', AFRolePB.Member),
      member('Gil', 'gil@example.com', AFRolePB.Guest),
      member('Other owner', 'boss@example.com', AFRolePB.Owner),
    ] as WorkspaceMemberPB[],
    views: [
      create(ViewPBSchema, { id: 'ws-1', name: 'Root', parentViewId: '' }),
      create(ViewPBSchema, { id: 'plan', name: 'Plan', parentViewId: 'ws-1', layout: ViewLayoutPB.Document }),
      create(ViewPBSchema, { id: 'public', name: 'Wiki', parentViewId: 'ws-1', layout: ViewLayoutPB.Document }),
    ],
    sections: { plan: SharedViewSectionPB.PrivateSection, public: SharedViewSectionPB.PublicSection } as Record<string, SharedViewSectionPB>,
    shares: { plan: [shared('Gil', 'gil@example.com', AFAccessLevelPB.ReadOnly)], public: [] } as Record<string, SharedUserPB[]>,
    /** What GetSharedUsers returns when it differs from HyperCloud (`shares`): HyperTask's cache, refreshed in the background. */
    cache: {} as Record<string, SharedUserPB[]>,
    events: [] as string[],
    writes: [] as { event: string; payload: unknown }[],
    fail: undefined as ((event: string) => ErrorCode | 'transport' | undefined) | undefined,
  };
  const profile = create(UserProfilePBSchema, { id: 7n, email: 'owner@example.com', name: 'Owner', token: 'secret', userAuthType: cloud ? AuthTypePB.Server : AuthTypePB.Local, workspaceType: cloud ? WorkspaceTypePB.ServerW : WorkspaceTypePB.LocalW });
  const record = <D extends DescMessage>(event: string, schema: D, payload: Uint8Array) => { const value = fromBinary(schema, payload); state.writes.push({ event, payload: value }); return value; };
  const request: HyperBotsProjectRequest = vi.fn(async (event: string, payload: Uint8Array) => {
    state.events.push(event);
    const failure = state.fail?.(event);
    if (failure === 'transport') throw new Error('lost');
    if (failure !== undefined) return failed(failure);
    switch (event) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, profile);
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: state.workspaceId });
      case 'GetAllWorkspace': return ok(RepeatedUserWorkspacePBSchema, { items: state.workspaces });
      case 'GetWorkspaceMembers': {
        expect(fromBinary(QueryWorkspacePBSchema, payload).workspaceId).toBe(state.workspaceId);
        return cloud ? ok(RepeatedWorkspaceMemberPBSchema, { items: state.members }) : failed(ErrorCode.NotEnoughPermissions);
      }
      case 'ListWorkspaceInvitations': return ok(RepeatedWorkspaceInvitationPBSchema, { items: [{ inviteId: 'inv-secret', workspaceId: 'ws-9', workspaceName: 'Partners', inviterEmail: 'p@example.com', inviterName: 'Pat', status: 'Pending', updatedAtTimestamp: 1_700_000_000n }] });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: state.views });
      case 'GetSharedUsers': {
        const id = fromBinary(GetSharedUsersPayloadPBSchema, payload).viewId;
        return ok(RepeatedSharedUserPBSchema, { items: state.cache[id] ?? state.shares[id] ?? [] });
      }
      case 'GetCloudSharedUsers': return ok(RepeatedSharedUserPBSchema, { items: state.shares[fromBinary(GetSharedUsersPayloadPBSchema, payload).viewId] ?? [] });
      case 'GetSharedViewSection': return ok(GetSharedViewSectionResponsePBSchema, { section: state.sections[fromBinary(ViewIdPBSchema, payload).value] ?? SharedViewSectionPB.PrivateSection });
      case 'GetSharedViews': return ok(RepeatedSharedViewResponsePBSchema, { sharedViews: [{ view: create(ViewPBSchema, { id: 'ext', name: 'Partner notes', layout: ViewLayoutPB.Board }), accessLevel: AFAccessLevelPB.ReadAndComment }] });
      case 'RenameWorkspace': { const args = record(event, RenameWorkspacePBSchema, payload); state.workspaces[0]!.name = args.newName; return empty(); }
      case 'ChangeWorkspaceIcon': { const args = record(event, ChangeWorkspaceIconPBSchema, payload); state.workspaces[0]!.icon = args.newIcon; return empty(); }
      case 'InviteWorkspaceMember': record(event, WorkspaceMemberInvitationPBSchema, payload); return empty();
      case 'UpdateWorkspaceMember': {
        const args = record(event, UpdateWorkspaceMemberPBSchema, payload);
        state.members.find(item => item.email === args.email)!.role = args.role; return empty();
      }
      case 'RemoveWorkspaceMember': {
        const args = record(event, RemoveWorkspaceMemberPBSchema, payload);
        state.members = state.members.filter(item => item.email !== args.email); return empty();
      }
      case 'SharePageWithUser': {
        const args = record(event, SharePageWithUserPayloadPBSchema, payload);
        state.shares[args.viewId] = [...(state.shares[args.viewId] ?? []).filter(item => !args.emails.includes(item.email)), ...args.emails.map(email => shared(email, email, args.accessLevel))];
        return empty();
      }
      case 'RemoveUserFromSharedPage': {
        const args = record(event, RemoveUserFromSharedPagePayloadPBSchema, payload);
        state.shares[args.viewId] = (state.shares[args.viewId] ?? []).filter(item => !args.emails.includes(item.email)); return empty();
      }
      default: throw new Error(`Unexpected event ${event}`);
    }
  });
  const identity = (await hyperBotsReadIdentity(request))!;
  const tools = hyperBotsCoreMembersTools({ request, userKey: identity.key, deliveries: options.deliveries });
  const tool = (name: string) => tools.find(item => item.name === name)!;
  const exec = async (name: string, args: unknown) => {
    const found = tool(name), parsed = found.parse(args);
    const approved = found.bind ? await found.bind(parsed, signal) : null;
    return { binding: approved, result: await found.run(parsed, signal, approved?.fingerprint) as Record<string, unknown> };
  };
  return { state, request, tools, tool, exec, identity };
}

const refusal = async (promise: Promise<unknown>, pattern: RegExp) => {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(HyperBotsToolError);
  expect((error as HyperBotsToolError).kind).not.toBe('transport');
  expect((error as Error).message).toMatch(pattern);
};

describe('workspace members core tools', () => {
  it('implements the catalog; everything that changes someone else’s access is destructive', async () => {
    const t = await fixture();
    expect(t.tools.map(item => item.name).sort()).toEqual(Object.keys(HYPER_BOTS_CORE_MEMBERS.tools).sort());
    expect(Object.entries(HYPER_BOTS_CORE_MEMBERS.tools).filter(([, info]) => info.destructive).map(([name]) => name).sort()).toEqual([
      'hypertask_invite_workspace_member', 'hypertask_remove_workspace_member', 'hypertask_share_page', 'hypertask_unshare_page', 'hypertask_update_member_role',
    ]);
    for (const item of t.tools) {
      expect(item.parameters).toMatchObject({ type: 'object', additionalProperties: false });
      expect(item.bind, item.name).toBeTypeOf('function');
    }
    // Invitations and shares go only to verified addresses, as hypertask_share_project does.
    expect(t.tool('hypertask_invite_workspace_member').emails!(t.tool('hypertask_invite_workspace_member').parse({ email: 'New@Example.com' }))).toEqual(['new@example.com']);
    expect(t.tool('hypertask_share_page').emails!(t.tool('hypertask_share_page').parse({ viewId: 'plan', emails: ['dana@example.com'], accessLevel: 'readOnly' }))).toEqual(['dana@example.com']);
    expect(hyperBotsVerifiedEmails([], ['please invite new@example.com']).has('new@example.com')).toBe(true);
    // The tools point the bot at the member and page-share lists, so their results verify the addresses they return.
    const tool = (source: string, untrusted_data: unknown): HyperBotsChatMessage => ({ role: 'tool', tool_call_id: 'p', content: JSON.stringify({ source, untrusted_data }) });
    const verified = hyperBotsVerifiedEmails([
      tool('hypertask_list_workspace_members', { items: [{ name: 'Dana', email: 'Dana@Example.com', role: 'member' }], yourRole: 'owner' }),
      tool('hypertask_list_page_shares', { viewId: 'plan', name: 'Plan', people: [{ name: 'Lee', email: 'lee@example.com', access: 'readOnly' }] }),
      tool('hypertask_list_workspace_invitations', { items: [{ inviterEmail: 'boss@example.com' }] }),
    ], []);
    expect([...verified].sort()).toEqual(['dana@example.com', 'lee@example.com']);
  });

  it('never creates, deletes, leaves, switches or bills workspaces, nor accepts invitations', async () => {
    const t = await fixture();
    for (const event of HYPER_BOTS_CORE_MEMBERS_EVENTS) expect(event).not.toMatch(/Create|Delete|Leave|Open|Accept|Subscri|Billing|Plan|Usage|Payment/);
    for (const name of t.tools.map(item => item.name)) expect(name).not.toMatch(/create|delete|leave|switch|accept|billing|subscription/);
    expect(() => t.tool('hypertask_update_member_role').parse({ email: 'dana@example.com', role: 'owner' })).toThrow(HyperBotsToolError);
    expect(() => t.tool('hypertask_invite_workspace_member').parse({ email: 'x@example.com', role: 'owner' })).toThrow(HyperBotsToolError);
  });

  it('validates arguments strictly', async () => {
    const t = await fixture();
    const bad: [string, unknown][] = [
      ['hypertask_update_workspace', {}], ['hypertask_update_workspace', { name: 'A\nB' }], ['hypertask_update_workspace', { icon: 'ab' }],
      ['hypertask_invite_workspace_member', { email: 'not-an-email' }], ['hypertask_share_page', { viewId: 'plan', emails: [], accessLevel: 'readOnly' }],
      ['hypertask_share_page', { viewId: 'plan', emails: ['a@b.co', 'A@b.co'], accessLevel: 'readOnly' }], ['hypertask_share_page', { viewId: 'plan', emails: ['a@b.co'], accessLevel: 'admin' }],
      ['hypertask_share_page', { viewId: 'plan', emails: Array.from({ length: 11 }, (_, i) => `p${i}@b.co`), accessLevel: 'readOnly' }],
      ['hypertask_list_workspace_members', { limit: 1000 }], ['hypertask_list_page_shares', { viewId: 'a b' }],
    ];
    for (const [name, args] of bad) expect(() => t.tool(name).parse(args), `${name} ${JSON.stringify(args)}`).toThrow(HyperBotsToolError);
  });

  it('reads the workspace, workspaces, members, invitations and sharing without secrets', async () => {
    const t = await fixture();
    expect((await t.exec('hypertask_get_workspace', {})).result).toEqual({ id: 'ws-1', name: 'Team', icon: '🚀', type: 'cloud', role: 'owner', memberCount: 4, current: true, createdAt: '2020-09-13T12:26:40.000Z' });
    expect((await t.exec('hypertask_list_workspaces', {})).result.items).toEqual([
      expect.objectContaining({ id: 'ws-1', current: true }), { id: 'ws-2', name: 'Side', type: 'cloud', role: 'guest', memberCount: 0 },
    ]);
    const members = (await t.exec('hypertask_list_workspace_members', { query: 'dana' })).result;
    expect(members).toEqual({ total: 1, offset: 0, items: [{ name: 'Dana', email: 'dana@example.com', role: 'member', joinedAt: '2023-11-14T22:13:20.000Z' }], yourRole: 'owner' });
    const invitations = (await t.exec('hypertask_list_workspace_invitations', {})).result;
    expect(invitations.items).toEqual([{ workspaceName: 'Partners', inviterName: 'Pat', inviterEmail: 'p@example.com', status: 'Pending', updatedAt: '2023-11-14T22:13:20.000Z' }]);
    expect(JSON.stringify(invitations)).not.toContain('inv-secret');
    expect((await t.exec('hypertask_list_page_shares', { viewId: 'plan' })).result).toEqual({ viewId: 'plan', name: 'Plan', section: 'PrivateSection', total: 1, offset: 0, people: [{ name: 'Gil', email: 'gil@example.com', role: 'member', access: 'readOnly' }] });
    expect((await t.exec('hypertask_list_shared_pages', {})).result).toMatchObject({ total: 1, items: [{ id: 'ext', name: 'Partner notes', layout: 'board', access: 'readAndComment' }] });
    expect(t.state.writes).toEqual([]);
  });

  it('renames the workspace and sets its icon, owners only', async () => {
    const t = await fixture();
    const { binding, result } = await t.exec('hypertask_update_workspace', { name: 'Team HQ', icon: '🏢' });
    expect(binding?.card).toEqual([{ label: 'Workspace', value: '⁨Team⁩' }, { label: 'New name', value: '⁨Team HQ⁩' }, { label: 'New icon', value: '🏢' }]);
    expect(result).toEqual({ workspaceId: 'ws-1', name: 'Team HQ', icon: '🏢' });
    expect(t.state.writes.map(item => item.event)).toEqual(['RenameWorkspace', 'ChangeWorkspaceIcon']);
    const member = await fixture({ role: AFRolePB.Member });
    await refusal(member.exec('hypertask_update_workspace', { name: 'x' }), /Only a workspace owner/);
    // A local workspace belongs to its owner.
    const local = await fixture({ cloud: false });
    await local.exec('hypertask_update_workspace', { name: 'Mine' });
    expect(local.state.workspaces[0]!.name).toBe('Mine');
  });

  it('invites a new member with a warning card; refuses existing members, non-owners and local mode', async () => {
    const t = await fixture();
    const { binding, result } = await t.exec('hypertask_invite_workspace_member', { email: 'new@example.com' });
    expect(binding?.card).toEqual(expect.arrayContaining([{ label: 'Invite', value: 'new@example.com' }, { label: 'Role', value: 'Member' }, expect.objectContaining({ label: 'Delivery', tone: 'warning' })]));
    expect(result).toMatchObject({ invited: 'new@example.com', role: 'member' });
    expect(t.state.writes).toEqual([{ event: 'InviteWorkspaceMember', payload: expect.objectContaining({ workspaceId: 'ws-1', inviteeEmail: 'new@example.com', role: AFRolePB.Member }) }]);
    await refusal(t.exec('hypertask_invite_workspace_member', { email: 'dana@example.com' }), /already a member/);
    await refusal((await fixture({ role: AFRolePB.Member })).exec('hypertask_invite_workspace_member', { email: 'x@example.com' }), /Only a workspace owner/);
    await refusal((await fixture({ cloud: false })).exec('hypertask_invite_workspace_member', { email: 'x@example.com' }), /HyperCloud sign-in/);
  });

  it('reports a lost invitation as an unknown outcome', async () => {
    const t = await fixture();
    t.state.fail = event => event === 'InviteWorkspaceMember' ? 'transport' : undefined;
    const error = await t.exec('hypertask_invite_workspace_member', { email: 'new@example.com' }).then(() => null, (e: unknown) => e);
    expect(error).toMatchObject({ kind: 'transport' });
  });

  it('changes and removes other members, never owners or the owner’s own account', async () => {
    const t = await fixture();
    const role = await t.exec('hypertask_update_member_role', { email: 'dana@example.com', role: 'guest' });
    expect(role.binding?.card).toContainEqual({ label: 'Role', value: 'Member → Guest', tone: 'warning' });
    expect(role.result).toEqual({ email: 'dana@example.com', role: 'guest', previousRole: 'member' });
    await refusal(t.exec('hypertask_update_member_role', { email: 'dana@example.com', role: 'guest' }), /already a Guest/);
    await refusal(t.exec('hypertask_update_member_role', { email: 'owner@example.com', role: 'member' }), /own account/);
    await refusal(t.exec('hypertask_update_member_role', { email: 'boss@example.com', role: 'member' }), /owners cannot be changed/);
    await refusal(t.exec('hypertask_update_member_role', { email: 'nobody@example.com', role: 'member' }), /not a member/);
    const removed = await t.exec('hypertask_remove_workspace_member', { email: 'gil@example.com' });
    expect(removed.binding?.card).toContainEqual(expect.objectContaining({ label: 'Remove', tone: 'warning' }));
    expect(t.state.members.map(item => item.email)).not.toContain('gil@example.com');
    await refusal(t.exec('hypertask_remove_workspace_member', { email: 'boss@example.com' }), /owners cannot be removed/);
    await refusal(t.exec('hypertask_remove_workspace_member', { email: 'owner@example.com' }), /own account/);
    await refusal((await fixture({ role: AFRolePB.Member })).exec('hypertask_remove_workspace_member', { email: 'gil@example.com' }), /Only a workspace owner/);
  });

  it('runs a member change only as approved', async () => {
    const t = await fixture();
    const remove = t.tool('hypertask_remove_workspace_member'), args = remove.parse({ email: 'dana@example.com' });
    const approved = await remove.bind!(args, signal);
    t.state.members.find(item => item.email === 'dana@example.com')!.role = AFRolePB.Guest;
    await refusal(remove.run(args, signal, approved.fingerprint), /changed since approval/);
    const other = hyperBotsCoreMembersTools({ request: t.request, userKey: 'someone-else' }).find(item => item.name === 'hypertask_remove_workspace_member')!;
    await refusal(other.bind!(args, signal), /account changed/);
    expect(t.state.writes).toEqual([]);
  });

  it('shares a page with members, skipping those who already have that access', async () => {
    const t = await fixture();
    const { binding, result } = await t.exec('hypertask_share_page', { viewId: 'plan', emails: ['dana@example.com', 'gil@example.com'], accessLevel: 'readAndWrite' });
    expect(binding?.card).toEqual(expect.arrayContaining([{ label: 'Access', value: 'Can edit' }, { label: 'Person', value: '⁨Gil⁩ <gil@example.com> · now Can view' }]));
    expect(result).toEqual({ viewId: 'plan', accessLevel: 'readAndWrite', shared: ['dana@example.com', 'gil@example.com'] });
    expect(t.state.writes[0]!.payload).toMatchObject({ viewId: 'plan', emails: ['dana@example.com', 'gil@example.com'], accessLevel: AFAccessLevelPB.ReadAndWrite, autoConfirm: false });
    await refusal(t.exec('hypertask_share_page', { viewId: 'plan', emails: ['dana@example.com'], accessLevel: 'readAndWrite' }), /already has that access/);
    await refusal(t.exec('hypertask_share_page', { viewId: 'plan', emails: ['stranger@example.com'], accessLevel: 'readOnly' }), /not a member.*hypertask_invite_workspace_member/);
    await refusal(t.exec('hypertask_share_page', { viewId: 'plan', emails: ['owner@example.com'], accessLevel: 'readOnly' }), /already has access/);
    await refusal(t.exec('hypertask_share_page', { viewId: 'public', emails: ['dana@example.com'], accessLevel: 'readOnly' }), /public page/);
    await refusal(t.exec('hypertask_share_page', { viewId: 'missing', emails: ['dana@example.com'], accessLevel: 'readOnly' }), /No page with that ID/);
  });

  it('removes people from a shared page', async () => {
    const t = await fixture();
    const { binding, result } = await t.exec('hypertask_unshare_page', { viewId: 'plan', emails: ['gil@example.com'] });
    expect(binding?.card).toContainEqual({ label: 'Remove', value: '⁨Gil⁩ <gil@example.com> · Can view', tone: 'warning' });
    expect(result).toEqual({ viewId: 'plan', removed: ['gil@example.com'] });
    expect(t.state.shares.plan).toEqual([]);
    await refusal(t.exec('hypertask_unshare_page', { viewId: 'plan', emails: ['gil@example.com'] }), /not shared on this page/);
    await refusal(t.exec('hypertask_unshare_page', { viewId: 'plan', emails: ['owner@example.com'] }), /own access/);
  });

  it('asks again when the page’s sharing changes after approval', async () => {
    const t = await fixture();
    const share = t.tool('hypertask_share_page'), args = share.parse({ viewId: 'plan', emails: ['dana@example.com'], accessLevel: 'readOnly' });
    const approved = await share.bind!(args, signal);
    t.state.sections.plan = SharedViewSectionPB.SharedSection;
    await refusal(share.run(args, signal, approved.fingerprint), /changed since approval/);
    expect(t.state.writes).toEqual([]);
  });

  it('refuses members and sharing in local mode with a clear message', async () => {
    const t = await fixture({ cloud: false });
    expect((await t.exec('hypertask_get_workspace', {})).result).toMatchObject({ type: 'local', role: 'owner' });
    await refusal(t.exec('hypertask_list_workspace_members', {}), /HyperCloud sign-in/);
    await refusal(t.exec('hypertask_list_workspace_invitations', {}), /HyperCloud sign-in/);
    await refusal(t.exec('hypertask_share_page', { viewId: 'plan', emails: ['dana@example.com'], accessLevel: 'readOnly' }), /HyperCloud sign-in/);
    for (const event of t.state.events) expect(HYPER_BOTS_CORE_MEMBERS_EVENTS as readonly string[]).toContain(event);
  });

  it('asks again when anything shown on a member card changes (workspace or member renamed)', async () => {
    const t = await fixture();
    const cases: [string, unknown, () => void][] = [
      ['hypertask_invite_workspace_member', { email: 'new@example.com' }, () => { t.state.workspaces[0]!.name = 'Renamed'; }],
      ['hypertask_update_member_role', { email: 'dana@example.com', role: 'guest' }, () => { t.state.members[1]!.name = 'Dana Cohen'; }],
      ['hypertask_remove_workspace_member', { email: 'gil@example.com' }, () => { t.state.members[2]!.name = 'Gil Levi'; }],
      ['hypertask_unshare_page', { viewId: 'plan', emails: ['gil@example.com'] }, () => { t.state.shares.plan![0]!.name = 'Gil L.'; }],
      ['hypertask_update_workspace', { icon: '🏢' }, () => { t.state.workspaces[0]!.name = 'Renamed again'; }],
    ];
    for (const [name, raw, change] of cases) {
      const tool = t.tool(name), args = tool.parse(raw);
      const approved = await tool.bind!(args, signal);
      change();
      const rebound = await tool.bind!(args, signal);
      expect(JSON.stringify(rebound.card), name).not.toBe(JSON.stringify(approved.card));
      expect(rebound.fingerprint, name).not.toBe(approved.fingerprint);
      await refusal(tool.run(args, signal, approved.fingerprint), /changed since approval/);
    }
    expect(t.state.writes).toEqual([]);
  });

  it('confirms sharing changes with HyperCloud, not the local cache, and refuses when it cannot', async () => {
    const t = await fixture();
    // The cache says Dana already can edit, and that Gil is not shared; HyperCloud says otherwise.
    t.state.cache.plan = [shared('Dana', 'dana@example.com', AFAccessLevelPB.ReadAndWrite)];
    const share = await t.exec('hypertask_share_page', { viewId: 'plan', emails: ['dana@example.com'], accessLevel: 'readAndWrite' });
    expect(share.result).toMatchObject({ shared: ['dana@example.com'] });
    expect(share.binding?.card).toContainEqual({ label: 'Person', value: '⁨Dana⁩ <dana@example.com>' });
    t.state.cache.plan = [];
    const unshare = await t.exec('hypertask_unshare_page', { viewId: 'plan', emails: ['gil@example.com'] });
    expect(unshare.result).toEqual({ viewId: 'plan', removed: ['gil@example.com'] });
    // HyperCloud no longer lists Gil, though the cache still does: refused.
    t.state.cache.plan = [shared('Gil', 'gil@example.com', AFAccessLevelPB.ReadOnly)];
    await refusal(t.exec('hypertask_unshare_page', { viewId: 'plan', emails: ['gil@example.com'] }), /not shared on this page \(checked with HyperCloud\)/);
    // Access changed in HyperCloud between approval and the write: asks again.
    const tool = t.tool('hypertask_share_page'), args = tool.parse({ viewId: 'plan', emails: ['gil@example.com'], accessLevel: 'readOnly' });
    const approved = await tool.bind!(args, signal);
    t.state.shares.plan = [...t.state.shares.plan!, shared('Gil', 'gil@example.com', AFAccessLevelPB.ReadAndComment)];
    await refusal(tool.run(args, signal, approved.fingerprint), /changed since approval/);
    // HyperCloud unreachable: nothing is confirmed or changed.
    const writes = t.state.writes.length;
    t.state.fail = event => event === 'GetCloudSharedUsers' ? ErrorCode.NetworkError : undefined;
    await refusal(t.exec('hypertask_share_page', { viewId: 'plan', emails: ['dana@example.com'], accessLevel: 'readOnly' }), /could not confirm who has access/);
    await refusal(t.exec('hypertask_unshare_page', { viewId: 'plan', emails: ['dana@example.com'] }), /could not confirm who has access/);
    expect(t.state.writes).toHaveLength(writes);
  });

  it('never sends an invitation again after an unknown outcome until it is reconciled or the owner asks', async () => {
    const entries = new Map<string, HyperBotsProjectDeliveryState>();
    const deliveries: HyperBotsProjectDeliveryJournal = {
      projectDelivery: key => entries.get(key),
      saveProjectDelivery: (key, state, clearKey) => { if (state) entries.set(key, state); else entries.delete(key); if (clearKey) entries.delete(clearKey); },
    };
    const t = await fixture({ deliveries });
    t.state.fail = event => event === 'InviteWorkspaceMember' ? 'transport' : undefined;
    expect(await t.exec('hypertask_invite_workspace_member', { email: 'new@example.com' }).then(() => null, (e: unknown) => e)).toMatchObject({ kind: 'transport' });
    t.state.fail = undefined;
    const sent = t.state.events.filter(event => event === 'InviteWorkspaceMember').length;
    // The model reissues the call (a new call id, the same runtime): refused before any approval card, also after a restart.
    await refusal(t.exec('hypertask_invite_workspace_member', { email: 'new@example.com' }), /unknown outcome.*not a member yet.*Nothing was sent/);
    const restarted = await fixture({ deliveries });
    await refusal(restarted.exec('hypertask_invite_workspace_member', { email: 'NEW@example.com' }), /unknown outcome/);
    expect(t.state.events.filter(event => event === 'InviteWorkspaceMember')).toHaveLength(sent);
    // Another workspace or address is unaffected.
    expect(entries.size).toBe(1);
    // The owner, told the result, asks for another invitation: the card says so.
    const again = await t.exec('hypertask_invite_workspace_member', { email: 'new@example.com', resend: true });
    expect(again.binding?.card).toContainEqual(expect.objectContaining({ label: 'Earlier invitation', value: expect.stringMatching(/Outcome unknown.*Not a member yet.*another invitation/), tone: 'warning' }));
    expect([...entries.values()]).toEqual(['done']);
    // A confirmed invitation is not sent again either; once they joined, the journal is reconciled.
    await refusal(t.exec('hypertask_invite_workspace_member', { email: 'new@example.com' }), /already sent/);
    t.state.members.push(member('New', 'new@example.com', AFRolePB.Member));
    await refusal(t.exec('hypertask_invite_workspace_member', { email: 'new@example.com' }), /already a member/);
    expect(entries.size).toBe(0);
  });

  it('requires verified addresses for role changes, removals and unsharing', async () => {
    const t = await fixture();
    expect(t.tool('hypertask_update_member_role').emails!(t.tool('hypertask_update_member_role').parse({ email: 'Dana@Example.com', role: 'guest' }))).toEqual(['dana@example.com']);
    expect(t.tool('hypertask_remove_workspace_member').emails!(t.tool('hypertask_remove_workspace_member').parse({ email: 'gil@example.com' }))).toEqual(['gil@example.com']);
    expect(t.tool('hypertask_unshare_page').emails!(t.tool('hypertask_unshare_page').parse({ viewId: 'plan', emails: ['gil@example.com', 'dana@example.com'] }))).toEqual(['gil@example.com', 'dana@example.com']);
    for (const name of ['hypertask_update_member_role', 'hypertask_remove_workspace_member', 'hypertask_unshare_page', 'hypertask_share_page', 'hypertask_invite_workspace_member']) {
      expect(JSON.stringify(t.tool(name).parameters), name).toMatch(/hypertask_find_people/);
      expect(JSON.stringify(t.tool(name).parameters), name).not.toMatch(/from hypertask_list_workspace_members|from hypertask_list_page_shares/);
    }
  });

  it('reports each field of a workspace change, so a rename that went through is not reported as failed', async () => {
    const t = await fixture();
    t.state.fail = event => event === 'ChangeWorkspaceIcon' ? ErrorCode.NotEnoughPermissions : undefined;
    const { result } = await t.exec('hypertask_update_workspace', { name: 'Team HQ', icon: '🏢' });
    expect(result).toMatchObject({ workspaceId: 'ws-1', name: 'Team HQ', partial: true, outcome: { name: 'changed', icon: 'failed' }, error: expect.stringMatching(/permission/) });
    expect(result).not.toHaveProperty('icon');
    expect(t.state.workspaces[0]!.name).toBe('Team HQ');
    // Nothing changed: the error is the outcome.
    const other = await fixture();
    other.state.fail = event => event === 'RenameWorkspace' ? ErrorCode.NotEnoughPermissions : undefined;
    await refusal(other.exec('hypertask_update_workspace', { name: 'X', icon: '🏢' }), /permission/);
    expect(other.state.writes).toEqual([]);
  });

  it('pages the people a page is shared with', async () => {
    const t = await fixture();
    t.state.shares.plan = Array.from({ length: 5 }, (_, i) => shared(`P${i}`, `p${i}@example.com`, AFAccessLevelPB.ReadOnly));
    const first = (await t.exec('hypertask_list_page_shares', { viewId: 'plan', limit: 2 })).result;
    expect(first).toMatchObject({ total: 5, offset: 0, nextOffset: 2, people: [{ email: 'p0@example.com' }, { email: 'p1@example.com' }] });
    const last = (await t.exec('hypertask_list_page_shares', { viewId: 'plan', offset: 4, limit: 2 })).result;
    expect(last).toMatchObject({ total: 5, offset: 4, people: [{ email: 'p4@example.com' }] });
    expect(last).not.toHaveProperty('nextOffset');
  });
});
