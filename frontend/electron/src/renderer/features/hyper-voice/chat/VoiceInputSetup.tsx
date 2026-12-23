// Copied from t3code (apps/web/src/components/chat/VoiceInputSetup.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See src/shared/hyper-voice/NOTICE.md.
// Adapted for HyperTask by NaveDanan: the destination arrives as a label (environmentLabel) instead of an environment id; settings links open Settings → Voice.
import { useTr } from '@/i18n';
import { T, Var, m, msg, useLocale } from "../gt";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  listBrowserMicrophones,
  updateMicrophoneOrder,
  type BrowserMicrophone,
} from "../speech/browserMicrophones";
import type { EnvironmentSpeechModel, EnvironmentSpeechStatus } from "@shared/hyper-voice/speech";
import { CircleAlertIcon, MicIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useClientSettings } from "../settings";
import {
  isSystemDefaultDeviceId,
  microphoneOrder,
  preferMicrophone,
  preferredMicrophoneId,
} from "../speech/microphoneOrder";
import { openVoiceSettings } from "../speech/openVoiceSettings";
import { languageLabel } from "../settings/SpeechLanguageSelect";
import { Button } from "../ui/button";
import { cn } from "../ui/lib";
import { Dialog } from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../ui/wizard";

export function VoiceInputSetup(props: {
  /** Where the audio is transcribed, as useEnvironmentSpeechInput labels it. */
  environmentLabel: string | null;
  open: boolean;
  step: number;
  status: EnvironmentSpeechStatus | null;
  model: EnvironmentSpeechModel | null;
  /** The language the offered model was chosen for. */
  language: string | null;
  downloading: boolean;
  error: string | null;
  onOpenChange(open: boolean): void;
  onRetryCatalog: (() => void) | null;
  onDownload(): void;
  onCancelDownload(): void;
  onStartRecording(): void;
}) {
  const { tr } = useTr();
  const locale = useLocale();
  const languageName = props.language ? languageLabel(props.language, locale) : null;
  // HyperTask runs as its person, who manages its own models.
  const canManage = true;
  const order = useClientSettings(microphoneOrder);
  const [microphones, setMicrophones] = useState<BrowserMicrophone[]>([]);
  const selectedMicrophone = preferredMicrophoneId(order, microphones);
  const [loadingMicrophones, setLoadingMicrophones] = useState(false);
  const [microphoneError, setMicrophoneError] = useState<string | null>(null);
  const refreshMicrophones = useStableCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    setLoadingMicrophones(true);
    try {
      setMicrophones(await listBrowserMicrophones());
      setMicrophoneError(null);
    } catch {
      setMicrophoneError(m(msg("Couldn’t list microphones. The system default still works.")));
    }
    setLoadingMicrophones(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to native microphone changes while the device setup step is visible
  useEffect(() => {
    if (!props.open || props.step !== 1) return;
    queueMicrotask(() => void refreshMicrophones());
    const mediaDevices = navigator.mediaDevices;
    mediaDevices?.addEventListener?.("devicechange", refreshMicrophones);
    return () => mediaDevices?.removeEventListener?.("devicechange", refreshMicrophones);
  }, [props.open, props.step, refreshMicrophones]);
  const selectedIsUnavailable = Boolean(
    selectedMicrophone && !microphones.some((device) => device.deviceId === selectedMicrophone),
  );
  const selectedMicrophoneLabel = selectedMicrophone
    ? (microphones.find((device) => device.deviceId === selectedMicrophone)?.label ??
      tr('hyperVoice.inputSetup.selectedMicrophoneUnavailable'))
    : tr('hyperVoice.inputSetup.systemDefault');
  const status = props.status?.supported ? props.status : null;
  const model = props.model;
  const progress =
    model?.downloaded === undefined ? null : Math.round((model.downloaded / model.size) * 100);
  const openSettings = (_hash: string) => {
    props.onOpenChange(false);
    openVoiceSettings();
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <WizardPopup>
        <WizardHeader
          title={props.step === 0 ? tr('hyperVoice.inputSetup.setUpVoiceInput') : tr('hyperVoice.inputSetup.voiceInputIsReady')}
          description={
            props.step === 0
              ? props.environmentLabel != null
                ? tr('hyperVoice.inputSetup.downloadASpeechModelOnceYour', { namedArgs: { destination: props.environmentLabel } })
                : tr('hyperVoice.inputSetup.downloadASpeechModelOnceYour2')
              : tr('hyperVoice.inputSetup.pickAMicrophoneThenStartTalking')
          }
        />
        <WizardPanel>
          {props.step === 0 ? (
            <section className="space-y-3 text-sm">
              {model ? (
                <div className="space-y-3 rounded-lg border border-border/70 bg-card/60 p-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="min-w-0 truncate font-medium">{model.name}</h3>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {tr('hyperVoice.inputSetup.sizeMb', { namedArgs: { size: Math.round(model.size / 1024 / 1024) } })}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {model.recommended && props.language ? (
                      <T>{tr('hyperVoice.inputSetup.recommendedFor')}<Var>{languageName}</Var>{tr('hyperVoice.inputSetup.includesAMbSilenceDetector')}</T>
                    ) : (
                      <T>{tr('hyperVoice.inputSetup.includesAMbSilenceDetector2')}</T>
                    )}
                  </p>
                  {props.downloading ? (
                    <div role="status" className="space-y-1.5">
                      <div
                        role="progressbar"
                        aria-label={tr('hyperVoice.inputSetup.speechModelDownloadProgress')}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={progress ?? undefined}
                        className="h-1 overflow-hidden rounded-full bg-muted"
                      >
                        <div
                          className="h-full bg-primary transition-[width] duration-200"
                          style={{ width: `${progress ?? 0}%` }}
                        />
                      </div>
                      <p className="text-xs text-muted-foreground tabular-nums">
                        {model.state === "verifying"
                          ? tr('hyperVoice.inputSetup.verifying')
                          : progress === null
                            ? tr('hyperVoice.inputSetup.startingDownload')
                            : tr('hyperVoice.inputSetup.progressDownloaded', { namedArgs: { progress } })}
                      </p>
                    </div>
                  ) : null}
                </div>
              ) : !props.error ? (
                <p role="status" className="text-muted-foreground">
                  <T>{tr('hyperVoice.inputSetup.loadingTranscriptionModels')}</T>
                </p>
              ) : null}
              {props.error ? (
                <p role="alert" className="flex items-start gap-1.5 text-destructive">
                  <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  {props.error}
                </p>
              ) : null}
            </section>
          ) : (
            <section className="space-y-2 text-sm">
              <label className="sr-only" htmlFor="voice-setup-microphone">
                {tr('hyperVoice.inputSetup.microphone')}
              </label>
              <div className="flex items-center gap-2">
                <Select
                  value={selectedMicrophone ? `device:${selectedMicrophone}` : "system-default"}
                  disabled={loadingMicrophones}
                  onValueChange={(value) => {
                    if (!value) return;
                    const deviceId = value.slice("device:".length);
                    const label =
                      microphones.find((device) => device.deviceId === deviceId)?.label ?? "";
                    updateMicrophoneOrder((order) =>
                      preferMicrophone(
                        order,
                        value === "system-default" || isSystemDefaultDeviceId(deviceId)
                          ? { kind: "default" }
                          : { kind: "device", deviceId, label },
                      ),
                    );
                  }}
                >
                  <SelectTrigger
                    id="voice-setup-microphone"
                    size="sm"
                    aria-label={tr('hyperVoice.inputSetup.microphone')}
                    className="min-w-0 flex-1"
                  >
                    <MicIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <SelectValue>{selectedMicrophoneLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem value="system-default">
                      <T>{tr('hyperVoice.inputSetup.systemDefault')}</T>
                    </SelectItem>
                    {selectedIsUnavailable ? (
                      <SelectItem value={`device:${selectedMicrophone}`}>
                        <T>{tr('hyperVoice.inputSetup.selectedMicrophoneUnavailable')}</T>
                      </SelectItem>
                    ) : null}
                    {microphones.map((device) => (
                      <SelectItem key={device.deviceId} value={`device:${device.deviceId}`}>
                        {device.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={loadingMicrophones}
                  aria-label={tr('hyperVoice.inputSetup.refreshMicrophones')}
                  onClick={() => void refreshMicrophones()}
                >
                  <RefreshCwIcon className={cn("size-3.5", loadingMicrophones && "animate-spin")} />
                </Button>
              </div>
              {selectedIsUnavailable ? (
                <p className="text-xs text-destructive">
                  <T>{tr('hyperVoice.inputSetup.thatMicrophoneIsUnpluggedPickAnother')}</T>
                </p>
              ) : null}
              {microphoneError ? (
                <p role="alert" className="text-xs text-muted-foreground">
                  {microphoneError}
                </p>
              ) : null}
            </section>
          )}
        </WizardPanel>
        {props.step === 0 ? (
          <WizardFooter
            leading={
              <Button variant="ghost" onClick={() => openSettings("speech-models")}>
                {model ? tr('hyperVoice.inputSetup.otherModels') : tr('hyperVoice.inputSetup.chooseAModel')}
              </Button>
            }
          >
            {props.onRetryCatalog ? (
              <Button onClick={props.onRetryCatalog}>
                <T>{tr('hyperVoice.inputSetup.retryLoadingModels')}</T>
              </Button>
            ) : null}
            {props.downloading ? (
              <Button variant="outline" disabled={!canManage} onClick={props.onCancelDownload}>
                <T>{tr('hyperVoice.inputSetup.cancelDownload')}</T>
              </Button>
            ) : null}
            {model ? (
              <Button
                disabled={!canManage || props.downloading || !status}
                onClick={props.onDownload}
              >
                {props.downloading
                  ? tr('hyperVoice.inputSetup.downloading')
                  : props.error
                    ? tr('hyperVoice.inputSetup.tryAgain')
                    : canManage
                      ? tr('hyperVoice.inputSetup.downloadModel')
                      : tr('hyperVoice.inputSetup.needsAnAdminToDownload')}
              </Button>
            ) : null}
          </WizardFooter>
        ) : (
          <WizardFooter
            leading={
              <Button variant="ghost" onClick={() => openSettings("")}>
                <T>{tr('hyperVoice.inputSetup.voiceSettings')}</T>
              </Button>
            }
          >
            <Button onClick={props.onStartRecording}>
              <MicIcon />
              <T>{tr('hyperVoice.inputSetup.startDictating')}</T>
            </Button>
          </WizardFooter>
        )}
      </WizardPopup>
    </Dialog>
  );
}
