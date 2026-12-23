import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import type { HyperBotsUser } from './HyperBotsHub';
import { createHyperHermesDesktop } from './HyperHermesDesktop';

const owner = { key: 'a'.repeat(64), userId: '7' };
const other = { ...owner, key: 'b'.repeat(64) };
const model = 'nemotron-3.5-super-vl-free';
const env = {
  HYPER_HERMES_DESKTOP: '1', HYPER_HERMES_CONSENT: 'send-current-text-to-opencode-free',
  HYPER_HERMES_OWNER_KEY: owner.key, HYPER_HERMES_BOT_ID: 'trial-bot',
  HYPER_HERMES_SCRIPT: '/opt/worker script.py', HYPER_HERMES_BUNDLE: '/opt/trial bundle',
  SystemRoot: 'C:\\Windows', PATH: 'private', OPENCODE_API_KEY: 'private', WSLENV: 'OPENCODE_API_KEY',
};
const answer = { model, contextWindow: 1048576, text: 'こんにちは', inferenceMs: 1234, inputTokens: 30, outputTokens: 20 };
const localModel = 'gpt-4.1-2025-04-14';
const localEnv = {
  ...env, HYPER_HERMES_CONSENT: 'send-current-text-to-loopback', HYPER_HERMES_PYTHON: 'C:\\Python trial\\python.exe',
  HYPER_HERMES_SCRIPT: 'D:\\pilot\\HyperHermesWorker.py', HYPER_HERMES_KEY_FILE: 'D:\\private\\key file',
};
const unavailable = 'Hermes is unavailable.';
type Launch = NonNullable<NonNullable<Parameters<typeof createHyperHermesDesktop>[2]>['launch']>;

function fixture(reply: unknown = answer, exit = 0, platform: NodeJS.Platform = 'linux', config: NodeJS.ProcessEnv = env) {
  const identity = vi.fn<() => Promise<HyperBotsUser | null>>(async () => owner);
  const consent = vi.fn(async (_signal: AbortSignal, _model: string) => true);
  const stdin = new PassThrough(), kill = vi.fn(() => true);
  const launch = vi.fn<Launch>((_file, _args, options, done) => {
    options.signal!.addEventListener('abort', () => kill(), { once: true });
    if (reply !== null) queueMicrotask(() => done(exit ? Object.assign(new Error('private stderr'), { cmd: 'private path', code: exit }) : null,
      Buffer.isBuffer(reply) ? reply : Buffer.from(JSON.stringify(reply))));
    return { stdin, kill };
  });
  const desktop = createHyperHermesDesktop(identity, consent, { env: config, platform, launch })!;
  const { hermes } = desktop.forOwner(owner.key)!;
  const control = new AbortController();
  return { desktop, hermes, identity, consent, launch, control, stdin, kill, run: (text = 'test') => hermes.run(text, control.signal) };
}

afterEach(() => { vi.useRealTimers(); });

it('requires explicit deployment consent, one exact owner and bot, trusted paths and a supported platform', () => {
  const { identity, consent, launch, desktop, hermes } = fixture();
  const configure = (change: NodeJS.ProcessEnv, platform: NodeJS.Platform = 'linux') =>
    createHyperHermesDesktop(identity, consent, { env: { ...env, ...change }, platform, launch });
  for (const key of Object.keys(env).filter(name => name.startsWith('HYPER_'))) expect(configure({ [key]: undefined })).toBeUndefined();
  expect(configure({ HYPER_HERMES_CONSENT: '1' })).toBeUndefined();
  expect(configure({ HYPER_HERMES_OWNER_KEY: owner.key.slice(0, 32) })).toBeUndefined();
  expect(configure({ HYPER_HERMES_BOT_ID: 'one,two' })).toBeUndefined();
  for (const path of ['worker.py', 'C:\\worker.py', '/bad/../path', '/bad\npath']) {
    expect(configure({ HYPER_HERMES_SCRIPT: path })).toBeUndefined();
    expect(configure({ HYPER_HERMES_BUNDLE: path })).toBeUndefined();
  }
  expect(configure({}, 'darwin')).toBeUndefined();
  expect(configure({ SystemRoot: 'relative' }, 'win32')).toBeUndefined();
  expect(desktop.forOwner(other.key)).toBeUndefined();
  expect(hermes).toEqual({ botId: 'trial-bot', model, run: expect.any(Function) });
  expect(launch).not.toHaveBeenCalled();
});

