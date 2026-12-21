import { tr, useI18nStore, useTr } from '@/i18n';
import { hyperLocalVoiceOptions } from '@shared/hyper-voice/HyperAssistantVocabulary';
import type { TrOptions } from '@/i18n/translator';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  HyperAssistantBotCandidate,
  HyperAssistantConfirmedPerson,
  HyperAssistantDispatchInput,
  HyperAssistantPerson,
  HyperAssistantPersonSlot,
  HyperVoiceCommandPlan,
} from '@shared/HyperAssistant';
import { hyperAssistantMissingTools } from '@shared/HyperAssistant';
import { hyperRemoveAssistantPerson } from '@shared/HyperAssistantPeople';
import { hyperApplyVoiceReplacements, type HyperVoiceReplacementRules } from '@shared/HyperVoiceReplacements';
import type {
  HyperBotsApproval,
  HyperBotsDelivery,
  HyperBotsRunStatus,
  HyperBotsSettings,
  HyperBotsToolName,
} from '@shared/HyperBots';
import type {
  CloudSpeechModelId,
  CloudSpeechProvider,
  EnvironmentSpeechStatus,
  SpeechStreamText,
  SpeechTranscriptionOptions,
} from '@shared/hyper-voice/speech';
import {
  cloudSpeechLanguages,
  effectiveSpeechLanguage,
  resolveSpeechVocabulary,
} from '@shared/hyper-voice/speechShared';
import { createBrowserPcmCapture } from '../speech/browserPcmCapture';
import { chooseRecordingMicrophone } from '../speech/browserMicrophones';
import { bindAudioGrant, readCleanupGrant, useAudioChoice } from '../speech/voiceConsent';
import { useClientSettings } from '../settings';
import {
  getEnvironmentSpeechStatus,
  openSpeechStream,
  postProcessEnvironmentTranscript,
  requireCloudSpeechKey,
  throwIfVoiceTranscriptionAborted,
  transcribeCloudPcm,
  transcribeEnvironmentPcm,
  VOICE_RECORDING_LIMIT_SECONDS,
  type VoiceStreamingSession,
} from '../runtime';
import { runEnvironmentSpeech } from '../environment';
import type { HyperVoiceSpherePhase } from './HyperVoiceSphere';
import { useHyperVoiceDock } from './HyperVoiceDock';
import { HyperVoiceSetupModelMissingError, useHyperVoiceModelDownload } from './HyperVoiceModelDownload';

export { MULTILINGUAL_RECOMMENDED_MODEL_ID } from './HyperVoiceModelDownload';

export const VOICE_VAD_SPEECH_THRESHOLD = 0.08;
export const VOICE_VAD_MIN_SPEECH_MS = 250;
export const VOICE_VAD_SILENCE_MS = 1_260;
export const VOICE_VAD_INITIAL_GRACE_MS = 6_000;

export const OVERLAY_SIZE_COMPACT = { width: 320, height: 300 } as const;
export const OVERLAY_SIZE_SETUP = { width: 440, height: 360 } as const;
export const OVERLAY_SIZE_EXPANDED = { width: 492, height: 590 } as const;

export type HyperVoiceAssistantPhase = HyperVoiceSpherePhase;

export type HyperVoiceVadAction = 'continue' | 'auto-stop' | 'grace-timeout';

export interface HyperVoiceVadConfig {
  readonly speechThreshold?: number;
  readonly minSpeechMs?: number;
  readonly silenceMs?: number;
  readonly initialGraceMs?: number;
}

/**
 * Pure end-of-utterance Voice Activity Detection tracker:
 * - Arms silence auto-stop once continuous voiced audio exceeds `minSpeechMs`.
 * - Fires `'auto-stop'` after `silenceMs` (~1.26s) of silence following speech.
 * - Fires `'grace-timeout'` if no speech is detected within `initialGraceMs` (~6s).
 */
export function createHyperVoiceVadTracker(startedAt: number, config: HyperVoiceVadConfig = {}) {
  const speechThreshold = config.speechThreshold ?? VOICE_VAD_SPEECH_THRESHOLD;
  const minSpeechMs = config.minSpeechMs ?? VOICE_VAD_MIN_SPEECH_MS;
  const silenceMs = config.silenceMs ?? VOICE_VAD_SILENCE_MS;
  const initialGraceMs = config.initialGraceMs ?? VOICE_VAD_INITIAL_GRACE_MS;

  let speechOnsetAt: number | null = null;
  let hasSpoken = false;
  let silenceStartedAt: number | null = null;

  return {
    get hasSpoken() {
      return hasSpoken;
    },
    update(level: number, now: number): HyperVoiceVadAction {
      if (level >= speechThreshold) {
        silenceStartedAt = null;
        if (speechOnsetAt === null) speechOnsetAt = now;
        if (!hasSpoken && now - speechOnsetAt >= minSpeechMs) {
          hasSpoken = true;
        }
        return 'continue';
      }
      if (hasSpoken) {
        if (silenceStartedAt === null) silenceStartedAt = now;
        if (now - silenceStartedAt >= silenceMs) return 'auto-stop';
        return 'continue';
      }
      speechOnsetAt = null;
      if (now - startedAt >= initialGraceMs) return 'grace-timeout';
      return 'continue';
    },
  };
}

/** Computes Outlook tools missing on a chosen bot for the parsed intent & people slots. */
export const computeMissingToolsForBot = hyperAssistantMissingTools;

/** Determines whether the overlay should resist auto-dismiss on window blur. */
export function isVoiceAssistantPinned(phase: HyperVoiceAssistantPhase): boolean {
  return (
    phase === 'preparing' ||
    phase === 'listening' ||
    phase === 'transcribing' ||
    phase === 'parsing' ||
    phase === 'confirming' ||
    phase === 'executing'
  );
}

/** Computes the target floating overlay bounds for the current phase. */
export function overlayBoundsForPhase(phase: HyperVoiceAssistantPhase): { width: number; height: number } {
  if (phase === 'needs-setup') return { ...OVERLAY_SIZE_SETUP };
  if (phase === 'confirming' || phase === 'executing' || phase === 'done' || phase === 'error') {
    return { ...OVERLAY_SIZE_EXPANDED };
  }
  return { ...OVERLAY_SIZE_COMPACT };
}

export interface HyperVoiceExecutionState {
  /** What the owner said or typed for this turn, as the conversation shows it. */
  readonly ownerText: string;
  readonly roomId: string;
  readonly runId: string | null;
  readonly messageId: string | null;
  readonly botId: string;
  readonly botName: string;
  readonly dispatchedText: string;
  readonly runStatus: HyperBotsRunStatus;
  readonly pendingApprovals: HyperBotsApproval[];
  readonly decidedApprovals: HyperBotsApproval[];
  readonly botSettings: HyperBotsSettings | null;
  readonly reply: { text: string; botId: string } | null;
  readonly error: string | null;
}

