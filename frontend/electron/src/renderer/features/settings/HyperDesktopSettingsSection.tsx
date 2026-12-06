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
  hyperUpdateSourceLabel,
  hyperUpdateStatusMessage,
} from '@/components/app/HyperUpdateControl';
import { useHyperUpdates } from '@/components/app/useHyperUpdates';
import { languageName, tr, useI18nStore, useTr } from '@/i18n';
import { appearanceActions } from '@/theme/appearance-store';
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
  const { tr: t } = useTr();
  const locale = useI18nStore((state) => state.locale);
  const [languageBusy, setLanguageBusy] = useState(false);
  const autoStartTitle = t('hyperDesktop.autoStart.title');
  const closeToTrayTitle = t('hyperDesktop.closeToTray.title');
  const releaseUriTitle = t('hyperDesktop.updates.releaseUriTitle');
  const developerModeTitle = t('hyperDesktop.developerMode.title');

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
        error: error instanceof Error && error.message.startsWith('Hypertask hosted services')
          ? 'hyperDesktop.updates.disabledUri'
          : 'hyperDesktop.updates.invalidUri',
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
    ? t('hyperDesktop.autoStart.unsupported')
    : settings.autoStart && !settings.autoStartApplied
      ? t('hyperDesktop.autoStart.devNotice')
      : undefined;

  const hotkeyStatus = !settings.hotkeyRegistered
    ? (settings.hotkeyError
      ? <span dir="auto">{settings.hotkeyError}</span>
      : t('hyperDesktop.voiceShortcut.conflictHint', { namedArgs: { hotkey: settings.hotkey } }))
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
      <SettingsSection id="desktop-language" title={t('hyperDesktop.language.title')}>
        <SettingsRow
          id="desktop-language-row"
          title={<label htmlFor="desktop-language-select">{t('hyperDesktop.language.label')}</label>}
          description={t('hyperDesktop.language.description')}
          control={
            <select
              id="desktop-language-select"
              value={locale}
              disabled={languageBusy}
              className="min-w-40 rounded-lg border border-input bg-background px-2.5 py-1.5 text-start text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-64"
              onChange={(event) => {
                setLanguageBusy(true);
                void appearanceActions.setLocale(event.currentTarget.value)
                  .catch(() => showToast({ type: 'error', message: tr('hyperDesktop.language.saveFailed') }))
                  .finally(() => setLanguageBusy(false));
              }}
            >
              {locale !== 'en-US' && locale !== 'he' && <option value={locale} lang={locale} disabled>{languageName(locale)}</option>}
              <option value="en-US" lang="en" dir="ltr">English</option>
              <option value="he" lang="he" dir="rtl">עברית</option>
            </select>
          }
        />
      </SettingsSection>

      <SettingsSection
        id="desktop-startup"
        title={t('hyperDesktop.startupSectionTitle')}
      >
        <SettingsRow
          id="desktop-auto-start"
          title={autoStartTitle}
          description={t('hyperDesktop.autoStart.description')}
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
          description={t('hyperDesktop.closeToTray.description')}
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
        title={t('hyperDesktop.updatesSectionTitle')}
      >
        <SettingsRow
          id="desktop-update-release-uri-row"
          title={releaseUriTitle}
          description={t('hyperDesktop.updates.releaseUriDescription')}
          resetAction={
            isCustomUri ? (
              <SettingResetButton
                label={releaseUriTitle}
                tooltip={t('hyperDesktop.updates.resetUriTooltip')}
                onClick={handleResetReleaseUri}
              />
            ) : undefined
          }
          status={
            uriValidation.error ? (
              <span className="text-destructive">{t(uriValidation.error)}</span>
            ) : uriValidation.source ? (
              t('hyperDesktop.updates.resolvedSource', {
                namedArgs: { source: hyperUpdateSourceLabel(uriValidation.source) },
              })
            ) : undefined
          }
        >
          <div className="flex flex-col gap-2 pt-3 pb-2 sm:flex-row sm:items-center">
            <Input
              id="desktop-update-release-uri"
              aria-label={releaseUriTitle}
              aria-invalid={Boolean(uriValidation.error)}
              dir="ltr"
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
                {t('hyperDesktop.updates.saveUri')}
              </Button>
              {isCustomUri && (
                <Button size="sm" variant="outline" disabled={busy} onClick={handleResetReleaseUri}>
                  {t('hyperDesktop.updates.resetUri')}
                </Button>
              )}
            </div>
          </div>
        </SettingsRow>

        {updateState && updates && (
          <SettingsRow
            id="desktop-update-status-row"
            title={t('hyperDesktop.updates.statusTitle')}
            description={t('hyperDesktop.updates.installedVersion', {
              namedArgs: { version: updateState.currentVersion },
            })}
            status={
              updateDownloading && updateState.progress ? (
                <div className="space-y-1 pt-1">
                  <progress
                    max={100}
                    value={hyperUpdateProgressPercent(updateState)}
                    aria-label={t('hyperUpdates.downloadProgress')}
                    className="h-2 w-full max-w-xs accent-primary"
                  />
                  <div className="tabular-nums">{hyperUpdateProgressLabel(updateState)}</div>
                </div>
              ) : updateMessage ? (
                <span dir="auto" className={updateState.error || updates.localError ? 'text-destructive' : undefined}>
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
                      {t(updateDownloading ? 'hyperUpdates.downloading' : 'hyperUpdates.download')}
                    </Button>
                  )}
                {(updateDownloaded || updateInstalling) && (
                  <Button
                    size="sm"
                    variant="default"
                    disabled={updateInstalling || updates.actionBusy}
                    onClick={updates.onInstall}
                  >
                    {t(updateInstalling ? 'hyperUpdates.restarting' : 'hyperUpdates.install')}
                  </Button>
                )}
                {updateDownloading && (
                  <Button size="sm" variant="outline" onClick={updates.onCancelDownload}>
                    {t('hyperUpdates.cancel')}
                  </Button>
                )}
                {updateState.release && (
                  <Button size="sm" variant="outline" onClick={updates.onOpenRelease}>
                    {t('hyperUpdates.view')}
                  </Button>
                )}
                {!updateDownloading && !updateDownloaded && !updateInstalling && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={updateChecking || updates.actionBusy}
                    onClick={updates.onCheck}
                  >
                    {t(updateChecking ? 'hyperUpdates.checking' : 'hyperUpdates.check')}
                  </Button>
                )}
              </div>
            }
          />
        )}
      </SettingsSection>

      <SettingsSection
        id="desktop-voice-shortcut"
        title={t('hyperDesktop.voiceShortcutSectionTitle')}
      >
        <SettingsRow
          id="desktop-voice-hotkey"
          title={t('hyperDesktop.voiceShortcut.title')}
          description={t('hyperDesktop.voiceShortcut.description', { namedArgs: { hotkey: settings.hotkey } })}
          status={hotkeyStatus}
          control={
            <div className="flex items-center gap-2">
              <ShortcutKeys keys={settings.hotkey} />
              <Badge variant={settings.hotkeyRegistered ? 'success-light' : 'warning-light'} size="sm">
                {settings.hotkeyRegistered
                  ? t('hyperDesktop.voiceShortcut.registered')
                  : t('hyperDesktop.voiceShortcut.unavailable')}
              </Badge>
            </div>
          }
        />
      </SettingsSection>

      <SettingsSection
        id="desktop-developer"
        title={t('hyperDesktop.developerSectionTitle')}
      >
        <SettingsRow
          id="desktop-developer-mode"
          title={developerModeTitle}
          description={t('hyperDesktop.developerMode.description')}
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
          showToast({ type: 'success', message: tr('hyperDesktop.updates.uriSaved') });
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
          message: error instanceof Error ? error.message : tr('hyperDesktop.saveFailed'),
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
