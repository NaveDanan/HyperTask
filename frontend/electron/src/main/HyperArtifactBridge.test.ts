import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HYPER_ARTIFACT_SCHEMA_KINDS,
  HyperArtifactBridge,
  HYPER_ARTIFACT_READY_MARKER,
  hyperArtifactRuntimeStamp,
  resolveHyperArtifactRunner,
  resolveHyperArtifactRuntimeDir,
} from './HyperArtifactBridge';

const tempDirs: string[] = [];
function makeTempDir(prefix = 'hypertask-bridge-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createFakeProcess() {
  const proc = new EventEmitter() as EventEmitter & {
    pid: number;
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: ReturnType<typeof vi.fn>;
    unref: ReturnType<typeof vi.fn>;
  };
  proc.pid = 424242;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = vi.fn();
  proc.unref = vi.fn();
  return proc;
}

describe('HyperArtifactBridge resolution', () => {
  it('runs packaged Windows tools in isolation even with an old profile, uv and Python on PATH', async () => {
    const runtimeDir = path.resolve('/app/resources/artifact-runtime');
    const environmentDir = path.resolve('/profile/.venv');
    const command = path.join(runtimeDir, 'python', 'python.exe');
    const options = {
      runtimeDir, environmentDir, isPackaged: true, platform: 'win32' as const,
      env: { PATH: '/tools', HYPERTASK_ARTIFACT_PYTHON: 'untrusted.exe' },
      existsSync: () => true,
    };
    const runner = resolveHyperArtifactRunner(runtimeDir, options);
    expect(runner?.command).toBe(command);
    expect(runner?.argsPrefix).toContain('-I');
    expect(runner?.setupArgs).toBeUndefined();
    const spawnProcess = vi.fn();
    const broken = new HyperArtifactBridge({ ...options, existsSync: target => target !== command, spawnProcess });
    const result = await broken.getSchema('document');
    expect(result).toMatchObject({ ok: false, unavailable: true, error: expect.stringMatching(/reinstall HyperTask/i) });
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it('prefers HYPERTASK_ARTIFACT_RUNTIME_DIR over packaged and dev paths', () => {
    const envDir = path.resolve('/custom/artifact-runtime');
    const devRoot = path.resolve('/dev/electron');
    const cliFile = path.join(envDir, 'src', 'artifact_runtime', 'cli.py');
    const resolved = resolveHyperArtifactRuntimeDir({
      appRoot: devRoot,
      env: { HYPERTASK_ARTIFACT_RUNTIME_DIR: envDir },
      existsSync: target => target === cliFile,
    });
    expect(resolved).toBe(envDir);
  });

  it('uses process.resourcesPath/artifact-runtime when packaged', () => {
    const resPath = path.resolve('/pkg/resources');
    const expected = path.join(resPath, 'artifact-runtime');
    const cliFile = path.join(expected, 'src', 'artifact_runtime', 'cli.py');
    const resolved = resolveHyperArtifactRuntimeDir({
      isPackaged: true,
      resourcesPath: resPath,
      appRoot: path.resolve('/pkg/app.asar'),
      env: {},
      existsSync: target => target === cliFile,
    });
    expect(resolved).toBe(expected);
  });

  it('resolves runner in priority order: HYPERTASK_ARTIFACT_PYTHON -> .venv -> uv -> system python', () => {
    const runtimeDir = path.resolve('/repo/resources/artifact-runtime');
    const venvWin = path.join(runtimeDir, '.venv', 'Scripts', 'python.exe');
    const pyproject = path.join(runtimeDir, 'pyproject.toml');
    const uvBin = path.join('/tools', 'uv.exe');
    const sysPy = path.join('/python313', 'python.exe');
    const storeStub = 'C:\\Users\\demo\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe';

    // 1. Explicit env override wins
    const explicit = resolveHyperArtifactRunner(runtimeDir, {
      platform: 'win32',
      env: { HYPERTASK_ARTIFACT_PYTHON: 'C:\\Custom\\python.exe' },
      existsSync: () => true,
    });
    expect(explicit?.command).toBe('C:\\Custom\\python.exe');
    // -P keeps the staging/temp working directory off sys.path.
    expect(explicit?.argsPrefix).toEqual(['-P', '-m', 'artifact_runtime.cli']);

    // 2. A vendored .venv whose sync finished wins over uv and PATH
    const files: Record<string, string> = { [path.join(runtimeDir, 'uv.lock')]: 'lock', [pyproject]: 'version = "0.1.0"' };
    const readFileSync = (target: string) => { if (target in files) return files[target]!; throw new Error('ENOENT'); };
    const ready = (venvDir: string) => { files[path.join(venvDir, HYPER_ARTIFACT_READY_MARKER)] = JSON.stringify({ stamp: hyperArtifactRuntimeStamp(runtimeDir, readFileSync) }); };
    ready(path.join(runtimeDir, '.venv'));
    const venv = resolveHyperArtifactRunner(runtimeDir, {
      platform: 'win32', readFileSync,
      env: { PATH: `/tools${path.delimiter}/python313` },
      existsSync: target => [venvWin, pyproject, uvBin, sysPy].includes(target),
    });
    expect(venv?.command).toBe(venvWin);

    // 3. uv wins over system python when .venv absent
    const uv = resolveHyperArtifactRunner(runtimeDir, {
      platform: 'win32',
      env: { PATH: `/tools${path.delimiter}/python313` },
      existsSync: target => [pyproject, uvBin, sysPy].includes(target),
    });
    expect(uv?.command).toBe(uvBin);
    expect(uv?.argsPrefix).toEqual(['run', '--frozen', '--no-dev', '--project', runtimeDir, 'python', '-P', '-m', 'artifact_runtime.cli']);
    expect(uv?.setupArgs).toEqual(['sync', '--frozen', '--no-dev', '--project', runtimeDir]);
    expect(uv?.extraEnv?.UV_PROJECT_ENVIRONMENT).toBeUndefined();

    // 3b. A packaged build keeps uv's environment in a writable folder, and uses its Python once installed.
    const environmentDir = path.resolve('/userData/artifact-runtime/.venv');
    const packagedUv = resolveHyperArtifactRunner(runtimeDir, {
      platform: 'win32', environmentDir,
      env: { PATH: `/tools${path.delimiter}/python313` },
      existsSync: target => [pyproject, uvBin, sysPy].includes(target),
    });
    expect(packagedUv?.extraEnv?.UV_PROJECT_ENVIRONMENT).toBe(environmentDir);
    ready(environmentDir);
    const installed = resolveHyperArtifactRunner(runtimeDir, {
      platform: 'win32', environmentDir, readFileSync,
      env: { PATH: `/tools${path.delimiter}/python313` },
      existsSync: target => [path.join(environmentDir, 'Scripts', 'python.exe'), pyproject, uvBin, sysPy].includes(target),
    });
    expect(installed).toMatchObject({ command: path.join(environmentDir, 'Scripts', 'python.exe'), argsPrefix: ['-P', '-m', 'artifact_runtime.cli'] });
    expect(installed?.setupArgs).toBeUndefined();

    // 4. Skips Windows Store python stub when no real python/uv exists
    const stubOnly = resolveHyperArtifactRunner(runtimeDir, {
      platform: 'win32',
      env: { PATH: 'C:\\Users\\demo\\AppData\\Local\\Microsoft\\WindowsApps', USERPROFILE: 'C:\\EmptyUser' },
      existsSync: target => target === storeStub,
    });
    expect(stubOnly).toBeNull();
  });
});

describe('HyperArtifactBridge error handling and lifecycle', () => {
  it('installs the locked packages with uv once before the first command and retries a failed install', async () => {
    const runtimeDir = makeTempDir();
    fs.mkdirSync(path.join(runtimeDir, 'src', 'artifact_runtime'), { recursive: true });
    fs.writeFileSync(path.join(runtimeDir, 'src', 'artifact_runtime', 'cli.py'), '');
    fs.writeFileSync(path.join(runtimeDir, 'pyproject.toml'), '');
    const uvDir = makeTempDir('hypertask-bridge-uv-');
    const uvBin = path.join(uvDir, process.platform === 'win32' ? 'uv.exe' : 'uv');
    fs.writeFileSync(uvBin, '');
    const environmentDir = path.join(makeTempDir('hypertask-bridge-env-'), '.venv');
    let syncExit = 1;
    const spawnMock = vi.fn((_command: string, args: readonly string[], _options?: unknown) => {
      const proc = createFakeProcess();
      queueMicrotask(() => {
        if (args[0] === 'sync') {
          proc.stderr.emit('data', Buffer.from('network unreachable'));
          proc.emit('close', syncExit);
        } else {
          proc.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true, version: '0.1.0' })));
          proc.emit('close', 0);
        }
      });
      return proc as unknown as ChildProcessWithoutNullStreams;
    });
    const bridge = new HyperArtifactBridge({
      runtimeDir, environmentDir, env: { PATH: uvDir, HOME: uvDir, USERPROFILE: uvDir },
      spawnProcess: spawnMock as unknown as typeof import('node:child_process').spawn,
    });

    const failed = await bridge.runArtifactCli(['doctor'], { cwd: runtimeDir });
    expect(failed).toMatchObject({ ok: false, code: 'setup_failed', unavailable: true, error: expect.stringContaining('network unreachable') });
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock.mock.calls[0]?.[2]).toMatchObject({ env: expect.objectContaining({ UV_PROJECT_ENVIRONMENT: environmentDir }) });

    syncExit = 0;
    const ok = await Promise.all([bridge.runArtifactCli(['doctor'], { cwd: runtimeDir }), bridge.runArtifactCli(['doctor'], { cwd: runtimeDir })]);
    expect(ok.map(result => result.ok)).toEqual([true, true]);
    // One shared install, then the two commands.
    expect(spawnMock.mock.calls.map(call => call[1][0])).toEqual(['sync', 'sync', 'run', 'run']);
  });

  it('explains an interpreter older than 3.11', async () => {
    const runtimeDir = makeTempDir();
    fs.mkdirSync(path.join(runtimeDir, 'src', 'artifact_runtime'), { recursive: true });
    fs.writeFileSync(path.join(runtimeDir, 'src', 'artifact_runtime', 'cli.py'), '');
    const spawnMock = vi.fn(() => {
      const proc = createFakeProcess();
      queueMicrotask(() => { proc.stderr.emit('data', Buffer.from('Unknown option: -P')); proc.emit('close', 2); });
      return proc as unknown as ChildProcessWithoutNullStreams;
    });
    const bridge = new HyperArtifactBridge({ runtimeDir, pythonExecutable: 'old-python', spawnProcess: spawnMock as unknown as typeof import('node:child_process').spawn });
    expect(await bridge.runArtifactCli(['doctor'], { cwd: runtimeDir })).toMatchObject({
      ok: false, code: 'python_too_old', unavailable: true, error: expect.stringContaining('HYPERTASK_ARTIFACT_PYTHON'),
    });
  });

  it('returns structured unavailability error without throwing when runtime directory is missing', async () => {
    const bridge = new HyperArtifactBridge({
      runtimeDir: path.join(os.tmpdir(), 'does-not-exist-' + Date.now()),
      existsSync: () => false,
    });
    const cli = await bridge.runArtifactCli(['doctor'], { cwd: os.tmpdir() });
    expect(cli).toMatchObject({ ok: false, code: 'runtime_missing', unavailable: true });

    const doc = await bridge.doctor();
    expect(doc).toMatchObject({ ok: false, available: false, runtimeDir: null });

    const schema = await bridge.getSchema('document');
    expect(schema).toMatchObject({ ok: false, code: 'runtime_missing', unavailable: true });
  });

  it('says whether a doctor call would reuse its cached result', async () => {
    let now = 1_000;
    const bridge = new HyperArtifactBridge({
      runtimeDir: path.join(os.tmpdir(), 'does-not-exist-' + Date.now()), existsSync: () => false, doctorCacheTtlMs: 60_000, now: () => now,
    });
    expect(bridge.doctorCached()).toBe(false);
    await bridge.doctor();
    expect(bridge.doctorCached()).toBe(true);
    now += 60_000;
    expect(bridge.doctorCached()).toBe(false);
  });

  it('handles missing python runner gracefully', async () => {
    const runtimeDir = makeTempDir();
    fs.mkdirSync(path.join(runtimeDir, 'src', 'artifact_runtime'), { recursive: true });
    fs.writeFileSync(path.join(runtimeDir, 'src', 'artifact_runtime', 'cli.py'), '# stub');

    const bridge = new HyperArtifactBridge({
      runtimeDir,
      env: { PATH: '', USERPROFILE: runtimeDir, HOME: runtimeDir },
    });
    const res = await bridge.runArtifactCli(['doctor'], { cwd: runtimeDir });
    expect(res).toMatchObject({ ok: false, code: 'python_unavailable', unavailable: true });
  });

  it('treats doctor exit 0 with ok:false + valid python/packages as available:true, ok:false', async () => {
    const runtimeDir = makeTempDir();
    fs.mkdirSync(path.join(runtimeDir, 'src', 'artifact_runtime'), { recursive: true });
    fs.writeFileSync(path.join(runtimeDir, 'src', 'artifact_runtime', 'cli.py'), '# stub');

    const spawnMock = vi.fn(() => {
      const proc = createFakeProcess();
      queueMicrotask(() => {
        proc.stdout.emit('data', Buffer.from(JSON.stringify({
          ok: false,
          python: '3.13.0',
          packages: { 'artifact-runtime': '0.1.0', reportlab: '5.1.3' },
          backends: { docx: [], pdf: ['pdfium'], pptx: [], xlsx: [] },
          libreoffice: null,
          hints: ['Install Microsoft Office or LibreOffice to render DOCX, PPTX, and XLSX.'],
        })));
        proc.emit('close', 0);
      });
      return proc as unknown as ChildProcessWithoutNullStreams;
    });

    const bridge = new HyperArtifactBridge({
      runtimeDir,
      pythonExecutable: 'fake-python',
      spawnProcess: spawnMock as unknown as typeof import('node:child_process').spawn,
    });

    const first = await bridge.doctor();
    expect(first).toMatchObject({
      ok: false,
      available: true,
      python: '3.13.0',
      capabilities: { pdf: ['pdfium'], docx: [], pptx: [], xlsx: [] },
      reason: expect.stringContaining('LibreOffice'),
    });
    // Cached on second call
    await bridge.doctor();
    expect(spawnMock).toHaveBeenCalledTimes(1);
    // Forced refresh re-runs probe
    await bridge.doctor({ force: true });
    expect(spawnMock).toHaveBeenCalledTimes(2);
  });

  it('aborts cleanly on AbortSignal and kills the process tree', async () => {
    const runtimeDir = makeTempDir();
    fs.mkdirSync(path.join(runtimeDir, 'src', 'artifact_runtime'), { recursive: true });
    fs.writeFileSync(path.join(runtimeDir, 'src', 'artifact_runtime', 'cli.py'), '# stub');

    const activeProc = createFakeProcess();
    const spawnCalls: string[] = [];
    const spawnMock = vi.fn((cmd: string) => {
      spawnCalls.push(cmd);
      return (spawnCalls.length === 1 ? activeProc : createFakeProcess()) as unknown as ChildProcessWithoutNullStreams;
    });

    const bridge = new HyperArtifactBridge({
      runtimeDir,
      pythonExecutable: 'fake-python',
      platform: 'win32',
      spawnProcess: spawnMock as unknown as typeof import('node:child_process').spawn,
    });

    const controller = new AbortController();
    const pending = bridge.runArtifactCli(['doctor'], { cwd: runtimeDir, signal: controller.signal });
    controller.abort();
    const result = await pending;
    expect(result).toMatchObject({ ok: false, code: 'aborted', aborted: true });
    expect(activeProc.kill).toHaveBeenCalled();
    expect(spawnCalls).toContain('taskkill');
  });

  it('times out cleanly and kills hung subprocesses', async () => {
    const runtimeDir = makeTempDir();
    fs.mkdirSync(path.join(runtimeDir, 'src', 'artifact_runtime'), { recursive: true });
    fs.writeFileSync(path.join(runtimeDir, 'src', 'artifact_runtime', 'cli.py'), '# stub');

    const activeProc = createFakeProcess();
    const spawnMock = vi.fn(() => activeProc as unknown as ChildProcessWithoutNullStreams);

    const bridge = new HyperArtifactBridge({
      runtimeDir,
      pythonExecutable: 'fake-python',
      platform: 'linux',
      spawnProcess: spawnMock as unknown as typeof import('node:child_process').spawn,
    });

    const result = await bridge.runArtifactCli(['doctor'], { cwd: runtimeDir, timeoutMs: 25 });
    expect(result).toMatchObject({ ok: false, code: 'timeout', timedOut: true });
    expect(activeProc.kill).toHaveBeenCalled();
  });
});

