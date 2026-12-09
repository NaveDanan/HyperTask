import { useEffect, useRef, useState, type DependencyList, type RefObject } from 'react';
import { AlertTriangle, Bot, Send } from 'lucide-react';
import { useTr } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { HyperMarkdown } from '@/features/hyper-openbot/transcript/HyperMarkdown';
import type { HyperVoiceExchange } from './useHyperVoiceAssistant';

/**
 * Brings the newest turn to the top of the scrolling card when a turn or reply arrives, so a long answer reads from
 * its start and earlier turns stay one scroll up. Only the card scrolls, never the overlay window.
 */
export function useHyperVoiceScrollToTurn(
  containerRef: RefObject<HTMLElement | null>,
  turnRef: RefObject<HTMLElement | null>,
  deps: DependencyList,
) {
  useEffect(() => {
    const container = containerRef.current;
    const turn = turnRef.current;
    if (!container || !turn) return;
    container.scrollTop += turn.getBoundingClientRect().top - container.getBoundingClientRect().top - 8;
  }, deps);
}

/** What the owner said or typed, on the conversation's inline-end side. */
export function HyperVoiceOwnerTurn({ text }: { readonly text: string }) {
  const { tr } = useTr();
  return (
    <div className="hva-turn hva-turn--owner" aria-label={tr('hyperVoice.hud.conversation.ownerTurn')}>
      <p dir="auto" className="hva-turn__bubble">{text}</p>
    </div>
  );
}

/** A bot reply, as the voice card has always shown it. */
export function HyperVoiceBotReply({ botName, text }: { readonly botName: string; readonly text: string }) {
  return (
    <div className="rounded-xl border border-border/70 bg-card/90 p-3 text-xs">
      <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
        <Bot className="size-3.5" aria-hidden="true" />
        <span dir="auto">{botName}</span>
      </div>
      <HyperMarkdown
        content={text}
        directional
        className="[&_li]:text-start [&_p]:text-start"
      />
    </div>
  );
}

/** The earlier turns of this voice conversation, oldest first. The current turn follows it in the card. */
export function HyperVoiceThread(props: { readonly exchanges: readonly HyperVoiceExchange[]; readonly botName: string }) {
  const { tr } = useTr();
  if (!props.exchanges.length) return null;
  return (
    <ol className="hva-thread" aria-label={tr('hyperVoice.hud.conversation.earlier')}>
      {props.exchanges.map((exchange) => (
        <li key={exchange.id} className="hva-thread__exchange">
          <HyperVoiceOwnerTurn text={exchange.ownerText} />
          {exchange.reply ? (
            <HyperVoiceBotReply botName={props.botName} text={exchange.reply} />
          ) : exchange.failed ? (
            <p className="flex items-center gap-1.5 text-[11px] text-destructive">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              {tr('hyperVoice.hud.conversation.noReply')}
            </p>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

/**
 * Where the owner types a follow-up to the same bot. Enter or Send dispatches it; while the bot still works the draft
 * waits. The hotkey hint names the voice way to continue.
 */
export function HyperVoiceReplyBox(props: {
  readonly botName: string;
  readonly busy: boolean;
  readonly hotkey: string;
  readonly autoFocus: boolean;
  readonly onSend: (text: string) => void;
}) {
  const { tr } = useTr();
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (props.autoFocus) inputRef.current?.focus({ preventScroll: true });
  }, [props.autoFocus]);
  const canSend = !props.busy && draft.trim().length > 0;

  return (
    <div className="hva-reply">
      <form
        className="flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSend) return;
          props.onSend(draft.trim());
          setDraft('');
        }}
      >
        <Input
          ref={inputRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          dir="auto"
          aria-label={tr('hyperVoice.hud.conversation.replyLabel', { namedArgs: { bot: props.botName } })}
          placeholder={tr('hyperVoice.hud.conversation.replyPlaceholder', { namedArgs: { bot: props.botName } })}
          className="h-8 text-xs [unicode-bidi:plaintext] text-start"
        />
        <Button
          type="submit"
          size="icon-sm"
          variant="secondary"
          disabled={!canSend}
          aria-label={tr('hyperVoice.hud.conversation.send')}
        >
          <Send className="hyper-mirror-icon size-3.5" />
        </Button>
      </form>
      <p className="hva-reply__hint">
        {tr('hyperVoice.hud.conversation.voiceHint', { namedArgs: { hotkey: props.hotkey } })}
      </p>
    </div>
  );
}
