// Bridges HyperTask Electron main process to the vendored Artifact Runtime Python CLI.
// Artifact Runtime: Copyright (c) 2026 Artifact Runtime Contributors, MIT License.
// See resources/assets/licenses/Artifact-Runtime-MIT.txt.
import { spawn, type SpawnOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type HyperArtifactSchemaKind = 'document' | 'pdf' | 'presentation' | 'spreadsheet';

export const HYPER_ARTIFACT_SCHEMA_KINDS: readonly HyperArtifactSchemaKind[] = [
  'document',
  'pdf',
  'presentation',
  'spreadsheet',
] as const;

export interface HyperArtifactRunOptions {
  cwd: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type HyperArtifactCliResult<T extends Record<string, unknown> = Record<string, unknown>> =
  | {
      ok: true;
      data: T;
      stdout: string;
      stderr: string;
      exitCode: number;
    }
  | {
      ok: false;
      code: string;
      error: string;
      details?: unknown;
      data?: T;
      unavailable?: boolean;
      timedOut?: boolean;
      aborted?: boolean;
      exitCode?: number | null;
    };

export interface HyperArtifactOfficeAppStatus {
  executable: string | null;
  pywin32: boolean;
  usable: boolean;
}

export interface HyperArtifactCapabilities {
  docx: string[];
  pdf: string[];
  pptx: string[];
  xlsx: string[];
  office?: Record<string, HyperArtifactOfficeAppStatus>;
  libreoffice?: string | null;
}

export interface HyperArtifactDoctorResult {
  ok: boolean;
  available: boolean;
  runtimeDir: string | null;
  runner?: string;
  python?: string;
  capabilities?: HyperArtifactCapabilities;
  packages?: Record<string, string | null>;
  hints?: string[];
  reason?: string;
}

export type HyperArtifactSchemaResult =
  | { ok: true; kind: HyperArtifactSchemaKind; schema: Record<string, unknown> }
  | { ok: false; code: string; error: string; unavailable?: boolean };

/** What `artifacts template create` packages: a staged reference file into a new folder under `outDir`. */
export interface HyperArtifactTemplateCreateInput {
  reference: string;
  outDir: string;
  name: string;
  description: string;
}

/**
 * Arguments of `artifacts template create` (template-creator skill). Values go in `--option=value` form so a name or
 * description that starts with "-" is never read as another option; `--force` is never passed (no replacement).
 */
export function hyperArtifactTemplateCreateArgs(input: HyperArtifactTemplateCreateInput): string[] {
  const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return ['template', 'create', `--reference=${input.reference}`, `--out=${input.outDir}`,
    `--name=${clean(input.name)}`, `--description=${clean(input.description)}`, '--json'];
}

export interface HyperArtifactRunner {
  label: string;
  command: string;
  argsPrefix: string[];
  extraEnv?: Record<string, string>;
  /** Arguments of a one-time environment install (uv sync) that runs before the first command. */
  setupArgs?: string[];
  /** The virtual environment uv syncs; a ready marker is written there once a sync of `stamp` finished. */
  environment?: string;
  /** Lock file and runtime version the environment must match (see hyperArtifactRuntimeStamp). */
  stamp?: string;
}

export interface HyperArtifactBridgeOptions {
  runtimeDir?: string;
  /**
   * Writable virtual environment for the uv runner outside Windows packages.
   */
  environmentDir?: string;
  appRoot?: string;
  resourcesPath?: string;
  /** Reads a file (tests); defaults to fs.readFileSync. */
  readFileSync?: (target: string) => Buffer | string;
  isPackaged?: boolean;
  pythonExecutable?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  defaultTimeoutMs?: number;
  doctorCacheTtlMs?: number;
  existsSync?: (target: string) => boolean;
  spawnProcess?: typeof spawn;
  now?: () => number;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DOCTOR_TIMEOUT_MS = 20_000;
const SCHEMA_TIMEOUT_MS = 30_000;
/** Packaging a template renders a preview of the reference, which can start Office or LibreOffice. */
const TEMPLATE_TIMEOUT_MS = 180_000;
const DEFAULT_DOCTOR_TTL_MS = 60_000;
const SETUP_TIMEOUT_MS = 15 * 60_000;
const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 256 * 1024;
// -P (Python 3.11+, the runtime's minimum) keeps the working directory off sys.path, so a file in a staging or temp
// folder can never shadow a runtime module. PYTHONPATH still points at the bundled sources.
const PYTHON_MODULE_ARGS = ['-P', '-m', 'artifact_runtime.cli'] as const;
const BUNDLED_RUNTIME_HELP = 'The offline document tools are missing or damaged. Reinstall HyperTask from the full Windows installer or extract the complete portable ZIP.';
export const HYPER_ARTIFACT_PYTHON_HELP =
  'Hyper-Bot styled Word, PDF, PowerPoint and Excel files need Python 3.11+ with the Artifact Runtime packages. ' +
  'Install uv (https://docs.astral.sh/uv/) and restart HyperTask so it can set them up automatically, ' +
  'or, in a development build, set HYPERTASK_ARTIFACT_PYTHON to a Python that has them installed.';
/**
 * Written into a virtual environment after `uv sync` finished. python.exe exists long before a sync completes, so an
 * interpreter is only used directly when the marker matches the bundled uv.lock and runtime version.
 */
export const HYPER_ARTIFACT_READY_MARKER = '.hypertask-artifact-ready.json';
const READY_MARKER_VERSION = 1;

/**
 * Variables the Python runtime, uv and the Office/LibreOffice render backends need. Everything else is dropped:
 * PYTHONPATH/PYTHONHOME/PYTHONSTARTUP, VIRTUAL_ENV and UV_* configuration could redirect the interpreter, the packages or
 * the package index. PATH stays because the runtime finds soffice/LibreOffice with shutil.which and uv finds its managed
 * interpreters through it; the working directory is never on sys.path (-P).
 */
const CHILD_ENV_KEYS = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE',
  'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432', 'ALLUSERSPROFILE', 'PUBLIC', 'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE', 'OS', 'COMPUTERNAME', 'USERNAME', 'USERDOMAIN', 'USER', 'LOGNAME', 'LANG', 'LANGUAGE', 'LC_ALL',
  'LC_CTYPE', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DISPLAY', 'WAYLAND_DISPLAY',
  // A first sync downloads packages: keep the network settings of managed machines.
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
]);

export function hyperArtifactChildEnv(source: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && CHILD_ENV_KEYS.has(key.toUpperCase())) env[key] = value;
  }
  return { ...env, ...extra };
}

