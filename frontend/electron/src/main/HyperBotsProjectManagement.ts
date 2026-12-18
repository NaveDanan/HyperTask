import { createHash, randomUUID } from 'node:crypto';
import { create, toBinary } from '@bufbuild/protobuf';
import { hyperProjectForView, hyperProjectViews } from '@shared/HyperGeneralProject';
import { hyperTaskViewExtra } from '@shared/HyperTaskView';
import type { HyperBotsCardRow, HyperBotsDelivery } from '@shared/HyperBots';
import { DocumentDataPBSchema } from '@shared/protobuf/hyper-document/entities_pb';
import { UpdateViewIconPayloadPBSchema, ViewIconTypePB } from '@shared/protobuf/hyper-folder/icon_pb';
import { AFAccessLevelPB, CreateViewPayloadPBSchema, GetSharedUsersPayloadPBSchema, GetSharedViewSectionResponsePBSchema, RepeatedSharedUserPBSchema, RepeatedViewPBSchema, SharedViewSectionPB, SharePageWithUserPayloadPBSchema, ViewIdPBSchema, ViewLayoutPB, ViewPBSchema, ViewSectionPB } from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspacePBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AFRolePB, AuthTypePB, QueryWorkspacePBSchema, RepeatedWorkspaceMemberPBSchema, WorkspaceMemberInvitationPBSchema, WorkspaceTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { HyperBotsProjectCore, type HyperBotsProjectRequest } from './HyperBotsProjectCore';
import { hyperBotsDocumentInitial } from './HyperBotsProjectDocuments';
import type { HyperBotsCreateProject, HyperBotsProjectMembers, HyperBotsShareProject } from './HyperBotsProjectTools';
import { HYPER_BOTS_PROJECT_VIEW_LABELS, hyperBotsScaffoldCard } from './HyperBotsProjectScaffold';
import { HyperBotsToolError, type HyperBotsBinding } from './HyperBotsRuntime';

export type HyperBotsProjectDeliveryState = 'started' | 'done';
/** Durable in production; an attempt is recorded before a notification-producing core event. */
export interface HyperBotsProjectDeliveryJournal {
  projectDelivery(key: string): HyperBotsProjectDeliveryState | undefined;
  saveProjectDelivery(key: string, state: HyperBotsProjectDeliveryState | null, clearKey?: string): void;
}
export type HyperBotsProjectOptions = { currentSpace?: () => Promise<unknown>; deliveries?: HyperBotsProjectDeliveryJournal };
const isolate = (value: string) => `\u200E\u2068${value.replace(/\p{Bidi_Control}/gu, '')}\u2069`;
const fold = (value: string) => value.trim().normalize('NFKC').toLowerCase();
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const levels = { readOnly: AFAccessLevelPB.ReadOnly, readAndComment: AFAccessLevelPB.ReadAndComment, readAndWrite: AFAccessLevelPB.ReadAndWrite, fullAccess: AFAccessLevelPB.FullAccess };
const levelNames = { readOnly: 'Read only', readAndComment: 'Read and comment', readAndWrite: 'Read and write', fullAccess: 'Full access' };
const kind = { kanban: { name: 'Hyper-Kanban', layout: ViewLayoutPB.Board }, gantt: { name: 'Hyper-Gantt', layout: ViewLayoutPB.Grid }, calendar: { name: 'Hyper-Event', layout: ViewLayoutPB.Calendar }, grid: { name: 'Hyper-Table', layout: ViewLayoutPB.Grid } };
const detail = (error: unknown) => error instanceof Error ? error.message : String(error);
function verify(approved: string | null | undefined, fingerprint: string) {
  if (approved && approved !== fingerprint) throw new HyperBotsToolError('refused', 'The project, space or sharing plan changed since approval. Start a new request.');
}
function initialData(description: string): Uint8Array {
  const page = randomUUID(), block = randomUUID(), text = randomUUID(), children = randomUUID();
  return toBinary(DocumentDataPBSchema, create(DocumentDataPBSchema, {
    pageId: page, blocks: {
      [page]: { id: page, ty: 'page', data: '{}', childrenId: children },
      [block]: { id: block, ty: 'paragraph', data: '{}', parentId: page, childrenId: randomUUID(), oneOfExternalId: { case: 'externalId', value: text }, oneOfExternalType: { case: 'externalType', value: 'text' } },
    }, meta: { childrenMap: { [children]: { children: [block] } }, textMap: { [text]: JSON.stringify([{ insert: description }]) } },
  }));
}

