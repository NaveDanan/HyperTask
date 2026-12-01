import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  HYPER_UPDATES_CHECK_INTERVAL_MS,
  HYPER_UPDATES_DEFAULT_URI,
  resolveHyperUpdateSource,
  validateHyperUpdateReleaseUri,
  type HyperUpdateInstallerInfo,
  type HyperUpdateRelease,
  type HyperUpdateSource,
  type HyperUpdateState,
} from '@shared/HyperUpdates';
import { isVendorUrl } from '@shared/self-hosted-policy';
import {
  removeHyperUpdateDirectory,
  verifyHyperInstaller,
  type HyperDownloadedUpdate,
} from './HyperUpdateInstaller';

export const HYPER_UPDATE_CHECK_INTERVAL = HYPER_UPDATES_CHECK_INTERVAL_MS;
const MAX_GITHUB_PAGES = 20;

export interface HyperParsedVersion {
  parts: [bigint, bigint, bigint];
  prerelease: boolean;
}

export interface HyperReleaseAssetPayload {
  name?: unknown;
  size?: unknown;
  state?: unknown;
  digest?: unknown;
  sha256?: unknown;
  browser_download_url?: unknown;
  url?: unknown;
}

export interface HyperReleasePayload {
  tag_name?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  body?: unknown;
  html_url?: unknown;
  assets?: unknown;
}

export function parseHyperVersion(value: unknown): HyperParsedVersion | null {
  if (typeof value !== 'string') return null;
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(value);
  if (!match) return null;
  return {
    parts: [BigInt(match[1]), BigInt(match[2]), BigInt(match[3])],
    prerelease: Boolean(match[4]),
  };
}

function parseAssetSha256(asset: HyperReleaseAssetPayload): string | null {
  if (typeof asset.digest === 'string' && /^sha256:[a-f0-9]{64}$/i.test(asset.digest)) {
    return asset.digest.slice(7).toLowerCase();
  }
  if (typeof asset.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(asset.sha256)) {
    return asset.sha256.toLowerCase();
  }
  return null;
}