/** One finished turn of the voice conversation: what the owner said or typed, and the bot's reply. */
export interface HyperVoiceExchange {
  readonly id: string;
  readonly ownerText: string;
  readonly reply: string | null;
  readonly failed: boolean;
}

/**
 * The overlay's voice conversation: one bot in one room, continued by voice (the hotkey) or by typing until the
 * overlay is hidden. `exchanges` are the earlier turns; the current one is the execution. The room keeps everything.
 */
export interface HyperVoiceConversation {
  readonly roomId: string;
  readonly botId: string;
  readonly botName: string;
  readonly exchanges: readonly HyperVoiceExchange[];
}

/** A follow-up goes to the conversation's bot in the conversation's room, so the bot answers with that history. */
export function hyperVoiceFollowUpDispatch(
  conversation: Pick<HyperVoiceConversation, 'roomId' | 'botId'>,
  text: string,
  clientMessageId?: string,
): HyperAssistantDispatchInput {
  return {
    botId: conversation.botId,
    targetRoomId: conversation.roomId,
    text,
    confirmedPeople: [],
    ...(clientMessageId ? { clientMessageId } : {}),
  };
}

/** Moves the turn that just finished into the conversation, before the next one starts. */
export function hyperVoiceArchiveTurn(
  conversation: HyperVoiceConversation,
  turn: { readonly ownerText: string; readonly reply: string | null; readonly failed: boolean; readonly id: string },
): HyperVoiceConversation {
  if (!turn.ownerText.trim()) return conversation;
  return { ...conversation, exchanges: [...conversation.exchanges, turn] };
}

export type HyperVoiceTriggerAction = 'expand' | 'stop' | 'follow-up' | 'listen' | 'ignore';

/**
 * What the hotkey or tray does: bring a docked overlay back, finish listening, continue the conversation once an answer
 * (or a failed follow-up) is on screen, or start a new command.
 */
export function hyperVoiceTriggerAction(input: {
  readonly phase: HyperVoiceAssistantPhase;
  readonly away: boolean;
  readonly conversation: boolean;
}): HyperVoiceTriggerAction {
  if (input.away) return 'expand';
  if (input.phase === 'listening') return 'stop';
  if (input.conversation && (input.phase === 'done' || input.phase === 'error')) return 'follow-up';
  if (input.phase === 'idle' || input.phase === 'done' || input.phase === 'error' || input.phase === 'needs-setup') {
    return 'listen';
  }
  return 'ignore';
}

const newClientMessageId = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : undefined;

interface ActiveCapture {
  readonly abort: AbortController;
  readonly stopCapture: () => Promise<void>;
  readonly cancelCapture: () => void;
  readonly finishTranscription: () => Promise<string>;
  readonly cleanup: () => void;
}

/**
 * A notice or error shown in the overlay. App-owned ones keep their key and arguments and are translated when the
 * overlay renders, so a language switch while it is open updates them; text from a service or the system stays as is.
 */
export type HyperVoiceNotice = { readonly key: string; readonly options?: TrOptions } | { readonly text: string };

const voiceNotice = (key: string, options?: TrOptions): HyperVoiceNotice => (options ? { key, options } : { key });

/** An app-owned failure: its message is the English fallback, its notice is translated on render. */
export class HyperVoiceNoticeError extends Error {
  constructor(readonly notice: { readonly key: string; readonly options?: TrOptions }) {
    super(tr(notice.key, notice.options));
  }
}

export function renderHyperVoiceNotice(
  notice: HyperVoiceNotice | null,
  translate: (key: string, options?: TrOptions) => string,
): string | null {
  if (!notice) return null;
  return 'key' in notice ? translate(notice.key, notice.options) : notice.text;
}

export function normalizeError(error: unknown): HyperVoiceNotice {
  if (error instanceof HyperVoiceNoticeError) return error.notice;
  if (error instanceof Error && error.message.trim()) return { text: error.message };
  if (typeof error === 'string' && error.trim()) return { text: error };
  return voiceNotice('hyperVoice.assistant.unexpectedError');
}

