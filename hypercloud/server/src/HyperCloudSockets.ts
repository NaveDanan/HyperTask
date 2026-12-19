import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { Pool } from 'pg';
import { WebSocket, WebSocketServer } from 'ws';
import type { RawData } from 'ws';
import { HyperCloudConflict, HyperCloudFault, HyperCloudUnauthorized, verifyHyperCloudToken } from './HyperCloudAuth.js';
import type { HyperCloudIdentity, HyperCloudMembership } from './HyperCloudAuth.js';
import { hyperCloudTransaction, one } from './HyperCloudDatabase.js';
import { asHyperCloudFault, hyperCloudWs, maxHyperCloudBody, parseHyperCloudInput } from './HyperCloudHttp.js';
import type { HyperCloudRateLimit } from './HyperCloudHttp.js';
import { HyperCloudWsRequest } from './HyperCloudProtocol.js';
import type { HyperCloudEvent, HyperCloudWsResponse } from './HyperCloudProtocol.js';
import { findHyperCloudRoom, listHyperCloudBots, readHyperCloudHistory, requireHyperCloudRoom } from './HyperCloudRooms.js';
import type { HyperCloudRoomKey } from './HyperCloudRooms.js';
import type { HyperCloudWorkers, HyperCloudWorkerSession } from './HyperCloudWorkers.js';

interface Subscription extends HyperCloudRoomKey {
  afterSeq: number;
  lastPresence: string;
}

interface SocketState {
  ws: WebSocket;
  identity?: HyperCloudIdentity;
  worker?: HyperCloudWorkerSession;
  cursor: string;
  subscriptions: Map<string, Subscription>;
  pending: number;
  deliveryRequested: boolean;
  deliveryQueued: boolean;
  pingQueued: boolean;
  jobs: Promise<void>;
  pong: boolean;
  nextPing: number;
  authTimer: NodeJS.Timeout;
}

interface SocketServices {
  pool: Pool;
  membership: HyperCloudMembership;
  rate: HyperCloudRateLimit;
  workers: HyperCloudWorkers;
  jwtSecret: string;
}

export class HyperCloudSockets {
  private readonly server = new WebSocketServer({
    noServer: true, maxPayload: maxHyperCloudBody, perMessageDeflate: false,
    handleProtocols: protocols => protocols.has('hypercloud.v1') ? 'hypercloud.v1' : false,
  });
  private readonly states = new Set<SocketState>();
  private readonly disconnects = new Set<Promise<void>>();
  private readonly userSockets = new Map<string, number>();

  constructor(http: Server, private readonly services: SocketServices) {
    http.on('upgrade', (req, socket, head) => {
      if (req.url !== hyperCloudWs || this.states.size >= 512) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      this.server.handleUpgrade(req, socket, head, ws => this.connect(ws));
    });
  }

  private send(state: SocketState, response: HyperCloudWsResponse) {
    if (state.ws.readyState !== WebSocket.OPEN) return;
    if (state.ws.bufferedAmount > 512 * 1024) return state.ws.terminate();
    state.ws.send(JSON.stringify(response));
  }

  private enqueue(state: SocketState, job: () => Promise<void>) {
    if (state.pending >= 16) return state.ws.close(1008, 'too_many_pending_requests');
    state.pending++;
    state.jobs = state.jobs.then(async () => {
      if (state.ws.readyState === WebSocket.OPEN) await job();
    }).catch(error => {
      asHyperCloudFault(error, 'websocket_poll_error');
      state.ws.close(1011, 'temporarily_unavailable');
    }).finally(() => {
      state.pending--;
      if (state.deliveryRequested) this.wake(state);
    });
  }

