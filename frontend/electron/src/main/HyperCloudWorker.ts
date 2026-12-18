import { HyperCloudText, type HyperCloudGrant, type HyperCloudWorkerRun } from '@shared/HyperCloud';
import { HYPER_CLOUD_REPLY_APPROVAL, HYPER_CLOUD_RUN_APPROVAL, type HyperBotsEvent } from '@shared/HyperBots';
import type { HyperBotsHub } from './HyperBotsHub';
import type { HyperBotsCloudExecution } from './HyperBotsRuntime';
import { HyperCloudClient, HyperCloudError } from './HyperCloudClient';
import type { HyperCloudJournal } from './HyperCloudJournal';

const runnable = new Set(['queued', 'claimed', 'awaiting_owner_approval', 'running']);
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'expired']);
const revoked = new Set(['not_found', 'workspace_access_denied', 'run_unavailable']);
// Shared names are supplied by other users. Keep each identity on one line without direction overrides.
const identityLabel = (value: string) => value.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, ' ').trim();

export class HyperCloudWorker {
  private readonly active = new Map<string, AbortController>();
  private readonly activeRuns = new Map<string, HyperCloudWorkerRun>();
  private readonly queued = new Map<string, HyperCloudWorkerRun>();
  private readonly unsubscribe: () => void;
  private readonly safetyNet: NodeJS.Timeout;
  private reconciling = false;
  private stopped = false;

  constructor(private readonly client: HyperCloudClient, private readonly hub: HyperBotsHub, private readonly journal: HyperCloudJournal) {
    this.unsubscribe = client.onEvent(event => {
      if (event.type === 'connection') {
        if (client.context().status === 'connected') void this.reconcile();
        else this.pause();
      }
      if (event.type === 'worker_run_status') {
        const run = event.run;
        if (runnable.has(run.status)) this.offer(run);
        if (run.status === 'cancelled' || run.status === 'expired') {
          this.active.get(run.id)?.abort();
          void this.retire(run).catch(() => {});
        }
      }
    });
    this.safetyNet = setInterval(() => { void this.reconcile(); }, 30_000);
  }

  stop() {
    this.stopped = true;
    this.unsubscribe();
    clearInterval(this.safetyNet);
    this.pause();
  }

  private async retire(run: HyperCloudWorkerRun) {
    const identity = this.client.identity();
    if (!identity || run.ownerId !== identity.userId) return;
    const { runtime } = await this.hub.current();
    runtime.discardCloudApprovals(run.id);
    this.journal.remove(identity, run.id);
    this.client.emit({ type: 'approvals_changed' });
  }

  private pause() {
    for (const controller of this.active.values()) controller.abort();
    this.queued.clear();
    this.client.emit({ type: 'approvals_changed' });
  }

  private async reconcile() {
    if (this.reconciling || this.client.context().status !== 'connected' || this.stopped) return;
    this.reconciling = true;
    try {
      for (const workspace of await this.client.loadWorkspaces()) {
        try {
          const { runs } = await this.client.ask({ type: 'list_runs', workspaceId: workspace.id }, 'runs');
          for (const run of runs) this.offer(run);
        } catch { /* A workspace may become unavailable while reconciling. */ }
      }
    } catch { /* The next connection or reconciliation will retry. */ }
    finally { this.reconciling = false; }
  }

  private offer(run: HyperCloudWorkerRun) {
    const identity = this.client.identity();
    if (this.stopped || this.client.context().status !== 'connected' || identity?.userId !== run.ownerId) return;
    if (this.active.has(run.id) && !this.active.get(run.id)?.signal.aborted) return;
    this.queued.set(run.id, run);
    this.drain();
  }

  private drain() {
    if (this.stopped || this.client.context().status !== 'connected') return;
    for (const [id, run] of this.queued) {
      if (this.active.size >= 4) return;
      if (this.active.has(id)) continue;
      this.queued.delete(id);
      const controller = new AbortController();
      this.active.set(id, controller);
      void this.run(run, controller).catch(() => {}).finally(() => {
        this.active.delete(id);
        this.activeRuns.delete(id);
        this.client.emit({ type: 'approvals_changed' });
        this.drain();
      });
    }
  }

