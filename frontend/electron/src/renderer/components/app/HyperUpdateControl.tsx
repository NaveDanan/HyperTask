import { useCallback, useEffect, useRef, useState } from 'react';
import { describeHyperUpdateSource, type HyperUpdateState } from '@shared/HyperUpdates';
import { cn } from '@/lib/utils';
import { useHyperUpdates } from './useHyperUpdates';

export function hyperUpdateButtonLabel(state: HyperUpdateState): string {
  const { status, release } = state;
  if (status === 'downloading') return 'Downloading update…';
  if (status === 'downloaded') return 'Update ready to install';
  if (status === 'installing') return 'Installing update…';
  if (release) return `Update ${release.version} available`;
  switch (status) {
    case 'checking':
      return 'Checking updates…';
    case 'current':
      return 'Up to date';
    case 'error':
      return 'Check failed';
    default:
      return 'Updates';
  }
}

export function hyperUpdateProgressPercent(state: HyperUpdateState): number {
  if (!state.progress || state.progress.total <= 0) return 0;
  return Math.min(100, Math.floor((state.progress.received / state.progress.total) * 100));
}

export function hyperUpdateProgressLabel(state: HyperUpdateState): string {
  if (!state.progress || state.progress.total <= 0) return '';
  const percent = hyperUpdateProgressPercent(state);
  const receivedMb = (state.progress.received / 1_048_576).toFixed(1);
  const totalMb = (state.progress.total / 1_048_576).toFixed(1);
  return `${percent}% · ${receivedMb} of ${totalMb} MB`;
}

export function hyperUpdateNotesText(state: HyperUpdateState): string {
  if (state.release?.notes) return state.release.notes;
  if (state.status === 'current') {
    return 'You have the latest published version. Checks run automatically every six hours.';
  }
  const source = describeHyperUpdateSource(state.releaseUri);
  return `Checks published releases from ${source.displaySource}.`;
}

export function hyperUpdateStatusMessage(state: HyperUpdateState, localError?: string | null): string {
  if (localError) return localError;
  if (state.error) return state.error;
  if (state.status === 'downloading') {
    return 'Downloading the update. You can keep using the app.';
  }
  if (state.status === 'downloaded') {
    return 'Update downloaded and verified. Restart and install will close HyperTask to apply the update and reopen it automatically. Your settings and workspace data are kept.';
  }
  if (state.status === 'installing') {
    return 'Closing the app to install the update. It will reopen when installation finishes.';
  }
  if (state.release && !state.canInstall) {
    const source = describeHyperUpdateSource(state.releaseUri);
    return source.isGitHub
      ? 'In-app installation is available in the installed Windows app. Download the installer from GitHub.'
      : 'In-app installation is available in the installed Windows app. Download the installer from the release page.';
  }
  if (state.release && !state.release.installer) {
    const source = describeHyperUpdateSource(state.releaseUri);
    return source.isGitHub
      ? 'The installer is not available for in-app updating. View the release on GitHub, or check again later.'
      : 'The installer is not available for in-app updating. View the release page, or check again later.';
  }
  return '';
}

export interface HyperUpdateControlViewProps {
  state: HyperUpdateState;
  open: boolean;
  actionBusy?: boolean;
  localError?: string | null;
  onOpenChange: (open: boolean) => void;
  onCheck: () => void;
  onDownload: () => void;
  onCancelDownload: () => void;
  onInstall: () => void;
  onOpenRelease: () => void;
}

const ACTION_BTN =
  'rounded-[5px] border border-border bg-secondary/80 px-2.5 py-1.5 text-xs text-foreground transition-colors hover:border-foreground/40 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60';

/**
 * Pure presentation of the CPA-Desktop-style titlebar update button and dropdown panel.
 */
