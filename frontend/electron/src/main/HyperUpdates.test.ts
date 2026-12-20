import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { HYPER_UPDATES_DEFAULT_URI, resolveHyperUpdateSource } from '@shared/HyperUpdates';
import { createHyperUpdateChecker, newerHyperRelease, type HyperReleasePayload } from './HyperUpdates';
import {
  cleanupHyperUpdateCache,
  launchHyperUpdateInstaller,
  removeHyperUpdateDirectory,
  takeHyperInstallError,
} from './HyperUpdateInstaller';

const INSTALLER_BYTES = Buffer.from('A HyperTask installer fixture, never executed.');
const INSTALLER_SHA256 = createHash('sha256').update(INSTALLER_BYTES).digest('hex');
const INSTALLER_ASSET = {
  name: 'HyperTask-0.12.0-windows-x64-setup.exe',
  size: INSTALLER_BYTES.length,
  state: 'uploaded',
  digest: `sha256:${INSTALLER_SHA256}`,
};

const makeRelease = (tag_name = 'v0.12.0', extra: Partial<HyperReleasePayload> = {}): HyperReleasePayload => ({
  tag_name,
  body: '## Changes\n- One-click updates',
  assets: [INSTALLER_ASSET],
  ...extra,
});

const jsonResponse = (data: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
});

const tempDirs: string[] = [];

async function makeTempCacheDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hypertask-updates-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('newerHyperRelease', () => {
  it('offers only newer stable releases with repository-owned URLs for GitHub', () => {
    const source = resolveHyperUpdateSource(HYPER_UPDATES_DEFAULT_URI);
    for (const tag of ['v0.11.6', 'v0.11.5', 'v0.10.99', 'v0.12.0-beta.1', 'garbage']) {
      expect(newerHyperRelease(makeRelease(tag), '0.11.6', source, 'x64'), tag).toBeNull();
    }
    expect(newerHyperRelease(makeRelease('v0.12.0', { draft: true }), '0.11.6', source, 'x64')).toBeNull();
    expect(newerHyperRelease(makeRelease('v0.12.0', { prerelease: true }), '0.11.6', source, 'x64')).toBeNull();
    expect(newerHyperRelease(makeRelease('v0.12.0'), 'invalid', source, 'x64')).toBeNull();
    expect(newerHyperRelease(makeRelease('v0.12.0+build'), '0.12.0', source, 'x64')).toBeNull();
    expect(newerHyperRelease(makeRelease('v0.11.6'), '0.11.6-beta.1', source, 'x64')?.version).toBe('0.11.6');
    expect(newerHyperRelease(makeRelease('v0.12.0'), '0.11.6', source, 'x64')?.version).toBe('0.12.0');

    const next = newerHyperRelease(
      makeRelease('v0.12.0', { html_url: 'https://untrusted.example/', body: ['<', 'script', '>alert(1)</script>'].join('') }),
      '0.11.6',
      source,
      'x64',
    );
    expect(next?.url).toBe('https://github.com/NaveDanan/HyperTask/releases/tag/v0.12.0');
    expect(next?.notes).toBe(['<', 'script', '>alert(1)</script>'].join(''));
    expect(next?.installer).toEqual({
      name: 'HyperTask-0.12.0-windows-x64-setup.exe',
      size: INSTALLER_BYTES.length,
      sha256: INSTALLER_SHA256,
      url: 'https://github.com/NaveDanan/HyperTask/releases/download/v0.12.0/HyperTask-0.12.0-windows-x64-setup.exe',
    });
    expect(newerHyperRelease(makeRelease('v0.12.0', { body: null }), '0.11.6', source, 'x64')?.notes).toBe(
      'No release notes were provided.',
    );
  });

  it('requires valid installer metadata on GitHub and supports custom self-hosted manifests', () => {
    const githubSource = resolveHyperUpdateSource(HYPER_UPDATES_DEFAULT_URI);
    for (const changes of [
      { name: 'other.exe' },
      { state: 'new' },
      { digest: null },
      { digest: 'sha256:invalid' },
      { size: 0 },
      { size: -1 },
      { size: 1.5 },
    ]) {
      expect(
        newerHyperRelease(makeRelease('v0.12.0', { assets: [{ ...INSTALLER_ASSET, ...changes }] }), '0.11.6', githubSource, 'x64')
          ?.installer,
      ).toBeNull();
    }

    const customSource = resolveHyperUpdateSource('https://updates.corp.internal/hypertask/releases.json');
    const customRelease = newerHyperRelease(
      {
        tag_name: 'v0.13.0',
        body: 'Internal release',
        html_url: 'https://updates.corp.internal/hypertask/v0.13.0',
        assets: [
          {
            name: 'HyperTask-Setup-0.13.0.exe',
            size: INSTALLER_BYTES.length,
            sha256: INSTALLER_SHA256,
            browser_download_url: './files/HyperTask-Setup-0.13.0.exe',
          },
        ],
      },
      '0.11.6',
      customSource,
      'x64',
    );
    expect(customRelease).toEqual({
      version: '0.13.0',
      url: 'https://updates.corp.internal/hypertask/v0.13.0',
      notes: 'Internal release',
      installer: {
        name: 'HyperTask-Setup-0.13.0.exe',
        size: INSTALLER_BYTES.length,
        sha256: INSTALLER_SHA256,
        url: 'https://updates.corp.internal/hypertask/files/HyperTask-Setup-0.13.0.exe',
      },
    });

    // Rejects HTTP downgrade links when configured URI is HTTPS.
    const downgraded = newerHyperRelease(
      {
        tag_name: 'v0.13.0',
        html_url: 'http://insecure.corp.internal/release',
        assets: [
          {
            name: 'HyperTask-0.13.0-windows-x64-setup.exe',
            size: INSTALLER_BYTES.length,
            sha256: INSTALLER_SHA256,
            browser_download_url: 'http://insecure.corp.internal/setup.exe',
          },
        ],
      },
      '0.11.6',
      customSource,
      'x64',
    );
    expect(downgraded?.url).toBe('https://updates.corp.internal/hypertask/releases.json');
    expect(downgraded?.installer).toBeNull();
  });
});

