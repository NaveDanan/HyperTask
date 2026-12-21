// @vitest-environment happy-dom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  HyperAssistantBotCandidate,
  HyperAssistantDispatchInput,
  HyperAssistantExecution,
  HyperVoiceCommandPlan,
} from '@shared/HyperAssistant';
import type { HyperDesktopOverlayEvent } from '@shared/HyperDesktop';
import type { HyperBotsSettings } from '@shared/HyperBots';
import { missingHyperTranslationKeys, withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HyperRendererDirectionProvider } from '@/i18n/HyperRendererLocale';
import { HyperVoiceHud, type HyperVoiceHudProps } from './HyperVoiceHud';
import {
  hyperVoiceArchiveTurn,
  hyperVoiceFollowUpDispatch,
  hyperVoiceTriggerAction,
  useHyperVoiceAssistant,
  type HyperVoiceConversation,
} from './useHyperVoiceAssistant';

const scout: HyperAssistantBotCandidate = {
  id: 'scout',
  name: 'Scout',
  handle: '@scout',
  roomId: 'dm-scout',
  mode: 'personal',
  tools: [],
};

const conversation: HyperVoiceConversation = {
  roomId: 'dm-scout',
  botId: 'scout',
  botName: 'Scout',
  exchanges: [
    { id: 'm1', ownerText: 'What is 19 times 21?', reply: '19 × 21 = **399**.', failed: false },
    { id: 'm2', ownerText: 'And times 2?', reply: null, failed: true },
  ],
};

describe('voice conversation decisions', () => {
  it('sends a follow-up to the same bot in the same room, with no people to confirm', () => {
    expect(hyperVoiceFollowUpDispatch(conversation, 'And 20 times 30?', 'c-1')).toEqual({
      botId: 'scout',
      targetRoomId: 'dm-scout',
      text: 'And 20 times 30?',
      confirmedPeople: [],
      clientMessageId: 'c-1',
    });
    expect(hyperVoiceFollowUpDispatch(conversation, 'Thanks')).not.toHaveProperty('clientMessageId');
  });

  it('continues the conversation from the hotkey once an answer is on screen, and starts over without one', () => {
    const action = (phase: Parameters<typeof hyperVoiceTriggerAction>[0]['phase'], hasConversation: boolean, away = false) =>
      hyperVoiceTriggerAction({ phase, away, conversation: hasConversation });
    expect(action('done', true)).toBe('follow-up');
    expect(action('error', true)).toBe('follow-up');
    expect(action('done', false)).toBe('listen');
    expect(action('error', false)).toBe('listen');
    expect(action('idle', false)).toBe('listen');
    expect(action('needs-setup', true)).toBe('listen');
    expect(action('listening', true)).toBe('stop');
    // Docked: the hotkey brings the card back first.
    expect(action('done', true, true)).toBe('expand');
    expect(action('executing', true, true)).toBe('expand');
    for (const phase of ['executing', 'confirming', 'parsing', 'transcribing', 'preparing'] as const) {
      expect(action(phase, true)).toBe('ignore');
    }
  });

  it('moves the finished turn into the thread, skipping empty ones', () => {
    const next = hyperVoiceArchiveTurn(conversation, { id: 'm3', ownerText: 'And 20 times 30?', reply: '600', failed: false });
    expect(next.exchanges.map((exchange) => exchange.id)).toEqual(['m1', 'm2', 'm3']);
    expect(next.roomId).toBe('dm-scout');
    expect(hyperVoiceArchiveTurn(conversation, { id: 'x', ownerText: '  ', reply: null, failed: false })).toBe(conversation);
  });
});