  async approvals() {
    const identity = this.client.identity();
    if (!identity || this.activeRuns.size === 0) return [];
    const { user, runtime } = await this.hub.current();
    if (user.userId !== identity.accountId || this.client.identity()?.userId !== identity.userId) return [];
    const verified = (approval: { roomId: string }) => {
      const id = approval.roomId.slice('hypercloud:'.length);
      return this.activeRuns.has(id) && this.active.get(id)?.signal.aborted === false;
    };
    const pending = runtime.cloudApprovals().filter(verified);
    // The owner sees which room asked, who asked, and the name the room knows the bot by.
    const rooms = new Map<string, Promise<string>>();
    const members = new Map<string, Promise<Map<string, string>>>();
    const enriched = await Promise.all(pending.map(async approval => {
      const run = this.activeRuns.get(approval.roomId.slice('hypercloud:'.length));
      if (!run?.roomId) return approval;
      const roomKey = run.workspaceId + '/' + run.roomId;
      if (!rooms.has(roomKey)) rooms.set(roomKey, this.client.rest(run.workspaceId, '/rooms/' + run.roomId, 'room').then(room => room.name));
      if (!members.has(run.workspaceId)) members.set(run.workspaceId, this.client.rest(run.workspaceId, '/members', 'members')
        .then(list => new Map(list.map(member => {
          const name = identityLabel(member.name);
          const account = identityLabel(member.email) || member.userId;
          return [member.userId, name && name !== account ? `${name} <${account}>` : account];
        }))));
      const [name, names] = await Promise.all([rooms.get(roomKey)!.catch(() => ''), members.get(run.workspaceId)!.catch(() => new Map<string, string>())]);
      const room = identityLabel(name) || run.roomId;
      const requester = run.requestedBy === run.ownerId ? 'you' : names.get(run.requestedBy) || run.requestedBy;
      const bot = identityLabel(run.displayName) || run.botId;
      if (approval.tool === HYPER_CLOUD_RUN_APPROVAL || approval.tool === HYPER_CLOUD_REPLY_APPROVAL) {
        return { ...approval, destination: `${room} · asked by ${requester} · shared as ${bot}` };
      }
      // Keep the tool's actual destination and approved arguments intact.
      return { ...approval, card: [
        { label: 'Shared room', value: room },
        { label: 'Requested by', value: requester },
        { label: 'Shared as', value: bot },
        ...(approval.card ?? []),
      ] };
    }));
    // The owner may have decided a card or switched accounts during the lookups.
    const current = await this.hub.current();
    if (current.runtime !== runtime || current.user.userId !== identity.accountId || this.client.identity()?.userId !== identity.userId) return [];
    const stillPending = new Set(runtime.cloudApprovals().map(row => row.id));
    return enriched.filter(row => stillPending.has(row.id) && verified(row));
  }

  private async sharedHistory(grant: HyperCloudGrant, signal: AbortSignal) {
    const { roomId, triggerSeq, workspaceId } = grant.run;
    if (!roomId) return '';
    const path = '/rooms/' + roomId;
    const before = triggerSeq ?? (await this.client.rest(workspaceId, path, 'room', 'GET', undefined, signal)).currentSeq + 1;
    if (before <= 1) return '';
    const page = await this.client.rest(workspaceId, path + '/messages?limit=20&beforeSeq=' + before, 'history', 'GET', undefined, signal);
    return page.messages.map(message => JSON.stringify({
      author: message.author.kind === 'bot' ? message.author.displayName : message.author.userId,
      text: message.text,
    })).join('\n').slice(-16_000);
  }

