// @vitest-environment happy-dom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HYPER_DESKTOP_OVERLAY_SLIDE_MS,
  type HyperDesktopOverlayBounds,
  type HyperDesktopOverlayDockRequest,
  type HyperDesktopOverlayDockResult,
} from '@shared/HyperDesktop';
import type { HyperBotsApproval } from '@shared/HyperBots';
import { HyperVoiceClientSettings, type VoiceAnswerAttention } from '@shared/hyper-voice/settings';
import { tr } from '@/i18n';
import { missingHyperTranslationKeys, withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HyperRendererDirectionProvider } from '@/i18n/HyperRendererLocale';
import {
  HYPER_VOICE_CARD_ENTER_MS,
  HYPER_VOICE_COLLAPSE_MS,
  HYPER_VOICE_DOCK_DELAY_MS,
  HYPER_VOICE_DOCK_PILL,
  HYPER_VOICE_PILL_EXIT_MS,
  hyperVoiceDockMove,
  hyperVoiceDockShowsPill,
  hyperVoiceDockSignal,
  useHyperVoiceDock,
} from './HyperVoiceDock';
import { HyperVoiceDockPill } from './HyperVoiceDockPill';
import type { HyperVoiceSpherePhase } from './HyperVoiceSphere';

const approval = { id: 'a1', status: 'pending' } as HyperBotsApproval;
const thinking = { pendingApprovals: [] as HyperBotsApproval[] };
const waiting = { pendingApprovals: [approval] };

describe('voice overlay dock decisions', () => {
  it('reads what the pill should say from the phase and the run', () => {
    expect(hyperVoiceDockSignal('executing', thinking)).toBe('thinking');
    expect(hyperVoiceDockSignal('executing', waiting)).toBe('needs-you');
    // Dispatch has not answered yet: nothing to dock for.
    expect(hyperVoiceDockSignal('executing', null)).toBeNull();
    expect(hyperVoiceDockSignal('done', thinking)).toBe('done');
    expect(hyperVoiceDockSignal('error', null)).toBe('failed');
    for (const phase of ['idle', 'listening', 'transcribing', 'parsing', 'confirming'] as const) {
      expect(hyperVoiceDockSignal(phase, null)).toBeNull();
    }
  });

  it('docks only while thinking, and brings it back per the setting', () => {
    const move = (signal: Parameters<typeof hyperVoiceDockMove>[0]['signal'], docked: boolean, attention: VoiceAnswerAttention, heldOpen = false) =>
      hyperVoiceDockMove({ signal, docked, attention, heldOpen });

    expect(move('thinking', false, 'interrupt')).toBe('dock');
    expect(move('thinking', false, 'indicator')).toBe('dock');
    expect(move('thinking', false, 'interrupt', true)).toBe('stay');
    for (const signal of ['done', 'needs-you', 'failed', null] as const) {
      expect(move(signal, false, 'interrupt')).toBe('stay');
    }

    expect(move('thinking', true, 'interrupt')).toBe('stay');
    expect(move('done', true, 'interrupt')).toBe('undock');
    expect(move('needs-you', true, 'interrupt')).toBe('undock');
    expect(move('failed', true, 'interrupt')).toBe('undock');
    expect(move('done', true, 'indicator')).toBe('stay');
    expect(move('needs-you', true, 'indicator')).toBe('stay');
    expect(move('failed', true, 'indicator')).toBe('stay');
    // Anything else (a new command, the overlay going idle) leaves the corner.
    expect(move(null, true, 'indicator')).toBe('undock');

    expect(hyperVoiceDockShowsPill('docked')).toBe(true);
    expect(hyperVoiceDockShowsPill('returning')).toBe(true);
    expect(hyperVoiceDockShowsPill('expanding')).toBe(true);
    expect(hyperVoiceDockShowsPill('collapsing')).toBe(false);
    expect(hyperVoiceDockShowsPill('entering')).toBe(false);
    expect(hyperVoiceDockShowsPill('card')).toBe(false);
  });

  it('keeps the answer behavior per device, interrupting by default', () => {
    const decode = Schema.decodeUnknownSync(HyperVoiceClientSettings);
    expect(decode({}).voiceAnswerAttention).toBe('interrupt');
    expect(decode({ voiceAnswerAttention: 'indicator' }).voiceAnswerAttention).toBe('indicator');
    expect(() => decode({ voiceAnswerAttention: 'popup' })).toThrow();
  });
});