const noop = vi.fn();
const hudProps = (patch: Partial<HyperVoiceHudProps>): HyperVoiceHudProps => ({
  phase: 'done',
  errorMessage: null,
  missingLocalModel: false,
  modelDownload: { kind: 'idle', stopped: false },
  plan: null,
  commandText: '',
  commandChanged: false,
  onCommandTextChange: noop,
  selectedBot: null,
  onSelectBot: noop,
  peopleSlots: [],
  unresolvedCount: 0,
  missingTools: [],
  enableMissingTools: true,
  onEnableMissingToolsChange: noop,
  onSelectCandidate: noop,
  onRemovePerson: noop,
  onAddPerson: noop,
  onSearchPeople: async () => [],
  execution: {
    ownerText: 'And 20 times 30?',
    roomId: 'dm-scout',
    runId: 'r3',
    messageId: 'm3',
    botId: 'scout',
    botName: 'Scout',
    dispatchedText: '@scout And 20 times 30?',
    runStatus: 'done',
    pendingApprovals: [],
    decidedApprovals: [],
    botSettings: null,
    reply: { text: '20 × 30 = **600**.', botId: 'scout' },
    error: null,
  },
  decidingIds: [],
  onParseTypedCommand: noop,
  onConfirmDispatch: noop,
  onDecideApproval: noop,
  onReRecord: noop,
  onCancel: noop,
  onEnableLocalMultilingual: noop,
  onStopModelDownload: noop,
  onOpenVoiceSettings: noop,
  onOpenInHyperBot: noop,
  conversation,
  pendingOwnerText: null,
  followUpHotkey: 'Ctrl+Alt+Space',
  onSendFollowUp: noop,
  ...patch,
});

describe('voice conversation card', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('shows earlier turns oldest first, the current turn last, and a reply box', async () => {
    expect(missingHyperTranslationKeys([
      'hyperVoice.hud.conversation.ownerTurn',
      'hyperVoice.hud.conversation.earlier',
      'hyperVoice.hud.conversation.noReply',
      'hyperVoice.hud.conversation.replyLabel',
      'hyperVoice.hud.conversation.replyPlaceholder',
      'hyperVoice.hud.conversation.send',
      'hyperVoice.hud.conversation.voiceHint',
      'hyperVoice.hud.conversation.followUpTo',
    ])).toEqual([]);
    const onSendFollowUp = vi.fn();
    await act(async () => root.render(<HyperVoiceHud {...hudProps({ onSendFollowUp })} />));

    const turns = [...container.querySelectorAll('.hva-turn__bubble')].map((bubble) => bubble.textContent);
    expect(turns).toEqual(['What is 19 times 21?', 'And times 2?', 'And 20 times 30?']);
    const text = container.textContent ?? '';
    expect(text.indexOf('399')).toBeLessThan(text.indexOf('And times 2?'));
    expect(text).toContain('No reply to this one.');
    expect(text.indexOf('And 20 times 30?')).toBeLessThan(text.indexOf('600'));
    expect(text).toContain('Or press Ctrl+Alt+Space to reply by voice');
    expect(container.querySelector('[data-testid=hyper-voice-execution-hud]')).not.toBeNull();

    // Enter sends the typed follow-up and clears the box; an empty box sends nothing.
    const input = container.querySelector<HTMLInputElement>('.hva-reply input')!;
    expect(input.getAttribute('placeholder')).toBe('Reply to Scout…');
    const form = input.closest('form')!;
    await act(async () => form.requestSubmit());
    expect(onSendFollowUp).not.toHaveBeenCalled();
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(input, '  And plus 7?  ');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => form.requestSubmit());
    expect(onSendFollowUp).toHaveBeenCalledWith('And plus 7?');
    expect(input.value).toBe('');
  });

  it('keeps the draft while the bot works, shows the turn being sent, and an error inside the conversation', async () => {
    await act(async () => root.render(
      <HyperVoiceHud {...hudProps({ phase: 'executing', execution: null, pendingOwnerText: 'And plus 7?' })} />,
    ));
    expect(container.textContent).toContain('And plus 7?');
    expect(container.querySelector<HTMLButtonElement>('.hva-reply button[type=submit]')!.disabled).toBe(true);

    await act(async () => root.render(
      <HyperVoiceHud {...hudProps({ phase: 'error', execution: null, pendingOwnerText: 'And plus 7?', errorMessage: 'The bot could not finish this request.' })} />,
    ));
    expect(container.querySelector('[role=alert]')?.textContent).toBe('The bot could not finish this request.');
    expect(container.querySelectorAll('.hva-turn__bubble')).toHaveLength(3);
    expect(container.querySelector('.hva-reply input')).not.toBeNull();
  });

  it('reads right to left in Hebrew, with the owner on the inline-end side', async () => {
    await withHyperTestLocale('he', async () => {
      await act(async () => root.render(
        <HyperRendererDirectionProvider>
          <HyperVoiceHud {...hudProps({ followUpHotkey: '⁦Ctrl+Alt+Space⁩' })} />
        </HyperRendererDirectionProvider>,
      ));
      expect(document.documentElement.dir).toBe('rtl');
      const input = container.querySelector<HTMLInputElement>('.hva-reply input')!;
      expect(input.getAttribute('placeholder')).toBe('להשיב ל-Scout…');
      expect(input.getAttribute('dir')).toBe('auto');
      expect(container.textContent).toContain('אפשר גם להקיש');
      expect(container.querySelector('.hva-turn__bubble')?.getAttribute('dir')).toBe('auto');
      expect(container.querySelector('.hva-turn--owner')?.getAttribute('aria-label')).toBe('אמרת');
    });
  });
});