  private connect(ws: WebSocket) {
    const state: SocketState = {
      ws, jobs: Promise.resolve(), pending: 0, subscriptions: new Map(), cursor: '0',
      deliveryRequested: false, deliveryQueued: false, pingQueued: false,
      pong: true, nextPing: Date.now() + 5000,
      authTimer: setTimeout(() => ws.close(1008, 'authentication_required'), 5000),
    };
    this.states.add(state);
    ws.on('error', () => ws.terminate());
    ws.on('pong', () => { state.pong = true; });
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return ws.close(1003, 'json_required');
      this.enqueue(state, () => this.receive(state, raw));
    });
    ws.on('close', () => {
      clearTimeout(state.authTimer);
      this.states.delete(state);
      const disconnect = state.jobs.then(async () => {
        if (state.identity) {
          const userId = state.identity.userId;
          const count = this.userSockets.get(userId) ?? 0;
          if (count <= 1) this.userSockets.delete(userId);
          else this.userSockets.set(userId, count - 1);
        }
        if (state.worker) await this.services.workers.disconnect(state.worker);
      }).catch(error => { asHyperCloudFault(error, 'worker_disconnect_error'); });
      this.disconnects.add(disconnect);
      void disconnect.finally(() => this.disconnects.delete(disconnect));
    });
  }

  private async head() {
    return (await one<{ head: string }>(this.services.pool, 'SELECT COALESCE(max(id), 0)::text AS head FROM hypercloud.events'))!.head;
  }

  private async receive(state: SocketState, raw: RawData) {
    let requestId: string | undefined;
    try {
      let payload: unknown;
      try {
        payload = JSON.parse(raw.toString());
      } catch {
        throw new HyperCloudFault(400, 'invalid_json');
      }
      const input = parseHyperCloudInput(HyperCloudWsRequest, payload);
      if (!state.identity) {
        if (input.type !== 'auth') throw HyperCloudUnauthorized();
        const identity = verifyHyperCloudToken(input.token, this.services.jwtSecret);
        this.services.rate.check(identity.userId);
        const count = this.userSockets.get(identity.userId) ?? 0;
        if (count >= 8) throw new HyperCloudFault(429, 'too_many_connections');
        this.userSockets.set(identity.userId, count + 1);
        state.identity = identity;
        state.cursor = await this.head();
        clearTimeout(state.authTimer);
        return this.send(state, {
          type: 'authenticated', userId: identity.userId, expiresAt: new Date(identity.expiresAt).toISOString(),
        });
      }
      const identity = state.identity;
      if (input.type === 'auth') throw HyperCloudConflict('already_authenticated');
      requestId = input.requestId;
      if (identity.expiresAt <= Date.now()) throw HyperCloudUnauthorized();
      this.services.rate.check(identity.userId);
      if (input.type === 'unsubscribe') {
        const subscription = state.subscriptions.get(input.roomId);
        if (subscription?.workspaceId === input.workspaceId) state.subscriptions.delete(input.roomId);
        return this.send(state, { type: 'unsubscribed', requestId });
      }
      if (input.type === 'register_worker') {
        if (state.worker && state.worker.workerId !== input.workerId) throw HyperCloudConflict('worker_already_registered');
        if (!state.worker) {
          const worker = { userId: identity.userId, workerId: input.workerId, sessionId: randomUUID() };
          await this.services.workers.register(worker);
          state.worker = worker;
        }
        return this.send(state, { type: 'worker_registered', requestId, workerId: input.workerId });
      }
      if (input.type === 'subscribe') {
        if (!state.subscriptions.has(input.roomId) && state.subscriptions.size >= 32) {
          throw new HyperCloudFault(429, 'too_many_subscriptions');
        }
        await this.services.membership.require(identity, input.workspaceId, true);
        const { seq } = await requireHyperCloudRoom(this.services.pool, { ...input, userId: identity.userId });
        const currentSeq = Number(seq);
        if (input.afterSeq > currentSeq) throw new HyperCloudFault(400, 'invalid_sequence_cursor');
        state.subscriptions.set(input.roomId, {
          workspaceId: input.workspaceId, roomId: input.roomId, afterSeq: input.afterSeq, lastPresence: '',
        });
        this.send(state, { type: 'subscribed', requestId, currentSeq });
        this.wake(state);
        return;
      }
      if (input.type === 'typing') {
        const subscription = state.subscriptions.get(input.roomId);
        if (!subscription || subscription.workspaceId !== input.workspaceId) {
          throw HyperCloudConflict('not_subscribed');
        }
        const room = await findHyperCloudRoom(this.services.pool, {
          workspaceId: input.workspaceId, roomId: input.roomId, userId: identity.userId,
        });
        if (!room) {
          state.subscriptions.delete(input.roomId);
          this.send(state, { type: 'access_revoked', workspaceId: input.workspaceId, roomId: input.roomId });
          return;
        }
        const event: HyperCloudEvent = {
          type: 'typing',
          workspaceId: input.workspaceId,
          roomId: input.roomId,
          userId: identity.userId,
          typing: input.typing,
        };
        for (const other of this.states) {
          if (other === state || !other.identity) continue;
          if (other.subscriptions.get(input.roomId)?.workspaceId === input.workspaceId) {
            this.send(other, event);
          }
        }
        return;
      }

      if (!state.worker) throw HyperCloudConflict('worker_registration_required');
      await this.services.membership.require(identity, input.workspaceId, true);
      switch (input.type) {
        case 'list_runs':
          return this.send(state, { type: 'runs', requestId, runs: await this.services.workers.list(state.worker, input.workspaceId) });
        case 'claim_run':
          return this.send(state, { type: 'run_claimed', requestId, grant: await this.services.workers.claim(state.worker, input) });
        case 'heartbeat':
          return this.send(state, { type: 'lease_extended', requestId, leaseUntil: await this.services.workers.heartbeat(state.worker, input) });
        case 'report_run':
          return this.send(state, { type: 'run_reported', requestId, run: await this.services.workers.report(state.worker, input) });
      }
    } catch (error) {
      const fault = asHyperCloudFault(error, 'websocket_request_error');
      this.send(state, { type: 'error', requestId, error: fault.code });
      if (!state.identity || fault.status === 401) state.ws.close(1008, fault.code);
    }
  }

  catchUp() {
    for (const state of this.states) this.wake(state);
  }

  private wake(state: SocketState) {
    if (!state.identity || state.ws.readyState !== WebSocket.OPEN) return;
    state.deliveryRequested = true;
    if (state.deliveryQueued || state.pending >= 16) return;
    state.deliveryQueued = true;
    this.enqueue(state, async () => {
      state.deliveryRequested = false;
      try {
        await this.deliver(state);
      } finally {
        state.deliveryQueued = false;
      }
    });
  }

  keepAlive() {
    for (const state of this.states) {
      if (!state.identity) continue;
      if (state.identity.expiresAt <= Date.now()) state.ws.close(1008, 'token_expired');
      else if (Date.now() >= state.nextPing && !state.pingQueued && state.pending < 16) {
        // Queued behind deliveries so a busy room cannot starve pings and worker renewal.
        state.pingQueued = true;
        this.enqueue(state, () => this.ping(state).finally(() => { state.pingQueued = false; }));
      }
    }
  }

  private async ping(state: SocketState) {
    if (!state.pong) return state.ws.terminate();
    if (state.worker && !await this.services.workers.refresh(state.worker)) return state.ws.close(1008, 'worker_session_replaced');
    state.pong = false;
    state.ws.ping();
    state.nextPing = Date.now() + 5000;
  }

  private async deliver(state: SocketState) {
    const identity = state.identity!;
    if (identity.expiresAt <= Date.now()) return state.ws.close(1008, 'token_expired');
    const head = await this.head();
    for (const subscription of state.subscriptions.values()) {
      const data = await hyperCloudTransaction(this.services.pool, async ({ db }) => {
        const room = await findHyperCloudRoom(db, { ...subscription, userId: identity.userId }, 'read');
        if (!room) return undefined;
        const bots = await listHyperCloudBots(db, subscription);
        const history = subscription.afterSeq < Number(room.seq)
          ? await readHyperCloudHistory(db, subscription.roomId, { afterSeq: subscription.afterSeq, limit: 50 })
          : undefined;
        return { bots, history };
      });
      const { workspaceId, roomId } = subscription;
      if (!data) {
        state.subscriptions.delete(roomId);
        this.send(state, { type: 'access_revoked', workspaceId, roomId });
        continue;
      }
      const presence = JSON.stringify(data.bots);
      if (presence !== subscription.lastPresence) {
        this.send(state, { type: 'presence', workspaceId, roomId, bots: data.bots });
        subscription.lastPresence = presence;
      }
      if (data.history?.hasMore) state.deliveryRequested = true;
      for (const message of data.history?.messages ?? []) {
        this.send(state, { type: 'message', workspaceId, message });
        subscription.afterSeq = message.seq;
      }
    }
    if (head === state.cursor) return;
    const { rows } = await this.services.pool.query<{ id: string; payload: HyperCloudEvent }>(`SELECT e.id, e.payload
      FROM hypercloud.events e WHERE id > $1 AND id <= $2
      AND (e.user_id = $3 OR (e.user_id IS NULL AND e.room_id = ANY($4::uuid[])))
      AND hypercloud.is_workspace_member(e.workspace_id, $3)
      AND (e.room_id IS NULL OR EXISTS (SELECT 1 FROM hypercloud.participants p WHERE p.room_id = e.room_id AND p.user_id = $3))
      ORDER BY id LIMIT 200`, [state.cursor, head, identity.userId, [...state.subscriptions.keys()]]);
    for (const row of rows) this.send(state, row.payload);
    state.cursor = rows.length === 200 ? rows[199].id : head;
    if (state.cursor !== head) state.deliveryRequested = true;
  }

  async close() {
    const sockets = [...this.states];
    await Promise.all(sockets.map(state => new Promise<void>(resolve => {
      state.ws.once('close', resolve);
      state.ws.terminate();
    })));
    this.server.close();
    await Promise.all(this.disconnects);
  }
}