type DockApi = ReturnType<typeof useHyperVoiceDock>;

describe('useHyperVoiceDock', () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: DockApi;
  let dockRequests: HyperDesktopOverlayDockRequest[];
  let resizes: HyperDesktopOverlayBounds[];
  let pendingSlide: ((result: HyperDesktopOverlayDockResult) => void) | null;

  const setWindowWidth = (width: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    window.dispatchEvent(new Event('resize'));
  };

  function Probe(props: {
    phase: HyperVoiceSpherePhase;
    execution: { pendingApprovals: HyperBotsApproval[]; messageId?: string } | null;
    attention: VoiceAnswerAttention;
  }) {
    const dock = useHyperVoiceDock({ ...props, cardBounds: () => ({ width: 492, height: 590 }) });
    useEffect(() => {
      latest = dock;
    });
    latest = dock;
    return null;
  }

  const render = (props: Parameters<typeof Probe>[0]) => act(async () => root.render(<Probe {...props} />));
  const advance = (ms: number) => act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    dockRequests = [];
    resizes = [];
    pendingSlide = null;
    setWindowWidth(492);
    // Plays main: docking shrinks the window at once and finishes the slide later; a card resize grows it.
    const desktop = {
      dockOverlay: vi.fn((request: HyperDesktopOverlayDockRequest) => {
        dockRequests.push(request);
        if (request.state === 'docked') setWindowWidth(request.width);
        return new Promise<HyperDesktopOverlayDockResult>((resolve) => {
          pendingSlide?.({ completed: false });
          pendingSlide = resolve;
        });
      }),
      resizeOverlay: vi.fn(async (bounds: HyperDesktopOverlayBounds) => {
        resizes.push(bounds);
        setWindowWidth(bounds.width);
      }),
    };
    vi.stubGlobal('hypertask', { desktop });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const finishSlide = () => act(async () => {
    pendingSlide?.({ completed: true });
    pendingSlide = null;
  });

  async function dockWhileThinking(attention: VoiceAnswerAttention) {
    await render({ phase: 'executing', execution: thinking, attention });
    expect(latest.view).toBe('card');
    await advance(HYPER_VOICE_DOCK_DELAY_MS - 1);
    expect(latest.view).toBe('card');
    await advance(1);
    expect(latest.view).toBe('collapsing');
    expect(dockRequests).toEqual([]);
    await advance(HYPER_VOICE_COLLAPSE_MS);
    expect(dockRequests).toEqual([{ state: 'docked', ...HYPER_VOICE_DOCK_PILL, instant: false }]);
    // The pill shows as soon as the window is pill-sized, while main still slides it.
    expect(latest.view).toBe('docked');
    expect(latest.signal).toBe('thinking');
    await finishSlide();
    expect(latest.view).toBe('docked');
  }

  async function comeBack() {
    const before = resizes.length;
    expect(latest.view).toBe('returning');
    expect(dockRequests.at(-1)).toEqual({ state: 'centered', focus: true, instant: false });
    await finishSlide();
    expect(resizes.length).toBe(before);
    expect(latest.view).toBe('expanding');
    await advance(HYPER_VOICE_PILL_EXIT_MS);
    expect(resizes.slice(before)).toEqual([{ width: 492, height: 590 }]);
    expect(latest.view).toBe('entering');
    await advance(HYPER_VOICE_CARD_ENTER_MS);
    expect(latest.view).toBe('card');
  }

  it('docks after a short wait while thinking, and interrupts back to the middle with the answer', async () => {
    await dockWhileThinking('interrupt');
    await render({ phase: 'done', execution: thinking, attention: 'interrupt' });
    await comeBack();
    // The answer stays open.
    await advance(5_000);
    expect(latest.view).toBe('card');
    expect(dockRequests).toHaveLength(2);
  });

  it('treats an approval as needing the owner, and docks again once the bot thinks again', async () => {
    await dockWhileThinking('interrupt');
    await render({ phase: 'executing', execution: waiting, attention: 'interrupt' });
    await comeBack();
    await render({ phase: 'executing', execution: thinking, attention: 'interrupt' });
    await advance(HYPER_VOICE_DOCK_DELAY_MS + HYPER_VOICE_COLLAPSE_MS);
    expect(latest.view).toBe('docked');
    expect(dockRequests.at(-1)?.state).toBe('docked');
  });

  it('stays in the corner with a dot in indicator mode until the owner opens it', async () => {
    await dockWhileThinking('indicator');
    await render({ phase: 'done', execution: thinking, attention: 'indicator' });
    await advance(5_000);
    expect(latest.view).toBe('docked');
    expect(latest.signal).toBe('done');
    expect(dockRequests).toHaveLength(1);

    await act(async () => latest.expand());
    await comeBack();
  });

  it('fades the pill over the slow end of the slide back, so the card follows without a pause', async () => {
    await dockWhileThinking('interrupt');
    await render({ phase: 'done', execution: thinking, attention: 'interrupt' });
    expect(latest.view).toBe('returning');
    await advance(HYPER_DESKTOP_OVERLAY_SLIDE_MS - HYPER_VOICE_PILL_EXIT_MS - 1);
    expect(latest.view).toBe('returning');
    await advance(1);
    expect(latest.view).toBe('expanding');
    await advance(HYPER_VOICE_PILL_EXIT_MS - 20);
    // Main lands the slide; only the rest of the fade is left before the card grows.
    await finishSlide();
    expect(resizes).toEqual([]);
    await advance(20);
    expect(resizes).toEqual([{ width: 492, height: 590 }]);
    expect(latest.view).toBe('entering');
  });

  it('docks the next run again after the owner opened the pill on a finished answer', async () => {
    await dockWhileThinking('indicator');
    await render({ phase: 'done', execution: { ...thinking, messageId: 'm1' }, attention: 'indicator' });
    await act(async () => latest.expand());
    await comeBack();
    // A follow-up is a new run: it docks like the first one.
    await render({ phase: 'executing', execution: { ...thinking, messageId: 'm2' }, attention: 'indicator' });
    await advance(HYPER_VOICE_DOCK_DELAY_MS + HYPER_VOICE_COLLAPSE_MS);
    expect(latest.view).toBe('docked');

    // Opened while that run still works: it stays a card until the run ends, and the run after it docks again.
    await act(async () => latest.expand());
    await comeBack();
    await advance(5_000);
    expect(latest.view).toBe('card');
    await render({ phase: 'executing', execution: { ...thinking, messageId: 'm3' }, attention: 'indicator' });
    await advance(HYPER_VOICE_DOCK_DELAY_MS + HYPER_VOICE_COLLAPSE_MS);
    expect(latest.view).toBe('docked');
  });

  it('never moves for a fast answer', async () => {
    await render({ phase: 'executing', execution: thinking, attention: 'interrupt' });
    await advance(HYPER_VOICE_DOCK_DELAY_MS - 100);
    await render({ phase: 'done', execution: thinking, attention: 'interrupt' });
    await advance(5_000);
    expect(latest.view).toBe('card');
    expect(dockRequests).toEqual([]);
  });

  it('keeps the card when the owner opens it while the bot still thinks', async () => {
    await dockWhileThinking('interrupt');
    expect(latest.isAway()).toBe(true);
    await act(async () => latest.expand());
    await comeBack();
    expect(latest.isAway()).toBe(false);
    await advance(5_000);
    expect(latest.view).toBe('card');
    expect(dockRequests).toHaveLength(2);
  });

  it('unfolds in place when the answer lands while the card is still folding', async () => {
    await render({ phase: 'executing', execution: thinking, attention: 'interrupt' });
    await advance(HYPER_VOICE_DOCK_DELAY_MS + HYPER_VOICE_COLLAPSE_MS / 2);
    expect(latest.view).toBe('collapsing');
    await render({ phase: 'done', execution: thinking, attention: 'interrupt' });
    expect(latest.view).toBe('entering');
    // Main is only asked to keep the card focused; the window never shrank.
    expect(dockRequests).toEqual([{ state: 'centered', focus: true }]);
    await advance(HYPER_VOICE_COLLAPSE_MS + HYPER_VOICE_CARD_ENTER_MS);
    expect(latest.view).toBe('card');
    expect(dockRequests).toHaveLength(1);
  });

  it('resets to the card on hide, and ignores the slide that was cut short', async () => {
    await dockWhileThinking('indicator');
    await render({ phase: 'done', execution: thinking, attention: 'indicator' });
    await act(async () => latest.reset());
    expect(latest.view).toBe('card');
    expect(latest.isAway()).toBe(false);
    await finishSlide();
    await advance(5_000);
    expect(latest.view).toBe('card');
    expect(resizes).toEqual([]);
  });

  it('stays a card when main does not dock, or the preload cannot', async () => {
    window.hypertask.desktop.dockOverlay = vi.fn(async (request: HyperDesktopOverlayDockRequest) => {
      dockRequests.push(request);
      return { completed: false };
    });
    await render({ phase: 'executing', execution: thinking, attention: 'interrupt' });
    await advance(HYPER_VOICE_DOCK_DELAY_MS + HYPER_VOICE_COLLAPSE_MS);
    expect(latest.view).toBe('entering');
    expect(resizes).toEqual([{ width: 492, height: 590 }]);
    await advance(HYPER_VOICE_CARD_ENTER_MS);
    expect(latest.view).toBe('card');

    await render({ phase: 'idle', execution: null, attention: 'interrupt' });
    window.hypertask.desktop.dockOverlay = undefined;
    dockRequests = [];
    await render({ phase: 'executing', execution: thinking, attention: 'interrupt' });
    await advance(5_000);
    expect(latest.view).toBe('card');
    expect(dockRequests).toEqual([]);
  });
});

