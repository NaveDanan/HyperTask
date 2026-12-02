import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { describe, expect, it, vi } from 'vitest';
import { hyperProjectViews } from '@shared/HyperGeneralProject';
import { DocumentDataPBSchema } from '@shared/protobuf/hyper-document/entities_pb';
import { ErrorCode } from '@shared/protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { AFAccessLevelPB, CreateViewPayloadPBSchema, GetSharedViewSectionResponsePBSchema, RepeatedSharedUserPBSchema, RepeatedViewPBSchema, SharedViewSectionPB, SharePageWithUserPayloadPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema, ViewSectionPB, type SharedUserPB } from '@shared/protobuf/hyper-folder/view_pb';
import { UpdateViewIconPayloadPBSchema } from '@shared/protobuf/hyper-folder/icon_pb';
import { WorkspaceLatestPBSchema, WorkspacePBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AFRolePB, AuthTypePB, RepeatedWorkspaceMemberPBSchema, WorkspaceMemberInvitationPBSchema, WorkspaceMemberPBSchema, WorkspaceTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import type { HyperBotsDelivery } from '@shared/HyperBots';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import { HyperBotsProjectTasks } from './HyperBotsProjectTasks';
import type { HyperBotsProjectRequest } from './HyperBotsProjectCore';
import { hyperBotsProjectTools } from './HyperBotsProjectTools';
import { HyperBotsStore } from './HyperBotsStore';
import { Status } from './core/protocol';

const signal = new AbortController().signal;
const ok = <D extends DescMessage>(schema: D, value: MessageInitShape<D>) => ({ status: Status.Ok, payload: toBinary(schema, create(schema, value)) });
const empty = () => ({ status: Status.Ok, payload: new Uint8Array() });
const failed = (code: ErrorCode, msg = 'raw server diagnostic') => ({ ...ok(HyperErrorSchema, { code, msg }), status: Status.Err });
const view = (id: string, name: string, parentViewId = 'space', extra?: object) => create(ViewPBSchema, { id, name, parentViewId, layout: ViewLayoutPB.Document, ...(extra ? { oneOfExtra: { case: 'extra', value: JSON.stringify(extra) } } : {}) });
const shareInput = { projectId: 'project', people: [{ name: 'New person', email: 'new@example.com' }], accessLevel: 'readAndWrite' as const };
async function fixture(journal = new HyperBotsStore(null), auth = AuthTypePB.Server) {
  const profile = create(UserProfilePBSchema, { id: 1n, email: 'owner@example.com', name: 'Owner', userAuthType: auth, workspaceType: WorkspaceTypePB.ServerW });
  const state = {
    workspaceId: 'workspace', workspaceName: 'סביבת עבודה', currentSpace: 'space', profile,
    views: [view('space', 'Team space', 'workspace', { is_space: true }), view('space-two', 'Other space', 'workspace', { is_space: true }), view('general', 'כל הפרויקטים', 'space', { hyper_general_project: true }), view('general-child', 'General board', 'general'), view('project', 'פרויקט השקה')],
    shared: [] as SharedUserPB[],
    section: SharedViewSectionPB.PrivateSection,
    members: [create(WorkspaceMemberPBSchema, { name: 'Owner', email: 'owner@example.com', role: AFRolePB.Owner }), create(WorkspaceMemberPBSchema, { name: 'Verified member', email: 'member@example.com', role: AFRolePB.Member })],
    creates: [] as ReturnType<typeof fromBinary<typeof CreateViewPayloadPBSchema>>[],
    invitations: [] as string[], shares: [] as string[],
    fail: undefined as ((event: string, payload: Uint8Array) => ErrorCode | 'transport' | undefined) | undefined,
    updateShared: true,
    loseShareResponse: false,
  };
  const request: HyperBotsProjectRequest = vi.fn(async (event, payload) => {
    const failure = state.fail?.(event, payload);
    if (failure === 'transport') throw Error('Connection lost after request');
    if (failure !== undefined) return failed(failure);
    switch (event) {
      case 'GetUserProfile': return ok(UserProfilePBSchema, state.profile);
      case 'GetCurrentWorkspaceSetting': return ok(WorkspaceLatestPBSchema, { workspaceId: state.workspaceId });
      case 'ReadCurrentWorkspace': return ok(WorkspacePBSchema, { id: state.workspaceId, name: state.workspaceName });
      case 'GetAllViews': return ok(RepeatedViewPBSchema, { items: state.views });
      case 'GetView': {
        const id = fromBinary(ViewIdPBSchema, payload).value, found = state.views.find(item => item.id === id);
        if (!found) return failed(ErrorCode.RecordNotFound);
        return ok(ViewPBSchema, found);
      }
      case 'CreateView': {
        const args = fromBinary(CreateViewPayloadPBSchema, payload); state.creates.push(args);
        const created = create(ViewPBSchema, { id: args.oneOfViewId.value ?? `new-${state.creates.length}`, name: args.name, layout: args.layout, parentViewId: args.parentViewId, oneOfExtra: args.oneOfExtra });
        state.views.push(created); return ok(ViewPBSchema, created);
      }
      case 'UpdateViewIcon': fromBinary(UpdateViewIconPayloadPBSchema, payload); return empty();
      case 'GetWorkspaceMembers': return ok(RepeatedWorkspaceMemberPBSchema, { items: state.members });
      case 'GetSharedViewSection': return ok(GetSharedViewSectionResponsePBSchema, { section: state.section });
      case 'GetSharedUsers': return ok(RepeatedSharedUserPBSchema, { items: state.shared });
      case 'InviteWorkspaceMember': {
        const args = fromBinary(WorkspaceMemberInvitationPBSchema, payload);
        expect(args.workspaceId).toBe('workspace'); expect(args.role).toBe(AFRolePB.Member);
        state.invitations.push(args.inviteeEmail); return empty();
      }
      case 'SharePageWithUser': {
        const args = fromBinary(SharePageWithUserPayloadPBSchema, payload);
        expect(args.autoConfirm).toBe(false); expect(args.viewId).toBe('project');
        state.shares.push(...args.emails);
        if (state.updateShared) for (const email of args.emails) {
          const existing = state.shared.find(person => person.email === email);
          if (existing) existing.accessLevel = args.accessLevel;
          else state.shared.push(create(RepeatedSharedUserPBSchema, { items: [{ email, name: 'Shared person', accessLevel: args.accessLevel }] }).items[0]!);
        }
        if (state.loseShareResponse) throw Error('Connection lost after request');
        return empty();
      }
      default: throw Error(`Unexpected event ${event}`);
    }
  });
  const identity = await hyperBotsReadIdentity(request);
  const tasks = new HyperBotsProjectTasks(request, identity!.key, { currentSpace: async () => state.currentSpace, deliveries: journal });
  const tools = hyperBotsProjectTools(tasks);
  const tool = (name: string) => tools.find(item => item.name === name)!;
  const run = async (name: string, input: unknown, delivery: HyperBotsDelivery = 'send', approvalId = 'approval') => {
    const target = tool(name), args = target.parse(input), binding = await target.bind!(args, signal);
    return target.run(args, signal, binding.fingerprint, { delivery, approvalId });
  };
  return { state, request, tasks, tool, run, key: identity!.key };
}

describe('HyperBot project creation and sharing', () => {
  it('strictly parses new tools, rejects invalid emails, icons, duplicated recipients and access levels', async () => {
    const { tool } = await fixture();
    const inputs = { hypertask_create_project: { name: 'Launch', icon: '🚀', views: ['kanban', 'gantt', 'calendar'] }, hypertask_list_project_members: { projectId: 'project' }, hypertask_share_project: shareInput };
    for (const [name, args] of Object.entries(inputs)) {
      expect(tool(name).parse(args)).toMatchObject(args);
      expect(() => tool(name).parse({ ...args, injected: true })).toThrow();
    }
    expect(() => tool('hypertask_create_project').parse({ name: '  ' })).toThrow();
    expect(() => tool('hypertask_create_project').parse({ name: 'Project\u202e' })).toThrow('control characters');
    expect(() => tool('hypertask_share_project').parse({ ...shareInput, people: [{ name: 'Name\u2069', email: 'person@example.com' }] })).toThrow('control characters');
    expect(() => tool('hypertask_create_project').parse({ name: 'Launch', views: ['kanban', 'kanban'] })).toThrow();
    expect(() => tool('hypertask_create_project').parse({ name: 'Launch', icon: 'hello' })).toThrow();
    expect(() => tool('hypertask_share_project').parse({ ...shareInput, people: [{ name: 'Unsafe', email: 'not an email' }] })).toThrow();
    expect(() => tool('hypertask_share_project').parse({ ...shareInput, people: [{ name: 'A', email: 'NEW@example.com' }, shareInput.people[0]] })).toThrow();
    expect(() => tool('hypertask_share_project').parse({ ...shareInput, accessLevel: 'admin' })).toThrow();
    expect(tool('hypertask_share_project').emails!(shareInput)).toEqual(['new@example.com']);
  });
  it('binds Hebrew text and creates a top-level document in the current space with seeded content, emoji and native children', async () => {
    const { tasks, state, run } = await fixture();
    const input = { name: 'פרויקט חדש', description: 'תיאור הפרויקט\nSecond line', icon: '🚀', views: ['kanban', 'gantt', 'calendar'] as const };
    const binding = await tasks.bindCreateProject({ ...input, views: [...input.views] }, signal);
    expect(binding.destination).toBe('\u200E\u2068Team space\u2069');
    expect(binding.card).toContainEqual({ label: 'Project', value: '\u200E\u2068פרויקט חדש\u2069' });
    expect(binding.card).toContainEqual(expect.objectContaining({ label: 'Views', value: 'Kanban, Gantt, Calendar' }));
    expect(await run('hypertask_create_project', input)).toMatchObject({ created: true, parentId: 'space', views: [{ kind: 'kanban' }, { kind: 'gantt' }, { kind: 'calendar' }] });
    expect(state.creates[0]).toMatchObject({ parentViewId: 'space', layout: ViewLayoutPB.Document, oneOfIndex: { value: 0 } });
    expect(state.creates[0]!.oneOfSection.case).toBeUndefined();
    const document = fromBinary(DocumentDataPBSchema, state.creates[0]!.initialData);
    expect(Object.values(document.meta!.textMap).map(text => JSON.parse(text)[0].insert)).toEqual([input.description]);
    expect(state.creates.slice(1).map(item => item.parentViewId)).toEqual([state.creates[0]!.oneOfViewId.value, state.creates[0]!.oneOfViewId.value, state.creates[0]!.oneOfViewId.value]);
    expect(state.creates[2]!.oneOfExtra.value).toBe('{"hyper_layout":"gantt"}');
  });
  it('returns existing project IDs for a duplicate and requires an explicit duplicate opt-in', async () => {
    const { state, run } = await fixture();
    expect(await run('hypertask_create_project', { name: ' פרויקט השקה ' })).toMatchObject({ created: false, duplicate: true, existingProjects: [{ projectId: 'project' }], requiresOwnerConfirmation: true });
    expect(state.creates).toHaveLength(0);
    expect(await run('hypertask_create_project', { name: 'פרויקט השקה', allowDuplicate: true })).toMatchObject({ created: true });
    expect(state.creates).toHaveLength(1);
  });
  it('uses the sidebar root Private/cloud and Public/local fallback when spaces do not exist', async () => {
    const { state, run } = await fixture(); state.views = state.views.filter(item => !item.id.startsWith('space'));
    await run('hypertask_create_project', { name: 'Cloud root' });
    expect(state.creates[0]).toMatchObject({ parentViewId: 'workspace', oneOfSection: { case: 'section', value: ViewSectionPB.Private } });
    const local = await fixture(new HyperBotsStore(null), AuthTypePB.Local); local.state.views = [];
    await local.run('hypertask_create_project', { name: 'Local root' });
    expect(local.state.creates[0]).toMatchObject({ parentViewId: 'workspace', oneOfSection: { case: 'section', value: ViewSectionPB.Public } });
  });
  it('refuses stale account, workspace and current-space bindings before creating anything', async () => {
    for (const changed of ['account', 'workspace', 'space'] as const) {
      const { state, tasks } = await fixture(); const input = { name: 'Bound destination' };
      const binding = await tasks.bindCreateProject(input, signal);
      if (changed === 'account') state.profile.email = 'other@example.com';
      if (changed === 'workspace') state.workspaceId = 'other-workspace';
      if (changed === 'space') state.currentSpace = 'space-two';
      await expect(tasks.createProject(input, signal, binding.fingerprint)).rejects.toThrow(/changed/);
      expect(state.creates).toHaveLength(0);
    }
  });
  it('reports the created project and saved child IDs when a later view fails', async () => {
    const { state, run } = await fixture(); state.fail = event => event === 'CreateView' && state.creates.length === 2 ? ErrorCode.InvalidRequest : undefined;
    expect(await run('hypertask_create_project', { name: 'Partial project', views: ['kanban', 'gantt', 'calendar'] })).toMatchObject({ created: true, partial: true, projectId: expect.any(String), pending: 'gantt', views: [{ kind: 'kanban' }] });
    expect(state.creates).toHaveLength(2);
  });
  it('excludes General and its descendants from project discovery, view creation and sharing', async () => {
    const { tasks, state, run } = await fixture();
    expect(hyperProjectViews(state.views).map(item => item.id)).toEqual(['project']);
    for (const id of ['general', 'general-child', 'space']) {
      await expect(run('hypertask_list_project_members', { projectId: id })).rejects.toThrow('dedicated top-level project');
      await expect(run('hypertask_share_project', { ...shareInput, projectId: id })).rejects.toThrow('dedicated top-level project');
      await expect(tasks.bindProjectView({ projectId: id, kind: 'board' }, signal)).rejects.toThrow('General is not a target');
    }
    expect(state.invitations).toEqual([]); expect(state.shares).toEqual([]);
  });
  it('lists project access levels and workspace members and pins the read destination', async () => {
    const { state, run, tasks } = await fixture();
    state.shared.push(create(RepeatedSharedUserPBSchema, { items: [{ name: 'Reader', email: 'reader@example.com', accessLevel: AFAccessLevelPB.ReadAndComment }] }).items[0]!);
    expect(await run('hypertask_list_project_members', { projectId: 'project' })).toMatchObject({ projectId: 'project', sharedUsers: [{ name: 'Reader', accessLevel: 'readAndComment' }], workspaceMembers: [{ email: 'owner@example.com', role: 'Owner' }, { email: 'member@example.com', role: 'Member' }] });
    await expect(tasks.listProjectMembers({ projectId: 'project' }, signal, 'stale')).rejects.toThrow('changed since approval');
  });
  it('binds every recipient and level, invites a non-member, then shares each page with one approval', async () => {
    const { state, tasks, run } = await fixture();
    const input = { ...shareInput, people: [{ name: 'Suggested name', email: 'member@example.com' }, { name: 'עמית חדש', email: 'new@example.com' }] };
    const binding = await tasks.bindShareProject(input, signal);
    expect(binding.destination).toBe('\u200E\u2068פרויקט השקה\u2069');
    expect(binding.card).toContainEqual({ label: 'Workspace', value: '\u200E\u2068סביבת עבודה\u2069' });
    expect(binding.card).toContainEqual({ label: 'Access level', value: 'Read and write' });
    expect(binding.card!.find(row => row.value.includes('member@example.com'))!.value).toContain('Verified member');
    expect(binding.card!.find(row => row.value.includes('member@example.com'))!.value).toContain('Workspace role: Member. No workspace invitation.');
    expect(binding.card!.find(row => row.value.includes('new@example.com'))!.value).toContain('Send workspace invitation as Member');
    expect(await run('hypertask_share_project', input)).toMatchObject({ completed: true, partial: false, results: [{ invitation: 'notNeeded', share: 'sent' }, { invitation: 'sent', share: 'sent', pending: expect.stringContaining('accept') }] });
    expect(state.invitations).toEqual(['new@example.com']); expect(state.shares).toEqual(['member@example.com', 'new@example.com']);
  });
  it('refuses new workspace invitations when the signed-in member is no longer an owner', async () => {
    const { state, tasks, run } = await fixture();
    const binding = await tasks.bindShareProject(shareInput, signal);
    state.members[0]!.role = AFRolePB.Member;
    await expect(tasks.shareProject(shareInput, signal, binding.fingerprint, 'send')).rejects.toThrow('Only a workspace owner');
    expect(state.invitations).toEqual([]);
    expect(state.shares).toEqual([]);
    const existing = { ...shareInput, people: [{ name: 'Member', email: 'member@example.com' }] };
    expect(await run('hypertask_share_project', existing)).toMatchObject({ results: [{ invitation: 'notNeeded', share: 'sent' }] });
  });
  it('does not offer restricted access that a public workspace membership would override', async () => {
    const { state, run } = await fixture();
    state.section = SharedViewSectionPB.PublicSection;
    await expect(run('hypertask_share_project', shareInput)).rejects.toThrow('inherit Full access');
    expect(state.invitations).toEqual([]);
    expect(state.shares).toEqual([]);
    expect(await run('hypertask_share_project', { ...shareInput, accessLevel: 'fullAccess' })).toMatchObject({ completed: true });
  });
  it('does not offer the signed-in project creator less than Full access', async () => {
    const { state, run } = await fixture();
    state.views.find(view => view.id === 'project')!.oneOfCreatedBy = { case: 'createdBy', value: state.profile.id };
    const input = { ...shareInput, people: [{ name: 'Owner', email: 'owner@example.com' }] };
    await expect(run('hypertask_share_project', input)).rejects.toThrow('project creator has Full access');
    expect(state.shares).toEqual([]);
  });
  it('refuses a project ID from outside the pinned workspace without a sharing lookup', async () => {
    const { run, request } = await fixture();
    await expect(run('hypertask_share_project', { ...shareInput, projectId: 'other-project' })).rejects.toThrow('outside the current workspace');
    expect(vi.mocked(request).mock.calls.some(([name]) => ['GetSharedUsers', 'InviteWorkspaceMember', 'SharePageWithUser'].includes(name))).toBe(false);
  });
  it('binds the labeled workspace before executing a share', async () => {
    const { state, tasks } = await fixture();
    const binding = await tasks.bindShareProject(shareInput, signal);
    state.workspaceName = 'New workspace name';
    await expect(tasks.shareProject(shareInput, signal, binding.fingerprint, 'send')).rejects.toThrow('changed since approval');
    expect(state.invitations).toEqual([]);
  });
  it('does not send anything when draft is selected or delivery is missing', async () => {
    const { tasks, state, run } = await fixture();
    await expect(run('hypertask_share_project', shareInput, 'draft')).rejects.toThrow('No invitation or access change');
    await expect(tasks.shareProject(shareInput, signal)).rejects.toThrow('Choose Send');
    expect(state.shares).toEqual([]); expect(state.invitations).toEqual([]);
  });
  it('reports partial failures and retries only a refused page share, retaining an accepted invitation across restart', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hyper-bots-project-deliveries-')), file = path.join(directory, 'state.json');
    try {
      const { state, request, key, run } = await fixture(new HyperBotsStore(file));
      state.fail = event => event === 'SharePageWithUser' ? ErrorCode.NotEnoughPermissions : undefined;
      expect(await run('hypertask_share_project', shareInput)).toMatchObject({ completed: false, partial: true, results: [{ invitation: 'sent', share: 'failed', error: 'Your HyperTask account does not have permission for this action.' }] });
      state.fail = undefined;
      const restarted = new HyperBotsProjectTasks(request, key, { deliveries: new HyperBotsStore(file) });
      const binding = await restarted.bindShareProject(shareInput, signal);
      expect(binding.card!.find(row => row.value.includes('new@example.com'))!.value).toContain('already sent');
      expect(await restarted.shareProject(shareInput, signal, binding.fingerprint, 'send')).toMatchObject({ completed: true, results: [{ invitation: 'alreadySent', share: 'sent' }] });
      expect(state.invitations).toEqual(['new@example.com']); expect(state.shares).toEqual(['new@example.com']);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });
  it.each(['InviteWorkspaceMember', 'SharePageWithUser'])('never double-sends an unknown %s on a new retry', async event => {
    const { state, run, request } = await fixture();
    let failed = false;
    state.fail = name => { if (!failed && name === event) { failed = true; return 'transport'; } return undefined; };
    const first = await run('hypertask_share_project', shareInput);
    expect(first).toMatchObject({ completed: false, results: [{ [event === 'InviteWorkspaceMember' ? 'invitation' : 'share']: 'unknown', pending: expect.stringContaining('unknown') }] });
    const afterFirst = vi.mocked(request).mock.calls.filter(([name]) => name === event).length;
    expect(await run('hypertask_share_project', shareInput, 'send', 'new-approval')).toMatchObject({ completed: false, results: [{ pending: expect.stringContaining('unknown') }] });
    expect(vi.mocked(request).mock.calls.filter(([name]) => name === event)).toHaveLength(afterFirst);
  });
  it.each([ErrorCode.RequestTimeout, ErrorCode.NetworkError, ErrorCode.Internal])('keeps an ambiguous core error (%s) in the delivery journal', async code => {
    const { state, run, request, tasks } = await fixture();
    state.fail = event => event === 'InviteWorkspaceMember' ? code : undefined;
    const result = await run('hypertask_share_project', shareInput);
    expect(result).toMatchObject({ completed: false, results: [{ invitation: 'unknown', share: 'notAttempted' }] });
    expect(JSON.stringify(result)).not.toContain('raw server diagnostic');
    state.fail = undefined;
    const next = await tasks.bindShareProject(shareInput, signal);
    expect(next.card!.find(row => row.label === 'Person')!.value).toContain('Page sharing is paused');
    await run('hypertask_share_project', shareInput);
    expect(vi.mocked(request).mock.calls.filter(([name]) => name === 'InviteWorkspaceMember')).toHaveLength(1);
    expect(state.shares).toEqual([]);
  });
  it('reports an expired session before sending a workspace invitation', async () => {
    const { state, run, request } = await fixture();
    state.fail = event => event === 'GetWorkspaceMembers' ? ErrorCode.UserUnauthorized : undefined;
    await expect(run('hypertask_share_project', shareInput)).rejects.toThrow('Sign in again');
    expect(vi.mocked(request).mock.calls.some(([name]) => ['InviteWorkspaceMember', 'SharePageWithUser'].includes(name))).toBe(false);
  });
  it('does not repeat accepted sharing when cache has not refreshed and reports unverified access accurately', async () => {
    const { state, run } = await fixture(); state.updateShared = false;
    expect(await run('hypertask_share_project', shareInput)).toMatchObject({ completed: true });
    expect(await run('hypertask_share_project', shareInput)).toMatchObject({ completed: false, results: [{ invitation: 'alreadySent', share: 'alreadySent', pending: expect.stringContaining('not confirmed') }] });
    expect(state.invitations).toHaveLength(1); expect(state.shares).toHaveLength(1);
  });
  it('lets a new approval restore read access without repeating a completed approval', async () => {
    const { state, run } = await fixture();
    const write = { ...shareInput, people: [{ name: 'Member', email: 'member@example.com' }] };
    const read = { ...write, accessLevel: 'readOnly' as const };
    expect(await run('hypertask_share_project', read, 'send', 'initial-read')).toMatchObject({ completed: true });
    expect(await run('hypertask_share_project', write, 'send', 'write')).toMatchObject({ completed: true });
    expect(state.shared[0]?.accessLevel).toBe(AFAccessLevelPB.ReadAndWrite);
    expect(await run('hypertask_share_project', read, 'send', 'initial-read')).toMatchObject({ results: [{ share: 'alreadySent' }] });
    expect(state.shared[0]?.accessLevel).toBe(AFAccessLevelPB.ReadAndWrite);
    expect(await run('hypertask_share_project', read, 'send', 'restore-read')).toMatchObject({ completed: true });
    expect(state.shared[0]?.accessLevel).toBe(AFAccessLevelPB.ReadOnly);
    expect(state.shares).toHaveLength(3);
  });
  it('resolves an interrupted read-only share when access is confirmed and lets a new approval restore it', async () => {
    const { state, run } = await fixture();
    const read = { ...shareInput, people: [{ name: 'Member', email: 'member@example.com' }], accessLevel: 'readOnly' as const };
    state.loseShareResponse = true;
    expect(await run('hypertask_share_project', read, 'send', 'initial')).toMatchObject({ completed: false, results: [{ share: 'unknown' }] });
    expect(state.shared[0]?.accessLevel).toBe(AFAccessLevelPB.ReadOnly);

    state.loseShareResponse = false;
    expect(await run('hypertask_share_project', read, 'send', 'confirm')).toMatchObject({ completed: true, results: [{ share: 'alreadyShared' }] });
    expect(state.shares).toHaveLength(1);
    state.shared = [];

    expect(await run('hypertask_share_project', read, 'send', 'restore')).toMatchObject({ completed: true, results: [{ share: 'sent' }] });
    expect(state.shared[0]?.accessLevel).toBe(AFAccessLevelPB.ReadOnly);
    expect(state.shares).toHaveLength(2);
  });
  it('refuses a stale sharing plan if a workspace member disappeared after approval', async () => {
    const { state, tasks } = await fixture(); const input = { ...shareInput, people: [{ name: 'Member', email: 'member@example.com' }] };
    const binding = await tasks.bindShareProject(input, signal); state.members.pop();
    await expect(tasks.shareProject(input, signal, binding.fingerprint, 'send')).rejects.toThrow('sharing plan changed');
    expect(state.invitations).toHaveLength(0); expect(state.shares).toHaveLength(0);
  });
  it('refuses sharing and membership reads in local workspaces before any cloud event', async () => {
    const { state, run, request } = await fixture(); state.profile.workspaceType = WorkspaceTypePB.LocalW;
    await expect(run('hypertask_share_project', shareInput)).rejects.toThrow('needs a HyperCloud sign-in');
    await expect(run('hypertask_list_project_members', { projectId: 'project' })).rejects.toThrow('local/offline mode');
    expect(vi.mocked(request).mock.calls.some(([event]) => ['GetSharedUsers', 'GetWorkspaceMembers', 'InviteWorkspaceMember', 'SharePageWithUser'].includes(event))).toBe(false);
  });
  it('serializes concurrent sharing and skips already-shared recipients without double delivery', async () => {
    const { state, tasks } = await fixture();
    const results = await Promise.all([tasks.shareProject(shareInput, signal, undefined, 'send'), tasks.shareProject(shareInput, signal, undefined, 'send')]);
    expect(results.map(result => result.results[0]!.share)).toEqual(['sent', 'alreadyShared']);
    expect(state.invitations).toHaveLength(1); expect(state.shares).toHaveLength(1);
  });
  it('retains the first invitation and stops later recipients if the account changes mid-operation', async () => {
    const { state, run } = await fixture();
    state.fail = event => { if (event === 'InviteWorkspaceMember') state.profile.email = 'another-owner@example.com'; return undefined; };
    const input = { ...shareInput, people: [...shareInput.people, { name: 'Next', email: 'next@example.com' }] };
    expect(await run('hypertask_share_project', input)).toMatchObject({ completed: false, results: [{ invitation: 'sent', share: 'failed', error: expect.stringContaining('account changed') }], notAttempted: ['next@example.com'] });
    expect(state.invitations).toEqual(['new@example.com']); expect(state.shares).toEqual([]);
  });
  it('refuses locked destinations and a local-auth account before any write', async () => {
    const locked = await fixture(); locked.state.views.find(view => view.id === 'project')!.oneOfIsLocked = { case: 'isLocked', value: true };
    await expect(locked.run('hypertask_share_project', shareInput)).rejects.toThrow('locked');
    locked.state.views.find(view => view.id === 'space')!.oneOfIsLocked = { case: 'isLocked', value: true };
    await expect(locked.run('hypertask_create_project', { name: 'No' })).rejects.toThrow('space is locked');
    const local = await fixture(new HyperBotsStore(null), AuthTypePB.Local);
    await expect(local.run('hypertask_share_project', shareInput)).rejects.toThrow('HyperCloud');
    expect(local.state.invitations).toHaveLength(0);
  });

  it('cannot create inside a marked General page even when it also carries a space marker', async () => {
    const { state, run } = await fixture(); state.currentSpace = 'general';
    state.views.find(view => view.id === 'general')!.oneOfExtra = { case: 'extra', value: JSON.stringify({ hyper_general_project: true, is_space: true }) };
    await run('hypertask_create_project', { name: 'Dedicated project' });
    expect(state.creates[0]!.parentViewId).toBe('space');
  });

});
