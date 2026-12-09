import { hyperReadGeneralTaskSources } from './HyperGeneralTaskSources';
import { hyperBotsDefaultWorkWeek } from '../HyperBotsWorkWeek';
import { HyperBotsProjectTasks } from '../HyperBotsProjectTasks';
import { fromBinary } from '@bufbuild/protobuf';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { BrowserWindow, dialog, ipcMain, net, safeStorage, shell } from 'electron';
import type { z } from 'zod';
import { HyperHubSetupScopeSchema, HyperTaskHubArgs as args, HyperTaskHubChannel as C, type HyperHubSetupScope, type HyperHubSnapshot } from '@shared/HyperTaskHub';
import { SubscribeObjectSchema } from '@shared/protobuf/hyper-notification/subject_pb';
import { UserNotification } from '@shared/protobuf/hyper-user/notification_pb';
import { DatabaseNotification } from '@shared/protobuf/hyper-database2/notification_pb';
import { JiraCredentialFiles } from '../jira-credentials';
import type { JiraCredentials } from '@shared/api';
import { hyperBotsReadIdentity } from '../HyperBotsHub';
import { hyperBotsJiraBinding, hyperBotsReadJira } from '../HyperBotsConnectors';
import { HyperBotsProjectCore, type HyperBotsProjectRequest } from '../HyperBotsProjectCore';
import { hyperTrustedWindowAdapter, type HyperWindowSource } from '../HyperTrustedWindows';
import { HyperHubMirror } from './HyperHubMirror';
import { HyperHubJiraStatusWriter } from './HyperHubJiraStatusWriter';
import { HyperHubNewsletterStatusWriter } from './HyperHubNewsletterStatusWriter';
import type { HyperHubDocument } from './HyperTaskHubWriteback';
import { HyperHubStatusError } from './HyperHubStatusWriter';
import { HyperHubJiraSource } from './HyperHubJiraSource';
import type { HyperOutlookBridge } from '../HyperOutlookBridge';
import { hyperOutlookBackground } from '../HyperOutlookBackground';
import { HyperNewsletterConnection } from '../HyperNewsletterConnection';
import { HyperHubOutlookSource, HyperHubMailSource, HyperHubPersonalFlagsVerified, hyperHubMailConsent } from './HyperHubOutlookSource';
import { HyperHubCalendarSource } from './HyperHubCalendarSource';
import { HyperHubArticleSource, HyperHubNewsletterReader, HyperHubNewsletterSource } from './HyperHubNewsletterSource';
import { HyperHubPageSource, HyperHubProjectSource } from './HyperHubProjectSource';
import { HyperHubRejection, HyperTaskHubService } from './HyperTaskHubService';
import { hyperHubHash, hyperHubInstant, HyperTaskHubStore } from './HyperTaskHubStore';
import { HyperHubAccessLost } from './HyperTaskHubSync';
import type { HyperBotsCoreTaskHubAccess } from '../HyperBotsCoreHost';

/** Keep the existing credential file format and immediately recheck the Hub on disconnect. */
export class HyperHubJiraCredentials extends JiraCredentialFiles {
  changed?: () => Promise<void>;
  override async write(id: string, value: JiraCredentials) {
    await super.write(id, value);
    await this.changed?.();
  }
  override async delete(id: string) {
    await super.delete(id);
    await this.changed?.();
  }
}

export class HyperHubNewsletterConnection extends HyperNewsletterConnection {
  changed?: (account: string, binding: string) => Promise<void>;
  override async save(account: string, input: Parameters<HyperNewsletterConnection['save']>[1]) {
    const result = await super.save(account, input);
    const binding = result ? (await this.access(account)).fingerprint : '';
    await this.changed?.(account, binding);
    return result;
  }
}

