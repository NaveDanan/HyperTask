// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { z } from 'zod';
import type { HyperBotToolBroker } from './HyperBotToolBroker';

export const rpc = z.object({
  jsonrpc: z.literal('2.0'), id: z.union([z.string(), z.int()]).optional(), method: z.string().optional(),
  params: z.unknown().optional(), result: z.unknown().optional(), error: z.unknown().optional(),
});

export function send(output: Writable, fields: object) {
  const line = JSON.stringify({ jsonrpc: '2.0', ...fields }) + '\n';
  if (!output.writable || output.writableLength + Buffer.byteLength(line) > 256 * 1024) throw new Error('Bridge unavailable.');
  output.write(line);
}

/** ACP and MCP both use one UTF-8 JSON value per line. Bound even an unterminated frame. */
export async function* frames(input: Readable): AsyncGenerator<unknown> {
  let pending = '';
  input.setEncoding('utf8');
  for await (const chunk of input) {
    pending += chunk;
    let end: number;
    while ((end = pending.indexOf('\n')) >= 0) {
      if (end > 256 * 1024) throw new Error('Oversize bridge frame.');
      yield JSON.parse(pending.slice(0, end));
      pending = pending.slice(end + 1);
    }
    if (pending.length > 256 * 1024) throw new Error('Oversize bridge frame.');
  }
}

const protocolVersion = '2025-11-25';

/** Hermes 1.0.8 drops the discovery process before attaching the viewer. At prompt admission
 * it starts a second relay with the frozen spec. Neither process can be replaced in its phase. */
export async function openHyperHermesRelay(broker: HyperBotToolBroker, lifetime: AbortController) {
  const id = randomBytes(16).toString('hex');
  const token = randomBytes(32).toString('hex');
  const name = 'HyperTask-' + id;
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(tmpdir(), name);
  let executing = false;
  let listed = false;
  let peer: Socket | undefined;
  const stop = () => lifetime.abort();

  async function serve(socket: Socket) {
    let phase: 'auth' | 'initialize' | 'initialized' | 'ready' = 'auth';
    for await (const frame of frames(socket)) {
      if (socket !== peer) return;
      if (phase === 'auth') {
        if (frame !== token) return;
        phase = 'initialize';
        continue;
      }
      broker.check();
      const { method, id, params } = rpc.parse(frame);
      if (id === undefined) {
        if (method === 'notifications/initialized' && phase === 'initialized') phase = 'ready';
        continue;
      }
      const reply = (result: object) => send(socket, { id, result });
      if (method === 'initialize' && phase === 'initialize') {
        z.object({ protocolVersion: z.literal(protocolVersion) }).parse(params);
        reply({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'HyperTask', version: '1' } });
        phase = 'initialized';
      } else if (method === 'ping') reply({});
      else if (method === 'tools/list' && phase === 'ready') {
        reply({ tools: broker.list() });
        listed = true;
      } else if (method === 'tools/call' && listed) {
        const result = await broker.call(params).catch(() => ({
          isError: true, content: [{ type: 'text', text: 'Read refused.' }],
        }));
        broker.check();
        reply(result);
      } else {
        // Hermes 1.0.8 first tries server/discover and falls back to initialize on -32601.
        send(socket, { id, error: { code: -32601, message: 'Method unavailable.' } });
      }
    }
  }

  const server = createServer(socket => {
    if (peer || lifetime.signal.aborted) return socket.destroy();
    peer = socket;
    if (executing) server.close();
    const disconnected = () => {
      if (socket === peer && (executing || !listed)) stop();
    };
    socket.once('close', disconnected);
    socket.on('error', disconnected);
    void serve(socket).then(disconnected, disconnected);
  });
  lifetime.signal.throwIfAborted();
  lifetime.signal.addEventListener('abort', () => {
    server.close();
    peer?.destroy();
  }, { once: true });
  server.listen(path);
  await once(server, 'listening', { signal: lifetime.signal });
  return {
    start(sessionId: string) {
      if (executing || !listed) throw new Error('Missing MCP discovery.');
      broker.start(sessionId);
      const discovery = peer;
      peer = undefined;
      listed = false;
      executing = true;
      discovery?.destroy();
    },
    ready: () => executing && listed && !!peer?.writable,
    env: [{ name: 'HYPER_RELAY_ID', value: id }, { name: 'HYPER_RELAY_TOKEN', value: token }],
  };
}