it.each(['linux', 'win32'] as const)('runs only the fixed %s launcher with a clean environment and one JSON request at EOF', async platform => {
  const f = fixture({ ...answer, contextWindow: 120000 }, 0, platform);
  const text = '😀'.repeat(3990) + '\n"$HOME"';
  await expect(f.run(text)).resolves.toBe(answer.text);
  expect(f.identity).toHaveBeenCalledTimes(3);
  expect(f.consent).toHaveBeenCalledTimes(1);
  expect(f.consent).toHaveBeenCalledWith(expect.any(AbortSignal), model);
  const [file, args, options] = f.launch.mock.calls[0]!;
  const python = '/usr/bin/python3', flags = ['-I', '-B', env.HYPER_HERMES_SCRIPT, '--bundle', env.HYPER_HERMES_BUNDLE];
  expect([file, ...args]).toEqual(platform === 'linux' ? [python, ...flags] :
    ['C:\\Windows\\System32\\wsl.exe', '--distribution', 'Ubuntu', '--exec', python, ...flags]);
  expect(options).toMatchObject({ shell: false, windowsHide: true, encoding: 'buffer', maxBuffer: 131072, killSignal: 'SIGKILL' });
  expect(options.env).toEqual(platform === 'linux' ? { LANG: 'C.UTF-8' } : { SystemRoot: env.SystemRoot });
  expect(f.stdin.writableEnded).toBe(true);
  expect(f.stdin.read()).toEqual(Buffer.from(JSON.stringify({ text, model })));
});

it.each(['linux', 'win32'] as const)('uses the %s host interpreter and passes only the key file path for explicit loopback consent', async platform => {
  const config = platform === 'win32' ? localEnv :
    { ...localEnv, HYPER_HERMES_SCRIPT: '/opt/HyperHermesWorker.py', HYPER_HERMES_KEY_FILE: '/private/key file' };
  const f = fixture({ ...answer, model: localModel }, 0, platform, config);
  expect(f.hermes.model).toBe(localModel);
  await expect(f.run()).resolves.toBe(answer.text);
  expect(f.consent).toHaveBeenCalledWith(expect.any(AbortSignal), localModel);
  const [file, args, options] = f.launch.mock.calls[0]!;
  expect(file).toBe(platform === 'win32' ? config.HYPER_HERMES_PYTHON : '/usr/bin/python3');
  expect(args).toEqual(['-I', '-B', config.HYPER_HERMES_SCRIPT, '--bundle', env.HYPER_HERMES_BUNDLE, '--loopback-key-file', config.HYPER_HERMES_KEY_FILE]);
  expect(options.env).toEqual(platform === 'linux' ? { LANG: 'C.UTF-8' } : { SystemRoot: env.SystemRoot });
  expect(f.stdin.read()).toEqual(Buffer.from(JSON.stringify({ text: 'test', model: localModel })));
  const wrong = fixture(answer, 0, platform, config);
  await expect(wrong.run()).rejects.toThrow(unavailable);
  expect(wrong.launch).toHaveBeenCalledOnce();
});

it('rejects incomplete or mixed loopback paths and never upgrades OpenCode consent to use a key', async () => {
  const { identity, consent, launch } = fixture();
  for (const change of [
    { HYPER_HERMES_PYTHON: undefined }, { HYPER_HERMES_PYTHON: 'python.exe' }, { HYPER_HERMES_PYTHON: 'C:\\bin\\cmd.exe' },
    { HYPER_HERMES_KEY_FILE: undefined }, { HYPER_HERMES_KEY_FILE: 'D:relative' }, { HYPER_HERMES_KEY_FILE: '/linux/key' },
    { HYPER_HERMES_SCRIPT: '/opt/worker.py' }, { HYPER_HERMES_BUNDLE: 'C:\\bundle' },
  ]) expect(createHyperHermesDesktop(identity, consent, { env: { ...localEnv, ...change }, platform: 'win32', launch })).toBeUndefined();
  const f = fixture({ ...answer, model: localModel }, 0, 'win32', { ...localEnv, ...env });
  await expect(f.run()).rejects.toThrow(unavailable);
  expect(f.launch).toHaveBeenCalledOnce();
  expect(f.launch.mock.calls[0]![1]).not.toContain('--loopback-key-file');
});