describe('HyperVoiceDockPill', () => {
  it('shows a short status, the bot, a dot when the owner is needed, and an expand control in English and Hebrew', async () => {
    const keys = ['thinking', 'done', 'needsYou', 'failed', 'expand'].map((key) => `hyperVoice.assistant.dock.${key}`);
    expect(missingHyperTranslationKeys(keys)).toEqual([]);
    expect(missingHyperTranslationKeys([
      'hyperVoice.settingsPanel.answerAttention',
      'hyperVoice.settingsPanel.answerAttentionDescription',
      'hyperVoice.settingsPanel.answerAttentionMode',
      'hyperVoice.settingsPanel.answerAttentionInterrupt',
      'hyperVoice.settingsPanel.answerAttentionInterruptHint',
      'hyperVoice.settingsPanel.answerAttentionIndicator',
      'hyperVoice.settingsPanel.answerAttentionIndicatorHint',
    ])).toEqual([]);

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onExpand = vi.fn();
    try {
      await act(async () => root.render(
        <HyperVoiceDockPill phase="executing" signal="thinking" botName="Abby" onExpand={onExpand} />,
      ));
      expect(container.querySelector('[role=status]')?.textContent).toBe(`${tr('hyperVoice.assistant.dock.thinking')}Abby`);
      expect(container.querySelector('.hva-dock__dot')).toBeNull();
      // Anchored to the window's bottom-right, inside the transparent inset.
      const pill = container.querySelector<HTMLElement>('.hva-dock')!;
      expect(pill.style.right).toBe(`${HYPER_VOICE_DOCK_PILL.inset}px`);
      expect(pill.style.bottom).toBe(`${HYPER_VOICE_DOCK_PILL.inset}px`);
      expect(pill.style.width).toBe(`${HYPER_VOICE_DOCK_PILL.width - HYPER_VOICE_DOCK_PILL.inset * 2}px`);

      await act(async () => root.render(
        <HyperVoiceDockPill phase="done" signal="done" botName="Abby" onExpand={onExpand} />,
      ));
      expect(container.querySelector('.hva-dock__dot')?.getAttribute('data-signal')).toBe('done');
      expect(container.textContent).toContain('Done');

      // The whole pill and its button both expand, once per click.
      await act(async () => pill.click());
      await act(async () => container.querySelector<HTMLButtonElement>('.hva-dock__expand')!.click());
      expect(onExpand).toHaveBeenCalledTimes(2);

      await withHyperTestLocale('he', async () => {
        await act(async () => root.render(
          <HyperRendererDirectionProvider>
            <HyperVoiceDockPill phase="executing" signal="needs-you" botName="אבי" onExpand={onExpand} />
          </HyperRendererDirectionProvider>,
        ));
        expect(document.documentElement.dir).toBe('rtl');
        expect(container.querySelector('[role=status]')?.textContent).toBe('מחכה לךאבי');
        expect(container.querySelector('.hva-dock__dot')?.getAttribute('data-signal')).toBe('needs-you');
        expect(container.querySelector('.hva-dock__expand')?.getAttribute('aria-label')).toBe('הרחבה');
        expect(container.querySelector('.hva-dock__bot')?.getAttribute('dir')).toBe('auto');
      });
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });
});