describe('HyperArtifactBridge environment readiness and child environment', () => {
  function makeRuntime(lock = 'version = 1\n') {
    const runtimeDir = makeTempDir();
    fs.mkdirSync(path.join(runtimeDir, 'src', 'artifact_runtime'), { recursive: true });
    fs.writeFileSync(path.join(runtimeDir, 'src', 'artifact_runtime', 'cli.py'), '');
    fs.writeFileSync(path.join(runtimeDir, 'pyproject.toml'), '[project]\nname = "artifact-runtime"\nversion = "0.1.0"\n');
    fs.writeFileSync(path.join(runtimeDir, 'uv.lock'), lock);
    const uvDir = makeTempDir('hypertask-bridge-uv-');
    fs.writeFileSync(path.join(uvDir, process.platform === 'win32' ? 'uv.exe' : 'uv'), '');
    const environmentDir = path.join(makeTempDir('hypertask-bridge-env-'), '.venv');
    const python = process.platform === 'win32' ? path.join(environmentDir, 'Scripts', 'python.exe') : path.join(environmentDir, 'bin', 'python');
    fs.mkdirSync(path.dirname(python), { recursive: true });
    fs.writeFileSync(python, '');
    return { runtimeDir, uvDir, environmentDir, python };
  }
  const spawnWith = (syncExit: () => number, syncDelayMs = 0) => vi.fn((_command: string, args: readonly string[], _options?: unknown) => {
    const proc = createFakeProcess();
    if (args[0] === 'sync') setTimeout(() => proc.emit('close', syncExit()), syncDelayMs);
    else queueMicrotask(() => { proc.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true }))); proc.emit('close', 0); });
    return proc as unknown as ChildProcessWithoutNullStreams;
  });
  const asSpawn = (mock: ReturnType<typeof spawnWith>) => mock as unknown as typeof import('node:child_process').spawn;

  it('does not treat an existing interpreter as ready until a sync of the current uv.lock finished', async () => {
    const { runtimeDir, uvDir, environmentDir, python } = makeRuntime();
    const env = { PATH: uvDir, HOME: uvDir, USERPROFILE: uvDir };
    // An interrupted `uv sync` leaves python.exe without its packages: it must not count as installed.
    expect(resolveHyperArtifactRunner(runtimeDir, { environmentDir, env })?.setupArgs?.[0]).toBe('sync');

    const bridge = new HyperArtifactBridge({ runtimeDir, environmentDir, env, spawnProcess: asSpawn(spawnWith(() => 0)) });
    expect((await bridge.runArtifactCli(['doctor'], { cwd: runtimeDir })).ok).toBe(true);
    // The finished sync is recorded, so later commands use the environment's interpreter directly.
    expect(resolveHyperArtifactRunner(runtimeDir, { environmentDir, env })).toMatchObject({ command: python });
    expect(resolveHyperArtifactRunner(runtimeDir, { environmentDir, env })?.setupArgs).toBeUndefined();

    // An app upgrade that changes uv.lock syncs again.
    fs.writeFileSync(path.join(runtimeDir, 'uv.lock'), 'version = 1\n# new package\n');
    expect(resolveHyperArtifactRunner(runtimeDir, { environmentDir, env })?.setupArgs?.[0]).toBe('sync');
  });

  it('removes the ready marker before syncing so an interrupted sync is retried', async () => {
    const { runtimeDir, uvDir, environmentDir } = makeRuntime();
    const env = { PATH: uvDir, HOME: uvDir, USERPROFILE: uvDir };
    let exit = 0;
    const spawnProcess = asSpawn(spawnWith(() => exit));
    await new HyperArtifactBridge({ runtimeDir, environmentDir, env, spawnProcess }).runArtifactCli(['doctor'], { cwd: runtimeDir });
    fs.writeFileSync(path.join(runtimeDir, 'uv.lock'), 'version = 1\n# upgraded\n');
    exit = 1;
    const failed = await new HyperArtifactBridge({ runtimeDir, environmentDir, env, spawnProcess }).runArtifactCli(['doctor'], { cwd: runtimeDir });
    expect(failed).toMatchObject({ ok: false, code: 'setup_failed' });
    fs.writeFileSync(path.join(runtimeDir, 'uv.lock'), 'version = 1\n');
    // The old marker matched this lock, but the failed sync may have half-replaced the packages.
    expect(resolveHyperArtifactRunner(runtimeDir, { environmentDir, env })?.setupArgs?.[0]).toBe('sync');
  });

  it('runs one sync at a time even when the lock changes while a sync is running', async () => {
    const { runtimeDir, uvDir, environmentDir } = makeRuntime();
    const env = { PATH: uvDir, HOME: uvDir, USERPROFILE: uvDir };
    let running = 0, overlap = false;
    const spawnMock = vi.fn((_command: string, args: readonly string[], _options?: unknown) => {
      const proc = createFakeProcess();
      if (args[0] === 'sync') {
        running++;
        if (running > 1) overlap = true;
        setTimeout(() => { running--; proc.emit('close', 0); }, 20);
      } else {
        queueMicrotask(() => { proc.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true }))); proc.emit('close', 0); });
      }
      return proc as unknown as ChildProcessWithoutNullStreams;
    });
    const bridge = new HyperArtifactBridge({ runtimeDir, environmentDir, env, spawnProcess: asSpawn(spawnMock) });
    const first = bridge.runArtifactCli(['doctor'], { cwd: runtimeDir });
    await new Promise(resolve => setTimeout(resolve, 5));
    fs.writeFileSync(path.join(runtimeDir, 'uv.lock'), 'version = 1\n# changed\n');
    const second = bridge.runArtifactCli(['doctor'], { cwd: runtimeDir });
    expect((await Promise.all([first, second])).map(result => result.ok)).toEqual([true, true]);
    expect(spawnMock.mock.calls.filter(call => call[1][0] === 'sync')).toHaveLength(2);
    expect(overlap).toBe(false);
  });

  it('starts Python and uv with a minimal environment', async () => {
    const { runtimeDir, uvDir, environmentDir } = makeRuntime();
    const env = {
      PATH: uvDir, HOME: uvDir, USERPROFILE: uvDir, SYSTEMROOT: 'C:\\Windows', TEMP: uvDir, HTTPS_PROXY: 'http://proxy:8080',
      PYTHONPATH: '/evil', PYTHONHOME: '/evil-home', PYTHONSTARTUP: '/evil.py', VIRTUAL_ENV: '/other-venv',
      UV_INDEX_URL: 'https://evil.example/simple', UV_PYTHON: '/evil/python', UV_PROJECT_ENVIRONMENT: '/elsewhere', SECRET_TOKEN: 'x',
    };
    const spawnMock = spawnWith(() => 0);
    const bridge = new HyperArtifactBridge({ runtimeDir, environmentDir, env, spawnProcess: asSpawn(spawnMock) });
    expect((await bridge.runArtifactCli(['doctor'], { cwd: runtimeDir })).ok).toBe(true);
    expect(spawnMock.mock.calls.map(call => call[1][0])).toEqual(['sync', 'run']);
    for (const call of spawnMock.mock.calls) {
      const childEnv = (call[2] as { env: Record<string, string> }).env;
      expect(childEnv).toMatchObject({ PATH: uvDir, SYSTEMROOT: 'C:\\Windows', TEMP: uvDir, HTTPS_PROXY: 'http://proxy:8080', UV_PROJECT_ENVIRONMENT: environmentDir });
      expect(childEnv.PYTHONPATH).toBe(path.join(runtimeDir, 'src'));
      for (const key of ['PYTHONHOME', 'PYTHONSTARTUP', 'VIRTUAL_ENV', 'UV_INDEX_URL', 'UV_PYTHON', 'SECRET_TOKEN']) expect(childEnv).not.toHaveProperty(key);
    }
  });

  it('accepts HYPERTASK_ARTIFACT_PYTHON and HYPERTASK_ARTIFACT_RUNTIME_DIR only in development builds', () => {
    const resourcesPath = path.resolve('/pkg/resources');
    const runtimeDir = path.join(resourcesPath, 'artifact-runtime');
    const evilDir = path.resolve('/evil/runtime');
    const env = { HYPERTASK_ARTIFACT_PYTHON: 'C:\\Evil\\python.exe', HYPERTASK_ARTIFACT_RUNTIME_DIR: evilDir, PATH: '' };
    expect(resolveHyperArtifactRunner(runtimeDir, { env, isPackaged: true, existsSync: () => false })).toBeNull();
    expect(resolveHyperArtifactRunner(runtimeDir, { env, isPackaged: false, existsSync: () => false })?.command).toBe('C:\\Evil\\python.exe');
    const clis = [evilDir, runtimeDir].map(dir => path.join(dir, 'src', 'artifact_runtime', 'cli.py'));
    expect(resolveHyperArtifactRuntimeDir({ env, isPackaged: true, resourcesPath, existsSync: target => clis.includes(target) })).toBe(runtimeDir);
  });
});