it('rejects invalid input, cancellation and missing consent before launching', async () => {
  const f = fixture();
  for (const text of ['', ' \t ', 'a'.repeat(4001), '\ud800', 'a\0b']) await expect(f.run(text)).rejects.toThrow(unavailable);
  expect(f.consent).not.toHaveBeenCalled();
  f.consent.mockResolvedValueOnce(false);
  await expect(f.run()).rejects.toThrow(unavailable);
  f.control.abort(new Error('private reason'));
  await expect(f.run()).rejects.toThrow(unavailable);
  expect(f.consent).toHaveBeenCalledTimes(1);
  expect(f.launch).not.toHaveBeenCalled();
});

it('checks identity before prompting, after confirmation and before returning a reply', async () => {
  for (const reads of [0, 1, 2]) {
    const f = fixture();
    for (let i = 0; i < reads; i++) f.identity.mockResolvedValueOnce(owner);
    f.identity.mockResolvedValueOnce(reads ? other : null);
    await expect(f.run()).rejects.toThrow(unavailable);
    expect(f.consent).toHaveBeenCalledTimes(reads ? 1 : 0);
    expect(f.launch).toHaveBeenCalledTimes(reads === 2 ? 1 : 0);
  }
});

it('refuses malformed UTF-8, extra data, wrong exits, unexpected fields, model drift and short context', async () => {
  for (const reply of [Buffer.from([0xff]), Buffer.from(JSON.stringify(answer) + '{}'), Buffer.alloc(131073),
    { ...answer, text: '' }, { ...answer, text: 'x'.repeat(8001) }, { ...answer, tool: 'private' },
    { ...answer, contextWindow: 119999 }, { ...answer, model: 'other' }, { ...answer, inputTokens: -1 }, { error: 'timeout' }]) {
    await expect(fixture(reply).run()).rejects.toThrow(unavailable);
  }
  await expect(fixture(answer, 1).run()).rejects.toThrow(unavailable);
  await expect(fixture({ error: 'rate_limit' }, 2).run()).rejects.toThrow(unavailable);
});

it('exposes only safe errors and does not retry', async () => {
  const f = fixture({ error: 'rate_limit', retryAfterSeconds: 123 }, 1);
  await expect(f.run()).rejects.toThrow('Hermes rate limit reached. Try again in 123 seconds.');
  expect(f.launch).toHaveBeenCalledTimes(1);
  await expect(fixture({ error: 'timeout' }, 1).run()).rejects.toThrow('Hermes timed out.');
  await expect(fixture({ error: 'private' }, 1).run()).rejects.toThrow(unavailable);
  f.launch.mockImplementationOnce(() => { throw new Error('private launch diagnostics'); });
  await expect(f.run()).rejects.toThrow(unavailable);
  f.identity.mockRejectedValueOnce(new Error('private account diagnostics'));
  await expect(f.run()).rejects.toThrow(unavailable);
});

it.each(['abort', 'switch', 'quit', 'timeout', 'pipe'])('stops the worker on %s and settles even if it never closes', async reason => {
  vi.useFakeTimers();
  const f = fixture(null);
  const result = expect(f.run()).rejects.toThrow(reason === 'timeout' ? 'Hermes timed out.' : unavailable);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.launch).toHaveBeenCalledOnce();
  if (reason === 'abort') f.control.abort(new Error('private'));
  if (reason === 'switch') f.desktop.invalidate();
  if (reason === 'quit') f.desktop.stop();
  if (reason === 'timeout') await vi.advanceTimersByTimeAsync(150000);
  if (reason === 'pipe') f.stdin.emit('error', new Error('private'));
  await result;
  expect(f.kill).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  if (reason === 'quit') {
    f.desktop.invalidate();
    await expect(f.run()).rejects.toThrow(unavailable);
  }
});

it('cancels pending consent and blocks admission across overlapping account changes', async () => {
  const f = fixture();
  f.consent.mockImplementationOnce(() => new Promise(() => {}));
  const result = expect(f.run()).rejects.toThrow(unavailable);
  await vi.waitFor(() => expect(f.consent).toHaveBeenCalledOnce());
  const finish = f.desktop.beginTransition(), finishNext = f.desktop.beginTransition();
  await result;
  expect(f.consent.mock.calls[0]![0].aborted).toBe(true);
  finish();
  await expect(f.run()).rejects.toThrow(unavailable);
  expect(f.launch).not.toHaveBeenCalled();
  finishNext();
  await expect(f.run()).resolves.toBe(answer.text);
});
