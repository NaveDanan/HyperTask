import { useCallback, useEffect, useMemo, useState } from 'react';
import type { HyperDesktopSettingsPatch, HyperDesktopSettingsSnapshot } from '@shared/HyperDesktop';
import { HYPER_DESKTOP_HOTKEY_LABEL } from '@shared/HyperDesktop';
import {
  HYPER_UPDATES_DEFAULT_URI,
  resolveHyperUpdateSource,
  validateHyperUpdateReleaseUri,
  type HyperUpdateState,
} from '@shared/HyperUpdates';
import { Badge } from '@/components/reui/badge';
import { ShortcutKeys } from '@/components/app/shortcut';
import {
  hyperUpdateButtonLabel,
  hyperUpdateProgressLabel,
  hyperUpdateProgressPercent,
  hyperUpdateStatusMessage,
} from '@/components/app/HyperUpdateControl';
import { useHyperUpdates } from '@/components/app/useHyperUpdates';
import { useTr } from '@/i18n';
import { showToast } from '@/ui/toast';
import { hyperDeveloperMode } from './HyperDeveloperMode';
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from './appearance/appearance-layout';
import { Button, Input, Switch } from './appearance/HyperSettingsControls';

export const DEFAULT_DESKTOP_SETTINGS_SNAPSHOT: HyperDesktopSettingsSnapshot = {
  autoStart: true,
  closeToTray: true,
  autoStartSupported: true,
  autoStartApplied: false,
  hotkey: HYPER_DESKTOP_HOTKEY_LABEL,
  hotkeyRegistered: false,
  updateReleaseUri: HYPER_UPDATES_DEFAULT_URI,
  developerMode: false,
};

function formatFallback(template: string, namedArgs?: Record<string, string | number>): string {
  if (!namedArgs) return template;
  let result = template;
  for (const [name, value] of Object.entries(namedArgs)) {
    result = result.split(`{${name}}`).join(String(value));
  }
  return result;
}

function useDesktopTr() {
  const { tr } = useTr();
  return useCallback(
    (key: string, fallback: string, namedArgs?: Record<string, string | number>) => {
      const value = tr(key, namedArgs ? { namedArgs } : undefined);
      return value === key ? formatFallback(fallback, namedArgs) : value;
    },
    [tr],
  );
}

export interface HyperDesktopUpdateControlsProps {
  state: HyperUpdateState | null;
  actionBusy?: boolean;
  localError?: string | null;
  onCheck: () => void;
  onDownload: () => void;
  onCancelDownload: () => void;
  onInstall: () => void;
  onOpenRelease: () => void;
}

export interface HyperDesktopSettingsViewProps {
  settings: HyperDesktopSettingsSnapshot;
  busy?: boolean;
  onUpdate: (patch: HyperDesktopSettingsPatch) => void;
  updates?: HyperDesktopUpdateControlsProps;
}