describe('useHyperVoiceAssistant conversation', () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: ReturnType<typeof useHyperVoiceAssistant>;
  let overlayListener: ((event: HyperDesktopOverlayEvent) => void) | null;
  let dispatches: HyperAssistantDispatchInput[];
  let replies: Map<string, string>;

  const settings = { bots: [{ id: 'scout', name: 'Scout' }] } as unknown as HyperBotsSettings;
  const plan: HyperVoiceCommandPlan = {
    rawText: 'Scout, what is 19 times 21?',
    cleanedCommand: 'what is 19 times 21?',
    normalizedText: '@scout what is 19 times 21?',
    canonicalText: '@scout what is 19 times 21?',
    language: 'en',
    intent: 'general',
    resolvedBot: { ...scout, confidence: 'exact' } as HyperVoiceCommandPlan['resolvedBot'],
    targetRoomId: 'dm-scout',
    availableBots: [scout],
    people: [],
    missingTools: [],
    warnings: [],
    signedIn: true,
  } as unknown as HyperVoiceCommandPlan;

  function Probe() {
    const assistant = useHyperVoiceAssistant();
    useEffect(() => {
      latest = assistant;
    });
    latest = assistant;
    return null;
  }

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    overlayListener = null;
    dispatches = [];
    replies = new Map();
    let message = 0;
    vi.stubGlobal('hypertask', {
      assistant: {
        listBots: vi.fn(async () => [scout]),
        parseCommand: vi.fn(async () => plan),
        dispatch: vi.fn(async (input: HyperAssistantDispatchInput) => {
          dispatches.push(input);
          message += 1;
          return {
            ok: true,
            roomId: input.targetRoomId ?? 'dm-scout',
            messageId: `m${message}`,
            runId: `r${message}`,
            botId: 'scout',
            botName: 'Scout',
            dispatchedText: `@scout ${input.text}`,
          };
        }),
        execution: vi.fn(async ({ messageId }: { messageId: string }): Promise<HyperAssistantExecution> => {
          const reply = replies.get(messageId);
          return {
            runs: [{ status: reply ? 'done' : 'running' }] as HyperAssistantExecution['runs'],
            approvals: [],
            settings,
            reply: reply ? { text: reply, botId: 'scout' } : null,
          };
        }),
        decideApproval: vi.fn(),
      },
      hyperBots: { onEvent: vi.fn(() => () => undefined) },
      desktop: {
        onOverlayEvent: vi.fn((listener: (event: HyperDesktopOverlayEvent) => void) => {
          overlayListener = listener;
          return () => undefined;
        }),
        resizeOverlay: vi.fn(async () => undefined),
        hideOverlay: vi.fn(async () => undefined),
        openMain: vi.fn(async () => undefined),
      },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root.render(<Probe />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it.each(['ambiguous', 'unresolved'] as const)('allows a name-only search when the directory misses but blocks an ambiguous choice (%s)', async status => {
    const text = 'חפש מיילים מערן בזל';
    const byName: HyperVoiceCommandPlan = {
      ...plan, rawText: text, cleanedCommand: text, intent: 'mail-search', language: 'he',
      people: [{ id: 's', role: 'from', query: 'ערן בזל', rawName: 'ערן בזל', status, selected: null, candidates: [] }],
    };
    vi.mocked(window.hypertask!.assistant!.parseCommand).mockResolvedValueOnce(byName);
    await act(async () => latest.parseTranscript(text));
    expect(latest.missingTools).toEqual(['outlook_list_messages']);
    expect(latest.unresolvedCount).toBe(status === 'ambiguous' ? 1 : 0);
    if (status === 'unresolved') {
      const hud = document.createElement('div');
      const hudRoot = createRoot(hud);
      try {
        await withHyperTestLocale('he', async () => {
          await act(async () => hudRoot.render(<HyperRendererDirectionProvider>
            <HyperVoiceHud {...hudProps({ phase: 'confirming', plan: byName, selectedBot: scout, peopleSlots: byName.people, commandText: text })} />
          </HyperRendererDirectionProvider>));
          expect(hud.textContent).toContain('חיפוש בדואר');
          expect(hud.textContent).toContain('לפי השם שנאמר');
        });
      } finally { await act(async () => hudRoot.unmount()); }
    }
    replies.set('m1', 'Done.');
    await act(async () => latest.confirmAndDispatch());
    if (status === 'ambiguous') expect(dispatches).toHaveLength(0);
    else expect(dispatches).toMatchObject([{ text, confirmedPeople: [], enableMissingTools: ['outlook_list_messages'] }]);
  });

  async function answerFirstCommand() {
    replies.set(`m${dispatches.length + 1}`, '19 × 21 = 399.');
    await act(async () => latest.parseTranscript('Scout, what is 19 times 21?'));
    expect(latest.phase).toBe('confirming');
    await act(async () => latest.confirmAndDispatch());
    expect(latest.phase).toBe('done');
    expect(latest.conversation).toEqual({ roomId: 'dm-scout', botId: 'scout', botName: 'Scout', exchanges: [] });
    expect(latest.execution?.ownerText).toBe('what is 19 times 21?');
  }

  it('continues a typed follow-up in the same room and keeps the earlier turn in the thread', async () => {
    await answerFirstCommand();
    replies.set('m2', '20 × 30 = 600.');
    await act(async () => latest.sendFollowUp('And 20 times 30?'));

    expect(dispatches).toHaveLength(2);
    expect(dispatches[1]).toMatchObject({ botId: 'scout', targetRoomId: 'dm-scout', text: 'And 20 times 30?', confirmedPeople: [] });
    expect(latest.phase).toBe('done');
    expect(latest.conversation?.exchanges).toEqual([
      { id: 'm1', ownerText: 'what is 19 times 21?', reply: '19 × 21 = 399.', failed: false },
    ]);
    expect(latest.execution).toMatchObject({ ownerText: 'And 20 times 30?', messageId: 'm2', reply: { text: '20 × 30 = 600.' } });

    // A failed follow-up stays in the conversation; the next one archives it as unanswered.
    (window.hypertask.assistant.dispatch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, error: 'Model offline' });
    await act(async () => latest.sendFollowUp('And plus 7?'));
    expect(latest.phase).toBe('error');
    expect(latest.errorMessage).toBe('Model offline');
    expect(latest.conversation).not.toBeNull();
    expect(latest.pendingOwnerText).toBe('And plus 7?');
    replies.set('m3', 'Still 600 + 7 = 607.');
    await act(async () => latest.sendFollowUp('Try again: plus 7?'));
    expect(latest.conversation?.exchanges.map((exchange) => [exchange.ownerText, exchange.failed])).toEqual([
      ['what is 19 times 21?', false],
      ['And 20 times 30?', false],
      ['And plus 7?', true],
    ]);
    expect(latest.phase).toBe('done');
  });

  it('makes the hotkey listen for a follow-up instead of starting over, and ends the conversation on hide', async () => {
    await answerFirstCommand();
    await act(async () => overlayListener!({ type: 'trigger', source: 'hotkey' }));
    // No microphone grant in this test, so listening stops at setup: the conversation is still there to continue.
    expect(latest.followUpBot).toBe('Scout');
    expect(latest.conversation?.botId).toBe('scout');
    expect(latest.execution?.reply?.text).toBe('19 × 21 = 399.');

    await act(async () => overlayListener!({ type: 'hidden' }));
    expect(latest.conversation).toBeNull();
    expect(latest.followUpBot).toBeNull();

    // Without a conversation, the hotkey starts a new command.
    await act(async () => overlayListener!({ type: 'trigger', source: 'hotkey' }));
    expect(latest.followUpBot).toBeNull();
  });

  it('starts over from New command, and Esc ends the conversation', async () => {
    await answerFirstCommand();
    await act(async () => latest.startListening());
    expect(latest.conversation).toBeNull();
    expect(latest.execution).toBeNull();

    await answerFirstCommand();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(latest.conversation).toBeNull();
    expect(window.hypertask.desktop.hideOverlay).toHaveBeenCalled();
  });
});
