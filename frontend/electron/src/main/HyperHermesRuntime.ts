import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';

// Source install, Python 3.14 and the upstream uv.lock. The package metadata of
// this release still says 1.0.6, so check the actual upstream commit instead.
export const HYPER_HERMES_COMMIT = 'a6a705983d77be85fa50121eb5f7768f4f6c321d';
export const HYPER_HERMES_PROFILES = {
  worker: 'hyper-collector', verifier: 'hyper-review', writer: 'hyper-writer',
} as const;

export const HyperHermesRoute = z.strictObject({
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/),
  // The approved inference server is local to the isolated worker machine.
  port: z.number().int().min(1).max(65535),
  contextWindow: z.number().int().min(120_000),
});

export type HyperHermesRoute = z.infer<typeof HyperHermesRoute>;

export function hyperHermesEnvironment(home: string, scratch: string, parent = process.env) {
  const env: NodeJS.ProcessEnv = {
    HERMES_HOME: home, HERMES_DISABLE_LAZY_INSTALLS: '1',
    HERMES_GATEWAY_LOCK_DIR: join(home, 'locks'), HERMES_SCRATCH_DIR: scratch,
    HOME: scratch, USERPROFILE: scratch, APPDATA: scratch, LOCALAPPDATA: scratch,
    XDG_CONFIG_HOME: scratch, XDG_STATE_HOME: scratch, XDG_CACHE_HOME: scratch,
    TMPDIR: scratch, TEMP: scratch, TMP: scratch, PYTHONUTF8: '1', PYTHONNOUSERSITE: '1',
    PYTHONSAFEPATH: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0',
  };
  for (const name of ['PATH', 'SystemRoot', 'SystemDrive', 'WINDIR', 'PATHEXT', 'ComSpec', 'LANG']) {
    if (parent[name]) env[name] = parent[name];
  }
  return env;
}

export function hyperHermesConfig(route: HyperHermesRoute, dispatcher: boolean) {
  const { model, contextWindow, port } = HyperHermesRoute.parse(route);
  return {
    _config_version: 60,
    auth: { adopt_external_logins: false },
    security: { allow_lazy_installs: false },
    // v1.0.8 writes this default back on first gateway start if omitted.
    gateway: { multiplex_profiles: true },
    model: { default: model, provider: 'custom', base_url: 'http://127.0.0.1:' + port + '/v1',
      context_length: contextWindow },
    // Kanban injects the worker lifecycle tools. Never expose the general CLI toolset.
    platform_toolsets: { cli: [] }, toolsets: [], mcp_servers: {},
    tools: { tool_search: { enabled: 'off' } },
    kanban: {
      dispatch_in_gateway: dispatcher, dispatch_profiles: dispatcher ? Object.values(HYPER_HERMES_PROFILES) : [],
      max_in_progress: 4, max_in_progress_per_profile: 2, dispatch_interval_seconds: 5, review_dispatch: false,
      auto_decompose: false, auto_subscribe_on_create: false, notify_in_gateway: false,
    },
    memory: { memory_enabled: false, user_profile_enabled: false },
    skills: { project_discovery: false },
    auxiliary: { background_review: { enabled: false } },
    plugins: { enabled: [], auto_update_check_hours: 0, auto_apply: false },
  };
}

// Hermes also looks up .env in its checkout, independently of process.env.
async function checkNoDotEnv(directory: string) {
  try {
    await lstat(join(directory, '.env'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  throw new Error('Use a dedicated Hermes checkout and profiles without .env files');
}

// Config is owned by this pilot. Refuse drift instead of repairing a user's profile.
async function ensureConfig(directory: string, route: HyperHermesRoute, dispatcher: boolean) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await checkNoDotEnv(directory);
  const path = join(directory, 'config.yaml');
  const expected = JSON.stringify(hyperHermesConfig(route, dispatcher), null, 2) + '\n';
  const temp = join(directory, randomUUID() + '.part');
  await writeFile(temp, expected, { flag: 'wx', mode: 0o600 });
  try {
    await link(temp, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if ((await readFile(path, 'utf8')) !== expected) throw new Error('Hermes pilot configuration changed');
  } finally {
    await unlink(temp);
  }
}

/** One private home per admitted snapshot. The caller supplies a trusted installation
 * and a private state directory. Filesystem and network isolation belong to the VM. */
export async function createHyperHermesRuntime(installation: string, directory: string, route: HyperHermesRoute) {
  if (!isAbsolute(installation) || !isAbsolute(directory)) throw new Error('Absolute pilot paths required');
  HyperHermesRoute.parse(route);
  await checkNoDotEnv(installation);
  const home = join(directory, 'hermes');
  const scratch = join(directory, 'scratch');
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  const env = hyperHermesEnvironment(home, scratch);
  const executable = join(installation, '.venv', process.platform === 'win32' ? 'Scripts/hermes.exe' : 'bin/hermes');

  function execute(file: string, args: string[], input?: string) {
    return new Promise<string>((resolve, reject) => {
      const child = execFile(file, args, {
        cwd: scratch, env, windowsHide: true, timeout: 60_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
      }, (error, stdout) => {
        // Provider diagnostics and CLI errors can contain source material.
        if (error) reject(new Error('Hermes pilot command failed (' + (error.code ?? error.signal ?? 'unknown') + ')'));
        else resolve(stdout);
      });
      child.stdin?.on('error', () => reject(new Error('Hermes pilot input failed')));
      child.stdin?.end(input);
    });
  }

  const git = (...args: string[]) => execute('git', ['-C', installation, ...args]);
  if ((await git('rev-parse', 'HEAD')).trim() !== HYPER_HERMES_COMMIT) throw new Error('Unexpected Hermes version');
  await git('diff', '--quiet', 'HEAD', '--');
  await ensureConfig(home, route, true);
  for (const profile of Object.values(HYPER_HERMES_PROFILES)) {
    await ensureConfig(join(home, 'profiles', profile), route, false);
  }
  return {
    home,
    async gateway() {
      // Never dispatch to a different model or a smaller advertised window.
      const response = await fetch('http://127.0.0.1:' + route.port + '/v1/models', {
        redirect: 'error', signal: AbortSignal.timeout(5_000),
      });
      const models = z.object({ data: z.array(z.object({
        id: z.string(), max_model_len: z.number().int().optional(),
      })) }).parse(await response.json());
      const matches = models.data.filter(m => m.id === route.model);
      if (!response.ok || matches.length !== 1 || (matches[0].max_model_len ?? 0) < route.contextWindow) {
        throw new Error('Local endpoint cannot verify the configured model context');
      }
      // Run in the foreground only. The terminal sends Ctrl+C to the process group.
      await new Promise<void>((resolve, reject) => {
        const child = spawn(executable, ['gateway', 'run'], { cwd: scratch, env, stdio: 'inherit' });
        // A console interrupt reaches the whole foreground group. Let Hermes
        // finish shutdown so the CLI can remove its temporary bundle.
        const waitForExit = () => {};
        process.once('SIGINT', waitForExit);
        child.once('close', () => process.off('SIGINT', waitForExit));
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error('Hermes gateway stopped')));
      });
    },
    run(args: string[], input?: string) {
      if (args[0] !== 'kanban' || args[1] !== '--board' || args[2] !== 'default') {
        throw new Error('Expected a pilot board operation');
      }
      return execute(executable, args, input);
    },
  };
}