export function HyperDesktopSettingsView({
  settings,
  busy = false,
  onUpdate,
  updates,
}: HyperDesktopSettingsViewProps) {
  const t = useDesktopTr();
  const autoStartTitle = t('hyperDesktop.autoStart.title', 'Start HyperTask with your OS');
  const closeToTrayTitle = t('hyperDesktop.closeToTray.title', 'Keep running in system tray when closed');
  const releaseUriTitle = t('hyperDesktop.updates.releaseUriTitle', 'Release updates URI');
  const developerModeTitle = t('hyperDesktop.developerMode.title', 'Developer mode');

  const savedReleaseUri = settings.updateReleaseUri || HYPER_UPDATES_DEFAULT_URI;
  const [draftReleaseUri, setDraftReleaseUri] = useState(savedReleaseUri);

  useEffect(() => {
    setDraftReleaseUri(savedReleaseUri);
  }, [savedReleaseUri]);

  const uriValidation = useMemo(() => {
    try {
      const normalized = validateHyperUpdateReleaseUri(draftReleaseUri);
      const source = resolveHyperUpdateSource(normalized);
      return { normalized, source, error: null as string | null };
    } catch (error) {
      return {
        normalized: null as string | null,
        source: null,
        error: error instanceof Error ? error.message : 'Invalid release updates URI.',
      };
    }
  }, [draftReleaseUri]);

  const isUriDirty = uriValidation.normalized !== null ? uriValidation.normalized !== savedReleaseUri : draftReleaseUri.trim() !== savedReleaseUri;
  const isCustomUri = savedReleaseUri !== HYPER_UPDATES_DEFAULT_URI;

  const handleSaveReleaseUri = () => {
    if (busy || uriValidation.error || !isUriDirty) return;
    onUpdate({ updateReleaseUri: draftReleaseUri.trim() });
  };

  const handleResetReleaseUri = () => {
    if (busy) return;
    setDraftReleaseUri(HYPER_UPDATES_DEFAULT_URI);
    if (savedReleaseUri !== HYPER_UPDATES_DEFAULT_URI) {
      onUpdate({ updateReleaseUri: HYPER_UPDATES_DEFAULT_URI });
    }
  };

  const autoStartStatus = !settings.autoStartSupported
    ? t('hyperDesktop.autoStart.unsupported', 'Automatic OS startup is not supported on this platform.')
    : settings.autoStart && !settings.autoStartApplied
      ? t('hyperDesktop.autoStart.devNotice', 'Saved. OS login registration applies in the packaged desktop app.')
      : undefined;

  const hotkeyStatus = !settings.hotkeyRegistered
    ? (settings.hotkeyError ??
      t('hyperDesktop.voiceShortcut.conflictHint', 'Another application may be using {hotkey}.', {
        hotkey: settings.hotkey,
      }))
    : undefined;

  const updateState = updates?.state ?? null;
  const updateDownloading = updateState?.status === 'downloading';
  const updateDownloaded = updateState?.status === 'downloaded';
  const updateInstalling = updateState?.status === 'installing';
  const updateChecking = updateState?.status === 'checking';
  const updateMessage = updateState ? hyperUpdateStatusMessage(updateState, updates?.localError) : '';
  const updateBadgeVariant =
    updateState?.status === 'error'
      ? 'destructive-light'
      : updateState?.release || updateDownloaded
        ? 'info-light'
        : updateState?.status === 'current'
          ? 'success-light'
          : 'secondary';

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="desktop-startup"
        title={t('hyperDesktop.startupSectionTitle', 'Startup & Background')}
      >
        <SettingsRow
          id="desktop-auto-start"
          title={autoStartTitle}
          description={t(
            'hyperDesktop.autoStart.description',
            'Launch HyperTask automatically at sign-in in the background so your assistant is always ready.',
          )}
          status={autoStartStatus}
          control={
            <Switch
              aria-label={autoStartTitle}
              checked={settings.autoStart}
              disabled={busy || !settings.autoStartSupported}
              onCheckedChange={(checked) => onUpdate({ autoStart: Boolean(checked) })}
            />
          }
        />

        <SettingsRow
          id="desktop-close-to-tray"
          title={closeToTrayTitle}
          description={t(
            'hyperDesktop.closeToTray.description',
            'Closing the main window hides HyperTask to the system tray. Choose Quit HyperTask from the tray menu to exit.',
          )}
          control={
            <Switch
              aria-label={closeToTrayTitle}
              checked={settings.closeToTray}
              disabled={busy}
              onCheckedChange={(checked) => onUpdate({ closeToTray: Boolean(checked) })}
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        id="desktop-updates"
        title={t('hyperDesktop.updatesSectionTitle', 'App Updates')}
      >
        <SettingsRow
          id="desktop-update-release-uri-row"
          title={releaseUriTitle}
          description={t(
            'hyperDesktop.updates.releaseUriDescription',
            'Endpoint checked for new HyperTask releases. Accepts a GitHub repository URL, GitHub Releases API URL, or a compatible JSON release endpoint.',
          )}
          resetAction={
            isCustomUri ? (
              <SettingResetButton
                label={releaseUriTitle}
                tooltip={t('hyperDesktop.updates.resetUriTooltip', 'Reset to default GitHub releases URI')}
                onClick={handleResetReleaseUri}
              />
            ) : undefined
          }
          status={
            uriValidation.error ? (
              <span className="text-destructive">{uriValidation.error}</span>
            ) : uriValidation.source ? (
              t('hyperDesktop.updates.resolvedSource', 'Checking releases from {source}.', {
                source: uriValidation.source.displaySource,
              })
            ) : undefined
          }
        >
          <div className="flex flex-col gap-2 pt-3 pb-2 sm:flex-row sm:items-center">
            <Input
              id="desktop-update-release-uri"
              aria-label={releaseUriTitle}
              aria-invalid={Boolean(uriValidation.error)}
              spellCheck={false}
              autoComplete="off"
              size="sm"
              className="flex-1 font-mono text-xs"
              placeholder={HYPER_UPDATES_DEFAULT_URI}
              value={draftReleaseUri}
              disabled={busy}
              onChange={(event) => setDraftReleaseUri(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleSaveReleaseUri();
                }
              }}
            />
            <div className="flex shrink-0 items-center gap-2">
              <Button
                size="sm"
                variant="default"
                disabled={busy || !isUriDirty || Boolean(uriValidation.error)}
                onClick={handleSaveReleaseUri}
              >
                {t('hyperDesktop.updates.saveUri', 'Save')}
              </Button>
              {isCustomUri && (
                <Button size="sm" variant="outline" disabled={busy} onClick={handleResetReleaseUri}>
                  {t('hyperDesktop.updates.resetUri', 'Reset')}
                </Button>
              )}
            </div>
          </div>
        </SettingsRow>

        {updateState && updates && (
          <SettingsRow
            id="desktop-update-status-row"
            title={t('hyperDesktop.updates.statusTitle', 'Check for updates')}
            description={t('hyperDesktop.updates.installedVersion', 'Installed version: {version}', {
              version: updateState.currentVersion,
            })}
            status={
              updateDownloading && updateState.progress ? (
                <div className="space-y-1 pt-1">
                  <progress
                    max={100}
                    value={hyperUpdateProgressPercent(updateState)}
                    aria-label="Update download"
                    className="h-2 w-full max-w-xs accent-primary"
                  />
                  <div className="tabular-nums">{hyperUpdateProgressLabel(updateState)}</div>
                </div>
              ) : updateMessage ? (
                <span className={updateState.error || updates.localError ? 'text-destructive' : undefined}>
                  {updateMessage}
                </span>
              ) : undefined
            }
            control={
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={updateBadgeVariant} size="sm">
                  {hyperUpdateButtonLabel(updateState)}
                </Badge>
                {updateState.release?.installer &&
                  updateState.canInstall &&
                  !updateDownloaded &&
                  !updateInstalling && (
                    <Button
                      size="sm"
                      variant="default"
                      disabled={updateDownloading || updateChecking || updates.actionBusy}
                      onClick={updates.onDownload}
                    >
                      {updateDownloading ? 'Downloading…' : 'Download update'}
                    </Button>
                  )}
                {(updateDownloaded || updateInstalling) && (
                  <Button
                    size="sm"
                    variant="default"
                    disabled={updateInstalling || updates.actionBusy}
                    onClick={updates.onInstall}
                  >
                    {updateInstalling ? 'Restarting…' : 'Restart and install'}
                  </Button>
                )}
                {updateDownloading && (
                  <Button size="sm" variant="outline" onClick={updates.onCancelDownload}>
                    Cancel download
                  </Button>
                )}
                {updateState.release && (
                  <Button size="sm" variant="outline" onClick={updates.onOpenRelease}>
                    View release
                  </Button>
                )}
                {!updateDownloading && !updateDownloaded && !updateInstalling && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={updateChecking || updates.actionBusy}
                    onClick={updates.onCheck}
                  >
                    {updateChecking ? 'Checking…' : 'Check for updates'}
                  </Button>
                )}
              </div>
            }
          />
        )}
      </SettingsSection>

      <SettingsSection
        id="desktop-voice-shortcut"
        title={t('hyperDesktop.voiceShortcutSectionTitle', 'Global Hyper-Bot Voice Shortcut')}
      >
        <SettingsRow
          id="desktop-voice-hotkey"
          title={t('hyperDesktop.voiceShortcut.title', 'Voice Assistant Hotkey')}
          description={t(
            'hyperDesktop.voiceShortcut.description',
            'Press {hotkey} anywhere—even when HyperTask is hidden in the tray—to open the floating voice sphere.',
            { hotkey: settings.hotkey },
          )}
          status={hotkeyStatus}
          control={
            <div className="flex items-center gap-2">
              <ShortcutKeys keys={settings.hotkey} />
              <Badge variant={settings.hotkeyRegistered ? 'success-light' : 'warning-light'} size="sm">
                {settings.hotkeyRegistered
                  ? t('hyperDesktop.voiceShortcut.registered', 'Active')
                  : t('hyperDesktop.voiceShortcut.unavailable', 'Unavailable')}
              </Badge>
            </div>
          }
        />
      </SettingsSection>

      <SettingsSection
        id="desktop-developer"
        title={t('hyperDesktop.developerSectionTitle', 'Developer')}
      >
        <SettingsRow
          id="desktop-developer-mode"
          title={developerModeTitle}
          description={t(
            'hyperDesktop.developerMode.description',
            'Show developer details, such as Hyper-Bot core tools in Bot settings. Bots can use core tools whether or not this is on; it only shows them and their approval settings.',
          )}
          control={
            <Switch
              aria-label={developerModeTitle}
              checked={settings.developerMode === true}
              disabled={busy}
              onCheckedChange={(checked) => onUpdate({ developerMode: Boolean(checked) })}
            />
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

/** Desktop settings page: OS auto-start (default ON), background close-to-tray, app updates URI, and global voice hotkey status. */
export function HyperDesktopSettingsSection() {
  const [settings, setSettings] = useState<HyperDesktopSettingsSnapshot>(DEFAULT_DESKTOP_SETTINGS_SNAPSHOT);
  const [busy, setBusy] = useState(true);
  const updates = useHyperUpdates();

  useEffect(() => {
    let alive = true;
    const desktop = window.hypertask?.desktop;
    if (!desktop?.getSettings) {
      setBusy(false);
      return;
    }
    void desktop
      .getSettings()
      .then((snapshot) => {
        if (alive && snapshot) setSettings(snapshot);
      })
      .catch(() => {
        /* Keep default snapshot when desktop bridge is unavailable. */
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    const stop = desktop.onSettingsChanged?.((snapshot) => {
      if (alive && snapshot) setSettings(snapshot);
    });
    return () => {
      alive = false;
      stop?.();
    };
  }, []);

  const handleUpdate = useCallback((patch: HyperDesktopSettingsPatch) => {
    const desktop = window.hypertask?.desktop;
    if (!desktop?.setSettings) return;
    setBusy(true);
    setSettings((prev) => ({ ...prev, ...patch }));
    void desktop
      .setSettings(patch)
      .then((next) => {
        if (next) {
          setSettings(next);
          hyperDeveloperMode.set(next.developerMode === true);
        }
        if (typeof patch.updateReleaseUri === 'string') {
          showToast({ type: 'success', message: 'Release updates URI saved.' });
        }
      })
      .catch((error: unknown) => {
        void desktop
          .getSettings()
          .then((snapshot) => {
            if (snapshot) setSettings(snapshot);
          })
          .catch(() => {});
        showToast({
          type: 'error',
          message: error instanceof Error ? error.message : 'Could not update desktop settings.',
        });
      })
      .finally(() => {
        setBusy(false);
      });
  }, []);

  return (
    <HyperDesktopSettingsView
      settings={settings}
      busy={busy}
      onUpdate={handleUpdate}
      updates={
        updates.available
          ? {
              state: updates.state,
              actionBusy: updates.actionBusy,
              localError: updates.localError,
              onCheck: () => void updates.check(),
              onDownload: () => void updates.download(),
              onCancelDownload: () => void updates.cancelDownload(),
              onInstall: () => void updates.install(),
              onOpenRelease: () => void updates.openRelease(),
            }
          : undefined
      }
    />
  );
}