function safeReleaseLink(candidate: unknown, baseUrl: string, allowHttp: boolean): string | null {
  if (typeof candidate !== 'string' || candidate.trim() === '') return null;
  try {
    const resolved = new URL(candidate.trim(), baseUrl);
    if (resolved.username !== '' || resolved.password !== '') return null;
    if (resolved.protocol !== 'https:' && !(allowHttp && resolved.protocol === 'http:')) return null;
    if (isVendorUrl(resolved.toString())) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function candidateInstallerNames(version: string, arch: string): string[] {
  const normalizedArch = arch || 'x64';
  return [
    `HyperTask-${version}-windows-${normalizedArch}-setup.exe`,
    `HyperTask-Setup-${version}.exe`,
  ];
}

function releaseInstaller(
  release: HyperReleasePayload,
  tagName: string,
  source: HyperUpdateSource,
  arch: string,
): HyperUpdateInstallerInfo | null {
  if (!Array.isArray(release.assets)) return null;
  const version = tagName.replace(/^v/, '');
  const expectedNames = candidateInstallerNames(version, arch);
  const assets = release.assets as HyperReleaseAssetPayload[];

  let matched: HyperReleaseAssetPayload | null = null;
  for (const expectedName of expectedNames) {
    const found = assets.find((item) => {
      if (!item || item.name !== expectedName) return false;
      if (source.kind === 'github-api') return item.state === 'uploaded';
      return item.state === undefined || item.state === 'uploaded';
    });
    if (found) {
      matched = found;
      break;
    }
  }
  if (!matched || typeof matched.name !== 'string') return null;
  if (typeof matched.size !== 'number' || !Number.isSafeInteger(matched.size) || matched.size <= 0) return null;
  const sha256 = parseAssetSha256(matched);
  if (!sha256) return null;

  let downloadUrl: string | null = null;
  if (source.kind === 'github-api' && source.webReleasesUrl) {
    downloadUrl = `${source.webReleasesUrl}/download/${encodeURIComponent(tagName)}/${encodeURIComponent(matched.name)}`;
  } else {
    downloadUrl =
      safeReleaseLink(matched.browser_download_url, source.apiBaseUrl, source.allowHttp) ??
      safeReleaseLink(matched.url, source.apiBaseUrl, source.allowHttp);
  }
  if (!downloadUrl) return null;

  return {
    name: matched.name,
    size: matched.size,
    sha256,
    url: downloadUrl,
  };
}

export function newerHyperRelease(
  release: HyperReleasePayload | null | undefined,
  currentVersion: string,
  source: HyperUpdateSource = resolveHyperUpdateSource(HYPER_UPDATES_DEFAULT_URI),
  arch: string = process.arch,
): HyperUpdateRelease | null {
  const current = parseHyperVersion(currentVersion);
  const tagName = typeof release?.tag_name === 'string' ? release.tag_name : null;
  const next = parseHyperVersion(tagName);
  if (!release || !tagName || !current || !next || next.prerelease || release.draft || release.prerelease) {
    return null;
  }

  let newer = current.prerelease;
  for (let i = 0; i < 3; i++) {
    if (next.parts[i] === current.parts[i]) continue;
    newer = next.parts[i] > current.parts[i];
    break;
  }
  if (!newer) return null;

  const url =
    source.kind === 'github-api' && source.webReleasesUrl
      ? // Construct the destination ourselves; never open a URL supplied by release notes.
        `${source.webReleasesUrl}/tag/${encodeURIComponent(tagName)}`
      : (safeReleaseLink(release.html_url, source.apiBaseUrl, source.allowHttp) ?? source.apiBaseUrl);

  return {
    version: tagName.replace(/^v/, ''),
    url,
    installer: releaseInstaller(release, tagName, source, arch),
    notes:
      typeof release.body === 'string' && release.body.trim()
        ? release.body.trim().slice(0, 16000)
        : 'No release notes were provided.',
  };
}

class HyperDownloadError extends Error {}

export type HyperReleaseFetch = (
  url: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type HyperInstallerFetch = (
  url: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; status?: number; body: ReadableStream<Uint8Array> | null }>;

export interface HyperUpdateCheckerOptions {
  currentVersion: string;
  releaseUri?: string;
  arch?: string;
  fetchRelease?: HyperReleaseFetch;
  fetchInstaller?: HyperInstallerFetch;
  onChange?: (state: HyperUpdateState) => void;
  now?: () => number;
  cacheDir?: string;
  installUpdate?: (update: HyperDownloadedUpdate) => Promise<void>;
  installationError?: string | null;
}

export interface HyperUpdateChecker {
  check(): Promise<HyperUpdateState>;
  download(): Promise<HyperUpdateState>;
  cancelDownload(): Promise<HyperUpdateState>;
  install(): Promise<HyperUpdateState>;
  setReleaseUri(nextUri: string): Promise<HyperUpdateState>;
  getState(): HyperUpdateState;
  stop(): Promise<void>;
}

export function createHyperUpdateChecker({
  currentVersion,
  releaseUri: initialReleaseUri = HYPER_UPDATES_DEFAULT_URI,
  arch = process.arch,
  fetchRelease = fetch,
  fetchInstaller = fetch,
  onChange = () => {},
  now = Date.now,
  cacheDir,
  installUpdate,
  installationError: initialInstallationError = null,
}: HyperUpdateCheckerOptions): HyperUpdateChecker {
  let installationError = initialInstallationError;
  let releaseUri = validateHyperUpdateReleaseUri(initialReleaseUri);
  let state: HyperUpdateState = {
    currentVersion,
    status: 'idle',
    release: null,
    error: installationError,
    canInstall: Boolean(cacheDir && installUpdate),
    progress: null,
    releaseUri,
  };
  let pending: Promise<HyperUpdateState> | null = null;
  let action: Promise<HyperUpdateState> | null = null;
  let downloadController: AbortController | null = null;
  let downloaded: HyperDownloadedUpdate | null = null;
  let handedOff = false;
  let lastAttempt = -Infinity;
  let stopped = false;
  let checkGeneration = 0;
  const controller = new AbortController();

  const publish = (changes: Partial<HyperUpdateState>): HyperUpdateState => {
    state = { ...state, ...changes };
    if (!stopped) onChange({ ...state });
    return { ...state };
  };

  const check = (): Promise<HyperUpdateState> => {
    if (action || state.status === 'downloaded' || state.status === 'installing') {
      return Promise.resolve({ ...state });
    }
    if (pending) return pending;
    if (stopped || now() - lastAttempt < 60_000) {
      return Promise.resolve({ ...state });
    }
    lastAttempt = now();
    const generation = checkGeneration;
    const activeUri = releaseUri;
    let source: HyperUpdateSource;
    try {
      source = resolveHyperUpdateSource(activeUri);
    } catch {
      return Promise.resolve(
        publish({
          status: 'error',
          error: 'The configured release updates URI is invalid. Check Settings → Desktop.',
        }),
      );
    }

    publish({ status: 'checking', error: installationError });
    pending = (async () => {
      try {
        if (!parseHyperVersion(currentVersion)) {
          throw new Error('The installed version is invalid.');
        }
        let release: HyperUpdateRelease | null = null;
        let hasEntries = false;
        let hasVersion = false;
        const seenTags = new Set<string>();

        // GitHub's manually selected "Latest" release can lag behind a newer stable version.
        // Inspect every page for GitHub APIs and compare versions instead of relying on ordering.
        const maxPages = source.paginate ? MAX_GITHUB_PAGES : 1;
        for (let page = 1; page <= maxPages; page++) {
          const url = source.paginate ? `${source.apiBaseUrl}?per_page=100&page=${page}` : source.apiBaseUrl;
          const response = await fetchRelease(url, {
            headers: {
              Accept: source.isGitHub ? 'application/vnd.github+json' : 'application/json',
              'User-Agent': 'HyperTask',
              'Cache-Control': 'no-cache',
            },
            signal: controller.signal,
          });
          if (!response.ok) {
            throw new Error(`Release endpoint returned HTTP ${response.status}.`);
          }
          const raw = await response.json();
          const items: unknown[] = Array.isArray(raw)
            ? raw
            : raw && typeof raw === 'object' && typeof (raw as HyperReleasePayload).tag_name === 'string'
              ? [raw]
              : (() => {
                  throw new Error('Release endpoint returned an invalid release list.');
                })();
          hasEntries ||= items.length > 0;

          let sawNewTagOnPage = false;
          for (const entry of items) {
            const item = entry as HyperReleasePayload | null;
            const tag = typeof item?.tag_name === 'string' ? item.tag_name : null;
            if (!tag || !parseHyperVersion(tag)) continue;
            if (!seenTags.has(tag)) {
              seenTags.add(tag);
              sawNewTagOnPage = true;
            }
            hasVersion = true;
            const candidate = newerHyperRelease(item, release?.version || currentVersion, source, arch);
            if (candidate) release = candidate;
          }

          if (!source.paginate || items.length < 100 || !sawNewTagOnPage) break;
        }

        if (hasEntries && !hasVersion) {
          throw new Error('Published releases have unsupported version tags.');
        }
        if (generation !== checkGeneration) {
          return { ...state };
        }
        return publish({ status: release ? 'available' : 'current', release, error: installationError });
      } catch {
        if (generation !== checkGeneration) {
          return { ...state };
        }
        return publish({
          status: 'error',
          error: source.isGitHub
            ? 'Unable to check GitHub. Try again later.'
            : 'Unable to check for updates at the configured URI. Try again later.',
        });
      }
    })().finally(() => {
      pending = null;
    });
    return pending;
  };

  const download = (): Promise<HyperUpdateState> => {
    if (action) return action;
    if (pending) return pending.then(download);
    if (stopped || state.status === 'downloaded' || state.status === 'installing' || !state.release) {
      return Promise.resolve({ ...state });
    }
    const release = state.release;
    const installer = release.installer;
    if (!state.canInstall || !installer || !cacheDir) {
      return Promise.resolve(
        publish({
          error:
            'This release does not have an installer available for in-app updating. Open the release page to download it manually.',
        }),
      );
    }

    downloadController = new AbortController();
    const signal = AbortSignal.any([controller.signal, downloadController.signal]);
    installationError = null;
    publish({ status: 'downloading', error: null, progress: { received: 0, total: installer.size } });

    action = (async () => {
      let directory: string | null = null;
      let file: fs.FileHandle | null = null;
      try {
        await fs.mkdir(cacheDir, { recursive: true });
        directory = await fs.mkdtemp(path.join(cacheDir, 'update-'));
        const partial = path.join(directory, 'installer.exe.part');
        file = await fs.open(partial, 'wx', 0o600);
        const response = await fetchInstaller(installer.url, {
          signal,
          headers: { 'User-Agent': 'HyperTask' },
        });
        if (!response.ok || !response.body) {
          throw new HyperDownloadError('Unable to download the update. Try again later.');
        }
        const reader = response.body.getReader();
        const hash = createHash('sha256');
        let received = 0;
        let lastProgress = 0;
        try {
          while (true) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            received += value.byteLength;
            if (received > installer.size) {
              throw new HyperDownloadError('The installer size does not match the release. Download it again.');
            }
            hash.update(value);
            await file.writeFile(value);
            if (Date.now() - lastProgress >= 200) {
              publish({ progress: { received, total: installer.size } });
              lastProgress = Date.now();
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        await file.close();
        file = null;
        signal.throwIfAborted();
        if (received !== installer.size || hash.digest('hex') !== installer.sha256) {
          throw new HyperDownloadError('The installer could not be verified. Download it again.');
        }
        const target = path.join(directory, 'installer.exe');
        await fs.rename(partial, target);
        downloaded = {
          version: release.version,
          directory,
          file: target,
          sha256: installer.sha256,
          size: installer.size,
        };
        return publish({ status: 'downloaded', progress: { received, total: installer.size } });
      } catch (error) {
        if (file) await file.close().catch(() => {});
        if (directory) await removeHyperUpdateDirectory(cacheDir, directory).catch(() => {});
        return publish({
          status: 'available',
          progress: null,
          error: signal.aborted
            ? null
            : error instanceof HyperDownloadError
              ? error.message
              : 'Unable to download the update. Check your connection and try again.',
        });
      }
    })().finally(() => {
      action = null;
      downloadController = null;
    });
    return action;
  };

  const install = (): Promise<HyperUpdateState> => {
    if (action) return action;
    if (stopped || handedOff || !downloaded || !installUpdate || !cacheDir || state.status !== 'downloaded') {
      return Promise.resolve({ ...state });
    }
    const update = downloaded;
    publish({ status: 'installing', error: null });
    action = (async () => {
      try {
        await verifyHyperInstaller(update);
        await installUpdate(update);
        handedOff = true;
        return { ...state };
      } catch {
        await removeHyperUpdateDirectory(cacheDir, update.directory).catch(() => {});
        downloaded = null;
        return publish({
          status: 'available',
          progress: null,
          error: 'Unable to start the update. Download it again and retry, or download the installer from the release page.',
        });
      }
    })().finally(() => {
      action = null;
    });
    return action;
  };

  const setReleaseUri = async (nextUri: string): Promise<HyperUpdateState> => {
    const normalized = validateHyperUpdateReleaseUri(nextUri);
    if (normalized === releaseUri) {
      return { ...state };
    }
    releaseUri = normalized;
    checkGeneration++;
    lastAttempt = -Infinity;
    if (state.status === 'downloading' || state.status === 'installing') {
      return publish({ releaseUri });
    }
    if (downloaded && !handedOff && cacheDir) {
      const stale = downloaded;
      downloaded = null;
      await removeHyperUpdateDirectory(cacheDir, stale.directory).catch(() => {});
    }
    return publish({
      releaseUri,
      status: 'idle',
      release: null,
      progress: null,
      error: installationError,
    });
  };

  return {
    check,
    download,
    install,
    setReleaseUri,
    cancelDownload: async () => {
      downloadController?.abort();
      return action ? await action : { ...state };
    },
    getState: () => ({ ...state }),
    stop: async () => {
      stopped = true;
      controller.abort();
      await pending;
      await action;
      if (downloaded && !handedOff && cacheDir) {
        await removeHyperUpdateDirectory(cacheDir, downloaded.directory).catch(() => {});
        downloaded = null;
      }
    },
  };
}
