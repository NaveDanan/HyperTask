// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { HYPER_UPDATES_DEFAULT_URI } from '@shared/HyperUpdates';
import { setLocale } from '@/i18n';
import { DEFAULT_DESKTOP_SETTINGS_SNAPSHOT, HyperDesktopSettingsView } from './HyperDesktopSettingsSection';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const saveLocale = vi.hoisted(() => vi.fn<(locale: string) => Promise<void>>());
vi.mock('@/theme/appearance-store', () => ({
  appearanceActions: { setLocale: saveLocale },
}));

afterEach(async () => {
  await setLocale('en-US');
  saveLocale.mockReset();
});
vi.mock('@/ui/toast', () => ({
  showToast: vi.fn(),
}));

describe('HyperDesktopSettingsView', () => {
  it('renders OS auto-start default ON, close-to-tray, and active global hotkey badge', () => {
    const markup = renderToStaticMarkup(
      <HyperDesktopSettingsView
        settings={{
          autoStart: true,
          closeToTray: true,
          autoStartSupported: true,
          autoStartApplied: true,
          hotkey: 'Ctrl+Alt+Space',
          hotkeyRegistered: true,
          updateReleaseUri: HYPER_UPDATES_DEFAULT_URI,
          developerMode: false,
        }}
        onUpdate={vi.fn()}
      />,
    );

    expect(markup).toContain('Startup &amp; Background');
    expect(markup).toContain('Start HyperTask with your OS');
    expect(markup).toContain('Keep running in system tray when closed');
    expect(markup).toContain('App Updates');
    expect(markup).toContain('Release updates URI');
    expect(markup).toContain(HYPER_UPDATES_DEFAULT_URI);
    expect(markup).toContain('Global Hyper-Bot Voice Shortcut');
    expect(markup).toContain('Ctrl');
    expect(markup).toContain('Alt');
    expect(markup).toContain('Space');
    expect(markup).toContain('Active');
    expect(markup).not.toContain('OS login registration applies in the packaged desktop app');
  });

  it('switches the open Desktop settings view to Hebrew and back', async () => {
    saveLocale.mockImplementation(async (locale) => { await setLocale(locale); });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => root.render(
        <HyperDesktopSettingsView settings={DEFAULT_DESKTOP_SETTINGS_SNAPSHOT} onUpdate={vi.fn()} />,
      ));
      const select = container.querySelector<HTMLSelectElement>('#desktop-language-select')!;
      expect(select.value).toBe('en-US');
      expect([...select.options].map((option) => option.text)).toEqual(['English', 'עברית']);

      const choose = async (locale: string) => act(async () => {
        select.value = locale;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await saveLocale.mock.results.at(-1)?.value;
      });
      await choose('he');
      expect(saveLocale).toHaveBeenCalledWith('he');
      expect(select.value).toBe('he');
      expect(document.documentElement.dir).toBe('rtl');
      expect(container.textContent).toContain('הפעלה ורקע');
      expect(container.querySelector('[role="switch"]')).toBeTruthy();

      await choose('en-US');
      expect(document.documentElement.dir).toBe('ltr');
      expect(container.textContent).toContain('Startup & Background');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('shows dev/packaged notice and hotkey conflict hint when not applied or not registered', () => {
    const markup = renderToStaticMarkup(
      <HyperDesktopSettingsView
        settings={{
          autoStart: true,
          closeToTray: true,
          autoStartSupported: true,
          autoStartApplied: false,
          hotkey: 'Ctrl+Alt+Space',
          hotkeyRegistered: false,
          hotkeyError: 'Shortcut conflict detected',
          updateReleaseUri: 'https://updates.internal/hypertask/releases.json',
          developerMode: false,
        }}
        onUpdate={vi.fn()}
        updates={{
          state: {
            currentVersion: '0.11.6',
            status: 'available',
            release: {
              version: '0.12.0',
              url: 'https://updates.internal/hypertask/v0.12.0',
              notes: 'New features',
              installer: {
                name: 'HyperTask-0.12.0-windows-x64-setup.exe',
                size: 1024,
                sha256: 'a'.repeat(64),
                url: 'https://updates.internal/hypertask/setup.exe',
              },
            },
            error: null,
            canInstall: true,
            progress: null,
            releaseUri: 'https://updates.internal/hypertask/releases.json',
          },
          onCheck: vi.fn(),
          onDownload: vi.fn(),
          onCancelDownload: vi.fn(),
          onInstall: vi.fn(),
          onOpenRelease: vi.fn(),
        }}
      />,
    );

    expect(markup).toContain('OS login registration applies in the packaged desktop app');
    expect(markup).toContain('Unavailable');
    expect(markup).toContain('Shortcut conflict detected');
    expect(markup).toContain('https://updates.internal/hypertask/releases.json');
    expect(markup).toContain('Reset');
    expect(markup).toContain('Update 0.12.0 available');
    expect(markup).toContain('Download update');
  });
});
