import { isVendorHost } from './self-hosted-policy';

export const HYPER_UPDATES_DEFAULT_REPO = 'NaveDanan/HyperTask';
export const HYPER_UPDATES_DEFAULT_URI = `https://api.github.com/repos/${HYPER_UPDATES_DEFAULT_REPO}/releases`;
export const HYPER_UPDATES_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export const HyperUpdateChannel = {
  GetState: 'hyper-updates:get-state',
  Check: 'hyper-updates:check',
  Download: 'hyper-updates:download',
  CancelDownload: 'hyper-updates:cancel-download',
  Install: 'hyper-updates:install',
  OpenRelease: 'hyper-updates:open-release',
  StateChanged: 'hyper-updates:state-changed',
} as const;

export type HyperUpdateStatus =
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error';

export interface HyperUpdateInstallerInfo {
  name: string;
  size: number;
  sha256: string;
  url: string;
}

export interface HyperUpdateRelease {
  version: string;
  url: string;
  notes: string;
  installer: HyperUpdateInstallerInfo | null;
}

export interface HyperUpdateProgress {
  received: number;
  total: number;
}

/**
 * The update errors main reports, by stable code. Main sends the code with the English text; the renderer shows
 * hyperUpdates.error.<code> in the app's language and falls back to the English text.
 */
export const HYPER_UPDATE_ERRORS = {
  invalidUri: 'The configured release updates URI is invalid. Check Settings → Desktop.',
  checkGitHub: 'Unable to check GitHub. Try again later.',
  checkUri: 'Unable to check for updates at the configured URI. Try again later.',
  noInstaller: 'This release does not have an installer available for in-app updating. Open the release page to download it manually.',
  downloadLater: 'Unable to download the update. Try again later.',
  sizeMismatch: 'The installer size does not match the release. Download it again.',
  unverified: 'The installer could not be verified. Download it again.',
  download: 'Unable to download the update. Check your connection and try again.',
  start: 'Unable to start the update. Download it again and retry, or download the installer from the release page.',
  installFailed: 'The update could not be installed. Download it again and retry, or download the installer from the release page.',
  prepare: 'Unable to prepare app updates. Check that the app data folder is writable and restart the app.',
} as const;
export type HyperUpdateErrorCode = keyof typeof HYPER_UPDATE_ERRORS;
export function hyperUpdateErrorCode(error: string | null): HyperUpdateErrorCode | null {
  return (Object.keys(HYPER_UPDATE_ERRORS) as HyperUpdateErrorCode[]).find(code => HYPER_UPDATE_ERRORS[code] === error) ?? null;
}

export interface HyperUpdateState {
  currentVersion: string;
  status: HyperUpdateStatus;
  release: HyperUpdateRelease | null;
  error: string | null;
  /** The stable code of `error` when it is one of HYPER_UPDATE_ERRORS; null for other text. */
  errorCode?: HyperUpdateErrorCode | null;
  canInstall: boolean;
  progress: HyperUpdateProgress | null;
  releaseUri: string;
}

export interface HyperUpdatesApi {
  getState(): Promise<HyperUpdateState>;
  check(): Promise<HyperUpdateState>;
  download(): Promise<HyperUpdateState>;
  cancelDownload(): Promise<HyperUpdateState>;
  install(): Promise<HyperUpdateState>;
  openRelease(): Promise<boolean>;
  onState(listener: (state: HyperUpdateState) => void): () => void;
}

export interface HyperUpdateSource {
  kind: 'github-api' | 'custom';
  paginate: boolean;
  apiBaseUrl: string;
  webReleasesUrl: string | null;
  displaySource: string;
  isGitHub: boolean;
  allowHttp: boolean;
}

/**
 * Validates and normalizes the user-configured release updates URI.
 * An empty string resolves back to the default HyperTask GitHub Releases API URI.
 */
