import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import {
  HyperCloudEvent, HyperCloudRestResponse as Response, HyperCloudWsRequest, HyperCloudWsResponse,
  type HyperCloudContext, type HyperCloudDesktopEvent, type HyperCloudWorkspace,
} from '@shared/HyperCloud';
import type { HyperCloudSession } from './HyperCloudSession';

type Command = Exclude<HyperCloudWsRequest, { type: 'auth' }>;
type Request = Command extends infer T ? T extends Command ? Omit<T, 'requestId'> : never : never;
type ReplyType = Exclude<HyperCloudWsResponse, HyperCloudEvent>['type'];
type Subscription = { workspaceId: string; roomId: string; afterSeq: number };

export class HyperCloudError extends Error {
  constructor(readonly code: string, readonly status?: number) { super(code); }
}

export class HyperCloudClient {
  private origin: string | null = null;
  private session: HyperCloudSession | null = null;
  private workspaces: HyperCloudWorkspace[] = [];
  private socket?: WebSocket;
  private authenticated = false;
  private connected = false;
  private retry?: NodeJS.Timeout;
  private keepAlive?: NodeJS.Timeout;
  private nextRetry = 300;
  private generation = 0;
  private sessionTransitions = 0;
  private syncing?: Promise<void>;
  private lifetime = new AbortController();
  private subscription?: Subscription;
  private readonly pending = new Map<string, { resolve: (value: HyperCloudWsResponse) => void; reject: (error: Error) => void }>();
  private readonly listeners = new Set<(event: HyperCloudDesktopEvent) => void>();
  private readonly tick = setInterval(() => { void this.refresh(); }, 4000);

  constructor(private readonly options: {
    readSession(): Promise<HyperCloudSession | null>;
    readWorkspaces(): Promise<HyperCloudWorkspace[]>;
    fetch: typeof fetch;
    workerId: string;
  }) {}

