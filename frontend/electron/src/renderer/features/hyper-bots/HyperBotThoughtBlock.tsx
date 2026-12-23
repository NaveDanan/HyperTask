import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import { textDirection } from '@/lib/HyperTextDirection';
import { hyperAgentFormatDuration, type HyperAgentLiveThought } from '@/features/hyper-agent/useHyperAgentRun';

export interface HyperBotThoughtBlockProps {
  thought: HyperAgentLiveThought;
  /** When standalone is false, renders Level 1 indented reasoning prose directly inside an expanded turn. */
  standalone?: boolean;
  /** Live timestamp (ms) while streaming, used for ticking seconds in standalone mode. */
  now?: number;
}

/**
 * Antigravity Level 1 reasoning block (+12px indent, muted #87888F prose, subtle 1px vertical hairline).
 * Auto-scrolls smoothly while tokens stream; supports RTL via dir="auto".
 */
export function HyperBotThoughtBlock({ thought, standalone = false, now }: HyperBotThoughtBlockProps) {
  const { tr } = useTr();
  const [open, setOpen] = useState(() => thought.streaming);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (thought.streaming) setOpen(true);
  }, [thought.streaming]);

  useEffect(() => {
    if (thought.streaming && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [thought.streaming, thought.text]);

  const trimmed = thought.text.trim();
  if (!trimmed && !thought.streaming) return null;

  const elapsedMs = thought.durationMs ?? (now !== undefined ? Math.max(0, now - thought.startedAt) : undefined);
  const direction = textDirection(trimmed);

  const prose = (
    <div
      ref={bodyRef}
      className={cn('hb-cot-thought__body', thought.streaming && 'is-streaming')}
      dir={direction ?? 'auto'}
    >
      <p className="hb-cot-thought__text">{trimmed}</p>
    </div>
  );

  if (!standalone) {
    return <div className="hb-cot-thought">{prose}</div>;
  }

  const label = thought.streaming
    ? tr('hyperBots.cot.thinking')
    : tr('hyperBots.cot.thoughtFor', { namedArgs: { duration: hyperAgentFormatDuration(elapsedMs) } });

  return (
    <div className="hb-cot-thought-disclosure" data-open={open || undefined}>
      <button
        type="button"
        className="hb-cot-toggle hb-cot-toggle--l1"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <span className={cn(thought.streaming && 'hb-cot-shimmer')}>{label}</span>
        {thought.streaming && (
          <span className="hb-cot-dur">{hyperAgentFormatDuration(elapsedMs, true)}</span>
        )}
        <ChevronRight size={12} aria-hidden="true" className="hb-cot-chevron hyper-mirror-icon" />
      </button>
      {open && <div className="hb-cot-thought">{prose}</div>}
    </div>
  );
}