export function HyperUpdateControlView({
  state,
  open,
  actionBusy = false,
  localError = null,
  onOpenChange,
  onCheck,
  onDownload,
  onCancelDownload,
  onInstall,
  onOpenRelease,
}: HyperUpdateControlViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const downloadRef = useRef<HTMLButtonElement>(null);
  const installRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const focusedActionRef = useRef<'download' | 'install' | 'cancel' | null>(null);

  const release = state.release;
  const downloading = state.status === 'downloading';
  const downloaded = state.status === 'downloaded';
  const installing = state.status === 'installing';
  const checking = state.status === 'checking';
  const source = describeHyperUpdateSource(state.releaseUri);

  const showDownload = Boolean(release?.installer && state.canInstall && !downloaded && !installing);
  const downloadDisabled = downloading || checking || actionBusy;
  const showInstall = downloaded || installing;
  const installDisabled = installing || actionBusy;
  const showCancel = downloading;
  const showReleaseLink = Boolean(release);
  const showCheck = !downloading && !downloaded && !installing;
  const checkDisabled = checking || actionBusy;

  const progressPercent = hyperUpdateProgressPercent(state);
  const progressLabel = hyperUpdateProgressLabel(state);
  const notesText = hyperUpdateNotesText(state);
  const messageText = hyperUpdateStatusMessage(state, localError);

  // Move keyboard focus safely when the previously focused action hides or disables after a state transition.
  useEffect(() => {
    const focused = focusedActionRef.current;
    if (!focused) return;
    const isGone =
      (focused === 'download' && (!showDownload || downloadDisabled)) ||
      (focused === 'install' && (!showInstall || installDisabled)) ||
      (focused === 'cancel' && !showCancel);
    if (isGone) {
      const nextTarget =
        (showInstall && !installDisabled && installRef.current) ||
        (showCancel && cancelRef.current) ||
        (showDownload && !downloadDisabled && downloadRef.current) ||
        triggerRef.current;
      nextTarget?.focus();
    }
    focusedActionRef.current = null;
  }, [showDownload, downloadDisabled, showInstall, installDisabled, showCancel]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node | null)) {
        onOpenChange(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [open, onOpenChange]);

  const handleActionClick = useCallback(
    (kind: 'download' | 'install' | 'cancel', fn: () => void) => {
      focusedActionRef.current = kind;
      fn();
    },
    [],
  );

  return (
    <div
      ref={containerRef}
      id="hyper-updates"
      data-available={String(Boolean(release))}
      className="no-drag relative flex h-full items-center"
      onMouseEnter={() => onOpenChange(true)}
      onMouseLeave={() => {
        if (typeof document !== 'undefined' && containerRef.current?.contains(document.activeElement)) return;
        onOpenChange(false);
      }}
      onFocus={() => onOpenChange(true)}
      onBlur={(event) => {
        if (focusedActionRef.current) return;
        if (!containerRef.current?.contains(event.relatedTarget as Node | null)) {
          onOpenChange(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          triggerRef.current?.focus();
          onOpenChange(false);
          event.stopPropagation();
        }
      }}
    >
      <button
        ref={triggerRef}
        id="hyper-update-button"
        type="button"
        aria-expanded={open}
        aria-controls="hyper-update-panel"
        onClick={() => onOpenChange(true)}
        className={cn(
          'mx-2 rounded-md border px-2.5 py-0.5 text-[11px] leading-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background',
          release
            ? 'border-border bg-accent font-semibold text-foreground hover:bg-accent/80'
            : 'border-border/80 bg-transparent text-muted-foreground hover:border-foreground/30 hover:text-foreground',
        )}
      >
        {hyperUpdateButtonLabel(state)}
      </button>

      {open && (
        <div className="absolute top-full right-0 z-[1000] pt-1">
          <section
            id="hyper-update-panel"
            aria-labelledby="hyper-update-heading"
            className="max-h-[calc(100vh-56px)] w-[min(380px,calc(100vw-160px))] overflow-y-auto rounded-lg border border-border bg-popover p-4 text-xs leading-relaxed text-popover-foreground shadow-xl select-text"
          >
            <h2 id="hyper-update-heading" className="mb-1.5 text-[13px] font-semibold text-foreground">
              {release ? `What's new in ${release.version}` : 'App updates'}
            </h2>
            <p id="hyper-update-version" className="mb-3 text-muted-foreground">
              Installed version: {state.currentVersion}
            </p>
            <div
              id="hyper-update-notes"
              tabIndex={0}
              className="mb-3 max-h-[min(320px,50vh)] overflow-y-auto whitespace-pre-wrap break-words text-foreground/90"
            >
              {notesText}
            </div>

            {downloading && (
              <>
                <progress
                  id="hyper-update-progress"
                  max={100}
                  value={progressPercent}
                  aria-label="Update download"
                  className="h-2 w-full accent-primary"
                />
                <p id="hyper-update-progress-label" className="mt-1 mb-3 text-muted-foreground tabular-nums">
                  {progressLabel}
                </p>
              </>
            )}

            <div className="flex flex-wrap gap-2">
              {showDownload && (
                <button
                  ref={downloadRef}
                  id="hyper-download-update"
                  type="button"
                  disabled={downloadDisabled}
                  onClick={() => handleActionClick('download', onDownload)}
                  className={cn(ACTION_BTN, 'font-semibold')}
                >
                  {downloading ? 'Downloading…' : 'Download update'}
                </button>
              )}
              {showInstall && (
                <button
                  ref={installRef}
                  id="hyper-install-update"
                  type="button"
                  disabled={installDisabled}
                  onClick={() => handleActionClick('install', onInstall)}
                  className={cn(ACTION_BTN, 'font-semibold')}
                >
                  {installing ? 'Restarting…' : 'Restart and install'}
                </button>
              )}
              {showCancel && (
                <button
                  ref={cancelRef}
                  id="hyper-cancel-update"
                  type="button"
                  onClick={() => handleActionClick('cancel', onCancelDownload)}
                  className={ACTION_BTN}
                >
                  Cancel download
                </button>
              )}
              {showReleaseLink && (
                <button
                  id="hyper-view-release"
                  type="button"
                  onClick={onOpenRelease}
                  className={ACTION_BTN}
                >
                  {source.isGitHub ? 'View release on GitHub' : 'View release'}
                </button>
              )}
              {showCheck && (
                <button
                  id="hyper-check-updates"
                  type="button"
                  disabled={checkDisabled}
                  onClick={onCheck}
                  className={ACTION_BTN}
                >
                  {checking ? 'Checking…' : 'Check for updates'}
                </button>
              )}
            </div>

            {messageText && (
              <p id="hyper-update-message" role="status" className="mt-3 text-muted-foreground">
                {messageText}
              </p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

/** Titlebar update control connected to Electron's HyperUpdates IPC bridge. */
export function HyperUpdateControl() {
  const { state, available, actionBusy, localError, check, download, cancelDownload, install, openRelease } =
    useHyperUpdates();
  const [open, setOpen] = useState(false);

  if (!available || !state) return null;

  return (
    <HyperUpdateControlView
      state={state}
      open={open}
      actionBusy={actionBusy}
      localError={localError}
      onOpenChange={setOpen}
      onCheck={() => void check()}
      onDownload={() => void download()}
      onCancelDownload={() => void cancelDownload()}
      onInstall={() => void install()}
      onOpenRelease={() => void openRelease()}
    />
  );
}