export function useHyperVoiceAssistant() {
  // Notices are kept as keys and translated here, so an open overlay follows a language switch.
  const { tr: translate } = useTr();
  const audioChoice = useAudioChoice();
  const clientSettings = useClientSettings();
  const answerAttention = clientSettings.voiceAnswerAttention;
  const grant = audioChoice === 'off' ? null : audioChoice;
  const cloudDest = grant?.destination.kind === 'cloud' ? grant.destination : undefined;
  const cloudProvider: CloudSpeechProvider | undefined = cloudDest?.provider;
  const cloudModel: CloudSpeechModelId | undefined =
    cloudDest?.provider === 'openrouter' ? cloudDest.model : undefined;

  const [phase, setPhase] = useState<HyperVoiceAssistantPhase>('idle');
  const [statusNotice, setStatusNotice] = useState<HyperVoiceNotice | null>(null);
  const [errorMessage, setErrorMessage] = useState<HyperVoiceNotice | null>(null);
  const [preview, setPreview] = useState<SpeechStreamText | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [englishOnlyLocalModel, setEnglishOnlyLocalModel] = useState(false);
  const [missingLocalModel, setMissingLocalModel] = useState(false);

  // Step 1 confirmation state
  const [plan, setPlan] = useState<HyperVoiceCommandPlan | null>(null);
  const [commandText, setCommandText] = useState('');
  const [reviewedCommandText, setReviewedCommandText] = useState('');
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [peopleSlots, setPeopleSlots] = useState<HyperAssistantPersonSlot[]>([]);
  const [enableMissingTools, setEnableMissingTools] = useState(true);

  // Step 2 execution & inline Outlook approval state
  const [execution, setExecution] = useState<HyperVoiceExecutionState | null>(null);
  const [decidingIds, setDecidingIds] = useState<string[]>([]);

  // The voice conversation: kept while the overlay is open, so the owner can follow up by voice or by typing.
  const [conversation, setConversationState] = useState<HyperVoiceConversation | null>(null);
  const conversationRef = useRef<HyperVoiceConversation | null>(null);
  const setConversation = useCallback((next: HyperVoiceConversation | null) => {
    conversationRef.current = next;
    setConversationState(next);
  }, []);
  // The owner's words for the turn in flight, shown before the bot's run exists.
  const [pendingOwnerText, setPendingOwnerText] = useState<string | null>(null);
  // Bot the microphone is listening to a follow-up for; null for a new command.
  const [followUpBot, setFollowUpBot] = useState<string | null>(null);
  const followUpRef = useRef(false);
  const executionRef = useRef(execution);
  executionRef.current = execution;
  const pendingOwnerTextRef = useRef(pendingOwnerText);
  pendingOwnerTextRef.current = pendingOwnerText;
  // Set once sendFollowUp exists below; a finished voice follow-up calls it.
  const sendFollowUpRef = useRef<
    ((text: string, options?: { readonly voiceReplacements?: HyperVoiceReplacementRules }) => Promise<void>) | null
  >(null);

  const analyserRef = useRef<AnalyserNode | null>(null);
  const levelRef = useRef<number>(0);
  const phaseRef = useRef<HyperVoiceAssistantPhase>(phase);
  phaseRef.current = phase;
  const botsCacheRef = useRef<HyperAssistantBotCandidate[]>([]);
  const captureRef = useRef<ActiveCapture | null>(null);
  const captureSessionRef = useRef<{
    abort: AbortController;
    grantId: string;
    hasAudioConsent: () => boolean;
  } | null>(null);
  const snapshotInFlight = useRef<number | null>(null);
  const stoppingRef = useRef(false);
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const settingsRef = useRef(clientSettings);
  settingsRef.current = clientSettings;
  const grantRef = useRef(grant);
  grantRef.current = grant;
  const cloudRef = useRef({ provider: cloudProvider, model: cloudModel });
  cloudRef.current = { provider: cloudProvider, model: cloudModel };
  const generationRef = useRef(0);

  // While Hyper-Bot thinks, the overlay docks to the screen corner as a pill (HyperVoiceDock).
  const dock = useHyperVoiceDock({
    phase,
    execution,
    attention: answerAttention,
    cardBounds: () => overlayBoundsForPhase(phaseRef.current),
  });
  const dockRef = useRef(dock);
  dockRef.current = dock;

  const clearTimers = useCallback(() => {
    if (elapsedTimerRef.current) {
      clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
  }, []);

  const disposeCapture = useCallback(() => {
    clearTimers();
    const session = captureSessionRef.current;
    captureSessionRef.current = null;
    session?.abort.abort();
    const active = captureRef.current;
    captureRef.current = null;
    stoppingRef.current = false;
    if (active) {
      active.abort.abort();
      active.cancelCapture();
      active.cleanup();
    }
    analyserRef.current = null;
    levelRef.current = 0;
  }, [clearTimers]);

  const cancelRevokedCapture = useCallback(() => {
    generationRef.current += 1;
    disposeCapture();
    setPreview(null);
    setElapsedSeconds(0);
    setPhase('idle');
  }, [disposeCapture]);

  const grantId = grant?.id;
  useEffect(() => {
    const session = captureSessionRef.current;
    if (session && session.grantId !== grantId) {
      cancelRevokedCapture();
    }
  }, [cancelRevokedCapture, grantId]);

  // Keep overlay window sized cleanly for each phase.
  useEffect(() => {
    const bounds = overlayBoundsForPhase(phase);
    void window.hypertask?.desktop?.resizeOverlay(bounds).catch(() => undefined);
  }, [phase]);

  // Preload active bots for STT vocabulary hints (EN + HE names).
  const refreshBotsCache = useCallback(async (): Promise<HyperAssistantBotCandidate[]> => {
    try {
      const bots = await window.hypertask?.assistant?.listBots();
      if (Array.isArray(bots)) {
        botsCacheRef.current = bots;
        return bots;
      }
    } catch {
      // Signed out or assistant IPC unavailable yet.
    }
    return botsCacheRef.current;
  }, []);

  useEffect(() => {
    void refreshBotsCache();
    const off = window.hypertask?.hyperBots?.onEvent?.((event) => {
      if (event.type === 'settings') void refreshBotsCache();
    });
    return () => {
      off?.();
    };
  }, [refreshBotsCache]);

  // Probe local speech model status for Hebrew-capability hint.
  const probeLocalSpeech = useCallback(async (): Promise<EnvironmentSpeechStatus | null> => {
    if (cloudRef.current.provider) {
      setEnglishOnlyLocalModel(false);
      setMissingLocalModel(false);
      return null;
    }
    try {
      const status = await runEnvironmentSpeech(getEnvironmentSpeechStatus());
      if (status.supported) {
        setMissingLocalModel(status.state === 'missing-model');
        setEnglishOnlyLocalModel(Boolean(status.languages && !status.languages.includes('he')));
      } else {
        setMissingLocalModel(false);
        setEnglishOnlyLocalModel(false);
      }
      return status;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (grant && !cloudProvider) {
      void probeLocalSpeech();
    } else {
      setEnglishOnlyLocalModel(false);
      setMissingLocalModel(false);
    }
  }, [grant, cloudProvider, probeLocalSpeech]);

  const parseTranscript = useCallback(async (transcript: string, options?: {
    previous?: { selectedBotId?: string; groupBotIds?: string[]; enableTools: boolean };
    voiceReplacements?: HyperVoiceReplacementRules;
  }) => {
    const trimmed = transcript.trim();
    const { previous, voiceReplacements } = options ?? {};
    if (voiceReplacements) {
      const committed = hyperApplyVoiceReplacements(trimmed, voiceReplacements).trim();
      setPreview(committed ? { committed, tentative: '' } : null);
      if (!committed) {
        setPhase('idle');
        setStatusNotice(voiceNotice('hyperVoice.assistant.emptyAfterReplacements'));
        return;
      }
    }
    if (!trimmed) {
      setPhase('idle');
      setStatusNotice(voiceNotice('hyperVoice.assistant.noSpeechRetry'));
      return;
    }
    const gen = ++generationRef.current;
    setPhase('parsing');
    setErrorMessage(null);
    setStatusNotice(null);
    try {
      const api = window.hypertask?.assistant;
      if (!api) throw new HyperVoiceNoticeError({ key: 'hyperVoice.useHyperVoiceAssistant.hyperBotAssistantServiceIsNot' });
      const parsed = await api.parseCommand({
        text: trimmed,
        ...(voiceReplacements ? { voiceReplacements } : {}),
      });
      if (gen !== generationRef.current) return;
      const fallback = !parsed.resolvedBot || parsed.resolvedBot.confidence === 'default';
      const previousGroup = previous?.groupBotIds;
      let nextPlan = parsed;
      if (previousGroup && !parsed.groupBotIds && fallback) {
        const groupAvailable = previousGroup.every(id => parsed.availableBots.some(bot => bot.id === id));
        nextPlan = {
          ...parsed,
          groupBotIds: groupAvailable ? previousGroup : [],
          groupAction: 'send',
          resolvedBot: null,
          targetRoomId: null,
          missingTools: [],
          warnings: groupAvailable ? parsed.warnings : [...parsed.warnings, 'A bot in this group is no longer configured.'],
        };
      }
      setPlan(nextPlan);
      const reviewedText = parsed.groupBotIds?.length === 0 ? parsed.rawText : parsed.cleanedCommand || parsed.rawText;
      setCommandText(reviewedText);
      setReviewedCommandText(reviewedText);
      const keepBot = previous?.selectedBotId && fallback &&
        parsed.availableBots.some((bot) => bot.id === previous.selectedBotId);
      const chosenBotId = nextPlan.groupBotIds ? null
        : keepBot ? previous.selectedBotId! : parsed.resolvedBot?.id ?? parsed.availableBots[0]?.id ?? null;
      setSelectedBotId(chosenBotId);
      setPeopleSlots(parsed.people.map((slot) => ({ ...slot })));
      setEnableMissingTools(previous?.enableTools ?? true);
      setExecution(null);
      setPhase('confirming');
    } catch (error) {
      if (gen !== generationRef.current) return;
      setErrorMessage(normalizeError(error));
      setPhase('error');
    }
  }, []);

  const stopAndProcess = useCallback(async () => {
    const active = captureRef.current;
    const session = captureSessionRef.current;
    if (!active || !session || stoppingRef.current) return;
    if (!session.hasAudioConsent()) {
      cancelRevokedCapture();
      return;
    }
    stoppingRef.current = true;
    clearTimers();
    const gen = generationRef.current;
    setPhase('transcribing');
    setStatusNotice(null);

    try {
      await active.stopCapture();
      const rawTranscript = (await active.finishTranscription()).trim();
      if (gen !== generationRef.current) return;
      captureRef.current = null;
      active.cleanup();
      analyserRef.current = null;
      levelRef.current = 0;
      stoppingRef.current = false;

      // Optional LLM transcript cleanup when user enabled it in Settings → Voice.
      let finalTranscript = rawTranscript;
      const cleanupGrant = readCleanupGrant();
      if (rawTranscript && cleanupGrant && session.hasAudioConsent()) {
        const settings = settingsRef.current;
        const cue = settings.speechCorrectionWord.trim();
        const botHints = botsCacheRef.current.flatMap((b) => [b.name, b.id]);
        const speechCustomWords = resolveSpeechVocabulary({
          personal: settings.speechCustomWords,
          project: [],
          hints: [...botHints, cue],
        });
        try {
          const cleaned = await runEnvironmentSpeech(
            postProcessEnvironmentTranscript(
              rawTranscript,
              { text: '', selection: { start: 0, end: 0 } },
              {
                speechCustomWords,
                speechPostProcessingPrompt: settings.speechPostProcessingPrompt,
                ...(cue ? { speechCorrectionWord: cue } : {}),
              },
              () => session.hasAudioConsent() && readCleanupGrant() === cleanupGrant,
            ),
            { signal: session.abort.signal },
          );
          if (cleaned.text.trim()) finalTranscript = cleaned.text.trim();
        } catch {
          // Graceful fallback to raw transcript.
        }
      }
      if (gen !== generationRef.current) return;
      if (!session.hasAudioConsent()) {
        cancelRevokedCapture();
        return;
      }
      captureSessionRef.current = null;
      if (followUpRef.current && conversationRef.current && sendFollowUpRef.current) {
        await sendFollowUpRef.current(finalTranscript, { voiceReplacements: settingsRef.current.voiceReplacements });
        return;
      }
      if (!finalTranscript) {
        setPreview(null);
        setPhase('idle');
        setStatusNotice(voiceNotice('hyperVoice.assistant.didNotCatch'));
        return;
      }
      await parseTranscript(finalTranscript, { voiceReplacements: settingsRef.current.voiceReplacements });
    } catch (error) {
      if (gen !== generationRef.current) return;
      disposeCapture();
      setErrorMessage(normalizeError(error));
      setPhase('error');
    }
  }, [cancelRevokedCapture, clearTimers, disposeCapture, parseTranscript]);

  const startListening = useCallback(async (options?: { readonly followUp?: boolean }) => {
    disposeCapture();
    const gen = ++generationRef.current;
    const followUp = Boolean(options?.followUp && conversationRef.current);
    followUpRef.current = followUp;
    setFollowUpBot(followUp ? conversationRef.current!.botName : null);
    setErrorMessage(null);
    setStatusNotice(null);
    setPreview(null);
    setElapsedSeconds(0);
    if (!followUp) {
      // A new command starts a new conversation; the bot's room keeps the old one.
      setPlan(null);
      setExecution(null);
      setConversation(null);
      setPendingOwnerText(null);
    }

    const currentGrant = grantRef.current;
    if (!currentGrant) {
      setPhase('needs-setup');
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof AudioWorkletNode === 'undefined'
    ) {
      setErrorMessage(voiceNotice('hyperVoice.assistant.micUnavailable'));
      setPhase('error');
      return;
    }

    const abort = new AbortController();
    const hasAudioConsent = bindAudioGrant(currentGrant.id);
    captureSessionRef.current = { abort, grantId: currentGrant.id, hasAudioConsent };
    phaseRef.current = 'preparing';
    setPhase('preparing');
    const bots = await refreshBotsCache();
    if (gen !== generationRef.current) return;
    if (!hasAudioConsent()) {
      cancelRevokedCapture();
      return;
    }

    const { provider, model } = cloudRef.current;
    const settings = settingsRef.current;
    const cleanupGrant = readCleanupGrant();
    const cue = cleanupGrant ? settings.speechCorrectionWord : '';
    const botHints = bots.flatMap((bot) => [bot.name, bot.handle.replace(/^@/, '')]);
    const speechCustomWords = resolveSpeechVocabulary({
      personal: settings.speechCustomWords,
      project: [],
      hints: [...botHints, cue],
    });
    const recordingOptions: SpeechTranscriptionOptions = {
      speechLanguage: settings.speechLanguage,
      speechTranslateToEnglish: settings.speechTranslateToEnglish,
      speechCustomWords,
      speechRemoveFillerWords: settings.speechRemoveFillerWords,
      ...(cue.trim() ? { speechCorrectionWord: cue } : {}),
      speechSilenceFiltering: settings.speechSilenceFiltering,
    };

    let localOptions = recordingOptions;
    let streamingSession: (VoiceStreamingSession & { readonly feed: (pcm: Float32Array) => void }) | undefined;
    let recordingUriToDelete: string | null = null;
    let vadTracker: ReturnType<typeof createHyperVoiceVadTracker> | null = null;

    const capture = createBrowserPcmCapture(
      {
        getMicrophoneId: chooseRecordingMicrophone,
        onLevel: (level) => {
          if (gen !== generationRef.current) return;
          levelRef.current = level;
          if (!vadTracker || phaseRef.current !== 'listening' || stoppingRef.current) return;
          const action = vadTracker.update(level, Date.now());
          if (action === 'auto-stop') {
            void stopAndProcess();
          } else if (action === 'grace-timeout') {
            disposeCapture();
            setPhase(followUpRef.current && executionRef.current ? 'done' : 'idle');
            setFollowUpBot(null);
            setStatusNotice(voiceNotice('hyperVoice.assistant.noSpeech'));
          }
        },
        onAnalyser: (analyser) => {
          analyserRef.current = analyser;
        },
        onDurationLimit: () => {
          void stopAndProcess();
        },
        onError: (message) => {
          if (gen !== generationRef.current) return;
          disposeCapture();
          setErrorMessage({ text: message });
          setPhase('error');
        },
      },
      async (options) => {
        const transcribeRecording = async (
          uri: string,
          { signal }: { readonly signal: AbortSignal },
        ) => {
          const response = await fetch(uri, { signal });
          const pcm = new Uint8Array(await response.arrayBuffer());
          const result = await runEnvironmentSpeech(
            provider
              ? transcribeCloudPcm(provider, pcm, recordingOptions, hasAudioConsent, model)
              : transcribeEnvironmentPcm(pcm, localOptions, hasAudioConsent),
            { signal },
          );
          throwIfVoiceTranscriptionAborted(signal);
          return result.text;
        };

        if (provider) {
          if (provider === 'openrouter' && !model) {
            throw new HyperVoiceNoticeError({ key: 'hyperVoice.useHyperVoiceAssistant.chooseAnOpenrouterModelInSettings' });
          }
          await runEnvironmentSpeech(requireCloudSpeechKey(provider), options);
          throwIfVoiceTranscriptionAborted(options.signal);
          return {
            locale: effectiveSpeechLanguage(cloudSpeechLanguages, recordingOptions.speechLanguage),
            transcribe: transcribeRecording,
          };
        }

        const status = await probeLocalSpeech();
        throwIfVoiceTranscriptionAborted(options.signal);
        if (!status || !status.supported) {
          throw status?.supported === false ? new Error(status.reason) : new HyperVoiceNoticeError({ key: 'hyperVoice.useHyperVoiceAssistant.localSpeechTranscriptionIsUnavailable' });
        }
        if (status.state === 'missing-model') {
          setMissingLocalModel(true);
          throw new Error('MISSING_LOCAL_MODEL');
        }

        const language = status.languages
          ? effectiveSpeechLanguage(
              {
                languages: status.languages,
                supportsLanguageDetection: status.supportsLanguageDetection ?? false,
              },
              recordingOptions.speechLanguage,
            )
          : 'auto';
        if (!status.languages || status.languages.includes('he')) {
          const assistant = window.hypertask?.assistant;
          localOptions = await hyperLocalVoiceOptions(recordingOptions, useI18nStore.getState().locale,
            assistant?.listVoiceNames ? () => assistant.listVoiceNames() : undefined);
          throwIfVoiceTranscriptionAborted(options.signal);
        }
        const nativeStreaming = status.supportsStreaming && settings.speechStreaming;
        const locale =
          !nativeStreaming && status.supportsTranslation && recordingOptions.speechTranslateToEnglish
            ? 'en'
            : language;

        if (status.supportsStreaming ? !nativeStreaming : !status.supportsBufferedStreaming) {
          return { locale, transcribe: transcribeRecording };
        }

        const stream = openSpeechStream({
          canSend: hasAudioConsent,
          options: localOptions,
          signal: options.signal,
          onText: (text) => {
            if (gen === generationRef.current) setPreview(text);
          },
          onError: (err) => {
            if (gen === generationRef.current) {
              disposeCapture();
              setErrorMessage(normalizeError(err));
              setPhase('error');
            }
          },
        });
        streamingSession = stream;
        return {
          locale,
          transcribe: transcribeRecording,
          streaming: stream,
        };
      },
    );

    // While recorder setup is awaiting the audio worklet, abort must also stop any acquired tracks.
    abort.signal.addEventListener('abort', capture.cancelRecording, { once: true });
    try {
      const prepared = await capture.transcriber.prepare({ signal: abort.signal });
      if (gen !== generationRef.current || abort.signal.aborted) {
        abort.abort();
        capture.cancelRecording();
        return;
      }
      if (!hasAudioConsent()) {
        cancelRevokedCapture();
        return;
      }
      await capture.recorder.prepareToRecordAsync(abort.signal);
      if (gen !== generationRef.current || abort.signal.aborted) {
        abort.abort();
        capture.cancelRecording();
        return;
      }

      if (!hasAudioConsent()) {
        cancelRevokedCapture();
        return;
      }

      abort.signal.removeEventListener('abort', capture.cancelRecording);
      const startedAt = Date.now();
      vadTracker = createHyperVoiceVadTracker(startedAt);
      captureRef.current = {
        abort,
        stopCapture: () => capture.recorder.stop(),
        cancelCapture: () => {
          abort.abort();
          capture.cancelRecording();
        },
        finishTranscription: async () => {
          if (streamingSession) {
            return streamingSession.finish({ signal: abort.signal });
          }
          const uri = capture.recorder.uri;
          if (!uri) return '';
          recordingUriToDelete = uri;
          return prepared.transcribe(uri, { signal: abort.signal });
        },
        cleanup: () => {
          if (recordingUriToDelete) {
            capture.deleteRecording(recordingUriToDelete);
            recordingUriToDelete = null;
          }
        },
      };

      capture.recorder.record({ forDuration: VOICE_RECORDING_LIMIT_SECONDS });
      setPhase('listening');
      elapsedTimerRef.current = setInterval(() => {
        setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
      }, 250);
    } catch (error) {
      abort.abort();
      capture.cancelRecording();
      if (gen !== generationRef.current) return;
      disposeCapture();
      if (error instanceof Error && error.message === 'MISSING_LOCAL_MODEL') {
        setPhase('needs-setup');
        return;
      }
      setErrorMessage(normalizeError(error));
      setPhase('error');
    }
  }, [cancelRevokedCapture, disposeCapture, probeLocalSpeech, refreshBotsCache, setConversation, stopAndProcess]);

  const cancelAndHide = useCallback(() => {
    generationRef.current += 1;
    disposeCapture();
    dockRef.current.reset();
    // Hide, Esc and Cancel end the voice conversation: the next open starts fresh.
    setConversation(null);
    setPendingOwnerText(null);
    setFollowUpBot(null);
    followUpRef.current = false;
    setPhase('idle');
    setPreview(null);
    setStatusNotice(null);
    setErrorMessage(null);
    void window.hypertask?.desktop?.hideOverlay().catch(() => undefined);
  }, [disposeCapture, setConversation]);

  // Quick-enable local multilingual Whisper Large v3 Turbo from the setup card; a second click stops the download.
  const modelDownload = useHyperVoiceModelDownload({
    active: phase === 'needs-setup',
    onInstalled: () => {
      setMissingLocalModel(false);
      setEnglishOnlyLocalModel(false);
      setPhase('idle');
      setStatusNotice(voiceNotice('hyperVoice.assistant.multilingualModelReady'));
    },
    onError: (error) =>
      setErrorMessage(
        error instanceof HyperVoiceSetupModelMissingError
          ? voiceNotice('hyperVoice.useHyperVoiceAssistant.noLocalSpeechModelWasFound')
          : normalizeError(error),
      ),
  });
  const { start: startModelDownload, stop: stopModelDownload } = modelDownload;
  const enableLocalMultilingualVoice = useCallback(async () => {
    setErrorMessage(null);
    await startModelDownload();
  }, [startModelDownload]);

  // Step 1 mutation helpers
  const selectBot = useCallback((botId: string) => {
    setSelectedBotId(botId);
    setEnableMissingTools(true);
  }, []);

  const selectCandidateForSlot = useCallback((slotId: string, person: HyperAssistantPerson) => {
    const context = plan?.voiceAliasContext;
    const slot = plan?.people.find(value => value.id === slotId);
    if (context && slot && /[\u05d0-\u05ea]/u.test(slot.query)) {
      const { name, email, source } = person;
      void window.hypertask?.assistant?.learnVoiceName({ context, slotId, person: { name, email, source } })
        .catch(error => setStatusNotice(normalizeError(error)));
    }
    setPeopleSlots((prev) =>
      prev.map((slot) => {
        if (slot.id !== slotId) return slot;
        const exists = slot.candidates.some(
          (c) => c.email.toLowerCase() === person.email.toLowerCase(),
        );
        return {
          ...slot,
          status: 'exact',
          selected: person,
          error: undefined,
          candidates: exists ? slot.candidates : [person, ...slot.candidates],
        };
      }),
    );
  }, [plan]);

  const removePersonSlot = useCallback((slotId: string) => {
    if (commandText.trim() !== reviewedCommandText) return;
    const { text, people } = hyperRemoveAssistantPerson(reviewedCommandText, peopleSlots, slotId);
    setCommandText(text);
    setReviewedCommandText(text);
    setPeopleSlots(people);
  }, [commandText, peopleSlots, reviewedCommandText]);

  const addPersonSlot = useCallback((person: HyperAssistantPerson) => {
    setPeopleSlots((prev) => {
      if (prev.some((slot) => slot.selected?.email.toLowerCase() === person.email.toLowerCase())) {
        return prev;
      }
      const next: HyperAssistantPersonSlot = {
        id: `added-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        rawName: person.name,
        query: person.name,
        role: 'person',
        status: 'exact',
        selected: person,
        candidates: [person],
      };
      return [...prev, next];
    });
  }, []);

  const searchDirectoryPeople = useCallback(async (query: string): Promise<HyperAssistantPerson[]> => {
    const trimmed = query.trim();
    if (trimmed.length < 2) return [];
    const api = window.hypertask?.assistant;
    if (api) {
      return api.searchPeople({ query: trimmed, limit: 10 });
    }
    const fallback = await window.hypertask?.outlook?.people?.search({ query: trimmed, limit: 10 });
    return fallback?.ok ? fallback.value : [];
  }, []);

  // Derived Step 1 state
  const selectedBot: HyperAssistantBotCandidate | null = plan?.groupBotIds ? null :
    plan?.availableBots.find((b) => b.id === selectedBotId) ??
    plan?.resolvedBot ??
    plan?.availableBots[0] ??
    null;

  const missingTools: HyperBotsToolName[] = plan
    ? computeMissingToolsForBot(selectedBot, plan.intent, peopleSlots.length > 0, plan.cleanedCommand)
    : [];

  // A sender can be found directly in cached Outlook mail even if the directory is offline.
  const unresolvedCount = peopleSlots.filter((slot) => !slot.selected && !(slot.role === 'from' && slot.status === 'unresolved')).length;

  // Step 2: dispatch confirmed plan to Hyper-Bot and track live run & Outlook approvals
  const syncExecutionSnapshot = useCallback(
    async (roomId: string, runId: string | null, messageId: string | null, gen: number) => {
      const api = window.hypertask?.assistant;
      if (!api || gen !== generationRef.current || snapshotInFlight.current === gen) return;
      snapshotInFlight.current = gen;
      let snapshot;
      try {
        snapshot = runId && messageId ? await api.execution({ roomId, runId, messageId }) : null;
      } catch {
        // The runtime can be temporarily unavailable. Keep the current request and retry on the next poll.
        return;
      } finally {
        if (snapshotInFlight.current === gen) snapshotInFlight.current = null;
      }
      if (gen !== generationRef.current) return;
      if (!snapshot) {
        setExecution(null);
        setErrorMessage(voiceNotice('hyperVoice.assistant.requestUnavailable'));
        setPhase('error');
        return;
      }

      const { runs, approvals, reply, settings } = snapshot;
      const pendingApprovals = approvals.filter((a) => a.status === 'pending');
      const decidedApprovals = approvals.filter((a) => a.status !== 'pending');
      const failed = runs.find((run) => run.status === 'failed');
      const active = runs.some((run) => run.status !== 'done' && run.status !== 'failed');
      const status: HyperBotsRunStatus = pendingApprovals.length ? 'waiting_approval' :
        active ? 'running' : failed ? 'failed' : 'done';

      setExecution((prev) =>
        prev && prev.roomId === roomId
          ? {
              ...prev,
              runStatus: status,
              pendingApprovals,
              decidedApprovals,
              botSettings: settings,
              reply: reply ?? prev.reply,
              error: failed?.error ?? null,
            }
          : prev,
      );

      if (status === 'done') {
        setPhase('done');
      } else if (status === 'failed') {
        setErrorMessage(failed?.error ? { text: failed.error } : voiceNotice('hyperVoice.assistant.requestFailed'));
        setPhase('error');
      }
    },
    [],
  );

  const commandChanged = plan !== null && commandText.trim() !== reviewedCommandText;
  const confirmAndDispatch = useCallback(async () => {
    if (phaseRef.current !== 'confirming' || !plan || !commandText.trim()) return;
    if (commandChanged) {
      await parseTranscript(commandText, {
        previous: {
          selectedBotId: selectedBot?.id,
          groupBotIds: plan.groupAction === 'send' && plan.groupBotIds?.length ? plan.groupBotIds : undefined,
          enableTools: enableMissingTools,
        },
      });
      return;
    }
    const groupBotIds = plan.groupBotIds;
    if (!plan.signedIn || unresolvedCount > 0 || (groupBotIds ? groupBotIds.length < 2 : !selectedBot)) return;
    const api = window.hypertask?.assistant;
    if (!api) {
      setErrorMessage(voiceNotice('hyperVoice.assistant.serviceUnavailable'));
      setPhase('error');
      return;
    }
    const gen = ++generationRef.current;
    phaseRef.current = 'executing';
    setPhase('executing');
    setErrorMessage(null);

    const openRoom = async (roomId: string) => {
      const desktop = window.hypertask?.desktop;
      if (!desktop) throw new HyperVoiceNoticeError({ key: 'hyperVoice.useHyperVoiceAssistant.hyperBotWindowIsUnavailable' });
      await desktop.openMain({ route: 'hyper-bots', roomId });
      if (gen === generationRef.current) cancelAndHide();
    };

    if (groupBotIds && plan.groupAction !== 'send') {
      try {
        const { roomId } = await api.openGroup({ botIds: groupBotIds });
        if (gen !== generationRef.current) return;
        await openRoom(roomId);
      } catch (error) {
        if (gen !== generationRef.current) return;
        setErrorMessage(normalizeError(error));
        setPhase('error');
      }
      return;
    }
    const target = groupBotIds ? { botIds: groupBotIds } : selectedBot ? { botId: selectedBot.id } : null;
    if (!target) return;

    const confirmedPeople: HyperAssistantConfirmedPerson[] = peopleSlots.flatMap((slot) =>
      slot.selected
        ? [
            {
              slotId: slot.id,
              rawName: slot.rawName,
              sourceSpan: slot.sourceSpan,
              name: slot.selected.name,
              email: slot.selected.email,
            },
          ]
        : [],
    );

    try {
      const result = await api.dispatch({
        ...target,
        targetRoomId: selectedBot?.roomId ?? plan.targetRoomId,
        text: commandText.trim(),
        confirmedPeople,
        enableMissingTools: enableMissingTools && missingTools.length > 0 ? missingTools : undefined,
        clientMessageId:
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : undefined,
      });
      if (gen !== generationRef.current) return;
      if (!result.ok || !result.roomId) {
        setErrorMessage(result.error ? { text: result.error } : voiceNotice('hyperVoice.assistant.dispatchFailed'));
        setPhase('error');
        return;
      }

      if (groupBotIds) {
        await openRoom(result.roomId);
        return;
      }
      if (!selectedBot) return;
      const ownerText = commandText.trim();
      setConversation({
        roomId: result.roomId,
        botId: result.botId ?? selectedBot.id,
        botName: result.botName ?? selectedBot.name,
        exchanges: [],
      });
      setPendingOwnerText(null);
      setExecution({
        ownerText,
        roomId: result.roomId,
        runId: result.runId ?? null,
        messageId: result.messageId ?? null,
        botId: result.botId ?? selectedBot.id,
        botName: result.botName ?? selectedBot.name,
        dispatchedText: result.dispatchedText ?? commandText,
        runStatus: 'running',
        pendingApprovals: [],
        decidedApprovals: [],
        botSettings: null,
        reply: null,
        error: null,
      });

      await syncExecutionSnapshot(result.roomId, result.runId ?? null, result.messageId ?? null, gen);
    } catch (error) {
      if (gen !== generationRef.current) return;
      setErrorMessage(normalizeError(error));
      setPhase('error');
    }
  }, [
    cancelAndHide,
    commandChanged,
    commandText,
    setConversation,
    parseTranscript,
    enableMissingTools,
    missingTools,
    peopleSlots,
    plan,
    selectedBot,
    syncExecutionSnapshot,
    unresolvedCount,
  ]);

  // Subscribe to HyperBots real-time events while executing so Outlook approvals appear inline immediately.
  useEffect(() => {
    if (phase !== 'executing' || !execution) return;
    const { roomId, runId, messageId } = execution;
    const gen = generationRef.current;

    const refresh = () => {
      void syncExecutionSnapshot(roomId, runId, messageId, gen);
    };
    const off = window.hypertask?.hyperBots?.onEvent?.((event) => {
      if ('roomId' in event && event.roomId === roomId) refresh();
    });
    const fallbackPoll = setInterval(refresh, 1_500);
    return () => {
      off?.();
      clearInterval(fallbackPoll);
    };
  }, [phase, execution?.roomId, execution?.runId, execution?.messageId, syncExecutionSnapshot]);

  const decideApproval = useCallback(
    async (approvalId: string, approved: boolean, delivery?: HyperBotsDelivery) => {
      if (decidingIds.includes(approvalId)) return;
      setDecidingIds((prev) => [...prev, approvalId]);
      const gen = generationRef.current;
      try {
        const res = await window.hypertask?.assistant?.decideApproval({
          approvalId,
          approved,
          ...(delivery ? { delivery } : {}),
        });
        if (gen !== generationRef.current) return;
        if (res && !res.ok && res.error) {
          setErrorMessage({ text: res.error });
        }
        if (execution) {
          await syncExecutionSnapshot(execution.roomId, execution.runId, execution.messageId, gen);
        }
      } catch (error) {
        if (gen === generationRef.current) setErrorMessage(normalizeError(error));
      } finally {
        setDecidingIds((prev) => prev.filter((id) => id !== approvalId));
      }
    },
    [decidingIds, execution, syncExecutionSnapshot],
  );

  /**
   * Continues the conversation: the turn on screen moves into the thread, and the owner's words go to the same bot in
   * the same room. Voice follow-ups get the owner's voice replacements, like a spoken command.
   */
  const sendFollowUp = useCallback(
    async (rawText: string, options?: { readonly voiceReplacements?: HyperVoiceReplacementRules }) => {
      const current = conversationRef.current;
      const api = window.hypertask?.assistant;
      if (!current || !api) return;
      const text = (options?.voiceReplacements
        ? hyperApplyVoiceReplacements(rawText.trim(), options.voiceReplacements)
        : rawText
      ).trim();
      followUpRef.current = false;
      setFollowUpBot(null);
      setPreview(null);
      if (!text) {
        setPhase(executionRef.current ? 'done' : 'error');
        setStatusNotice(voiceNotice(
          options?.voiceReplacements && rawText.trim() ? 'hyperVoice.assistant.emptyAfterReplacements' : 'hyperVoice.assistant.didNotCatch',
        ));
        return;
      }
      const gen = ++generationRef.current;
      const finished = executionRef.current;
      const finishedText = finished?.ownerText ?? pendingOwnerTextRef.current;
      const thread = finishedText
        ? hyperVoiceArchiveTurn(current, {
            id: finished?.messageId ?? `turn-${current.exchanges.length}`,
            ownerText: finishedText,
            reply: finished?.reply?.text ?? null,
            failed: phaseRef.current === 'error',
          })
        : current;
      setConversation(thread);
      setPendingOwnerText(text);
      setExecution(null);
      setErrorMessage(null);
      setStatusNotice(null);
      phaseRef.current = 'executing';
      setPhase('executing');
      try {
        const result = await api.dispatch(hyperVoiceFollowUpDispatch(thread, text, newClientMessageId()));
        if (gen !== generationRef.current) return;
        if (!result.ok || !result.roomId) {
          setErrorMessage(result.error ? { text: result.error } : voiceNotice('hyperVoice.assistant.dispatchFailed'));
          setPhase('error');
          return;
        }
        if (result.roomId !== thread.roomId) setConversation({ ...thread, roomId: result.roomId });
        setPendingOwnerText(null);
        setExecution({
          ownerText: text,
          roomId: result.roomId,
          runId: result.runId ?? null,
          messageId: result.messageId ?? null,
          botId: result.botId ?? thread.botId,
          botName: result.botName ?? thread.botName,
          dispatchedText: result.dispatchedText ?? text,
          runStatus: 'running',
          pendingApprovals: [],
          decidedApprovals: [],
          botSettings: finished?.botSettings ?? null,
          reply: null,
          error: null,
        });
        await syncExecutionSnapshot(result.roomId, result.runId ?? null, result.messageId ?? null, gen);
      } catch (error) {
        if (gen !== generationRef.current) return;
        setErrorMessage(normalizeError(error));
        setPhase('error');
      }
    },
    [setConversation, syncExecutionSnapshot],
  );
  sendFollowUpRef.current = sendFollowUp;

  const openVoiceSettings = useCallback(() => {
    void window.hypertask?.desktop
      ?.openMain({ route: 'settings', settingsPage: 'voice' })
      .catch(() => undefined);
  }, []);

  const openInHyperBot = useCallback(() => {
    const roomId = execution?.roomId ?? selectedBot?.roomId ?? plan?.targetRoomId ?? undefined;
    void window.hypertask?.desktop
      ?.openMain({ route: 'hyper-bots', ...(roomId ? { roomId } : {}) })
      .catch(() => undefined);
  }, [execution?.roomId, plan?.targetRoomId, selectedBot?.roomId]);

  const handleSphereClick = useCallback(() => {
    const action = hyperVoiceTriggerAction({
      phase: phaseRef.current,
      away: false,
      conversation: conversationRef.current !== null,
    });
    if (action === 'stop') void stopAndProcess();
    else if (action === 'follow-up') void startListening({ followUp: true });
    else if (action === 'listen' && phaseRef.current !== 'needs-setup') void startListening();
  }, [startListening, stopAndProcess]);

  // Listen to global hotkey / tray triggers and overlay hidden notifications from main.
  useEffect(() => {
    const off = window.hypertask?.desktop?.onOverlayEvent?.((event) => {
      if (event.type === 'trigger') {
        // Docked: bring the card back. Answer on screen: listen for a follow-up in the same conversation.
        const action = hyperVoiceTriggerAction({
          phase: phaseRef.current,
          away: dockRef.current.isAway(),
          conversation: conversationRef.current !== null,
        });
        if (action === 'expand') dockRef.current.expand();
        else if (action === 'stop') void stopAndProcess();
        else if (action === 'follow-up') void startListening({ followUp: true });
        else if (action === 'listen') void startListening();
      } else if (event.type === 'hidden') {
        dockRef.current.reset();
        setConversation(null);
        setPendingOwnerText(null);
        setFollowUpBot(null);
        followUpRef.current = false;
        if (phaseRef.current === 'preparing' || phaseRef.current === 'listening') {
          generationRef.current += 1;
          disposeCapture();
          setPhase('idle');
        } else if (phaseRef.current === 'done' || phaseRef.current === 'error') {
          setPhase('idle');
          setErrorMessage(null);
          setStatusNotice(null);
        }
      }
    });
    return () => {
      off?.();
    };
  }, [disposeCapture, setConversation, startListening, stopAndProcess]);

  // Global keyboard shortcuts inside the overlay window: Esc cancels/hides, Enter finishes listening.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelAndHide();
        return;
      }
      if (event.key === 'Enter' && phaseRef.current === 'listening') {
        const tag = (event.target as HTMLElement | null)?.tagName;
        if (tag !== 'TEXTAREA' && tag !== 'INPUT') {
          event.preventDefault();
          void stopAndProcess();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cancelAndHide, stopAndProcess]);

  useEffect(() => () => {
    generationRef.current += 1;
    disposeCapture();
  }, [disposeCapture]);

  return {
    phase,
    pinned: isVoiceAssistantPinned(phase),
    dock: { view: dock.view, signal: dock.signal, expand: dock.expand },
    statusNotice: renderHyperVoiceNotice(statusNotice, translate),
    errorMessage: renderHyperVoiceNotice(errorMessage, translate),
    preview,
    elapsedSeconds,
    englishOnlyLocalModel,
    missingLocalModel,
    modelDownload: modelDownload.view,
    analyserRef,
    levelRef,
    // Step 1
    plan,
    commandChanged,
    commandText,
    setCommandText,
    selectedBot,
    selectBot,
    peopleSlots,
    unresolvedCount,
    missingTools,
    enableMissingTools,
    setEnableMissingTools,
    selectCandidateForSlot,
    removePersonSlot,
    addPersonSlot,
    searchDirectoryPeople,
    // Step 2
    execution,
    decidingIds,
    // Conversation
    conversation,
    pendingOwnerText,
    followUpBot,
    sendFollowUp,
    // Actions
    startListening,
    stopAndProcess,
    cancelAndHide,
    parseTranscript,
    confirmAndDispatch,
    decideApproval,
    enableLocalMultilingualVoice,
    stopModelDownload,
    openVoiceSettings,
    openInHyperBot,
    handleSphereClick,
  };
}
