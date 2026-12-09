import { useEffect } from 'react';
import { Square, X } from 'lucide-react';
import { HYPER_DESKTOP_HOTKEY_LABEL } from '@shared/HyperDesktop';
import { useHyperDirection, useI18nStore, useTr } from '@/i18n';
import { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import { HyperVoiceSphere } from './HyperVoiceSphere';
import { HyperVoiceHud } from './HyperVoiceHud';
import { hyperVoiceDockShowsPill } from './HyperVoiceDock';
import { HyperVoiceDockPill } from './HyperVoiceDockPill';
import { useHyperVoiceAssistant } from './useHyperVoiceAssistant';
import './HyperVoiceAssistant.css';

function formatElapsed(seconds: number, locale: string): string {
  const minutes = new Intl.NumberFormat(locale).format(Math.floor(seconds / 60));
  const remainder = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2 }).format(seconds % 60);
  return `${minutes}:${remainder}`;
}

/**
 * Floating personal voice assistant window mounted when `index.html?mode=voice-overlay` loads.
 * Hosts the live audio-reactive `HyperVoiceSphere` and two-step Confirmation + Outlook Approval HUD.
 */
export function HyperVoiceAssistantApp() {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const hotkey = useHyperDirection() === 'rtl' ? `\u2066${HYPER_DESKTOP_HOTKEY_LABEL}\u2069` : HYPER_DESKTOP_HOTKEY_LABEL;
  const assistant = useHyperVoiceAssistant();

  // Enable transparent overlay root styling and match system/app light-dark polarity.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.hyperVoiceOverlay = 'true';
    root.dataset.hyperOverlay = 'true';
    const applyThemePolarity = () => {
      try {
        const stored = window.localStorage.getItem('hypertask.theme.mode');
        if (stored === 'dark' || stored === 'light') {
          root.dataset.theme = stored;
          return;
        }
      } catch {
        // Ignore storage read issues.
      }
      const prefersDark =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches;
      root.dataset.theme = prefersDark ? 'dark' : 'light';
    };
    applyThemePolarity();
    const media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    media?.addEventListener?.('change', applyThemePolarity);
    return () => {
      delete root.dataset.hyperVoiceOverlay;
      delete root.dataset.hyperOverlay;
      media?.removeEventListener?.('change', applyThemePolarity);
    };
  }, []);

  const compactPhase =
    assistant.phase === 'idle' ||
    assistant.phase === 'preparing' ||
    assistant.phase === 'listening' ||
    assistant.phase === 'transcribing' ||
    assistant.phase === 'parsing';

  const sphereSize = compactPhase ? 156 : 92;

  const statusText = (() => {
    switch (assistant.phase) {
      case 'idle':
        return tr('hyperVoiceAssistant.status.idle', {
          namedArgs: { hotkey },
        });
      case 'preparing':
        return tr('hyperVoiceAssistant.status.preparing');
      case 'listening':
        return tr('hyperVoiceAssistant.status.listening');
      case 'transcribing':
        return tr('hyperVoiceAssistant.status.transcribing');
      case 'parsing':
        return tr('hyperVoiceAssistant.status.parsing');
      default:
        return null;
    }
  })();

  const sphereAriaLabel =
    assistant.phase === 'listening'
      ? tr('hyperVoiceAssistant.sphereStopLabel')
      : tr('hyperVoiceAssistant.sphereStartLabel');

  return (
    <TooltipProvider delay={400}>
      <div
        className="hva-root"
        data-phase={assistant.phase}
        data-pinned={assistant.pinned ? 'true' : 'false'}
        data-dock={assistant.dock.view}
      >
        {hyperVoiceDockShowsPill(assistant.dock.view) ? (
          <HyperVoiceDockPill
            phase={assistant.phase}
            signal={assistant.dock.signal}
            botName={assistant.execution?.botName ?? null}
            onExpand={assistant.dock.expand}
          />
        ) : (
          <>
            <div className="hva-top-bar">
              <button
                type="button"
                className="hva-close-corner"
                aria-label={tr('hyperVoiceAssistant.closeOverlay')}
                onClick={assistant.cancelAndHide}
              >
                <X className="size-3.5" />
              </button>

              <HyperVoiceSphere
                phase={assistant.phase}
                analyserRef={assistant.analyserRef}
                levelRef={assistant.levelRef}
                size={sphereSize}
                onClick={assistant.handleSphereClick}
                ariaLabel={sphereAriaLabel}
              />
            </div>

            {compactPhase && (
              <div className="hva-pill" role="status" aria-live="polite">
                <div className="hva-pill__status">
                  {assistant.phase === 'listening' && <span className="hva-dot-pulse" aria-hidden="true" />}
                  <span>{statusText}</span>
                  {assistant.phase === 'listening' && (
                    <span dir="ltr" className="tabular-nums text-[11px] text-muted-foreground">
                      {formatElapsed(assistant.elapsedSeconds, locale)}
                    </span>
                  )}
                </div>

                {assistant.followUpBot &&
                  (assistant.phase === 'preparing' || assistant.phase === 'listening' || assistant.phase === 'transcribing') && (
                  <p className="hva-pill__meta" dir="auto">
                    {tr('hyperVoice.hud.conversation.followUpTo', { namedArgs: { bot: assistant.followUpBot } })}
                  </p>
                )}

                {assistant.preview && (assistant.preview.committed || assistant.preview.tentative) && (
                  <div className="hva-pill__transcript" dir="auto">
                    <span>{assistant.preview.committed}</span>
                    {assistant.preview.tentative && (
                      <span className="hva-pill__tentative">{assistant.preview.tentative}</span>
                    )}
                  </div>
                )}

                {assistant.statusNotice && (
                  <p className="hva-pill__meta" dir="auto">
                    {assistant.statusNotice}
                  </p>
                )}

                {assistant.phase === 'listening' && (
                  <>
                    <p className="hva-pill__meta">
                      {tr('hyperVoiceAssistant.stopHint', { namedArgs: { hotkey } })}
                    </p>
                    {assistant.englishOnlyLocalModel && (
                      <p className="hva-pill__meta">
                        <button
                          type="button"
                          className="underline hover:text-foreground"
                          onClick={assistant.openVoiceSettings}
                        >
                          {tr('hyperVoiceAssistant.hebrewModelTip')}
                        </button>
                      </p>
                    )}
                    <div className="hva-pill__actions">
                      <Button type="button" size="sm" onClick={() => void assistant.stopAndProcess()}>
                        <Square className="size-3 fill-current" />
                        {tr('hyperVoiceAssistant.finishSpeaking')}
                      </Button>
                      <Button type="button" size="sm" variant="ghost" onClick={assistant.cancelAndHide}>
                        {tr('hyperVoiceAssistant.cancel')}
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )}

            <HyperVoiceHud
              phase={assistant.phase}
              errorMessage={assistant.errorMessage}
              missingLocalModel={assistant.missingLocalModel}
              modelDownload={assistant.modelDownload}
              plan={assistant.plan}
              commandChanged={assistant.commandChanged}
              commandText={assistant.commandText}
              onCommandTextChange={assistant.setCommandText}
              selectedBot={assistant.selectedBot}
              onSelectBot={assistant.selectBot}
              peopleSlots={assistant.peopleSlots}
              unresolvedCount={assistant.unresolvedCount}
              missingTools={assistant.missingTools}
              enableMissingTools={assistant.enableMissingTools}
              onEnableMissingToolsChange={assistant.setEnableMissingTools}
              onSelectCandidate={assistant.selectCandidateForSlot}
              onRemovePerson={assistant.removePersonSlot}
              onAddPerson={assistant.addPersonSlot}
              onSearchPeople={assistant.searchDirectoryPeople}
              execution={assistant.execution}
              decidingIds={assistant.decidingIds}
              onParseTypedCommand={(text) => void assistant.parseTranscript(text)}
              onConfirmDispatch={() => void assistant.confirmAndDispatch()}
              onDecideApproval={(id, approved, delivery) => void assistant.decideApproval(id, approved, delivery)}
              onReRecord={() => void assistant.startListening()}
              onCancel={assistant.cancelAndHide}
              onEnableLocalMultilingual={() => void assistant.enableLocalMultilingualVoice()}
              onStopModelDownload={() => void assistant.stopModelDownload()}
              onOpenVoiceSettings={assistant.openVoiceSettings}
              onOpenInHyperBot={assistant.openInHyperBot}
              conversation={assistant.conversation}
              pendingOwnerText={assistant.pendingOwnerText}
              followUpHotkey={hotkey}
              onSendFollowUp={(text) => void assistant.sendFollowUp(text)}
            />
          </>
        )}
      </div>
    </TooltipProvider>
  );
}

export default HyperVoiceAssistantApp;
