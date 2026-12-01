import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { HYPER_UPDATE_RUNNER_SCRIPT } from './HyperUpdateRunnerScript';
import { powerShellExecutable } from './powershell';

export interface HyperDownloadedUpdate {
  version: string;
  directory: string;
  file: string;
  sha256: string;
  size: number;
}

export interface HyperLaunchUpdateRequest extends HyperDownloadedUpdate {
  cacheDir: string;
  appPath: string;
  restartArgs?: string[];
}

function assertHyperUpdateDirectory(cacheDir: string, directory: string): string {
  const resolved = path.resolve(directory);
  if (path.dirname(resolved) !== path.resolve(cacheDir) || !/^update-[A-Za-z0-9]+$/.test(path.basename(resolved))) {
    throw new Error('Invalid temporary update directory.');
  }
  return resolved;
}

export async function removeHyperUpdateDirectory(cacheDir: string, directory: string): Promise<void> {
  const target = assertHyperUpdateDirectory(cacheDir, directory);
  const stat = await fs.lstat(target).catch(() => null);
  if (!stat) return;
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('Invalid temporary update directory.');
  }
  await fs.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export async function cleanupHyperUpdateCache(cacheDir: string): Promise<void> {
  await fs.mkdir(cacheDir, { recursive: true });
  for (const entry of await fs.readdir(cacheDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !/^update-[A-Za-z0-9]+$/.test(entry.name)) {
      continue;
    }
    const directory = path.join(cacheDir, entry.name);
    try {
      const runner = JSON.parse(await fs.readFile(path.join(directory, 'ready.json'), 'utf8')) as { pid?: unknown };
      if (typeof runner.pid === 'number' && Number.isSafeInteger(runner.pid) && runner.pid > 0) {
        try {
          process.kill(runner.pid, 0);
          continue;
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== 'ESRCH') {
            continue;
          }
        }
      }
    } catch {
      /* Interrupted downloads have no running installer helper. */
    }
    await removeHyperUpdateDirectory(cacheDir, directory);
  }
}

export async function takeHyperInstallError(cacheDir: string): Promise<string | null> {
  const file = path.join(cacheDir, 'last-install.json');
  try {
    const result = JSON.parse(await fs.readFile(file, 'utf8')) as { success?: unknown };
    await fs.unlink(file);
    return result.success === false
      ? 'The update could not be installed. Download it again and retry, or download the installer from the release page.'
      : null;
  } catch {
    return null;
  }
}

export async function verifyHyperInstaller(update: Pick<HyperDownloadedUpdate, 'file' | 'size' | 'sha256'>): Promise<void> {
  const stat = await fs.lstat(update.file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== update.size) {
    throw new Error('The downloaded installer has changed. Download it again.');
  }
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(update.file)) {
    hash.update(bytes);
  }
  if (hash.digest('hex') !== update.sha256) {
    throw new Error('The downloaded installer has changed. Download it again.');
  }
}

/**
 * Launches a detached Windows PowerShell helper outside Electron so Windows can replace
 * the HyperTask executable cleanly after Electron exits. Readiness is confirmed via
 * `ready.json` before the caller quits.
 */
export async function launchHyperUpdateInstaller(update: HyperLaunchUpdateRequest): Promise<void> {
  if (process.platform !== 'win32') {
    throw new Error('In-app installation is available on Windows.');
  }
  assertHyperUpdateDirectory(update.cacheDir, update.directory);
  if (path.dirname(path.resolve(update.file)) !== path.resolve(update.directory)) {
    throw new Error('Invalid installer path.');
  }
  const script = path.join(update.directory, 'install.ps1');
  await fs.writeFile(script, HYPER_UPDATE_RUNNER_SCRIPT, 'utf8');
  await fs.writeFile(
    path.join(update.directory, 'job.json'),
    JSON.stringify({
      cacheDir: path.resolve(update.cacheDir),
      directory: path.resolve(update.directory),
      installer: update.file,
      sha256: update.sha256,
      parentPid: process.pid,
      appPath: update.appPath,
      restartArgs: update.restartArgs ?? [],
      version: update.version,
    }),
    'utf8',
  );

  const executable = powerShellExecutable();
  const helperLog = path.join(update.directory, 'helper.log');
  // Start-Process gives the hidden helper its own console so it survives parent exit.
  // Node's DETACHED_PROCESS flag makes Windows PowerShell skip -File on some systems.
  // Keep the command static; the script path travels through an environment variable.
  const bootstrap =
    "$ErrorActionPreference = 'Stop'; $helper = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ('\"' + $env:HYPERTASK_UPDATE_SCRIPT + '\"')) -WindowStyle Hidden -PassThru; [Console]::WriteLine($helper.Id)";

  const child = spawn(
    executable,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(bootstrap, 'utf16le').toString('base64')],
    {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HYPERTASK_UPDATE_SCRIPT: script },
    },
  );

  let output = '';
  let errors = '';
  child.stdout.on('data', (bytes: Buffer) => {
    output = (output + bytes.toString()).slice(0, 16000);
  });
  child.stderr.on('data', (bytes: Buffer) => {
    errors = (errors + bytes.toString()).slice(0, 16000);
  });

  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`Windows could not launch the update helper. ${errors}`)),
    );
  });

  const helperPid = Number(output.trim());
  if (!Number.isSafeInteger(helperPid) || helperPid <= 0) {
    throw new Error('Windows did not return an update helper process.');
  }

  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        process.kill(helperPid, 0);
      } catch {
        throw new Error('The update helper stopped before installation.');
      }
      try {
        const ready = JSON.parse(await fs.readFile(path.join(update.directory, 'ready.json'), 'utf8')) as { pid?: unknown };
        if (ready.pid === helperPid) return;
      } catch {
        /* Wait until the helper has validated its job and is ready. */
      }
      await delay(100);
    }
    throw new Error('Windows could not start the update helper. Try again or download the installer from the release page.');
  } catch (error) {
    try {
      process.kill(helperPid);
    } catch {
      /* The helper may have already exited. */
    }
    const details = await fs.readFile(helperLog, 'utf8').catch(() => '');
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}${details ? '\n' + details.slice(0, 16000) : ''}`);
  }
}
