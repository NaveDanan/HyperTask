import { EventEmitter } from 'node:events';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { streamHyperAppOpenCode as stream } from './HyperAppOpenCode';

const model = 'opencode/test-model';
const streamHyperAppOpenCode = (text: string, emit: (text: string) => void, signal: AbortSignal, effort: 'xhigh' | 'low' = 'xhigh') =>
  stream(model, text, emit, signal, effort);

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn }));
afterEach(() => { spawn.mockReset(); vi.unstubAllEnvs(); });

const policy = vi.hoisted(() => ({
  windows: vi.fn(async () => ({ exitCode: 0, stdout: 'clear' })),
  stat: vi.fn(async (): Promise<unknown> => { throw Object.assign(new Error(), { code: 'ENOENT' }); }),
}));
vi.mock('./powershell', () => ({ runPowerShell: policy.windows }));
vi.mock('node:fs/promises', async importOriginal => ({ ...await importOriginal<typeof import('node:fs/promises')>(), lstat: policy.stat }));

it.each(['present', 'unreadable'])('refuses to launch OpenCode when machine policy is %s', async condition => {
  if (condition === 'present') {
    policy.windows.mockResolvedValueOnce({ exitCode: 1, stdout: '' });
    policy.stat.mockResolvedValueOnce({});
  } else {
    policy.windows.mockRejectedValueOnce(new Error('access denied'));
    policy.stat.mockRejectedValueOnce(Object.assign(new Error(), { code: 'EACCES' }));
  }
  await expect(streamHyperAppOpenCode('private', vi.fn(), new AbortController().signal)).rejects.toThrow('administrator');
  expect(spawn).not.toHaveBeenCalled();
});

/** Exercise the ACP handshake, including arbitrary pipe boundaries and server-initiated requests. */
function agent(answer: (send: (message: object) => void) => void, effort = 'xhigh') {
  const requests: { id: string; method: string; params: Record<string, unknown>; result?: unknown }[] = [];
  const stdout = new PassThrough();
  const child = new EventEmitter();
  const send = (message: object) => {
    const data = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    stdout.write(data.subarray(0, 13));
    stdout.write(data.subarray(13));
  };
  const stdin = new Writable({
    write(data, _, done) {
      const msg = JSON.parse(data.toString());
      requests.push(msg);
      queueMicrotask(() => {
        const id = msg.id;
        if (msg.method === 'session/new') send({ id, result: { sessionId: 'test' } });
        else if (msg.method === 'session/set_config_option') send({ id, result: { configOptions: [
          { id: 'model', currentValue: model },
          { id: 'effort', currentValue: effort },
          { id: 'mode', currentValue: 'hyperapp' },
        ] } });
        else if (msg.method === 'session/prompt') answer(send);
        else if (msg.method && msg.id) send({ id, result: {} });
      });
      done();
    },
    final(done) {
      stdout.end();
      queueMicrotask(() => child.emit('close', 0));
      done();
    },
  });
  spawn.mockImplementationOnce((_bin, _args, options) => {
    const config = JSON.parse(options.env.OPENCODE_CONFIG_CONTENT);
    expect(config.agent.hyperapp.permission).toEqual({ '*': 'deny', read: { '*': 'deny', 'opencode.json': 'ask' } });
    return Object.assign(child, { stdout, stdin, kill: vi.fn() });
  });
  return requests;
}

const chunk = (text: string, sessionId = 'test', sessionUpdate = 'agent_message_chunk') => ({
  method: 'session/update', params: { sessionId, update: { sessionUpdate, content: { type: 'text', text } } },
});

