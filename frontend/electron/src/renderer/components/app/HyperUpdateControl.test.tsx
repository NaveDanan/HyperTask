import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { HYPER_UPDATE_ERRORS, HYPER_UPDATES_DEFAULT_URI, type HyperUpdateState } from '@shared/HyperUpdates';
import { missingHyperTranslationKeys, withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import {
  HyperUpdateControlView,
  hyperUpdateButtonLabel,
  hyperUpdateProgressLabel,
  hyperUpdateStatusMessage,
} from './HyperUpdateControl';

const baseState: HyperUpdateState = {
  currentVersion: '0.11.6',
  status: 'idle',
  release: null,
  error: null,
  canInstall: true,
  progress: null,
  releaseUri: HYPER_UPDATES_DEFAULT_URI,
};

const noopHandlers = {
  onOpenChange: vi.fn(),
  onCheck: vi.fn(),
  onDownload: vi.fn(),
  onCancelDownload: vi.fn(),
  onInstall: vi.fn(),
  onOpenRelease: vi.fn(),
};

describe('HyperUpdateControlView', () => {
  it('computes CPA-Desktop-aligned button labels across update lifecycle states', () => {
    expect(hyperUpdateButtonLabel(baseState)).toBe('Updates');
    expect(hyperUpdateButtonLabel({ ...baseState, status: 'checking' })).toBe('Checking updates…');
    expect(hyperUpdateButtonLabel({ ...baseState, status: 'current' })).toBe('Up to date');
    expect(hyperUpdateButtonLabel({ ...baseState, status: 'error' })).toBe('Check failed');
    expect(
      hyperUpdateButtonLabel({
        ...baseState,
        status: 'available',
        release: { version: '0.12.0', url: 'https://github.com/NaveDanan/HyperTask/releases/tag/v0.12.0', notes: 'Notes', installer: null },
      }),
    ).toBe('Update 0.12.0 available');
    expect(hyperUpdateButtonLabel({ ...baseState, status: 'downloading' })).toBe('Downloading update…');
    expect(hyperUpdateButtonLabel({ ...baseState, status: 'downloaded' })).toBe('Update ready to install');
    expect(hyperUpdateButtonLabel({ ...baseState, status: 'installing' })).toBe('Installing update…');
  });

  it('renders available release notes, download button, and GitHub link when open', () => {
    const state: HyperUpdateState = {
      ...baseState,
      status: 'available',
      release: {
        version: '0.12.0',
        url: 'https://github.com/NaveDanan/HyperTask/releases/tag/v0.12.0',
        notes: 'Added one-click updates',
        installer: {
          name: 'HyperTask-0.12.0-windows-x64-setup.exe',
          size: 10_485_760,
          sha256: 'a'.repeat(64),
          url: 'https://github.com/NaveDanan/HyperTask/releases/download/v0.12.0/HyperTask-0.12.0-windows-x64-setup.exe',
        },
      },
    };
    const markup = renderToStaticMarkup(<HyperUpdateControlView state={state} open={true} {...noopHandlers} />);
    expect(markup).toContain('data-available="true"');
    expect(markup).toContain('Update 0.12.0 available');
    expect(markup).toContain('What&#x27;s new in 0.12.0');
    expect(markup).toContain('Installed version: 0.11.6');
    expect(markup).toContain('Added one-click updates');
    expect(markup).toContain('Download update');
    expect(markup).toContain('View release on GitHub');
    expect(markup).toContain('Check for updates');
  });

  it('renders download progress bar and cancel button while downloading', () => {
    const state: HyperUpdateState = {
      ...baseState,
      status: 'downloading',
      release: {
        version: '0.12.0',
        url: 'https://updates.internal/v0.12.0',
        notes: 'Notes',
        installer: {
          name: 'HyperTask-0.12.0-windows-x64-setup.exe',
          size: 10_485_760,
          sha256: 'a'.repeat(64),
          url: 'https://updates.internal/setup.exe',
        },
      },
      progress: { received: 5_242_880, total: 10_485_760 },
      releaseUri: 'https://updates.internal/releases.json',
    };
    expect(hyperUpdateProgressLabel(state)).toBe('50% · 5.0 of 10.0 MB');
    // English shows sizes without a thousands separator, as before.
    expect(hyperUpdateProgressLabel({ ...state, progress: { received: 1_073_741_824, total: 2_147_483_648 } }))
      .toBe('50% · 1024.0 of 2048.0 MB');
    const markup = renderToStaticMarkup(<HyperUpdateControlView state={state} open={true} {...noopHandlers} />);
    expect(markup).toContain('50% · 5.0 of 10.0 MB');
    expect(markup).toContain('Cancel download');
    expect(markup).toContain('View release</button>');
    expect(markup).not.toContain('Check for updates');
  });

  it('renders Restart and install action when update is downloaded and verified', () => {
    const state: HyperUpdateState = {
      ...baseState,
      status: 'downloaded',
      release: {
        version: '0.12.0',
        url: 'https://github.com/NaveDanan/HyperTask/releases/tag/v0.12.0',
        notes: 'Notes',
        installer: {
          name: 'HyperTask-0.12.0-windows-x64-setup.exe',
          size: 10_485_760,
          sha256: 'a'.repeat(64),
          url: 'https://github.com/NaveDanan/HyperTask/releases/download/v0.12.0/HyperTask-0.12.0-windows-x64-setup.exe',
        },
      },
    };
    const markup = renderToStaticMarkup(<HyperUpdateControlView state={state} open={true} {...noopHandlers} />);
    expect(markup).toContain('Update ready to install');
    expect(markup).toContain('Restart and install');
    expect(hyperUpdateStatusMessage(state)).toContain('Update downloaded and verified');
  });
});

describe('update errors from main', () => {
  it('shows a coded error in the app language and keeps main’s English text as the fallback', async () => {
    const coded = { ...baseState, status: 'error' as const, error: HYPER_UPDATE_ERRORS.checkGitHub, errorCode: 'checkGitHub' as const };
    expect(hyperUpdateStatusMessage(coded)).toBe('Unable to check GitHub. Try again later.');
    const hebrew = await withHyperTestLocale('he', () => ({
      coded: hyperUpdateStatusMessage(coded),
      // An uncoded error, or a code without a catalog entry, shows main's text unchanged.
      uncoded: hyperUpdateStatusMessage({ ...baseState, error: 'Windows could not start the update helper.', errorCode: null }),
      unknown: hyperUpdateStatusMessage({ ...baseState, error: 'Some new error.', errorCode: 'notInCatalog' as never }),
      missing: missingHyperTranslationKeys(Object.keys(HYPER_UPDATE_ERRORS).map(code => 'hyperUpdates.error.' + code)),
    }));
    expect(hebrew.coded).toBe('לא ניתן לבדוק עדכונים ב-GitHub. אפשר לנסות שוב מאוחר יותר.');
    expect(hebrew.uncoded).toBe('Windows could not start the update helper.');
    expect(hebrew.unknown).toBe('Some new error.');
    expect(hebrew.missing).toEqual([]);
  });
});