  private async run(run: HyperCloudWorkerRun, controller: AbortController) {
    const identity = this.client.identity();
    const { signal } = controller;
    if (!identity || run.ownerId !== identity.userId) return;
    const { user, runtime } = await this.hub.current();
    if (user.userId !== identity.accountId || !runtime.settings().bots.some(bot => bot.id === run.botId)) return;
    signal.throwIfAborted();

    const key = { workspaceId: run.workspaceId, runId: run.id };
    const saved = this.journal.read(identity, run.id);
    let grant: HyperCloudGrant;
    try {
      ({ grant } = await this.client.ask({ type: 'claim_run', ...key, resumeLeaseToken: saved }, 'run_claimed'));
    } catch (error) {
      if (error instanceof HyperCloudError && revoked.has(error.code)) {
        runtime.discardCloudApprovals(run.id);
        this.journal.remove(identity, run.id);
      }
      return;
    }
    signal.throwIfAborted();
    if (grant.started && saved !== grant.leaseToken) return;
    if (grant.run.id !== run.id || grant.run.workspaceId !== run.workspaceId || grant.run.roomId !== run.roomId ||
        grant.run.displayName !== run.displayName || grant.run.ownerId !== run.ownerId || grant.run.botId !== run.botId || grant.run.requestedBy !== run.requestedBy) return;
    this.journal.save(identity, run.id, grant.leaseToken);
    const credentials = { ...key, leaseToken: grant.leaseToken };
    let deadline = Date.parse(grant.leaseUntil);
    let leaseTimer: NodeJS.Timeout | undefined;
    const startTimer = () => {
      clearTimeout(leaseTimer);
      leaseTimer = setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()));
    };
    startTimer();

    const renew = async () => {
      signal.throwIfAborted();
      try {
        const { leaseUntil } = await this.client.ask({ type: 'heartbeat', ...credentials }, 'lease_extended');
        signal.throwIfAborted();
        deadline = Math.max(deadline, Date.parse(leaseUntil));
        startTimer();
      } catch (error) {
        controller.abort();
        throw error;
      }
    };
    const context: HyperBotsCloudExecution = {
      signal, capabilities: grant.capabilities, requestedByOwner: grant.run.requestedBy === grant.run.ownerId, beforeEffect: renew,
    };
    let wake: (() => void) | undefined;
    let dirty = true;
    const changed = () => { dirty = true; wake?.(); };
    const onRuntimeEvent = (event: HyperBotsEvent) => {
      if (!('roomId' in event) || event.roomId !== 'hypercloud:' + run.id) return;
      changed();
      if (event.type === 'approval') this.client.emit({ type: 'approvals_changed' });
    };
    runtime.events.on('event', onRuntimeEvent);
    signal.addEventListener('abort', changed);
    let heartbeat: NodeJS.Timeout | undefined;
    let lastStatus = grant.run.status;

    try {
      const history = runtime.cloudRunState(run.id) ? '' : await this.sharedHistory(grant, signal);
      signal.throwIfAborted();
      await runtime.prepareCloudRun({
        id: run.id, botId: grant.run.botId, prompt: grant.prompt, history,
        audience: run.roomId ? JSON.stringify([run.workspaceId, run.roomId, run.ownerId, run.requestedBy, run.displayName]) : null,
        started: grant.started, capabilities: grant.capabilities,
      });
      signal.throwIfAborted();
      // Restored requests already exist, so the runtime may not emit a new approval.
      this.activeRuns.set(run.id, grant.run);
      this.client.emit({ type: 'approvals_changed' });
      const scheduleHeartbeat = () => {
        heartbeat = setTimeout(() => {
          void renew().then(scheduleHeartbeat).catch(() => {});
        }, Math.min(8000, Math.max(200, (deadline - Date.now()) / 3)));
      };
      scheduleHeartbeat();
      while (!signal.aborted) {
        dirty = false;
        const state = runtime.cloudRunState(run.id);
        if (!state) return;
        if (lastStatus !== state.status) {
          const parsed = HyperCloudText.safeParse(state.result);
          const result = run.roomId && state.status === 'succeeded' && parsed.success ? parsed.data : undefined;
          const status = run.roomId && state.status === 'succeeded' && !result ? 'failed' : state.status;
          await this.client.ask({ type: 'report_run', ...credentials, status,
            progress: status === 'succeeded' ? 100 : status === 'running' ? 10 : undefined, result }, 'run_reported');
          lastStatus = status;
        }
        if (terminal.has(lastStatus)) {
          if (!run.roomId && lastStatus === 'succeeded') runtime.deliverCloudResult(run.id, grant.prompt);
          runtime.discardCloudApprovals(run.id);
          this.journal.remove(identity, run.id);
          return;
        }
        signal.throwIfAborted();
        if (lastStatus === 'running' && !dirty) runtime.resumeCloudRun(run.id, context);
        if (!dirty) await new Promise<void>(resolve => { wake = resolve; });
        wake = undefined;
      }
    } catch (error) {
      if (error instanceof HyperCloudError && revoked.has(error.code)) {
        runtime.discardCloudApprovals(run.id);
        this.journal.remove(identity, run.id);
      } else if (!signal.aborted && !(error instanceof HyperCloudError) && !(grant.started && !runtime.cloudRunState(run.id))) {
        await this.client.ask({ type: 'report_run', ...credentials, status: 'failed' }, 'run_reported');
        runtime.discardCloudApprovals(run.id);
        this.journal.remove(identity, run.id);
      }
    } finally {
      controller.abort();
      clearTimeout(heartbeat);
      clearTimeout(leaseTimer);
      runtime.events.off('event', onRuntimeEvent);
    }
  }
}