/** Project lifecycle operations; HyperBotsProjectTasks supplies their shared mutation queue. */
export class HyperBotsProjectManagement {
  private readonly deliveries: HyperBotsProjectDeliveryJournal;
  constructor(private readonly request: HyperBotsProjectRequest, private readonly userKey: string, private readonly options: HyperBotsProjectOptions = {}) {
    const memory = new Map<string, HyperBotsProjectDeliveryState>();
    this.deliveries = options.deliveries ?? {
      projectDelivery: key => memory.get(key),
      saveProjectDelivery: (key, state, clearKey) => {
        if (state) memory.set(key, state); else memory.delete(key);
        if (clearKey) memory.delete(clearKey);
      },
    };
  }
  private async index(signal: AbortSignal) {
    const core = new HyperBotsProjectCore(this.request, this.userKey, signal), workspaceId = await core.pin();
    const { items } = await core.read('GetAllViews', RepeatedViewPBSchema);
    return { core, workspaceId, items };
  }
  private async createScope(input: HyperBotsCreateProject, signal: AbortSignal, approved?: string | null) {
    const scope = await this.index(signal);
    const spaces = scope.items.filter(view => hyperTaskViewExtra(view)?.is_space === true && hyperProjectForView(view, scope.items)?.id === view.id);
    const preferred = await this.options.currentSpace?.();
    const space = spaces.find(view => view.id === preferred) ?? spaces[0];
    const parentId = space?.id ?? scope.workspaceId;
    if (space?.oneOfIsLocked.value) throw new HyperBotsToolError('refused', 'The current space is locked. Choose an unlocked space.');
    const profile = await scope.core.read('GetUserProfile', UserProfilePBSchema);
    const section = space ? undefined : profile.userAuthType === AuthTypePB.Server ? ViewSectionPB.Private : ViewSectionPB.Public;
    const duplicates = hyperProjectViews(scope.items).filter(view => fold(view.name) === fold(input.name)).map(view => ({ projectId: view.id, name: view.name }));
    const fingerprint = hash([this.userKey, scope.workspaceId, parentId, space?.name, section, input, duplicates]);
    verify(approved, fingerprint); await scope.core.pin();
    return { ...scope, parentId, section, duplicates, fingerprint, destination: space ? isolate(space.name || 'Untitled space') : 'Current HyperTask workspace' };
  }
  async bindCreateProject(input: HyperBotsCreateProject, signal: AbortSignal): Promise<HyperBotsBinding> {
    const scope = await this.createScope(input, signal);
    return { destination: scope.destination, fingerprint: scope.fingerprint, ...(input.files?.length && { projectWrite: true as const }), card: [
      { label: 'Project', value: isolate(input.name) },
      { label: 'Description', value: isolate(input.description || (input.homepage ? 'See homepage' : 'No description')), long: true },
      { label: 'Views', value: (input.views ?? []).map(view => HYPER_BOTS_PROJECT_VIEW_LABELS[view]).join(', ') || 'Document only' },
      ...(input.icon ? [{ label: 'Icon', value: input.icon }] : []),
      ...hyperBotsScaffoldCard(input),
      ...(scope.duplicates.length ? [{ label: 'Duplicate name', value: scope.duplicates.map(project => `${isolate(project.name)} (${project.projectId})`).join('\n') + (input.allowDuplicate ? '\nCreate another project (owner confirmation required).' : '\nNo project will be created. Ask the owner whether to reuse or create another.'), tone: 'warning' as const }] : []),
    ] };
  }
  async createProject(input: HyperBotsCreateProject, signal: AbortSignal, approved?: string | null) {
    const scope = await this.createScope(input, signal, approved);
    if (scope.duplicates.length && !input.allowDuplicate) return { created: false, duplicate: true, existingProjects: scope.duplicates, requiresOwnerConfirmation: true, message: 'A top-level project already has this name. Ask the owner whether to reuse it or create another; nothing was created.' };
    const requestedId = randomUUID();
    // The homepage is the root page's first content, so it is never written over the page after the project appears.
    const home = input.homepage ? hyperBotsDocumentInitial(input.homepage.mode, input.homepage.content, input.homepage.markdownView) : undefined;
    const project = await scope.core.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, {
      parentViewId: scope.parentId, name: input.name, layout: ViewLayoutPB.Document, oneOfViewId: { case: 'viewId', value: requestedId },
      oneOfIndex: { case: 'index', value: 0 }, ...(scope.section !== undefined ? { oneOfSection: { case: 'section', value: scope.section } } : {}),
      ...(home ? { initialData: home.initialData, oneOfExtra: { case: 'extra', value: home.extra } }
        : input.description !== undefined ? { initialData: initialData(input.description) } : {}),
    }).catch(error => { throw new HyperBotsToolError(error instanceof HyperBotsToolError ? error.kind : 'transport', `${detail(error)} Project ID: ${requestedId}. Inspect this ID before retrying creation.`); });
    const homepage = home && { documentId: project.id, mode: home.payload.mode };
    const views: { viewId: string; kind: string }[] = [];
    let pending = input.icon ? 'project icon' : 'initial views';
    try {
      if (input.icon) await scope.core.writeVoid('UpdateViewIcon', UpdateViewIconPayloadPBSchema, { viewId: project.id, oneOfIcon: { case: 'icon', value: { ty: ViewIconTypePB.Emoji, value: input.icon } } });
      for (const viewKind of input.views ?? []) {
        pending = viewKind;
        const view = await scope.core.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, {
          parentViewId: project.id, ...kind[viewKind],
          ...(viewKind === 'gantt' ? { oneOfExtra: { case: 'extra', value: JSON.stringify({ hyper_layout: 'gantt' }) } } : {}),
        });
        views.push({ viewId: view.id, kind: viewKind });
      }
      await scope.core.pin();
      return { created: true, projectId: project.id, name: project.name, parentId: project.parentViewId, views, ...(homepage && { homepage }) };
    } catch (error) {
      return { created: true, partial: true, projectId: project.id, name: project.name, views, ...(homepage && { homepage }), pending, error: detail(error), message: 'The project exists. Inspect it and add missing views with hypertask_create_project_view; do not create the project again or overwrite its document.' };
    }
  }
  private async sharedScope(input: HyperBotsProjectMembers, signal: AbortSignal) {
    const core = new HyperBotsProjectCore(this.request, this.userKey, signal), workspaceId = await core.pin();
    const profile = await core.read('GetUserProfile', UserProfilePBSchema);
    if (profile.userAuthType === AuthTypePB.Local || profile.workspaceType !== WorkspaceTypePB.ServerW) throw new HyperBotsToolError('refused', 'Project sharing needs a HyperCloud sign-in and a cloud workspace. Sharing is unavailable in local/offline mode.');
    const workspace = await core.read('ReadCurrentWorkspace', WorkspacePBSchema);
    if (workspace.id !== workspaceId) throw new HyperBotsToolError('refused', 'The HyperTask workspace changed. Start another request in the current workspace.');
    const { items } = await core.read('GetAllViews', RepeatedViewPBSchema);
    if (!items.some(view => view.id === input.projectId)) throw new HyperBotsToolError('refused', 'That project ID is outside the current workspace or is no longer available. Run hypertask_list_projects in this workspace.');
    const candidate = hyperProjectViews(items).find(view => view.id === input.projectId);
    if (!candidate) throw new HyperBotsToolError('refused', 'Choose a dedicated top-level project from hypertask_list_projects. General and its children cannot be shared by this tool.');
    const project = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: candidate.id });
    if (!hyperProjectViews(items.map(view => view.id === project.id ? project : view)).some(view => view.id === project.id)) throw new HyperBotsToolError('refused', 'That page is no longer a dedicated top-level project. Discover projects again.');
    const members = await core.read('GetWorkspaceMembers', RepeatedWorkspaceMemberPBSchema, QueryWorkspacePBSchema, { workspaceId });
    const shared = await core.read('GetSharedUsers', RepeatedSharedUserPBSchema, GetSharedUsersPayloadPBSchema, { viewId: project.id });
    await core.pin();
    return { core, workspaceId, workspaceName: workspace.name, project, shared: shared.items, members: members.items, actorEmail: profile.email.toLowerCase(), actorId: profile.id };
  }
  private projectFingerprint(scope: Awaited<ReturnType<HyperBotsProjectManagement['sharedScope']>>) {
    return hash([this.userKey, scope.workspaceId, scope.workspaceName, scope.project.id, scope.project.parentViewId, scope.project.name, scope.project.oneOfIsLocked]);
  }
  async bindProjectMembers(input: HyperBotsProjectMembers, signal: AbortSignal): Promise<HyperBotsBinding> {
    const scope = await this.sharedScope(input, signal);
    return { destination: isolate(scope.project.name), fingerprint: this.projectFingerprint(scope) };
  }
  async listProjectMembers(input: HyperBotsProjectMembers, signal: AbortSignal, approved?: string | null) {
    const scope = await this.sharedScope(input, signal); verify(approved, this.projectFingerprint(scope));
    return { projectId: scope.project.id, projectName: scope.project.name, workspaceName: scope.workspaceName, sharedUsersNote: 'These page entries come from a cache HyperCloud refreshes in the background. Workspace and inherited permissions are separate.', sharedUsers: scope.shared.map(({ name, email, accessLevel }) => ({ name, email, accessLevel: Object.entries(levels).find(([, value]) => value === accessLevel)?.[0] ?? 'unknown' })), workspaceMembers: scope.members.map(({ name, email, role }) => ({ name, email, role: AFRolePB[role] })) };
  }
  private async shareScope(input: HyperBotsShareProject, signal: AbortSignal, approved?: string | null) {
    const scope = await this.sharedScope(input, signal);
    if (scope.project.oneOfIsLocked.value) throw new HyperBotsToolError('refused', 'The project is locked. Unlock it before changing sharing.');
    const { section } = await scope.core.read('GetSharedViewSection', GetSharedViewSectionResponsePBSchema, ViewIdPBSchema, { value: scope.project.id });
    const actorRole = scope.members.find(member => member.email.toLowerCase() === scope.actorEmail)?.role;
    const people = input.people.map(person => {
      const email = person.email.toLowerCase();
      const member = scope.members.find(item => item.email.toLowerCase() === email);
      const shared = scope.shared.find(item => item.email.toLowerCase() === email);
      return {
        name: member?.name || shared?.name || person.name, email,
        invite: !member, workspaceRole: member?.role,
        invitationDelivery: this.deliveries.projectDelivery(this.deliveryKey(scope.workspaceId, 'invite', email)),
        alreadyShared: shared?.accessLevel === levels[input.accessLevel], currentAccess: shared?.accessLevel ?? null,
        sharePending: this.deliveries.projectDelivery(this.deliveryKey(scope.workspaceId, 'share', scope.project.id, email, input.accessLevel)) === 'started',
      };
    });
    if (actorRole !== AFRolePB.Owner && people.some(person => person.invite && !person.invitationDelivery)) {
      throw new HyperBotsToolError('refused', 'Only a workspace owner can send workspace invitations. Ask an owner to invite the recipients before sharing this project.');
    }
    if (input.accessLevel !== 'fullAccess') {
      if (section === SharedViewSectionPB.PublicSection && people.some(person => person.workspaceRole !== AFRolePB.Guest)) {
        throw new HyperBotsToolError('refused', 'Workspace Owners and Members inherit Full access to this public project. Choose Full access or use a private project to grant less access.');
      }
      if (scope.project.oneOfCreatedBy.value === scope.actorId && people.some(person => person.email === scope.actorEmail)) {
        throw new HyperBotsToolError('refused', 'The project creator has Full access. Choose Full access when sharing with the creator.');
      }
    }
    const fingerprint = hash([this.projectFingerprint(scope), section, input.accessLevel, actorRole, people]);
    verify(approved, fingerprint);
    return { ...scope, people, fingerprint };
  }
  async bindShareProject(input: HyperBotsShareProject, signal: AbortSignal): Promise<HyperBotsBinding> {
    const scope = await this.shareScope(input, signal);
    const card: HyperBotsCardRow[] = [
      { label: 'Workspace', value: isolate(scope.workspaceName || 'Unnamed workspace') },
      { label: 'Project', value: isolate(scope.project.name) }, { label: 'Access level', value: levelNames[input.accessLevel] },
      ...scope.people.map(person => ({ label: 'Person', value: `${isolate(person.name)} <${person.email}>\n${this.invitationLabel(person)}\n${this.sharingLabel(person)}` })),
      ...(scope.people.some(person => person.invite && !person.invitationDelivery) ? [{ label: 'Workspace access', value: 'Workspace Members also gain access to public projects in this workspace.' }] : []),
      { label: 'Delivery', value: 'Share and invite runs the actions listed for each person.' },
    ];
    return { destination: isolate(scope.project.name), fingerprint: scope.fingerprint, card };
  }
  private deliveryKey(workspaceId: string, ...parts: unknown[]) { return hash([this.userKey, workspaceId, ...parts]); }
  private invitationLabel(person: { invite: boolean; workspaceRole?: AFRolePB; invitationDelivery?: HyperBotsProjectDeliveryState }) {
    if (!person.invite) {
      const role = person.workspaceRole === undefined ? 'Unknown' : AFRolePB[person.workspaceRole] ?? 'Unknown';
      return `Workspace role: ${role}. No workspace invitation.`;
    }
    if (person.invitationDelivery === 'done') return 'Workspace invite already sent. No repeat invitation.';
    if (person.invitationDelivery === 'started') return 'Earlier workspace invitation outcome unknown. No repeat invitation.';
    return 'Send workspace invitation as Member.';
  }
  private sharingLabel(person: { invite: boolean; invitationDelivery?: HyperBotsProjectDeliveryState; alreadyShared: boolean; sharePending: boolean }) {
    if (person.invite && person.invitationDelivery === 'started') return 'Page sharing is paused until invitation status is confirmed.';
    if (person.alreadyShared) return 'Already has this access. No page notification needed.';
    if (person.sharePending) return 'Earlier page share outcome unknown. Check project sharing.';
    return 'Share project page.';
  }
  /** Returns unknown for an interrupted attempt; never automatically delivers it twice. */
  private async deliver(key: string, send: () => Promise<void>, pendingKey = key): Promise<'sent' | 'alreadySent' | 'unknown'> {
    const previous = this.deliveries.projectDelivery(key);
    if (previous) return previous === 'done' ? 'alreadySent' : 'unknown';
    if (this.deliveries.projectDelivery(pendingKey) === 'started') return 'unknown';
    this.deliveries.saveProjectDelivery(pendingKey, 'started');
    try { await send(); }
    catch (error) {
      if (error instanceof HyperBotsToolError && error.kind === 'refused') this.deliveries.saveProjectDelivery(pendingKey, null);
      throw error;
    }
    this.deliveries.saveProjectDelivery(key, 'done', pendingKey === key ? undefined : pendingKey);
    return 'sent';
  }
  async shareProject(input: HyperBotsShareProject, signal: AbortSignal, approved?: string | null, delivery?: HyperBotsDelivery | null, approvalId?: string) {
    if (delivery !== 'send') throw new HyperBotsToolError('refused', delivery === 'draft' ? 'Project sharing cannot be saved as an Outlook draft. No invitation or access change was made. Choose Send to share.' : 'Choose Send to approve project sharing. Nothing was sent.');
    const scope = await this.shareScope(input, signal, approved);
    const results: { name: string; email: string; invitation: string; share: string; pending?: string; error?: string }[] = [];
    for (const person of scope.people) {
      const result = { name: person.name, email: person.email, invitation: person.invite ? 'notSent' : 'notNeeded', share: 'notAttempted' } as typeof results[number];
      results.push(result);
      let step: 'invitation' | 'share' = 'invitation';
      try {
        // Recheck identity even when journal entries allow skipping an already-delivered step.
        await scope.core.pin();
        if (person.invite) {
          result.invitation = await this.deliver(this.deliveryKey(scope.workspaceId, 'invite', person.email), () => scope.core.writeVoid('InviteWorkspaceMember', WorkspaceMemberInvitationPBSchema, { workspaceId: scope.workspaceId, inviteeEmail: person.email, role: AFRolePB.Member }));
          if (result.invitation === 'unknown') { result.pending = 'The workspace invitation outcome is unknown. Check Members settings; it was not resent and the page was not shared.'; continue; }
        }
        step = 'share';
        const pendingKey = this.deliveryKey(scope.workspaceId, 'share', scope.project.id, person.email, input.accessLevel);
        const approvalKey = hash([pendingKey, approvalId ?? scope.fingerprint]);
        if (person.alreadyShared && person.sharePending) this.deliveries.saveProjectDelivery(approvalKey, 'done', pendingKey);
        result.share = person.alreadyShared ? 'alreadyShared' : await this.deliver(approvalKey, () =>
          scope.core.writeVoid('SharePageWithUser', SharePageWithUserPayloadPBSchema, {
            viewId: scope.project.id, emails: [person.email], accessLevel: levels[input.accessLevel], autoConfirm: false,
          }), pendingKey);
        if (result.share === 'unknown') result.pending = 'The page sharing outcome is unknown. Inspect project sharing before any retry; no notification was resent.';
        else if (result.share === 'alreadySent') result.pending = 'A previous page share was accepted but current access is not confirmed by the sharing list. Check the project before any further changes; the notification was not resent.';
        else if (person.invite) result.pending = 'Workspace invitation was sent; the recipient may still need to accept it. The page share request was accepted.';
      } catch (error) {
        const certain = error instanceof HyperBotsToolError && (error.kind === 'refused' || error.kind === 'args');
        result[step] = certain ? 'failed' : 'unknown';
        result.error = detail(error);
        if (!certain) result.pending = 'The last delivery outcome is unknown. Inspect Members settings and page sharing before retrying; it will not be resent automatically.';
        else result.pending = 'Complete the failed step after resolving this error. Successful invitations and shares are retained.';
        // Do not continue notification-producing work after cancellation, account or workspace changes.
        try { await scope.core.pin(); } catch { break; }
      }
    }
    const completed = results.length === scope.people.length && results.every(person => ['sent', 'alreadyShared'].includes(person.share));
    return { projectId: scope.project.id, accessLevel: input.accessLevel, completed, partial: !completed, results, ...(results.length < scope.people.length ? { notAttempted: scope.people.slice(results.length).map(person => person.email) } : {}) };
  }
}