  onEvent(listener: (event: HyperCloudDesktopEvent) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit(event: HyperCloudDesktopEvent) {
    for (const listener of this.listeners) listener(event);
  }

  identity() {
    const { userId, accountId } = this.session ?? {};
    return this.origin && userId && accountId ? { origin: this.origin, userId, accountId } : null;
  }

  context(): HyperCloudContext {
    return {
      status: !this.session ? 'unavailable' : this.connected ? 'connected' : this.retry ? 'offline' : 'connecting',
      userId: this.session?.userId ?? null,
      workspaces: this.workspaces,
    };
  }

  setServer(origin: string | null) {
    this.invalidate();
    this.origin = origin;
    if (origin) void this.refresh();
  }

  invalidate() {
    this.generation++;
    this.syncing = undefined;
    this.subscription = undefined;
    this.workspaces = [];
    this.setSession(null);
  }

  beginSessionTransition() {
    this.sessionTransitions++;
    this.invalidate();
    return () => {
      this.sessionTransitions--;
      void this.refresh();
    };
  }

  stop() {
    clearInterval(this.tick);
    this.setServer(null);
  }

  refresh() {
    if (!this.origin || this.sessionTransitions > 0) return Promise.resolve();
    if (this.syncing) return this.syncing;
    const generation = this.generation;
    const syncing = this.options.readSession().then(session => {
      if (generation !== this.generation) return;
      if (session?.token !== this.session?.token) this.setSession(session);
    }).catch(() => {
      if (generation === this.generation) this.setSession(null);
    }).finally(() => { if (this.syncing === syncing) this.syncing = undefined; });
    this.syncing = syncing;
    return syncing;
  }

  async loadWorkspaces() {
    if (!this.session) return this.workspaces;
    const owner = this.session;
    const workspaces = await this.options.readWorkspaces();
    if (this.session?.userId === owner.userId && JSON.stringify(this.workspaces) !== JSON.stringify(workspaces)) {
      this.workspaces = workspaces;
      this.emit({ type: 'workspaces_changed' });
    }
    return this.workspaces;
  }

  private setSession(session: HyperCloudSession | null) {
    if (!session || this.session?.userId !== session.userId) {
      this.subscription = undefined;
      this.workspaces = [];
    }
    this.session = session;
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.disconnect();
    this.nextRetry = 300;
    if (session) this.connect();
    this.emit({ type: 'connection' });
  }

  private disconnect() {
    const socket = this.socket;
    this.socket = undefined;
    this.authenticated = false;
    this.connected = false;
    clearTimeout(this.retry);
    this.retry = undefined;
    clearTimeout(this.keepAlive);
    socket?.terminate();
    for (const request of this.pending.values()) request.reject(new HyperCloudError('offline'));
    this.pending.clear();
  }

  private watchSocket(socket: WebSocket) {
    clearTimeout(this.keepAlive);
    this.keepAlive = setTimeout(() => {
      if (this.socket === socket) socket.terminate();
    }, 17_000);
  }

  private connect() {
    const session = this.session;
    if (!session || !this.origin) return;
    if (session.expiresAt <= Date.now()) { this.setSession(null); return; }
    this.retry = undefined;
    const address = new URL('/hypercloud/ws', this.origin);
    address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(address, 'hypercloud.v1', { handshakeTimeout: 7000, maxPayload: 512 * 1024 });
    this.socket = socket;
    this.watchSocket(socket);
    socket.on('open', () => socket.send(JSON.stringify({ type: 'auth', token: session.token })));
    socket.on('error', () => socket.terminate());
    socket.on('ping', () => this.watchSocket(socket));
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.disconnect();
      this.retry = setTimeout(() => this.connect(), this.nextRetry + Math.floor(Math.random() * 200));
      this.nextRetry = Math.min(this.nextRetry * 2, 15_000);
      this.emit({ type: 'connection' });
    });
    socket.on('message', (raw, binary) => {
      if (this.socket !== socket) return;
      try {
        if (binary) throw new Error('Invalid frame');
        this.receive(socket, session, HyperCloudWsResponse.parse(JSON.parse(raw.toString())));
      } catch {
        socket.terminate();
      }
    });
  }

  private receive(socket: WebSocket, session: HyperCloudSession, frame: HyperCloudWsResponse) {
    if (frame.type === 'authenticated') {
      if (frame.userId !== session.userId || this.authenticated) return socket.terminate();
      this.authenticated = true;
      void this.ask({ type: 'register_worker', workerId: this.options.workerId }, 'worker_registered').then(() => {
        if (this.socket !== socket) return;
        this.connected = true;
        this.nextRetry = 300;
        void this.restore(socket);
      }).catch(() => socket.terminate());
      return;
    }
    if ('requestId' in frame && frame.requestId) {
      const waiting = this.pending.get(frame.requestId);
      if (frame.type === 'error') waiting?.reject(new HyperCloudError(frame.error));
      else waiting?.resolve(frame);
      return;
    }
    const event = HyperCloudEvent.safeParse(frame);
    if (!event.success) return;
    const sub = this.subscription;
    const value = event.data;
    if (value.type === 'message' && sub?.roomId === value.message.roomId) sub.afterSeq = value.message.seq;
    if (value.type === 'access_revoked' && sub?.roomId === value.roomId) this.subscription = undefined;
    this.emit(value);
  }

  ask<T extends ReplyType>(input: Request, type: T): Promise<Extract<HyperCloudWsResponse, { type: T }>> {
    const socket = this.socket;
    if (!this.authenticated || socket?.readyState !== WebSocket.OPEN) return Promise.reject(new HyperCloudError('offline'));
    const requestId = randomUUID();
    const frame = JSON.stringify(HyperCloudWsRequest.parse({ ...input, requestId }));
    let timer: NodeJS.Timeout;
    return new Promise<HyperCloudWsResponse>((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new HyperCloudError('timed_out'));
        socket.terminate();
      }, 7000);
      this.pending.set(requestId, { resolve, reject });
      socket.send(frame, error => { if (error) reject(new HyperCloudError('offline')); });
    }).then(reply => {
      if (reply.type !== type) throw new HyperCloudError('invalid_response');
      return reply as Extract<HyperCloudWsResponse, { type: T }>;
    }).finally(() => {
      clearTimeout(timer);
      this.pending.delete(requestId);
    });
  }

  async subscribe(subscription: Subscription) {
    const old = this.subscription;
    this.subscription = subscription;
    if (old && old.roomId !== subscription.roomId) await this.unfollow(old);
    // A room that opens without its live feed must say so rather than look current.
    if (this.connected && this.subscription === subscription && !await this.follow(subscription)) {
      throw new HyperCloudError('live_updates_unavailable');
    }
  }

  async unsubscribe(key: Omit<Subscription, 'afterSeq'>) {
    if (this.subscription?.roomId !== key.roomId || this.subscription.workspaceId !== key.workspaceId) return;
    this.subscription = undefined;
    await this.unfollow(key);
  }

  private async unfollow(key: Omit<Subscription, 'afterSeq'>) {
    if (!this.connected) return;
    await this.ask({ type: 'unsubscribe', workspaceId: key.workspaceId, roomId: key.roomId }, 'unsubscribed').catch(() => {});
  }

  /**
   * Restores the room feed after a reconnect and announces the connection once it is live, so room refreshes
   * cannot miss updates. Transient failures are retried while this socket lives; each success announces again.
   */
  private async restore(socket: WebSocket) {
    const subscription = this.subscription;
    for (let delay = 1000, first = true; ; delay = Math.min(delay * 2, 15_000), first = false) {
      const live = !subscription || await this.follow(subscription);
      if (this.socket !== socket) return;
      if (live || first) this.emit({ type: 'connection' });
      if (live || this.subscription !== subscription) return;
      await new Promise(resolve => setTimeout(resolve, delay));
      if (this.socket !== socket || this.subscription !== subscription) return;
    }
  }

  private async follow(subscription: Subscription) {
    try {
      await this.ask({ type: 'subscribe', ...subscription }, 'subscribed');
      return true;
    } catch (error) {
      if (error instanceof HyperCloudError && ['not_found', 'workspace_access_denied'].includes(error.code)
          && this.subscription === subscription) {
        this.subscription = undefined;
        this.emit({ type: 'access_revoked', workspaceId: subscription.workspaceId, roomId: subscription.roomId });
      }
      return false;
    }
  }

  async rest<T extends keyof typeof Response>(workspaceId: string, path: string, schema: T, method?: string, body?: unknown, signal?: AbortSignal): Promise<ReturnType<(typeof Response)[T]['parse']>>;
  async rest(workspaceId: string, path: string, schema: null, method: 'DELETE'): Promise<void>;
  async rest(workspaceId: string, path: string, schema: keyof typeof Response | null, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<unknown> {
    const session = this.session;
    if (!session || !this.origin) throw new HyperCloudError('sign_in_required');
    let response: Response;
    try {
      response = await this.options.fetch(new URL('/hypercloud/api/v1/workspaces/' + workspaceId + path, this.origin), {
        method, redirect: 'error',
        signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(10_000), ...(signal ? [signal] : [])]),
        headers: { authorization: 'Bearer ' + session.token, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new HyperCloudError('offline');
    }
    if (this.session !== session) throw new HyperCloudError('offline');
    if (!response.ok) {
      const error = Response.error.safeParse(await response.json().catch(() => null));
      throw new HyperCloudError(error.success ? error.data.error : 'service_unavailable', response.status);
    }
    if (schema) {
      const data = Response[schema].parse(await response.json());
      if (this.session !== session) throw new HyperCloudError('offline');
      return data;
    }
  }
}