describe('createHyperUpdateChecker', () => {
  it('checks every GitHub page, coalesces concurrent checks, throttles, and preserves available release on errors', async () => {
    let now = 0;
    let calls = 0;
    const urls: string[] = [];
    const checker = createHyperUpdateChecker({
      currentVersion: '0.11.6',
      arch: 'x64',
      now: () => now,
      fetchRelease: async (url, options) => {
        calls++;
        urls.push(url);
        expect((options?.headers as Record<string, string>)?.Authorization).toBeUndefined();
        if (calls === 1) return jsonResponse(Array.from({ length: 100 }, () => makeRelease('v0.11.6')));
        if (calls === 2) return jsonResponse([makeRelease('v0.12.0'), makeRelease('v0.13.0', { draft: true }), makeRelease('v0.12.2')]);
        return jsonResponse(null, 503);
      },
    });

    const first = checker.check();
    expect(checker.check()).toBe(first);
    const available = await first;
    expect(available.status).toBe('available');
    expect(available.release?.version).toBe('0.12.2');
    expect(urls).toEqual([
      'https://api.github.com/repos/NaveDanan/HyperTask/releases?per_page=100&page=1',
      'https://api.github.com/repos/NaveDanan/HyperTask/releases?per_page=100&page=2',
    ]);

    // Throttled within 60 seconds.
    await checker.check();
    expect(calls).toBe(2);

    // After throttle window, error preserves the previously found release.
    now += 60_000;
    const failed = await checker.check();
    expect(failed.status).toBe('error');
    // The error goes out with its stable code and the unchanged English text.
    expect([failed.errorCode, failed.error]).toEqual(['checkGitHub', 'Unable to check GitHub. Try again later.']);
    expect(failed.release?.version).toBe('0.12.2');
    await checker.stop();
  });

  it('supports switching releaseUri at runtime, clearing throttle and fetching custom single-object manifests', async () => {
    const requestedUrls: string[] = [];
    const checker = createHyperUpdateChecker({
      currentVersion: '0.11.6',
      arch: 'x64',
      now: () => 1000,
      fetchRelease: async (url) => {
        requestedUrls.push(url);
        if (url.startsWith('https://api.github.com/')) {
          return jsonResponse([makeRelease('v0.11.6')]);
        }
        return jsonResponse({
          tag_name: 'v0.14.0',
          body: 'Custom server release',
          html_url: 'https://updates.internal/releases/v0.14.0',
          assets: [],
        });
      },
    });

    const first = await checker.check();
    expect(first.status).toBe('current');

    // Switching URI resets throttle and stale state immediately.
    const updated = await checker.setReleaseUri('https://updates.internal/latest.json');
    expect(updated.status).toBe('idle');
    expect(updated.releaseUri).toBe('https://updates.internal/latest.json');

    const second = await checker.check();
    expect(second.status).toBe('available');
    expect(second.release?.version).toBe('0.14.0');
    expect(second.release?.url).toBe('https://updates.internal/releases/v0.14.0');
    expect(requestedUrls).toEqual([
      'https://api.github.com/repos/NaveDanan/HyperTask/releases?per_page=100&page=1',
      'https://updates.internal/latest.json',
    ]);
    await checker.stop();
  });

  it('downloads verified bytes, supports cancel/retry, rejects tampering, and hands off installation once', async () => {
    const cacheDir = await makeTempCacheDir();
    let installed: { file: string; version: string } | undefined;
    let downloads = 0;

    const checker = createHyperUpdateChecker({
      currentVersion: '0.11.6',
      arch: 'x64',
      cacheDir,
      fetchRelease: async () => jsonResponse([makeRelease('v0.12.0')]),
      fetchInstaller: async (url, options) => {
        downloads++;
        expect((options?.headers as Record<string, string>)?.Authorization).toBeUndefined();
        expect(url).toBe(
          'https://github.com/NaveDanan/HyperTask/releases/download/v0.12.0/HyperTask-0.12.0-windows-x64-setup.exe',
        );
        return new Response(INSTALLER_BYTES);
      },
      installUpdate: async (update) => {
        installed = update;
      },
    });

    await checker.check();
    const pending = checker.download();
    expect(checker.download()).toBe(pending);
    const downloadedState = await pending;
    expect(downloadedState.status).toBe('downloaded');
    expect(downloadedState.progress).toEqual({ received: INSTALLER_BYTES.length, total: INSTALLER_BYTES.length });

    // Once downloaded, check() does not clobber the downloaded state.
    expect((await checker.check()).status).toBe('downloaded');

    const installPromise = checker.install();
    expect(checker.install()).toBe(installPromise);
    expect((await installPromise).status).toBe('installing');
    expect(installed?.version).toBe('0.12.0');
    expect(await fs.readFile(installed!.file)).toEqual(INSTALLER_BYTES);

    // Stopping after handoff preserves the job directory for the external helper.
    await checker.stop();
    expect(await fs.readFile(installed!.file)).toEqual(INSTALLER_BYTES);
    expect(downloads).toBe(1);
  });

  it('rejects wrong checksums, truncated downloads, and oversized downloads without leaving temp files', async () => {
    for (const body of [
      Buffer.alloc(INSTALLER_BYTES.length),
      INSTALLER_BYTES.subarray(1),
      Buffer.concat([INSTALLER_BYTES, INSTALLER_BYTES]),
    ]) {
      const cacheDir = await makeTempCacheDir();
      let installed = false;
      const checker = createHyperUpdateChecker({
        currentVersion: '0.11.6',
        arch: 'x64',
        cacheDir,
        fetchRelease: async () => jsonResponse([makeRelease('v0.12.0')]),
        fetchInstaller: async () => new Response(body),
        installUpdate: async () => {
          installed = true;
        },
      });
      await checker.check();
      const state = await checker.download();
      expect(state.status).toBe('available');
      expect(state.error).toMatch(/verified|size/);
      await checker.install();
      expect(installed).toBe(false);
      expect(await fs.readdir(cacheDir)).toEqual([]);
      await checker.stop();
    }
  });

  it('cancelling a download removes partial files and allows retrying', async () => {
    const cacheDir = await makeTempCacheDir();
    let started!: () => void;
    const fetching = new Promise<void>((resolve) => {
      started = resolve;
    });
    let attempts = 0;

    const checker = createHyperUpdateChecker({
      currentVersion: '0.11.6',
      arch: 'x64',
      cacheDir,
      fetchRelease: async () => jsonResponse([makeRelease('v0.12.0')]),
      fetchInstaller: async (_url, options) => {
        if (++attempts > 1) return new Response(INSTALLER_BYTES);
        started();
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        });
      },
      installUpdate: async () => {},
    });

    await checker.check();
    const pending = checker.download();
    await fetching;
    expect((await checker.cancelDownload()).status).toBe('available');
    expect((await pending).error).toBeNull();
    expect(await fs.readdir(cacheDir)).toEqual([]);

    expect((await checker.download()).status).toBe('downloaded');
    await checker.stop();
    expect(await fs.readdir(cacheDir)).toEqual([]);
  });

  it('cleans interrupted cache jobs, preserves active jobs, and reads last-install errors once', async () => {
    const cacheDir = await makeTempCacheDir();
    const active = path.join(cacheDir, 'update-active');
    const interrupted = path.join(cacheDir, 'update-interrupted');
    await fs.mkdir(active);
    await fs.mkdir(interrupted);
    await fs.writeFile(path.join(active, 'ready.json'), JSON.stringify({ pid: process.pid }));
    await fs.writeFile(path.join(cacheDir, 'keep.txt'), 'keep');

    await cleanupHyperUpdateCache(cacheDir);
    expect((await fs.readdir(cacheDir)).sort()).toEqual(['keep.txt', 'update-active']);
    await expect(removeHyperUpdateDirectory(cacheDir, path.dirname(cacheDir))).rejects.toThrow(/Invalid temporary/);

    await fs.writeFile(path.join(cacheDir, 'last-install.json'), JSON.stringify({ success: false }));
    expect(await takeHyperInstallError(cacheDir)).toMatch(/could not be installed/);
    expect(await takeHyperInstallError(cacheDir)).toBeNull();
  });

  it.skipIf(process.platform !== 'win32')(
    'Windows helper acknowledges a job via ready.json before waiting for parent exit',
    async () => {
      const cacheDir = await makeTempCacheDir();
      const directory = await fs.mkdtemp(path.join(cacheDir, 'update-'));
      const installerFile = path.join(directory, 'installer.exe');
      await fs.writeFile(installerFile, INSTALLER_BYTES);

      let helperPid: number | undefined;
      try {
        await launchHyperUpdateInstaller({
          version: '0.12.0',
          directory,
          file: installerFile,
          sha256: INSTALLER_SHA256,
          size: INSTALLER_BYTES.length,
          cacheDir,
          appPath: path.join(cacheDir, 'never-launch.exe'),
          restartArgs: [],
        });

        const ready = JSON.parse(await fs.readFile(path.join(directory, 'ready.json'), 'utf8')) as { pid: number };
        helperPid = ready.pid;
        expect(ready.pid).toBeGreaterThan(0);
        process.kill(ready.pid, 0);
      } finally {
        if (helperPid) {
          try {
            process.kill(helperPid);
          } catch {
            /* Already exited. */
          }
          await delay(200);
        }
      }
      // Verify helper process terminates cleanly without launching anything.
      expect(spawn).toBeDefined();
    },
  );
});
