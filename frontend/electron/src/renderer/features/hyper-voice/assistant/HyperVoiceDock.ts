import { useCallback, useEffect, useRef, useState } from 'react';
import { HYPER_DESKTOP_OVERLAY_SLIDE_MS, type HyperDesktopOverlayBounds } from '@shared/HyperDesktop';
import type { HyperBotsApproval } from '@shared/HyperBots';
import type { VoiceAnswerAttention } from '@shared/hyper-voice/settings';
import type { HyperVoiceSpherePhase } from './HyperVoiceSphere';

/** The docked pill window: the visible pill plus a transparent `inset` on every side for its shadow. */
export const HYPER_VOICE_DOCK_PILL = { width: 252, height: 80, inset: 14 } as const;
/** Fast answers never leave the middle: the overlay docks only after Hyper-Bot has worked this long. */
export const HYPER_VOICE_DOCK_DELAY_MS = 600;
/** Card fold into its bottom-right corner, before the window shrinks. Matches `hva-card-out` in the CSS. */
export const HYPER_VOICE_COLLAPSE_MS = 200;
/** Pill fade before the window grows back to the card. Matches `hva-pill-out`. */
export const HYPER_VOICE_PILL_EXIT_MS = 120;
/** Card growth out of the corner. Matches `hva-card-in`. */
export const HYPER_VOICE_CARD_ENTER_MS = 280;
/** With reduced motion the card and pill hide at once; this lets that frame paint before the window changes size. */
const HIDDEN_PAINT_MS = 40;
/** Longest wait for the window's own resize before the overlay moves on without it. */
const WINDOW_RESIZE_FALLBACK_MS = 250;

/** What the docked pill tells the owner. */
export type HyperVoiceDockSignal = 'thinking' | 'done' | 'needs-you' | 'failed';

/**
 * `card`: the normal overlay. `collapsing`: the card folds away inside the big window. `docked`: the window is the pill
 * (sliding to or resting in the corner). `returning`: the pill slides back to the middle. `expanding`: the pill fades
 * while the window grows back. `entering`: the card grows out of the corner.
 */
export type HyperVoiceDockView = 'card' | 'collapsing' | 'docked' | 'returning' | 'expanding' | 'entering';

export type HyperVoiceDockMove = 'dock' | 'undock' | 'stay';

export function hyperVoiceDockSignal(
  phase: HyperVoiceSpherePhase,
  execution: { readonly pendingApprovals: readonly HyperBotsApproval[] } | null,
): HyperVoiceDockSignal | null {
  if (phase === 'executing') {
    if (!execution) return null;
    return execution.pendingApprovals.length > 0 ? 'needs-you' : 'thinking';
  }
  if (phase === 'done') return 'done';
  if (phase === 'error') return 'failed';
  return null;
}

/**
 * The overlay docks only while Hyper-Bot thinks and the owner did not open it themselves. Once docked, an answer, an
 * error, or an approval that waits for the owner brings it back, unless the owner chose to get a dot in the corner.
 */
export function hyperVoiceDockMove(input: {
  readonly signal: HyperVoiceDockSignal | null;
  readonly docked: boolean;
  readonly attention: VoiceAnswerAttention;
  readonly heldOpen: boolean;
}): HyperVoiceDockMove {
  if (!input.docked) return input.signal === 'thinking' && !input.heldOpen ? 'dock' : 'stay';
  if (input.signal === 'thinking') return 'stay';
  if (input.signal !== null && input.attention === 'indicator') return 'stay';
  return 'undock';
}

/** The pill is on screen in these views; the card is in the others. */
export function hyperVoiceDockShowsPill(view: HyperVoiceDockView): boolean {
  return view === 'docked' || view === 'returning' || view === 'expanding';
}

function prefersReducedMotion(): boolean {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Resolves once the window's own resize lands (main changes the bounds), or after a short fallback. */
function windowResized(matches: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    if (matches()) {
      resolve();
      return;
    }
    const done = () => {
      window.removeEventListener('resize', onResize);
      clearTimeout(fallback);
      resolve();
    };
    const onResize = () => {
      if (matches()) done();
    };
    const fallback = setTimeout(done, WINDOW_RESIZE_FALLBACK_MS);
    window.addEventListener('resize', onResize);
  });
}

const pillFits = () => window.innerWidth <= HYPER_VOICE_DOCK_PILL.width + 2;

/**
 * Docks the voice overlay while Hyper-Bot thinks, and brings it back. The renderer decides when and animates the card;
 * main shrinks the window and slides it (HyperVoiceOverlayWindow.dock). The window only changes size while nothing is
 * drawn: the card folds away first, and the pill fades before the card grows back.
 */
