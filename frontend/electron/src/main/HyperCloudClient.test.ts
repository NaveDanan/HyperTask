import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { HyperCloudClient } from './HyperCloudClient';

const userId = randomUUID();
const room = { workspaceId: randomUUID(), roomId: randomUUID() };
const cleanup: (() => void)[] = [];
afterEach(() => { for (const step of cleanup.splice(0)) step(); });

async function until(check: () => boolean, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

describe('HyperCloudClient reconnect', () => {
  test('retries a room subscription that fails transiently while it is restored after a reconnect', async () => {
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    const sockets: WebSocket[] = [];
    const subscribes: ('subscribed' | 'error')[] = [];
    let failNextSubscribe = false;
    server.on('connection', socket => {
      sockets.push(socket);
      socket.on('message', raw => {
        const frame = JSON.parse(raw.toString()) as { type: string; requestId?: string; workerId?: string };
        const reply = (value: object) => socket.send(JSON.stringify(value));
        if (frame.type === 'auth') reply({ type: 'authenticated', userId, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
        if (frame.type === 'register_worker') reply({ type: 'worker_registered', requestId: frame.requestId, workerId: frame.workerId });
        if (frame.type === 'subscribe') {
          const outcome = failNextSubscribe ? 'error' : 'subscribed';
          failNextSubscribe = false;
          subscribes.push(outcome);
          reply(outcome === 'error'
            ? { type: 'error', requestId: frame.requestId, error: 'workspace_authority_unavailable' }
            : { type: 'subscribed', requestId: frame.requestId, currentSeq: 0 });
        }
      });
    });
    await new Promise(resolve => server.once('listening', resolve));
    const client = new HyperCloudClient({
      readSession: async () => ({ userId, accountId: '1', token: 'test-token', expiresAt: Date.now() + 3_600_000 }),
      readWorkspaces: async () => [],
      fetch,
      workerId: randomUUID(),
    });
    let connections = 0;
    client.onEvent(event => { if (event.type === 'connection' && client.context().status === 'connected') connections++; });
    cleanup.push(() => { client.stop(); server.close(); });

    client.setServer(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    await until(() => client.context().status === 'connected');
    await client.subscribe({ ...room, afterSeq: 0 });
    expect(subscribes).toEqual(['subscribed']);

    // The server restarts and its workspace authority is briefly unavailable during the restore.
    failNextSubscribe = true;
    const before = connections;
    sockets[0]!.terminate();
    await until(() => subscribes.length === 3);
    expect(subscribes).toEqual(['subscribed', 'error', 'subscribed']);
    // Announced once after the failed restore and again when the feed is live, so the room refreshes.
    await until(() => connections === before + 2);
  });
});

describe('HyperCloudClient subscribe', () => {
  test('reports a room whose live feed could not start instead of looking current', async () => {
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    server.on('connection', socket => {
      socket.on('message', raw => {
        const frame = JSON.parse(raw.toString()) as { type: string; requestId?: string; workerId?: string };
        const reply = (value: object) => socket.send(JSON.stringify(value));
        if (frame.type === 'auth') reply({ type: 'authenticated', userId, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
        if (frame.type === 'register_worker') reply({ type: 'worker_registered', requestId: frame.requestId, workerId: frame.workerId });
        if (frame.type === 'subscribe') reply({ type: 'error', requestId: frame.requestId, error: 'workspace_authority_unavailable' });
      });
    });
    await new Promise(resolve => server.once('listening', resolve));
    const client = new HyperCloudClient({
      readSession: async () => ({ userId, accountId: '1', token: 'test-token', expiresAt: Date.now() + 3_600_000 }),
      readWorkspaces: async () => [], fetch, workerId: randomUUID(),
    });
    cleanup.push(() => { client.stop(); server.close(); });
    client.setServer(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    await until(() => client.context().status === 'connected');
    await expect(client.subscribe({ ...room, afterSeq: 0 })).rejects.toMatchObject({ code: 'live_updates_unavailable' });
  });
});