/** Identifies what a synced environment must contain: the bundled uv.lock and the runtime version in pyproject.toml. */
export function hyperArtifactRuntimeStamp(runtimeDir: string, read: (target: string) => Buffer | string = fs.readFileSync): string | null {
  try {
    const lock = read(path.join(runtimeDir, 'uv.lock'));
    const pyproject = read(path.join(runtimeDir, 'pyproject.toml')).toString();
    const version = /^version\s*=\s*"([^"]+)"/m.exec(pyproject)?.[1] ?? '';
    return createHash('sha256').update(JSON.stringify([READY_MARKER_VERSION, version, createHash('sha256').update(lock).digest('hex')])).digest('hex');
  } catch {
    return null;
  }
}

function environmentReady(venv: string, stamp: string | null, read: (target: string) => Buffer | string): boolean {
  if (!stamp) return false;
  try {
    const marker: unknown = JSON.parse(read(path.join(venv, HYPER_ARTIFACT_READY_MARKER)).toString());
    return isRecord(marker) && marker.stamp === stamp;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isWindowsStorePythonStub(candidate: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') return false;
  return /\\microsoft\\windowsapps\\python3?\.exe$/i.test(candidate);
}

function findOnPath(
  names: readonly string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  exists: (target: string) => boolean,
): string | null {
  const pathValue = env.PATH ?? env.Path ?? '';
  const dirs = pathValue.split(path.delimiter).filter(Boolean);
  const candidates: string[] = [];
  for (const dir of dirs) {
    for (const name of names) {
      candidates.push(path.join(dir, name));
    }
  }
  let stubFallback: string | null = null;
  for (const candidate of candidates) {
    if (!exists(candidate)) continue;
    if (isWindowsStorePythonStub(candidate, platform)) {
      stubFallback ??= candidate;
      continue;
    }
    return candidate;
  }
  return stubFallback;
}

function findUvExecutable(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  exists: (target: string) => boolean,
): string | null {
  const names = platform === 'win32' ? ['uv.exe', 'uv.cmd', 'uv'] : ['uv'];
  const onPath = findOnPath(names, env, platform, exists);
  if (onPath) return onPath;
  const home = env.USERPROFILE ?? env.HOME ?? os.homedir();
  const extra = platform === 'win32'
    ? [path.join(home, '.local', 'bin', 'uv.exe'), path.join(home, '.cargo', 'bin', 'uv.exe')]
    : [path.join(home, '.local', 'bin', 'uv'), path.join(home, '.cargo', 'bin', 'uv')];
  for (const candidate of extra) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

function killProcessTree(pid: number | undefined, platform: NodeJS.Platform, spawnProc: typeof spawn): void {
  if (!pid || pid <= 0) return;
  if (platform === 'win32') {
    try {
      const killer = spawnProc('taskkill', ['/F', '/T', '/PID', String(pid)], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try { process.kill(pid, 'SIGKILL'); } catch { /* process already exited */ }
      });
      killer.unref();
    } catch {
      try { process.kill(pid, 'SIGKILL'); } catch { /* process already exited */ }
    }
    return;
  }
  try { process.kill(pid, 'SIGKILL'); } catch { /* process already exited */ }
}

function parseCliJson(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : null;
  } catch {
    // Some wrappers emit non-JSON notice lines before the JSON object; try locating the trailing JSON object.
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed: unknown = JSON.parse(trimmed.slice(start, end + 1));
        return isRecord(parsed) ? parsed : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function defaultAppRoot(): string {
  // Both src/main/HyperArtifactBridge.ts (Vitest) and out/main/index.js (built Electron main)
  // sit two directories under frontend/electron.
  return path.resolve(__dirname, '../..');
}

function hasRuntimePackage(dir: string, exists: (target: string) => boolean): boolean {
  return exists(path.join(dir, 'src', 'artifact_runtime', 'cli.py'));
}

export function resolveHyperArtifactRuntimeDir(options: Pick<
  HyperArtifactBridgeOptions,
  'runtimeDir' | 'appRoot' | 'resourcesPath' | 'isPackaged' | 'env' | 'existsSync'
> = {}): string | null {
  const exists = options.existsSync ?? fs.existsSync;
  const env = options.env ?? process.env;
  const candidates: string[] = [];

  if (options.runtimeDir?.trim()) {
    candidates.push(path.resolve(options.runtimeDir.trim()));
  }
  const packaged = options.isPackaged ?? false;
  // A development override only: a packaged app never loads Python sources named by the environment.
  const envDir = packaged ? undefined : env.HYPERTASK_ARTIFACT_RUNTIME_DIR?.trim();
  if (envDir) {
    candidates.push(path.resolve(envDir));
  }
  const resourcesPath = options.resourcesPath ?? (typeof process.resourcesPath === 'string' ? process.resourcesPath : undefined);
  if (packaged && resourcesPath) {
    candidates.push(path.join(resourcesPath, 'artifact-runtime'));
  }
  const appRoot = options.appRoot ?? defaultAppRoot();
  candidates.push(path.resolve(appRoot, 'resources', 'artifact-runtime'));
  if (!packaged && resourcesPath) {
    candidates.push(path.join(resourcesPath, 'artifact-runtime'));
  }

  for (const candidate of candidates) {
    if (hasRuntimePackage(candidate, exists)) return candidate;
  }
  return null;
}

export function resolveHyperArtifactRunner(
  runtimeDir: string,
  options: Pick<HyperArtifactBridgeOptions, 'pythonExecutable' | 'env' | 'platform' | 'existsSync' | 'environmentDir' | 'isPackaged' | 'readFileSync'> = {},
): HyperArtifactRunner | null {
  const exists = options.existsSync ?? fs.existsSync;
  const read = options.readFileSync ?? fs.readFileSync;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  // Never bootstrap software, consult PATH, or reuse a stale profile environment on a packaged Windows PC.
  if (options.isPackaged && platform === 'win32') {
    const command = path.join(runtimeDir, 'python', 'python.exe');
    if (!exists(command) || !exists(path.join(runtimeDir, 'python', 'python313._pth'))) return null;
    return {
      label: 'HyperTask offline document tools',
      command,
      argsPrefix: ['-I', '-B', '-X', 'utf8', '-m', 'artifact_runtime.cli'],
    };
  }
  // Only the bundled sources: an inherited PYTHONPATH could shadow runtime modules.
  const pythonPath = path.join(runtimeDir, 'src');

  // pythonExecutable comes from the app itself. HYPERTASK_ARTIFACT_PYTHON is a development override and is ignored by a
  // packaged build, where the environment must not choose the interpreter that runs with the owner's files.
  const explicitPython = options.pythonExecutable?.trim() || (options.isPackaged ? undefined : env.HYPERTASK_ARTIFACT_PYTHON?.trim());
  if (explicitPython) {
    return {
      label: explicitPython,
      command: explicitPython,
      argsPrefix: [...PYTHON_MODULE_ARGS],
      extraEnv: { PYTHONPATH: pythonPath },
    };
  }

  const environmentDir = options.environmentDir?.trim() ? path.resolve(options.environmentDir.trim()) : undefined;
  const venvPythonIn = (venv: string) => platform === 'win32' ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python');
  const venvs = [environmentDir, path.join(runtimeDir, '.venv')].filter((venv): venv is string => !!venv && exists(venvPythonIn(venv)));
  const venvRunner = (venv: string): HyperArtifactRunner => ({
    label: venvPythonIn(venv),
    command: venvPythonIn(venv),
    argsPrefix: [...PYTHON_MODULE_ARGS],
    extraEnv: { PYTHONPATH: pythonPath },
  });
  // An interpreter counts as installed only after a sync of the current lock finished (an interrupted or outdated
  // environment is synced again by uv below).
  const stamp = hyperArtifactRuntimeStamp(runtimeDir, read);
  const ready = venvs.find(venv => environmentReady(venv, stamp, read));
  if (ready) return venvRunner(ready);

  const uv = findUvExecutable(env, platform, exists);
  if (uv && exists(path.join(runtimeDir, 'pyproject.toml'))) {
    // --frozen installs exactly uv.lock and never rewrites it; --no-dev skips pytest/ruff.
    return {
      label: `uv (${uv})`,
      command: uv,
      argsPrefix: ['run', '--frozen', '--no-dev', '--project', runtimeDir, 'python', ...PYTHON_MODULE_ARGS],
      extraEnv: { PYTHONPATH: pythonPath, ...(environmentDir && { UV_PROJECT_ENVIRONMENT: environmentDir }) },
      setupArgs: ['sync', '--frozen', '--no-dev', '--project', runtimeDir],
      environment: environmentDir ?? path.join(runtimeDir, '.venv'),
      ...(stamp && { stamp }),
    };
  }

  // Without uv nothing can repair an environment; an unverified one is still better than none (a missing package is
  // reported as dependencies_missing).
  if (venvs[0]) return venvRunner(venvs[0]);

  const pythonNames = platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python'];
  const systemPython = findOnPath(pythonNames, env, platform, exists);
  if (systemPython && !isWindowsStorePythonStub(systemPython, platform)) {
    return {
      label: systemPython,
      command: systemPython,
      argsPrefix: [...PYTHON_MODULE_ARGS],
      extraEnv: { PYTHONPATH: pythonPath },
    };
  }

  return null;
}

export class HyperArtifactBridge {
  private readonly options: HyperArtifactBridgeOptions;
  private doctorCache: { at: number; value: HyperArtifactDoctorResult } | null = null;
  private schemaCache = new Map<HyperArtifactSchemaKind, Record<string, unknown>>();
  private setup: { key: string; done: Promise<string | null> } | null = null;
  /** Syncs run one after another: two uv processes must never install into the same environment at once. */
  private setupTail: Promise<unknown> = Promise.resolve();

  constructor(options: HyperArtifactBridgeOptions = {}) {
    this.options = options;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private platform(): NodeJS.Platform {
    return this.options.platform ?? process.platform;
  }

  private pythonHelp(): string {
    return this.options.isPackaged && this.platform() === 'win32' ? BUNDLED_RUNTIME_HELP : HYPER_ARTIFACT_PYTHON_HELP;
  }

  private spawnProc(): typeof spawn {
    return this.options.spawnProcess ?? spawn;
  }

  clearCache(): void {
    this.doctorCache = null;
    this.schemaCache.clear();
  }

  /** Whether doctor() without `force` would return its cached result now, so it neither installs nor checks anything. */
  doctorCached(): boolean {
    const ttl = this.options.doctorCacheTtlMs ?? DEFAULT_DOCTOR_TTL_MS;
    return !!this.doctorCache && this.now() - this.doctorCache.at < ttl;
  }

  runtimeDir(): string | null {
    return resolveHyperArtifactRuntimeDir(this.options);
  }

  runner(runtimeDir = this.runtimeDir()): HyperArtifactRunner | null {
    if (!runtimeDir) return null;
    return resolveHyperArtifactRunner(runtimeDir, this.options);
  }

  async runArtifactCli<T extends Record<string, unknown> = Record<string, unknown>>(
    args: readonly string[],
    opts: HyperArtifactRunOptions,
  ): Promise<HyperArtifactCliResult<T>> {
    try {
      if (opts.signal?.aborted) {
        return { ok: false, code: 'aborted', error: 'Artifact command was cancelled.', aborted: true };
      }

      const runtimeDir = this.runtimeDir();
      if (!runtimeDir) {
        return {
          ok: false,
          code: 'runtime_missing',
          error: 'Artifact Runtime files are not installed in this HyperTask build.',
          unavailable: true,
        };
      }

      const runner = this.runner(runtimeDir);
      if (!runner) {
        return {
          ok: false,
          code: 'python_unavailable',
          error: this.pythonHelp(),
          unavailable: true,
        };
      }

      if (runner.setupArgs) {
        const problem = await this.runSetup(runner, runtimeDir, opts.signal);
        if (problem) return { ok: false, code: 'setup_failed', error: problem, unavailable: true };
        if (opts.signal?.aborted) return { ok: false, code: 'aborted', error: 'Artifact command was cancelled.', aborted: true };
      }

      const cliArgs = [...args];
      if (!cliArgs.includes('--json') && !cliArgs.includes('--version') && !cliArgs.includes('--help')) {
        cliArgs.push('--json');
      }

      const env = hyperArtifactChildEnv(this.options.env ?? process.env, {
        ...(runner.extraEnv ?? {}),
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        PYTHONDONTWRITEBYTECODE: '1',
      });

      const timeoutMs = opts.timeoutMs ?? this.options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
      const platform = this.platform();
      const spawnProc = this.spawnProc();

      return await new Promise<HyperArtifactCliResult<T>>(resolve => {
        let settled = false;
        let stdout = '';
        let stderr = '';
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let overflowed = false;
        let timedOut = false;
        let aborted = false;

        const spawnOpts: SpawnOptions = {
          cwd: opts.cwd,
          env,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        };

        let child: ReturnType<typeof spawn>;
        try {
          child = spawnProc(runner.command, [...runner.argsPrefix, ...cliArgs], spawnOpts);
        } catch (error) {
          resolve({
            ok: false,
            code: 'spawn_failed',
            error: `Could not start Artifact Runtime (${runner.label}): ${error instanceof Error ? error.message : String(error)}`,
            unavailable: true,
          });
          return;
        }

        const finish = (result: HyperArtifactCliResult<T>) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          opts.signal?.removeEventListener('abort', onAbort);
          resolve(result);
        };

        const terminate = () => {
          killProcessTree(child.pid, platform, spawnProc);
          try { child.kill(); } catch { /* ignore */ }
        };

        const onAbort = () => {
          aborted = true;
          terminate();
          finish({ ok: false, code: 'aborted', error: 'Artifact command was cancelled.', aborted: true });
        };

        const timer = setTimeout(() => {
          timedOut = true;
          terminate();
          finish({
            ok: false,
            code: 'timeout',
            error: `Artifact command timed out after ${Math.round(timeoutMs / 1000)}s.` + (runner.label.startsWith('uv ')
              ? ' The first run downloads and installs the Python packages, so try again once that finishes.' : ''),
            timedOut: true,
          });
        }, timeoutMs);
        timer.unref?.();

        if (opts.signal) {
          if (opts.signal.aborted) {
            onAbort();
            return;
          }
          opts.signal.addEventListener('abort', onAbort, { once: true });
        }

        child.stdout?.on('data', (chunk: Buffer | string) => {
          if (settled || overflowed) return;
          const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
          stdoutBytes += buf.byteLength;
          if (stdoutBytes > MAX_STDOUT_BYTES) {
            overflowed = true;
            terminate();
            finish({
              ok: false,
              code: 'output_too_large',
              error: `Artifact Runtime output exceeded ${MAX_STDOUT_BYTES} bytes.`,
            });
            return;
          }
          stdout += buf.toString('utf8');
        });

        child.stderr?.on('data', (chunk: Buffer | string) => {
          if (settled) return;
          const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
          if (stderrBytes >= MAX_STDERR_BYTES) return;
          const remaining = MAX_STDERR_BYTES - stderrBytes;
          const slice = buf.byteLength > remaining ? buf.subarray(0, remaining) : buf;
          stderrBytes += slice.byteLength;
          stderr += slice.toString('utf8');
        });

        child.on('error', (error: NodeJS.ErrnoException) => {
          const missing = error.code === 'ENOENT' || error.code === 'EACCES';
          finish({
            ok: false,
            code: missing ? 'python_unavailable' : 'spawn_failed',
            error: `Could not run Artifact Runtime (${runner.label}): ${error.message}`,
            unavailable: missing,
          });
        });

        child.on('close', exitCode => {
          if (settled || aborted || timedOut || overflowed) return;
          const parsed = parseCliJson(stdout);
          if (parsed) {
            if (parsed.ok === false) {
              finish({
                ok: false,
                code: typeof parsed.code === 'string' ? parsed.code : 'artifact_error',
                error: typeof parsed.error === 'string' ? parsed.error : 'Artifact Runtime reported an error.',
                ...(parsed.details !== undefined && { details: parsed.details }),
                data: parsed as T,
                exitCode,
              });
              return;
            }
            if (exitCode === 0) {
              finish({ ok: true, data: parsed as T, stdout, stderr, exitCode });
              return;
            }
          }

          const detail = (stderr.trim() || stdout.trim()).slice(0, 800);
          const missingModule = /No module named ['"](?:artifact_runtime|pydantic|docx|pptx|openpyxl|reportlab|pypdf|pdfplumber|PIL|lxml)['"]/i.test(detail);
          // Python before 3.11 rejects -P; uv reports an interpreter that does not satisfy requires-python.
          const tooOld = /unknown option:? ?-P|requires-python|does not satisfy Python requirement/i.test(detail);
          finish({
            ok: false,
            code: missingModule ? 'dependencies_missing' : tooOld ? 'python_too_old' : exitCode === 0 ? 'invalid_json' : 'cli_failed',
            error: missingModule
              ? `Artifact Runtime Python packages are missing. ${this.pythonHelp()} (${detail})`
              : tooOld ? `The Python found is older than 3.11. ${this.pythonHelp()} (${detail})`
              : detail || `Artifact Runtime exited with code ${exitCode ?? 'unknown'}.`,
            unavailable: missingModule || tooOld || exitCode === 9009,
            exitCode,
          });
        });
      });
    } catch (error) {
      return {
        ok: false,
        code: 'unexpected_error',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Installs the locked packages (uv sync), shared by concurrent calls and serialized with any other sync, with its own
   * long timeout so a first download is never cut off by a command timeout. The ready marker is removed before and
   * written only after a successful sync, so an interrupted install is repeated. A failure is retried on the next call.
   */
  private runSetup(runner: HyperArtifactRunner, runtimeDir: string, signal?: AbortSignal): Promise<string | null> {
    const key = JSON.stringify([runner.command, runner.setupArgs, runner.extraEnv, runner.stamp ?? null]);
    if (this.setup?.key !== key) {
      const marker = runner.environment ? path.join(runner.environment, HYPER_ARTIFACT_READY_MARKER) : undefined;
      const sync = () => new Promise<string | null>(resolve => {
        let output = '';
        let settled = false;
        const finish = (problem: string | null) => {
          if (settled) return;
          settled = true;
          if (!problem && marker && runner.stamp) {
            try {
              fs.mkdirSync(path.dirname(marker), { recursive: true });
              fs.writeFileSync(marker, JSON.stringify({ stamp: runner.stamp, syncedAt: new Date(this.now()).toISOString() }));
            } catch { /* the next start syncs again */ }
          }
          resolve(problem);
        };
        if (marker) {
          try { fs.rmSync(marker, { force: true }); } catch { /* an unreadable marker never matches */ }
        }
        let child: ReturnType<typeof spawn>;
        try {
          child = this.spawnProc()(runner.command, runner.setupArgs ?? [], {
            cwd: runtimeDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
            env: hyperArtifactChildEnv(this.options.env ?? process.env, runner.extraEnv),
          });
        } catch (error) {
          finish(`Could not start ${runner.label} to install the Artifact Runtime packages: ${error instanceof Error ? error.message : String(error)}`);
          return;
        }
        const timer = setTimeout(() => {
          killProcessTree(child.pid, this.platform(), this.spawnProc());
          finish(`Installing the Artifact Runtime packages took longer than ${Math.round(SETUP_TIMEOUT_MS / 60_000)} minutes. Check the network connection and try again.`);
        }, SETUP_TIMEOUT_MS);
        timer.unref?.();
        const collect = (chunk: Buffer | string) => { if (output.length < 4000) output += chunk.toString(); };
        child.stdout?.on('data', collect);
        child.stderr?.on('data', collect);
        child.on('error', error => { clearTimeout(timer); finish(`Could not run ${runner.label}: ${error.message}`); });
        child.on('close', code => {
          clearTimeout(timer);
          finish(code === 0 ? null : `Installing the Artifact Runtime packages with ${runner.label} failed (exit code ${code ?? 'unknown'}). ${output.trim().slice(-600)}`);
        });
      });
      const done = this.setupTail.then(sync, sync);
      this.setupTail = done;
      const entry = { key, done };
      this.setup = entry;
      void done.then(problem => { if (problem && this.setup === entry) this.setup = null; });
    }
    const done = this.setup!.done;
    if (!signal) return done;
    return Promise.race([done, new Promise<string | null>(resolve => {
      if (signal.aborted) resolve(null);
      signal.addEventListener('abort', () => resolve(null), { once: true });
    })]);
  }

  async doctor(options: { force?: boolean; signal?: AbortSignal } = {}): Promise<HyperArtifactDoctorResult> {
    try {
      if (!options.force && this.doctorCached()) {
        return structuredClone(this.doctorCache!.value);
      }

      const runtimeDir = this.runtimeDir();
      if (!runtimeDir) {
        const result: HyperArtifactDoctorResult = {
          ok: false,
          available: false,
          runtimeDir: null,
          reason: 'Artifact Runtime directory was not found.',
        };
        this.doctorCache = { at: this.now(), value: result };
        return structuredClone(result);
      }

      const runner = this.runner(runtimeDir);
      if (!runner) {
        const result: HyperArtifactDoctorResult = {
          ok: false,
          available: false,
          runtimeDir,
          reason: this.pythonHelp(),
        };
        this.doctorCache = { at: this.now(), value: result };
        return structuredClone(result);
      }

      const response = await this.runArtifactCli(['doctor', '--json'], {
        cwd: runtimeDir,
        signal: options.signal,
        timeoutMs: DOCTOR_TIMEOUT_MS,
      });

      if (response.ok) {
        const result = this.parseDoctorPayload(runtimeDir, runner.label, response.data);
        this.doctorCache = { at: this.now(), value: result };
        return structuredClone(result);
      }

      // `artifacts doctor --json` exits 0 with `ok: false` when Python + packages work
      // (pure-Python create/edit/inspect + PDF render) but no Office/LibreOffice render backend is installed.
      if (
        response.exitCode === 0 &&
        response.data &&
        typeof response.data.python === 'string' &&
        isRecord(response.data.packages)
      ) {
        const result = this.parseDoctorPayload(runtimeDir, runner.label, response.data);
        this.doctorCache = { at: this.now(), value: result };
        return structuredClone(result);
      }

      const fallback: HyperArtifactDoctorResult = {
        ok: false,
        available: false,
        runtimeDir,
        runner: runner.label,
        reason: response.error,
      };
      // Only cache non-aborted probes.
      if (!response.aborted) {
        this.doctorCache = { at: this.now(), value: fallback };
      }
      return structuredClone(fallback);
    } catch (error) {
      return {
        ok: false,
        available: false,
        runtimeDir: this.runtimeDir(),
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private parseDoctorPayload(
    runtimeDir: string,
    runnerLabel: string,
    payload: Record<string, unknown>,
  ): HyperArtifactDoctorResult {
    const backends = isRecord(payload.backends) ? payload.backends : {};
    const listOfStrings = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
    const packages = isRecord(payload.packages)
      ? Object.fromEntries(
          Object.entries(payload.packages).map(([k, v]) => [k, typeof v === 'string' ? v : null]),
        )
      : undefined;
    const office = isRecord(payload.office)
      ? Object.fromEntries(
          Object.entries(payload.office)
            .filter(([, v]) => isRecord(v))
            .map(([k, v]) => {
              const row = v as Record<string, unknown>;
              return [
                k,
                {
                  executable: typeof row.executable === 'string' ? row.executable : null,
                  pywin32: Boolean(row.pywin32),
                  usable: Boolean(row.usable),
                },
              ];
            }),
        )
      : undefined;
    const hints = listOfStrings(payload.hints);
    const ok = payload.ok === true;
    const capabilities: HyperArtifactCapabilities = {
      docx: listOfStrings(backends.docx),
      pdf: listOfStrings(backends.pdf),
      pptx: listOfStrings(backends.pptx),
      xlsx: listOfStrings(backends.xlsx),
      ...(office && { office }),
      libreoffice: typeof payload.libreoffice === 'string' ? payload.libreoffice : null,
    };

    return {
      ok,
      available: true,
      runtimeDir,
      runner: runnerLabel,
      ...(typeof payload.python === 'string' && { python: payload.python }),
      capabilities,
      ...(packages && { packages }),
      ...(hints.length ? { hints } : {}),
      ...(!ok && hints.length ? { reason: hints.join(' ') } : {}),
    };
  }

  /** Packages a staged reference file as an artifact template folder under input.outDir (run from `cwd`). */
  createTemplate(input: HyperArtifactTemplateCreateInput, opts: { cwd: string; signal?: AbortSignal }): Promise<HyperArtifactCliResult> {
    return this.runArtifactCli(hyperArtifactTemplateCreateArgs(input), { cwd: opts.cwd, signal: opts.signal, timeoutMs: TEMPLATE_TIMEOUT_MS });
  }

  async getSchema(
    kind: HyperArtifactSchemaKind,
    signal?: AbortSignal,
  ): Promise<HyperArtifactSchemaResult> {
    try {
      if (!HYPER_ARTIFACT_SCHEMA_KINDS.includes(kind)) {
        return {
          ok: false,
          code: 'invalid_schema_kind',
          error: `Unknown schema kind "${String(kind)}". Choose document, pdf, presentation, or spreadsheet.`,
        };
      }

      const cached = this.schemaCache.get(kind);
      if (cached) {
        return { ok: true, kind, schema: structuredClone(cached) };
      }

      let tempDir: string | undefined;
      try {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hypertask-artifact-schemas-'));
        const result = await this.runArtifactCli(['schemas', '--out', tempDir, '--json'], {
          cwd: tempDir,
          signal,
          timeoutMs: SCHEMA_TIMEOUT_MS,
        });
        if (!result.ok) {
          return {
            ok: false,
            code: result.code,
            error: result.error,
            ...(result.unavailable && { unavailable: true }),
          };
        }

        for (const schemaKind of HYPER_ARTIFACT_SCHEMA_KINDS) {
          const filePath = path.join(tempDir, `${schemaKind}.schema.json`);
          if (!fs.existsSync(filePath)) continue;
          const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
          if (isRecord(parsed)) {
            this.schemaCache.set(schemaKind, parsed);
          }
        }

        const loaded = this.schemaCache.get(kind);
        if (!loaded) {
          return {
            ok: false,
            code: 'schema_missing',
            error: `Artifact Runtime did not write ${kind}.schema.json.`,
          };
        }
        return { ok: true, kind, schema: structuredClone(loaded) };
      } finally {
        if (tempDir) {
          try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
        }
      }
    } catch (error) {
      return {
        ok: false,
        code: 'unexpected_error',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