it('selects Extra High before sending text and streams only answers from this session', async () => {
  const received: string[] = [];
  const requests = agent(send => {
    send(chunk('unrelated', 'other'));
    send(chunk('private', 'test', 'agent_thought_chunk'));
    send(chunk('root = '));
    send(chunk('HyperApp()'));
    send({ id: 'build', result: { stopReason: 'end_turn' } });
  });
  const prompt = 'Return "text"\n& exit';
  await streamHyperAppOpenCode(prompt, t => received.push(t), new AbortController().signal);
  expect(spawn).toHaveBeenCalledWith(expect.any(String), ['acp'], expect.objectContaining({ windowsHide: true }));
  expect(requests.slice(2, 5).map(r => r.params)).toEqual([
    { sessionId: 'test', configId: 'model', value: model },
    { sessionId: 'test', configId: 'effort', value: 'xhigh' },
    { sessionId: 'test', prompt: [{ type: 'text', text: prompt }] },
  ]);
  expect(received).toEqual(['root = ', 'HyperApp()']);
  expect(requests.at(-1)?.method).toBe('session/delete');
});

it('passes a selected effort through the ACP handshake', async () => {
  const requests = agent(send => {
    send(chunk('root = HyperApp()'));
    send({ id: 'build', result: { stopReason: 'end_turn' } });
  }, 'low');
  await streamHyperAppOpenCode('build', vi.fn(), new AbortController().signal, 'low');
  expect(requests.find(r => r.params?.configId === 'effort')?.params.value).toBe('low');
});

it('withholds the prompt when OpenCode silently drops the requested effort', async () => {
  const requests = agent(() => {}, 'default');
  await expect(streamHyperAppOpenCode('private', vi.fn(), new AbortController().signal)).rejects.toThrow('Extra High');
  expect(requests.map(r => r.method)).not.toContain('session/prompt');
});

it('refuses permission requests even if their IDs coincide with a pending client request', async () => {
  const requests = agent(send => send({ id: 'build', method: 'session/request_permission', params: {} }));
  await expect(streamHyperAppOpenCode('test', vi.fn(), new AbortController().signal)).rejects.toThrow('cannot access');
  expect(requests[5]?.result).toEqual({ outcome: { outcome: 'cancelled' } });
});

it('cancels the session and stops publishing queued text when aborted', async () => {
  const controller = new AbortController();
  const requests = agent(send => {
    send(chunk('first'));
    send(chunk('late'));
  });
  const receive = vi.fn(() => controller.abort());
  await expect(streamHyperAppOpenCode('test', receive, controller.signal)).rejects.toThrow('cancelled');
  expect(receive).toHaveBeenCalledTimes(1);
  expect(requests.slice(-2).map(r => r.method)).toEqual(['session/cancel', 'session/delete']);
});

it('refuses a model change mid-stream before publishing any further text', async () => {
  const receive = vi.fn();
  agent(send => {
    send({ method: 'session/update', params: { sessionId: 'test', update: {
      sessionUpdate: 'config_option_update', configOptions: [{ id: 'model', currentValue: 'other/model' }],
    } } });
    send(chunk('unexpected'));
  });
  await expect(streamHyperAppOpenCode('test', receive, new AbortController().signal)).rejects.toThrow('Extra High');
  expect(receive).not.toHaveBeenCalled();
});

it('reports a free tier limit without showing raw provider errors', async () => {
  agent(send => send({ id: 'build', error: { message: 'private', data: { status: 429 } } }));
  await expect(streamHyperAppOpenCode('test', vi.fn(), new AbortController().signal)).rejects.toThrow(/^OpenCode Free usage limit reached\. Please try again later\.$/);
});

it('isolates OpenCode profile, plugins, MCP and service paths from the user environment', async () => {
  for (const key of ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG_CONTENT', 'OPENCODE_SERVER_URL', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'HOME', 'USERPROFILE', 'NODE_OPTIONS']) {
    vi.stubEnv(key, 'unrelated-user-profile');
  }
  const requests = agent(send => {
    send(chunk('app'));
    send({ id: 'build', result: { stopReason: 'end_turn' } });
  });
  await streamHyperAppOpenCode('test', vi.fn(), new AbortController().signal);
  const { env, cwd } = spawn.mock.calls[0]![2];
  expect(JSON.stringify(env)).not.toContain('unrelated-user-profile');
  expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe('1');
  expect(requests[1]?.params).toEqual({ cwd, mcpServers: [] });
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR', 'TEMP', 'TMP', 'TMPDIR']) {
    expect(env[key] === cwd || path.dirname(env[key]) === cwd).toBe(true);
  }
});
