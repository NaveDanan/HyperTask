import { Fragment, useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import { textDirection } from '@/lib/HyperTextDirection';
import { HyperDirectionalLines, HyperIsolatedText } from '@/lib/HyperDirectionalLines';
import { hyperAgentFormatDuration, type HyperAgentLiveThought } from '@/features/hyper-agent/useHyperAgentRun';

export interface HyperBotThoughtBlockProps {
  thought: HyperAgentLiveThought;
  /** When standalone is false, renders Level 1 indented reasoning prose directly inside an expanded turn. */
  standalone?: boolean;
  /** Live timestamp (ms) while streaming, used for ticking seconds in standalone mode. */
  now?: number;
}

/** Renders calm inline **bold** lead-ins/headings without heavy markdown chrome; quoted values keep their own order. */
function renderThoughtInline(line: string) {
  const parts = line.split(/(\*\*[^*\n]+\*\*)/g);
  if (parts.length === 1) return <HyperIsolatedText text={line} />;
  return parts.map((part, index) => {
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={index} className="hb-cot-thought__strong">
          <HyperIsolatedText text={part.slice(2, -2)} context={line} />
        </strong>
      );
    }
    return part ? <Fragment key={index}><HyperIsolatedText text={part} context={line} /></Fragment> : null;
  });
}

/**
 * Antigravity Level 1 reasoning block (+12px indent, muted #87888F prose, subtle 1px vertical hairline).
 * Splits multi-paragraph reasoning cleanly, renders **bold** lead-ins, auto-scrolls while streaming,
 * and supports RTL via dir="auto".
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
  if (!trimmed) return null;

  const paragraphs = trimmed
    .split(/\r?\n\s*\r?\n+/)
    .map(p => p.trim())
    .filter(Boolean);
  const elapsedMs = thought.durationMs ?? (now !== undefined ? Math.max(0, now - thought.startedAt) : undefined);
  const direction = textDirection(trimmed);

  const prose = (
    <div
      ref={bodyRef}
      className={cn('hb-cot-thought__body', thought.streaming && 'is-streaming')}
      dir={direction ?? 'auto'}
    >
      {paragraphs.map((paragraph, index) => (
        <p key={index} className="hb-cot-thought__text" dir={textDirection(paragraph) ?? 'auto'}>
          <HyperDirectionalLines text={paragraph} render={renderThoughtInline} isolate={false} />
        </p>
      ))}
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