export function validateHyperUpdateReleaseUri(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '') return HYPER_UPDATES_DEFAULT_URI;
  let uri: URL;
  try {
    uri = new URL(trimmed);
  } catch {
    throw new Error('Enter a valid http:// or https:// release updates URI without credentials or fragments.');
  }
  const valid =
    (uri.protocol === 'https:' || uri.protocol === 'http:') &&
    uri.hostname !== '' &&
    uri.username === '' &&
    uri.password === '' &&
    uri.hash === '' &&
    !trimmed.includes('#');
  if (!valid) {
    throw new Error('Enter a valid http:// or https:// release updates URI without credentials or fragments.');
  }
  if (isVendorHost(uri.hostname)) {
    throw new Error('Hypertask hosted services are disabled. Use GitHub or your own release server.');
  }
  if (uri.pathname.length > 1 && uri.pathname.endsWith('/')) {
    uri.pathname = uri.pathname.replace(/\/+$/, '');
  }
  return uri.toString();
}

/**
 * Resolves a configured release updates URI into either a GitHub/GHE Releases API source
 * (with repository-owned download/tag URLs and pagination) or a custom JSON release endpoint.
 */
export function resolveHyperUpdateSource(releaseUri: string): HyperUpdateSource {
  const normalized = validateHyperUpdateReleaseUri(releaseUri);
  const uri = new URL(normalized);
  const host = uri.hostname.toLowerCase();
  const allowHttp = uri.protocol === 'http:';

  if (uri.search === '') {
    if (host === 'api.github.com') {
      const match = /^\/repos\/([^/]+)\/([^/]+)\/releases$/i.exec(uri.pathname);
      if (match) {
        const owner = decodeURIComponent(match[1]);
        const repo = decodeURIComponent(match[2]);
        const encodedOwner = encodeURIComponent(owner);
        const encodedRepo = encodeURIComponent(repo);
        return {
          kind: 'github-api',
          paginate: true,
          apiBaseUrl: `https://api.github.com/repos/${encodedOwner}/${encodedRepo}/releases`,
          webReleasesUrl: `https://github.com/${encodedOwner}/${encodedRepo}/releases`,
          displaySource: `${owner}/${repo} on GitHub`,
          isGitHub: true,
          allowHttp: false,
        };
      }
    }

    if (host === 'github.com' || host === 'www.github.com') {
      const match = /^\/([^/]+)\/([^/]+?)(?:\.git)?(?:\/releases)?$/i.exec(uri.pathname);
      if (match) {
        const owner = decodeURIComponent(match[1]);
        const repo = decodeURIComponent(match[2]);
        const encodedOwner = encodeURIComponent(owner);
        const encodedRepo = encodeURIComponent(repo);
        return {
          kind: 'github-api',
          paginate: true,
          apiBaseUrl: `https://api.github.com/repos/${encodedOwner}/${encodedRepo}/releases`,
          webReleasesUrl: `https://github.com/${encodedOwner}/${encodedRepo}/releases`,
          displaySource: `${owner}/${repo} on GitHub`,
          isGitHub: true,
          allowHttp: false,
        };
      }
    }

    const gheMatch = /^\/api\/v3\/repos\/([^/]+)\/([^/]+)\/releases$/i.exec(uri.pathname);
    if (gheMatch) {
      const owner = decodeURIComponent(gheMatch[1]);
      const repo = decodeURIComponent(gheMatch[2]);
      const encodedOwner = encodeURIComponent(owner);
      const encodedRepo = encodeURIComponent(repo);
      return {
        kind: 'github-api',
        paginate: true,
        apiBaseUrl: `${uri.origin}/api/v3/repos/${encodedOwner}/${encodedRepo}/releases`,
        webReleasesUrl: `${uri.origin}/${encodedOwner}/${encodedRepo}/releases`,
        displaySource: `${owner}/${repo} on ${uri.host}`,
        isGitHub: true,
        allowHttp,
      };
    }
  }

  return {
    kind: 'custom',
    paginate: false,
    apiBaseUrl: normalized,
    webReleasesUrl: null,
    displaySource: uri.host,
    isGitHub: false,
    allowHttp,
  };
}

export function describeHyperUpdateSource(releaseUri: string): { displaySource: string; isGitHub: boolean } {
  try {
    const resolved = resolveHyperUpdateSource(releaseUri);
    return { displaySource: resolved.displaySource, isGitHub: resolved.isGitHub };
  } catch {
    return { displaySource: `${HYPER_UPDATES_DEFAULT_REPO} on GitHub`, isGitHub: true };
  }
}
