import { execFile, type ChildProcess, type ExecFileException, type ExecFileOptionsWithBufferEncoding } from 'node:child_process';
import { posix, win32 } from 'node:path';
import { z } from 'zod';
import type { HyperBotsUser } from './HyperBotsHub';

export const HYPER_HERMES_LOOPBACK_MODEL = 'gpt-4.1-2025-04-14';
const openCodeModel = 'nemotron-3.5-super-vl-free';
const deadlineMs = 150_000;
const maxBuffer = 128 * 1024;
const success = z.strictObject({
  model: z.string(), contextWindow: z.int().min(120_000),
  text: z.string().refine(value => value.isWellFormed() && !!value.trim() && [...value].length <= 8000),
  inferenceMs: z.number().nonnegative(), inputTokens: z.int().nonnegative(), outputTokens: z.int().nonnegative(),
});
const failure = z.strictObject({
  error: z.enum(['invalid', 'unavailable', 'context', 'sandbox', 'protocol', 'timeout', 'rate_limit']),
  retryAfterSeconds: z.int().nonnegative().optional(),
});

type Launch = (file: string, args: string[], options: ExecFileOptionsWithBufferEncoding,
  done: (error: ExecFileException | null, stdout: Buffer) => void) => Pick<ChildProcess, 'stdin' | 'kill'>;

function linuxPath(value?: string): value is string {
  return !!value && value !== '/' && posix.isAbsolute(value) && posix.normalize(value) === value && !/[\\\x00-\x1f]/.test(value);
}

function windowsPath(value?: string): value is string {
  return !!value && /^[a-z]:[\\/][^:*?"<>|\x00-\x1f]+$/i.test(value) && win32.normalize(value) === value.replaceAll('/', '\\');
}

function command(env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  const loopback = env.HYPER_HERMES_CONSENT === 'send-current-text-to-loopback';
  if (!loopback && env.HYPER_HERMES_CONSENT !== 'send-current-text-to-opencode-free') return;
  const model = loopback ? HYPER_HERMES_LOOPBACK_MODEL : openCodeModel;
  const hostPath = loopback && platform === 'win32' ? windowsPath : linuxPath;
  const script = env.HYPER_HERMES_SCRIPT, bundle = env.HYPER_HERMES_BUNDLE;
  if (!hostPath(script) || !linuxPath(bundle)) return;
  const python = '/usr/bin/python3', args = ['-I', '-B', script, '--bundle', bundle];
  if (loopback) {
    const keyFile = env.HYPER_HERMES_KEY_FILE;
    if (!hostPath(keyFile)) return;
    args.push('--loopback-key-file', keyFile);
  }
  if (platform === 'linux') return { model, file: python, args, cwd: '/', env: { LANG: 'C.UTF-8' } };
  const root = env.SystemRoot;
  if (platform !== 'win32' || !windowsPath(root)) return;
  const windows = { model, cwd: root, env: { SystemRoot: root } };
  if (loopback) {
    const file = env.HYPER_HERMES_PYTHON;
    if (!windowsPath(file) || win32.basename(file).toLowerCase() !== 'python.exe') return;
    return { ...windows, file, args };
  }
  return { ...windows, file: win32.join(root, 'System32', 'wsl.exe'), args: ['--distribution', 'Ubuntu', '--exec', python, ...args] };
}

function unavailable() { return new Error('Hermes is unavailable.'); }
type Reply = z.infer<typeof success> | z.infer<typeof failure>;

/** Never propagate process errors, stderr, unvalidated output, or the caller's abort reason. */
function exchange(launch: Launch, worker: NonNullable<ReturnType<typeof command>>, text: string, signal: AbortSignal) {
  return new Promise<Reply>((resolve, reject) => {
    const child = launch(worker.file, worker.args, {
      cwd: worker.cwd, env: worker.env, shell: false, windowsHide: true,
      encoding: 'buffer', maxBuffer, signal, killSignal: 'SIGKILL',
    }, (error, stdout) => {
      if (signal.aborted || (error && error.code !== 1) || stdout.length > maxBuffer) return reject(unavailable());
      try {
        const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(stdout));
        resolve(error ? failure.parse(body) : success.parse(body));
      } catch { reject(unavailable()); }
    });
    const failed = () => { reject(unavailable()); child.kill('SIGKILL'); };
    if (!child.stdin) return failed();
    child.stdin.once('error', failed);
    child.stdin.end(JSON.stringify({ text, model: worker.model }), 'utf8');
  });
}

/** Deployment configuration is captured once in main. Only the owner-specific dependency enters the runtime. */
export function createHyperHermesDesktop(identity: () => Promise<HyperBotsUser | null>,
  confirmSend: (signal: AbortSignal, model: string) => Promise<boolean>,
  { env = process.env, platform = process.platform, launch = execFile }: {
    env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; launch?: Launch;
  } = {}) {
  const owner = env.HYPER_HERMES_OWNER_KEY, botId = env.HYPER_HERMES_BOT_ID;
  if (env.HYPER_HERMES_DESKTOP !== '1' ||
    !owner || !/^[a-f0-9]{64}$/.test(owner) || !botId || !/^[a-z0-9-]{1,32}$/.test(botId)) return;
  const worker = command(env, platform);
  if (!worker) return;

  let session = new AbortController();
  let transitions = 0;
  function invalidate() {
    if (session.signal.aborted) return;
    session.abort();
    session = new AbortController();
  }
  const run = async (text: string, signal: AbortSignal) => {
    if (transitions || session.signal.aborted || signal.aborted || typeof text !== 'string' ||
      text.length > 8000 || !text.trim() || text.includes('\0') || !text.isWellFormed() || [...text].length > 4000) throw unavailable();
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), deadlineMs);
    const lifetime = AbortSignal.any([session.signal, signal, deadline.signal]);
    const cancelled = new Promise<never>((_, reject) => {
      lifetime.addEventListener('abort', () => reject(unavailable()), { once: true });
    });
    const current = () => Promise.race([identity(), cancelled]);
    let result: Reply;
    try {
      if ((await current())?.key !== owner || lifetime.aborted) throw unavailable();
      if (!await Promise.race([confirmSend(lifetime, worker.model), cancelled]) || lifetime.aborted) throw unavailable();
      if ((await current())?.key !== owner || lifetime.aborted) throw unavailable();
      result = await Promise.race([exchange(launch, worker, text, lifetime), cancelled]);
      if ((await current())?.key !== owner || lifetime.aborted) throw unavailable();
    } catch {
      if (deadline.signal.aborted) throw new Error('Hermes timed out.');
      throw unavailable();
    } finally {
      clearTimeout(timer);
    }
    if ('text' in result) {
      if (result.model !== worker.model) throw unavailable();
      return result.text;
    }
    if (result.error === 'rate_limit') {
      const wait = result.retryAfterSeconds ? ' Try again in ' + result.retryAfterSeconds + ' seconds.' : '';
      throw new Error('Hermes rate limit reached.' + wait);
    }
    if (result.error === 'timeout') throw new Error('Hermes timed out.');
    throw unavailable();
  };
  return {
    invalidate,
    beginTransition() {
      transitions++;
      invalidate();
      return () => { transitions--; };
    },
    stop() { session.abort(); },
    forOwner(key: string) {
      if (key === owner) return { hermes: { botId, model: worker.model, run } };
    },
  };
}