export function registerHyperTaskHubIpc(options: { window: HyperWindowSource; directory: string; request: HyperBotsProjectRequest;
  calendar?: import('../HyperOutlookCalendarCache').HyperOutlookCalendarCache;
  outlook?: Pick<HyperOutlookBridge, 'request'>; newsletter?: HyperNewsletterConnection;
  summaryConfigured?(): Promise<boolean>;
  summary?: import('./HyperHubSummaryTransport').HyperHubSummaryTransport;
  active?(): boolean; outlookAvailable?(): boolean;
  prefs: Parameters<typeof hyperBotsReadJira>[0]; credentials: Parameters<typeof hyperBotsReadJira>[1] & { isPersistent?: boolean } }) {
  const registry = hyperTrustedWindowAdapter(options.window);
  const broadcast = (snapshot: HyperHubSnapshot) => registry.broadcast(C.Snapshot, snapshot);
  let generation = 0, transitions = 0, used = false;
  let service: HyperTaskHubService | null = null;
  let partition = '';
  let jiraPrefsPrefix = '';
  let jiraConnected = false;
  let focusVisible = false;
  /** The account and workspace of the current service (for Hyper-Bot core tools); empty while there is none. */
  let boundAccount = '', boundWorkspace = '';
  let acquiring: Promise<HyperTaskHubService | null> | undefined;
  /** Services whose sources a bot session already read once (bots.open). */
  const botRead = new WeakSet<HyperTaskHubService>();
  let reconcileCredentials = false;
  function empty(): HyperHubSnapshot {
    return { revision: 0, scopeGeneration: generation, asOf: hyperHubInstant(Date.now()), tasks: [], ranking: [], sources: [],
      settings: { setupComplete: false, zone: Intl.DateTimeFormat().resolvedOptions().timeZone, workdays: [], weights: { slack: 45, importance: 25, unblocking: 20, age: 10 } } };
  }
  function invalidate(keepAcquisition = false) {
    if (nativeRefresh) { clearTimeout(nativeRefresh); nativeRefresh = undefined; }
    pendingKanbanUserEdit = false;
    options.calendar?.reset();
    service?.close();
    service = null;
    partition = '';
    jiraPrefsPrefix = '';
    jiraConnected = false;
    boundAccount = boundWorkspace = '';
    if (!keepAcquisition) acquiring = undefined;
    generation++;
    if (used) broadcast(empty());
  }

  async function resolve() {
    if (transitions) return null;
    const start = generation;
    const unchanged = () => {
      if (start !== generation || transitions) throw new HyperHubRejection('scope-changed');
    };
    const user = await hyperBotsReadIdentity(options.request);
    unchanged();
    if (!user) { if (service) invalidate(); return null; }
    const core = new HyperBotsProjectCore(options.request, user.key, new AbortController().signal);
    const workspaceId = await core.pin();
    const configKey = 'hypertask.jira.' + user.userId + '.config';
    const raw = await options.prefs.get(configKey);
    let config = raw;
    if (typeof raw === 'string') {
      try { config = JSON.parse(raw); } catch { config = null; }
    }
    const settings = config && typeof config === 'object' ? config as Record<string, unknown> : {};
    const access = await hyperBotsReadJira(options.prefs, options.credentials, user.userId).catch(() => null);
    unchanged();
    const configId = hyperHubHash(user.userId, settings.baseUrl, settings.projectKey, settings.authType, settings.username);
    const binding = access ? configId + '.' + hyperHubHash(hyperBotsJiraBinding(access).fingerprint, access.authorization) : '';
    const filter = typeof settings.customJql === 'string' ? settings.customJql : '';
    const newsletter = await options.newsletter?.status(user.key);
    const newsletterAccess = newsletter ? await options.newsletter?.access(user.key) : undefined;
    unchanged();
    const newsletterBinding = newsletterAccess?.fingerprint ?? '';
    const signature = hyperHubHash(user.key, workspaceId, configId, binding, filter, newsletterBinding, newsletter?.baseUrl);
    if (reconcileCredentials) {
      HyperTaskHubStore.reconcileJira(options.directory, user.key, safeStorage, binding);
      reconcileCredentials = false;
    }
    if (partition === signature && service) return service;
    invalidate(true);
    const checkingGeneration = generation;
    let store = new HyperTaskHubStore(options.directory, user.key, workspaceId, safeStorage);
    if (store.current.setup && (store.current.setup.outlookCalendar || hyperHubMailConsent(store.current.setup)) && options.outlookAvailable?.() && options.outlook) {
      const activeStore = await options.outlook.request('hub.store', undefined);
      if (checkingGeneration !== generation || transitions) throw new HyperHubRejection('scope-changed');
      if (activeStore !== store.current.outlookStore) {
        HyperTaskHubStore.reconcileMail(options.directory, user.key, safeStorage, activeStore);
        store = new HyperTaskHubStore(options.directory, user.key, workspaceId, safeStorage);
      }
    }
    // Off Windows Jira tokens live only in memory. A restart is not an explicit disconnect.
    // Explicit credential removal reconciles every partition above, before this check.
    const offlineSession = !access && options.credentials.isPersistent === false && store.current.jiraBinding?.startsWith(configId + '.');
    if (!offlineSession) store.bindJira(binding);
    const instance = access?.baseUrl ?? (typeof settings.baseUrl === 'string' ? settings.baseUrl.replace(/\/+$/, '') : undefined);
    store.bindNewsletter(newsletterBinding);
    const reader = newsletterAccess && options.newsletter && new HyperHubNewsletterReader(options.newsletter, user.key, newsletterBinding,
      (input, init) => net.fetch(String(input), init),
      projectId => new Set(store.current.setup?.newsletterProjects?.filter(p => p.projectId === projectId).map(p => p.resourceId)));
    const bound = generation;
    service = new HyperTaskHubService(store, { generation, workspaceId, accountId: user.key, changed: broadcast,
      mirror: new HyperHubMirror(options.request, user.key, workspaceId),
      automaticSources: signal => hyperReadGeneralTaskSources(options.request, user.key, workspaceId, signal,
        store.current.setup?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, instance),
      updateNativeTask: async (record, update, signal) => {
        if (record.openTarget?.kind !== 'hypertask' || !record.openTarget.viewId || !('rowId' in record.openTarget) || !record.openTarget.rowId) return;
        await new HyperBotsProjectTasks(options.request, user.key).updateFromGeneral(record.openTarget.viewId, record.openTarget.rowId, update, signal);
      },
      checkMirrorRow: async (row, originKey, signal) => {
        const source = new HyperHubProjectSource(options.request, row.databaseId, row.viewId, store.current.setup!.zone);
        const scope = { generation: bound, accountId: user.key, workspaceId, connectionId: 'hypertask' };
        const current = await source.read(scope, signal);
        if (!current.records.some(r => r.key.kind === 'hypertask' && r.key.rowId === row.rowId && r.originKey === originKey)) throw new HyperHubRejection('access-denied');
      },
      writers: {
        jira: access ? new HyperHubJiraStatusWriter(access, binding, (url, init) => net.fetch(String(url), init), filter) : undefined,
        newsletter: newsletterAccess && newsletter?.gantt ? new HyperHubNewsletterStatusWriter(newsletterAccess, newsletterBinding,
          (url, init) => net.fetch(String(url), init), (project, resource) => !!store.current.setup?.newsletterProjects?.some(p =>
            p.connectionId === 'newsletter' && p.projectId === project && p.resourceId === resource)) : undefined,
      },
      outlookOffline: () => options.outlookAvailable?.() === false,
      summary: options.summary, summaryConfigured: options.summaryConfigured,
      openExternal: url => shell.openExternal(url),
      setupOptions: async signal => ({
        jira: { configured: !!access, defaultProjectKey: typeof settings.projectKey === 'string' ? settings.projectKey : undefined },
        mailbox: { available: !!options.outlook && (options.outlookAvailable?.() ?? false), flagsVerified: HyperHubPersonalFlagsVerified },
        outlook: { available: options.outlookAvailable?.() ?? false },
        newsletter: { configured: !!newsletter, gantt: !!newsletter?.gantt, projects: newsletter?.gantt && reader ? await reader.options(signal) : [] },
      }),
      validate: async () => !!await current() && bound === generation,
      queries: scope => [
        ...scope.jiraProjects.map(p => new HyperHubJiraSource(p.connectionId, p.projectId, filter, scope.zone, async () => {
          if (offlineSession) throw new Error('Jira credentials are unavailable for this session.');
          if (!access || p.connectionId !== 'jira') throw new HyperHubAccessLost();
          return access;
        }, (input, init) => net.fetch(String(input), init))),
        ...(hyperHubMailConsent(scope) ? [new HyperHubMailSource(options.outlook, store.current.outlookStore, scope, undefined, undefined, options.summary?.summarizeTriageTitle)] : []),
        ...(scope.outlookCalendar ? [new HyperHubOutlookSource(options.outlook, store.current.outlookStore, scope.zone, Date.now, options.calendar)] : []),
        ...(scope.nativeCalendars ?? []).map(v => new HyperHubCalendarSource(options.request, v.databaseId, v.viewId, scope.zone)),
        ...[...new Set(scope.newsletterProjects?.map(p => p.projectId))].map(projectId => new HyperHubNewsletterSource(reader, projectId,
          new Set(scope.newsletterProjects!.filter(p => p.projectId === projectId && p.connectionId === 'newsletter').map(p => p.resourceId)),
          scope.zone, newsletter?.baseUrl ?? '')),
        ...(scope.newsletterArticles ?? []).map(a => new HyperHubArticleSource(reader, newsletter?.baseUrl ?? '', a.articleId, a.meetingId)),
        ...(scope.nativePages ?? []).map(p => new HyperHubPageSource(options.request, p.viewId, p.meetingId)),
        ...scope.nativeViews.map(v => new HyperHubProjectSource(options.request, v.databaseId, v.viewId, scope.zone, instance)),
      ],
    });
    partition = signature;
    boundAccount = user.key;
    boundWorkspace = workspaceId;
    jiraPrefsPrefix = 'hypertask.jira.' + user.userId + '.';
    jiraConnected = !!access;
    broadcast(service.snapshot());
    return service;
  }
  function current() {
    if (acquiring) return acquiring;
    const bound = generation;
    const pending = resolve().catch(error => {
      if (bound === generation && service) invalidate();
      throw error;
    }).finally(() => { if (acquiring === pending) acquiring = undefined; });
    acquiring = pending;
    return pending;
  }

  // A same-site navigation can reuse the native frame. Retire the document before navigation commits.
  const documents = new WeakMap<Electron.WebContents, { epoch: number }>();
  function documentEpoch(sender: Electron.WebContents) {
    let state = documents.get(sender);
    if (!state) {
      state = { epoch: 0 };
      documents.set(sender, state);
      const current = state;
      sender.on?.('did-start-navigation', (_event, _url, inPlace, main) => { if (main && !inPlace) current.epoch++; });
    }
    return state.epoch;
  }
  function handle<T>(channel: string, schema: z.ZodType<T>, run: (s: HyperTaskHubService, value: T, trusted: () => boolean, doc: HyperHubDocument) => unknown) {
    ipcMain.handle(channel, async (event, raw: unknown) => {
      const rejected = (code: string) => ({ ...(channel === C.ApproveStatus ? { outcome: 'failed' } : { ok: false }), code, ...(service?.version ?? { scopeGeneration: generation, revision: 0 }) });
      if (!registry.isTrustedSender(event)) return rejected('access-denied');
      const parsed = schema.safeParse(raw);
      if (!parsed.success) return rejected('invalid');
      const frame = event.senderFrame!;
      const epoch = documentEpoch(event.sender);
      const trusted = () => epoch === documentEpoch(event.sender) && !frame.detached && frame === event.sender.mainFrame && registry.isTrustedSender(event);
      const doc: HyperHubDocument = { window: event.sender, frame, trusted, async confirm(params) {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!window || !trusted()) return false;
        return (await dialog.showMessageBox(window, params)).response === 1;
      } };
      used = true;
      try {
        const s = await current();
        if (!s) return channel === C.GetSnapshot ? empty() : rejected('scope-changed');
        const reply = await run(s, parsed.data, trusted, doc);
        if (!trusted() || (channel !== C.SetSetupScope && s !== service)) return rejected('scope-changed');
        return reply;
      } catch (error) {
        return { ...rejected(error instanceof HyperHubRejection || error instanceof HyperHubStatusError ? error.code : 'unavailable'),
          ...(error instanceof Error && error.message.includes('OS encryption') && { message: error.message }) };
      }
    });
  }
  handle(C.PreviewStatus, args.previewStatus, (s, v, _, doc) => s.previewStatus(v, doc));
  handle(C.ApproveStatus, args.approveStatus, (s, v, _, doc) => s.writeback.approve(doc, v.previewId, v.candidateId, v.resolutionId));
  handle(C.DiscardStatus, args.discardStatus, (s, v, _, doc) => s.writeback.discard(doc, v.previewId));
  handle(C.ReleaseHold, args.releaseHold, (s, v, _, doc) => s.releaseHold(v, doc));
  handle(C.PreviewWeights, args.previewWeights, (s, v) => s.previewWeights(v));
  handle(C.SaveWeights, args.saveWeights, (s, v) => s.saveWeights(v));
  handle(C.PreviewMirror, args.previewMirror, (s, v, _, doc) => s.previewMirror(v, doc));
  handle(C.ApplyMirror, args.applyMirror, (s, v, _, doc) => s.applyMirror(v.token, doc));
  handle(C.GetSnapshot, args.getSnapshot, async s => {
    if (!s.hasSyncedKanban) await s.refresh({ scopeGeneration: s.version.scopeGeneration, expectedRevision: s.version.revision }, 'hypertask', false);
    if (s.setup.scope?.outlookCalendar) {
      return s.refresh({ scopeGeneration: s.version.scopeGeneration, expectedRevision: s.version.revision }, 'outlook-calendar', false);
    }
    if (s.setup.scope && !s.hasSyncedKanban) s.scheduleKanbanSync('hub');
    return s.snapshot();
  });
  handle(C.GetSetupOptions, args.getSetupOptions, async s => {
    const result = await s.getSetupOptions();
    if (await current() !== s) throw new HyperHubRejection('scope-changed');
    return result;
  });
  handle(C.SetFocusVisible, args.setFocusVisible, (_s, visible) => {
    focusVisible = visible;
    if (visible) wakeOutlook();
  });
  handle(C.GetSetupScope, args.getSetupScope, s => s.setup);
  handle(C.SendFeedback, args.sendFeedback, (s, v) => s.sendFeedback(v));
  handle(C.OpenSource, args.openSource, (s, v) => s.openSource(v));
  handle(C.GetBrief, args.getBrief, (s, v) => s.getBrief(v));
  handle(C.OpenBriefEvidence, args.openBriefEvidence, (s, v) => s.openBriefEvidence(v));
  handle(C.SummarizeBrief, args.summarizeBrief, (s, v, trusted) => s.summarizeBrief(v, trusted));
  handle(C.Refresh, args.refresh, (s, v) => s.refresh(v, undefined, !v.automatic));
  handle(C.SetSetupScope, args.setSetupScope, (s, v) => applySetup(s, v, v.scope));
  /**
   * Saves a setup and starts the Hub on it: Settings → Task Hub's Save, or a Hyper-Bot change the owner approved
   * (bots.open → applySetup), through the same checks.
   */
  async function applySetup(s: HyperTaskHubService, v: { scopeGeneration: number; expectedRevision: number }, scope: z.output<typeof HyperHubSetupScopeSchema>) {
    if (scope.jiraProjects.some(p => p.connectionId !== 'jira')) throw new HyperHubRejection('invalid');
    if (!jiraConnected && scope.jiraProjects.length) throw new HyperHubRejection('unavailable');
    if (scope.newsletterProjects.some(p => p.connectionId !== 'newsletter' || !/^[\w-]{1,128}$/.test(p.projectId))) throw new HyperHubRejection('invalid');
    const previous = s.setup.scope;
    const mailEnabled = hyperHubMailConsent(scope);
    const needsStore = scope.outlookCalendar || mailEnabled;
    const keepsCalendar = !scope.outlookCalendar || previous?.outlookCalendar;
    const keepsMail = !mailEnabled || (previous && hyperHubMailConsent(previous) &&
      previous.mail?.confirmedAt?.iso === scope.mail?.confirmedAt?.iso);
    const keepStore = keepsCalendar && keepsMail && (!mailEnabled || options.outlookAvailable?.() === false);
    const storeId = needsStore
      ? (keepStore && s.outlookStore) || await options.outlook?.request('hub.store', undefined)
      : undefined;
    if (needsStore && !storeId) throw new HyperHubRejection('unavailable');
    if (await current() !== s) throw new HyperHubRejection('scope-changed');
    s.setSetupScope({ scopeGeneration: v.scopeGeneration, expectedRevision: v.expectedRevision }, scope, storeId);
    const expected = partition;
    invalidate();
    const next = await current();
    if (!next || expected !== partition || next !== service || next.setup.scope === null) throw new HyperHubRejection('scope-changed');
    return next.setup;
  }

  async function refresh(kind?: 'hypertask' | 'jira' | 'outlook-calendar' | 'newsletter-task' | 'outlook-mail' | 'newsletter-article', cadence?: number) {
    if (!used || transitions) return;
    const s = await current();
    if (s) await s.refresh({ scopeGeneration: s.version.scopeGeneration, expectedRevision: s.version.revision }, kind, false, cadence);
  }
  function wakeOutlook(cadence = 60_000) {
    if (service?.setup.scope?.outlookCalendar) void refresh('outlook-calendar', cadence).catch(() => {});
  }
  // Timed refreshes are background Outlook work: they wait while the owner is busy in Outlook (HyperOutlookBackground).
  const availabilityTimer = setInterval(() => hyperOutlookBackground(() => {
    if (!transitions && service?.setup.scope) broadcast(service.snapshot());
    void service?.writeback.reconcile().catch(() => {});
    if (options.active?.() !== false) wakeOutlook(focusVisible ? 60_000 : 5 * 60_000);
    if (service?.setup.scope && hyperHubMailConsent(service.setup.scope)) void refresh('outlook-mail').catch(() => {});
    if (service?.setup.scope?.newsletterArticles?.length) void refresh('newsletter-article').catch(() => {});
    if (service?.setup.scope?.newsletterProjects?.length) void refresh('newsletter-task').catch(() => {});
  }), 60_000);
  availabilityTimer.unref();
  let lastJiraTrigger = 0;
  const tick = () => {
    if (!service?.setup.scope?.jiraProjects.length || Date.now() - lastJiraTrigger < 5 * 60_000) return;
    lastJiraTrigger = Date.now();
    void refresh('jira').catch(() => {});
  };
  const timer = setInterval(tick, 5 * 60_000);
  timer.unref();
  let nativeRefresh: NodeJS.Timeout | undefined;
  let pendingKanbanUserEdit = false;
  function scheduleNativeRefresh(userEdit = false) {
    pendingKanbanUserEdit ||= userEdit;
    if (nativeRefresh) return;
    nativeRefresh = setTimeout(() => {
      nativeRefresh = undefined;
      const userEdit = pendingKanbanUserEdit;
      pendingKanbanUserEdit = false;
      void (async () => {
        if (userEdit) await service?.syncKanban('kanban').catch(() => {});
        if (service) await refresh('hypertask').catch(() => {});
      })();
    }, 250);
  }
  return {
    /**
     * Task Hub for Hyper-Bot core tools (src/main/HyperBotsCoreTaskHub.ts): the window's own service and its checks, for
     * one account. Null while signing in or out, when the Hub has no service, or when it belongs to another account.
     */
    bots: {
      async open(accountId: string) {
        if (transitions) return null;
        used = true;
        const s = await current();
        if (!s || s !== service || !boundAccount || boundAccount !== accountId) return null;
        const workspaceId = boundWorkspace;
        const live = () => !transitions && service === s && boundAccount === accountId && boundWorkspace === workspaceId;
        // As the window's first snapshot read: read the HyperTask sources once so a bot does not read an empty Hub. Only
        // read: opening a session (e.g. to prepare an approval) never writes to the shared Hyper-Kanban board; the board
        // is reconciled when the owner opens Task Hub or a change is made.
        if (!s.hasSyncedKanban && !botRead.has(s)) {
          botRead.add(s);
          await s.refresh({ scopeGeneration: s.version.scopeGeneration, expectedRevision: s.version.revision }, 'hypertask', false, undefined, { syncKanban: false }).catch(() => {});
        }
        // Sign-out, an account or workspace switch or a setup change while it read retires this service: never hand it out.
        if (!live() || (await current().catch(() => null)) !== s || !live()) return null;
        return {
          service: s, accountId, workspaceId,
          current: async () => live() && (await current().catch(() => null)) === s,
          // The mirror flow binds a preview to a document; a bot's call gets its own, valid while the service is.
          document: () => { const token = {}; return { window: token, frame: token, trusted: live, confirm: async () => false }; },
          // A settings change the owner approved on the bot's card, through the same checks as the settings page's Save.
          applySetup: async (v: { scopeGeneration: number; expectedRevision: number }, scope: HyperHubSetupScope) => {
            if (!live()) throw new HyperHubRejection('scope-changed');
            const parsed = HyperHubSetupScopeSchema.safeParse(scope);
            if (!parsed.success) throw new HyperHubRejection('invalid');
            return applySetup(s, v, parsed.data);
          },
        };
      },
      async workWeek(accountId: string) {
        if (transitions) return null;
        // Bots may run before the window opened the Hub: the service is created as the window's first read would (and
        // as a bot session does), so it follows sign-in and workspace changes from then on.
        if (!service) {
          used = true;
          await current().catch(() => null);
        }
        if (transitions || !service || !boundAccount || boundAccount !== accountId) return null;
        try {
          const scope = service.setup.scope;
          // Not set up yet: the week the setup form would propose, marked as a default.
          if (!scope) return hyperBotsDefaultWorkWeek();
          const mail = hyperHubMailConsent(scope) && scope.mail;
          return { zone: scope.zone, workdays: [...scope.workdays], hours: { ...scope.hours },
            breaks: (scope.breaks ?? []).map(window => ({ ...window })), daysOff: [...(scope.daysOff ?? [])],
            // The rest of Settings → Task Hub that every bot follows (HyperBotsWorkWeek.hyperBotsHubPrompt).
            hub: {
              aliases: [...scope.aliases],
              sources: { jiraProjects: scope.jiraProjects.map(p => p.projectId), boards: scope.nativeViews.length, calendars: (scope.nativeCalendars ?? []).length,
                outlookCalendar: !!scope.outlookCalendar, newsletterProjects: new Set((scope.newsletterProjects ?? []).map(p => p.projectId)).size,
                mail: mail ? { folders: [...mail.folders], retentionDays: mail.retentionDays ?? 30, importFlags: !!mail.importFlags } : null },
              writeBack: { jira: !!scope.writeBack?.jira, newsletter: !!scope.writeBack?.newsletter },
              weights: service.weights, botExcerpts: !!scope.bots?.excerpts,
            } };
        } catch { return null; }
      },
    } satisfies HyperBotsCoreTaskHubAccess,
    meetingIds(store: string) {
      return service?.meetingIds(store) ?? new Map<string, string>();
    },
    wakeOutlook,
    outlookRecovered() {
      if (service?.setup.scope && (service.setup.scope.outlookCalendar || hyperHubMailConsent(service.setup.scope))) {
        invalidate();
        void current().then(() => wakeOutlook()).catch(() => {});
      } else wakeOutlook();
    },
    notify(bytes: Uint8Array) {
      if (!used) return;
      let subject;
      try { subject = fromBinary(SubscribeObjectSchema, bytes); } catch { return; }
      if (subject.source === 'User' && [UserNotification.UserAuthStateChanged, UserNotification.DidOpenWorkspace].includes(subject.ty)) {
        invalidate();
        if (!transitions) void current().catch(() => {});
      } else if (['Folder', 'Workspace'].includes(subject.source)) {
        scheduleNativeRefresh();
      } else if ((subject.source === 'Database' && ![DatabaseNotification.DidFetchRow, DatabaseNotification.DidUpdateDatabaseSyncUpdate,
        DatabaseNotification.DidUpdateDatabaseSnapshotState].includes(subject.ty)) && service) {
        scheduleNativeRefresh(!service.isKanbanSyncWriting());
      }
    },
    invalidate: () => invalidate(),
    async newsletterChanged(account: string, binding: string) {
      if (!existsSync(path.join(options.directory, 'hyper_task_hub'))) return;
      invalidate();
      HyperTaskHubStore.reconcileNewsletter(options.directory, account, safeStorage, binding);
      if (used) await current().catch(() => {});
    },
    async connectionChanged() {
      if (!used && !existsSync(path.join(options.directory, 'hyper_task_hub'))) return;
      invalidate();
      reconcileCredentials = true;
      // The credential operation already succeeded. Keep the Hub closed if its own storage is unavailable.
      await current().catch(() => {});
    },
    preferenceChanged(key: string) {
      if (!jiraPrefsPrefix) return;
      // The existing Jira scheduler writes its cache after a sync. Share that wake-up without reading its text.
      if (key === jiraPrefsPrefix + 'cache') tick();
      if (key === jiraPrefsPrefix + 'config') void current().catch(() => {});
    },
    begin(event: string) {
      if (!['CoreInit', 'SignOut', 'DeleteAccount', 'SignUp', 'OauthSignIn', 'SignInWithEmailPassword', 'PasscodeSignIn', 'MagicLinkSignIn',
        'InitUser', 'OpenAnonUser', 'OpenWorkspace', 'CreateWorkspace', 'DeleteWorkspace'].includes(event)) return () => {};
      transitions++;
      invalidate();
      return () => { transitions--; if (used && !transitions) void current().catch(() => {}); };
    },
  };
}