export function useHyperVoiceDock(input: {
  readonly phase: HyperVoiceSpherePhase;
  readonly execution: { readonly pendingApprovals: readonly HyperBotsApproval[]; readonly messageId?: string | null } | null;
  readonly attention: VoiceAnswerAttention;
  readonly cardBounds: () => HyperDesktopOverlayBounds;
}) {
  const [view, setView] = useState<HyperVoiceDockView>('card');
  const viewRef = useRef(view);
  viewRef.current = view;
  // The run the owner opened while it still worked stays a card until it ends; the next run (a follow-up) docks again.
  const runKey = input.phase === 'executing' && input.execution ? input.execution.messageId ?? 'run' : null;
  const runKeyRef = useRef(runKey);
  runKeyRef.current = runKey;
  const [heldOpenRun, setHeldOpenRun] = useState<string | null>(null);
  const heldOpen = runKey !== null && heldOpenRun === runKey;
  const generationRef = useRef(0);
  // Main was asked to dock and has not slid back yet: the window is the pill.
  const windowDockedRef = useRef(false);
  const cardBoundsRef = useRef(input.cardBounds);
  cardBoundsRef.current = input.cardBounds;

  const show = useCallback((next: HyperVoiceDockView) => {
    viewRef.current = next;
    setView(next);
  }, []);

  const enterCard = useCallback(async (generation: number, instant: boolean) => {
    show('entering');
    await delay(instant ? 0 : HYPER_VOICE_CARD_ENTER_MS);
    if (generation === generationRef.current) show('card');
  }, [show]);

  const undock = useCallback(async () => {
    const generation = ++generationRef.current;
    const desktop = window.hypertask?.desktop;
    const instant = prefersReducedMotion();
    if (!windowDockedRef.current || !desktop?.dockOverlay) {
      // The card was still folding inside the big window: unfold it where it is.
      void desktop?.dockOverlay?.({ state: 'centered', focus: true }).catch(() => undefined);
      await enterCard(generation, instant);
      return;
    }
    show('returning');
    // The ease-out slide barely moves in its last stretch, so the pill fades out there instead of waiting it out.
    let fadeStartedAt: number | null = null;
    const fadeEarly = instant
      ? null
      : setTimeout(() => {
          if (generation !== generationRef.current) return;
          fadeStartedAt = Date.now();
          show('expanding');
        }, HYPER_DESKTOP_OVERLAY_SLIDE_MS - HYPER_VOICE_PILL_EXIT_MS);
    await desktop.dockOverlay({ state: 'centered', focus: true, instant }).catch(() => undefined);
    if (fadeEarly) clearTimeout(fadeEarly);
    if (generation !== generationRef.current) return;
    windowDockedRef.current = false;
    const fadeLeft = fadeStartedAt !== null
      ? Math.max(0, fadeStartedAt + HYPER_VOICE_PILL_EXIT_MS - Date.now())
      : instant ? HIDDEN_PAINT_MS : HYPER_VOICE_PILL_EXIT_MS;
    show('expanding');
    await delay(fadeLeft);
    if (generation !== generationRef.current) return;
    await desktop.resizeOverlay(cardBoundsRef.current()).catch(() => undefined);
    await windowResized(() => !pillFits());
    if (generation !== generationRef.current) return;
    await enterCard(generation, instant);
  }, [enterCard, show]);

  const dock = useCallback(async () => {
    const desktop = window.hypertask?.desktop;
    if (!desktop?.dockOverlay) return;
    const generation = ++generationRef.current;
    const instant = prefersReducedMotion();
    show('collapsing');
    await delay(instant ? HIDDEN_PAINT_MS : HYPER_VOICE_COLLAPSE_MS);
    if (generation !== generationRef.current) return;
    windowDockedRef.current = true;
    const { width, height, inset } = HYPER_VOICE_DOCK_PILL;
    const slide = desktop
      .dockOverlay({ state: 'docked', width, height, inset, instant })
      .catch(() => ({ completed: false }));
    // The pill appears only once the window is pill-sized, so nothing is drawn while it shrinks. Main can answer before
    // the resize reaches this window, or the resize can be slow: then both are awaited before deciding.
    const first = await Promise.race([windowResized(pillFits).then(() => null), slide]);
    if (!pillFits()) {
      const settled = first ?? (await slide);
      if (settled.completed) await windowResized(pillFits);
    }
    if (generation !== generationRef.current) return;
    if (!pillFits()) {
      // Main did not dock (the window was hidden or is closing): stay a card.
      windowDockedRef.current = false;
      await desktop.resizeOverlay(cardBoundsRef.current()).catch(() => undefined);
      await enterCard(generation, instant);
      return;
    }
    show('docked');
  }, [enterCard, show]);

  const signal = hyperVoiceDockSignal(input.phase, input.execution);
  const docked = view === 'collapsing' || view === 'docked';
  const move = hyperVoiceDockMove({ signal, docked, attention: input.attention, heldOpen });

  useEffect(() => {
    if (move === 'dock' && view === 'card') {
      const timer = setTimeout(() => void dock(), HYPER_VOICE_DOCK_DELAY_MS);
      return () => clearTimeout(timer);
    }
    if (move === 'undock') void undock();
    return undefined;
  }, [dock, move, undock, view]);

  /** The owner opened it (pill click, hotkey, or tray): bring the card back and keep it while this request runs. */
  const expand = useCallback(() => {
    setHeldOpenRun(runKeyRef.current);
    if (viewRef.current === 'collapsing' || viewRef.current === 'docked') void undock();
  }, [undock]);

  /** The overlay was hidden or cancelled: the next open starts as the normal card. */
  const reset = useCallback(() => {
    generationRef.current += 1;
    windowDockedRef.current = false;
    setHeldOpenRun(null);
    show('card');
  }, [show]);

  /** True while the overlay is docked or on its way to or from the corner. */
  const isAway = useCallback(() => viewRef.current !== 'card' && viewRef.current !== 'entering', []);

  return { view, signal, expand, reset, isAway };
}