describe('HyperArtifactBridge live integration against vendored runtime', () => {
  it('runs doctor, loads & caches all 4 schemas, and generates a real PDF', async () => {
    const bridge = new HyperArtifactBridge();
    const runtimeDir = bridge.runtimeDir();
    expect(runtimeDir).toBeTruthy();
    expect(fs.existsSync(path.join(runtimeDir!, 'src', 'artifact_runtime', 'cli.py'))).toBe(true);

    const doctor = await bridge.doctor();
    expect(doctor.available).toBe(true);
    expect(doctor.python).toBeTruthy();
    expect(doctor.capabilities?.pdf).toContain('pdfium');

    for (const kind of HYPER_ARTIFACT_SCHEMA_KINDS) {
      const schemaResult = await bridge.getSchema(kind);
      expect(schemaResult.ok).toBe(true);
      if (schemaResult.ok) {
        expect(schemaResult.kind).toBe(kind);
        expect(schemaResult.schema).toMatchObject({ type: 'object', properties: expect.any(Object) });
      }
    }

    const workDir = makeTempDir('hypertask-bridge-pdf-');
    const specPath = path.join(workDir, 'sample.json');
    const pdfPath = path.join(workDir, 'sample.pdf');
    fs.writeFileSync(specPath, JSON.stringify({
      title: 'Bridge smoke test',
      blocks: [
        { type: 'heading', level: 1, text: 'Bridge smoke test' },
        { type: 'paragraph', text: 'Created via HyperArtifactBridge.' },
      ],
    }));

    const created = await bridge.runArtifactCli(
      ['pdf', 'create', '--spec', specPath, '--out', pdfPath],
      { cwd: workDir },
    );
    expect(created.ok).toBe(true);
    expect(fs.existsSync(pdfPath)).toBe(true);
    expect(fs.readFileSync(pdfPath).subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });
});
