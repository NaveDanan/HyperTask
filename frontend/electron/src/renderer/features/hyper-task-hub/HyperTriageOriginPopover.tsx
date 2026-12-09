// HyperTriageOriginPopover: hover & keyboard-focus popover showing the preserved original
// email/chat/source message behind a Triage task, with RTL/BiDi isolation and hover-safe interaction.
import { useState, type ReactNode } from 'react';
import { SquareArrowOutUpRight } from 'lucide-react';
import type { HyperHubSourceRef, HyperHubTaskView } from '@shared/HyperTaskHub';
import { Badge } from '@/components/reui/badge';
import { Button } from '@/components/ui/button';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { cn } from '@/lib/utils';
import { HyperHubSourceIcon, hyperHubSourceNameKeys } from './HyperHubSource';
import { hyperHubDueLabel, hyperHubRelative } from './HyperTaskHubFormat';
import { useTr, tr, useI18nStore } from '@/i18n';

export interface HyperTriageOriginModel {
  primarySource?: HyperHubSourceRef;
  openableSource?: HyperHubSourceRef;
  sourceKindName?: string;
  sourceLabel?: string;
  subject?: string;
  sender?: string;
  channelLabel?: string;
  timestampIso?: string;
  formattedDate?: string;
  relativeTime?: string;
  rawText: string;
  excerpt: string;
  description?: string;
  highlightRange: { start: number; end: number } | null;
  rule?: string;
  inferredOwner?: string;
  dueText?: string;
  rawStatus?: string;
}

function formatOriginTimestamp(iso: string | undefined, zone: string): string | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return undefined;
  try {
    return new Intl.DateTimeFormat(useI18nStore.getState().locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: zone }).format(ms);
  } catch {
    return new Intl.DateTimeFormat(useI18nStore.getState().locale, { dateStyle: 'medium', timeStyle: 'short' }).format(ms);
  }
}

function formatChannelLabel(channel?: string): string | undefined {
  if (!channel) return undefined;
  if (channel === 'inbox') return tr('hyperTaskHub.origin.inbox');
  if (channel === 'sent') return tr('hyperTaskHub.origin.sent');
  return channel;
}

export function hyperTriageOriginModel(task: HyperHubTaskView, nowMs: number, zone: string): HyperTriageOriginModel {
  const span = task.reviewSpan;
  const primarySource = task.sources[0];
  const openableSource = task.sources.find(source => source.openable && Boolean(source.handle));
  const sourceKindName = primarySource ? tr(hyperHubSourceNameKeys[primarySource.kind]) : undefined;
  const sourceLabel = primarySource?.label;
  const subject = span?.subject?.trim() || (primarySource?.kind === 'outlook-mail' && sourceLabel !== 'Outlook mail' ? sourceLabel : undefined);
  const sender = span?.sender?.trim() || task.people.find(person => person.role === 'requester' || person.role === 'reporter')?.name;
  const channelLabel = formatChannelLabel(span?.channel);
  const timestampIso = span?.authoredAt?.iso ?? task.createdAt?.iso;
  const formattedDate = formatOriginTimestamp(timestampIso, zone);
  const relativeTime = timestampIso ? hyperHubRelative(timestampIso, nowMs) : undefined;
  const excerpt = span?.excerpt?.trim() || '';
  const rawText = span?.originalText?.trim() || excerpt;

  let highlightRange: { start: number; end: number } | null = null;
  if (rawText && excerpt) {
    if (
      span?.start !== undefined &&
      span?.end !== undefined &&
      span.start >= 0 &&
      span.end > span.start &&
      span.end <= rawText.length &&
      rawText.slice(span.start, span.end) === excerpt
    ) {
      highlightRange = { start: span.start, end: span.end };
    } else {
      const idx = rawText.indexOf(excerpt);
      if (idx >= 0) highlightRange = { start: idx, end: idx + excerpt.length };
    }
  }

  const resolvedDue = span?.resolvedDate ?? task.due;
  const dueText = resolvedDue ? hyperHubDueLabel(resolvedDue, nowMs, zone).text : undefined;
  const rawStatus = primarySource ? task.sourceStatus[primarySource.evidenceId]?.rawStatus : undefined;

  return {
    primarySource,
    openableSource,
    sourceKindName,
    sourceLabel,
    subject,
    sender,
    channelLabel,
    timestampIso,
    formattedDate,
    relativeTime,
    rawText,
    excerpt,
    description: span?.description?.trim() || undefined,
    highlightRange,
    rule: span?.rule,
    inferredOwner: span?.inferredOwner,
    dueText,
    rawStatus,
  };
}

export interface HyperTriageOriginContentProps {
  task: HyperHubTaskView;
  nowMs: number;
  zone: string;
  onOpenSource?: (source: HyperHubSourceRef) => void;
  className?: string;
}

export function HyperTriageOriginContent({ task, nowMs, zone, onOpenSource, className }: HyperTriageOriginContentProps) {
  const { tr } = useTr();
  const model = hyperTriageOriginModel(task, nowMs, zone);
  const showSeparateExcerpt = !!model.excerpt && !!model.rawText && !model.highlightRange && model.excerpt !== model.rawText;

  return (
    <div
      role="dialog"
      aria-label={tr('hyperTaskHub.origin.originalMessageContext')}
      data-hyper-triage-origin-content
      className={cn('flex flex-col text-start text-popover-foreground', className)}
    >
      <div className="border-b px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {model.primarySource ? (
            <Badge variant="outline" size="sm" className="max-w-44 gap-1 font-normal text-muted-foreground">
              <HyperHubSourceIcon kind={model.primarySource.kind} className="size-3" />
              <span className="truncate">{model.sourceKindName}</span>
            </Badge>
          ) : (
            <Badge variant="outline" size="sm" className="font-normal text-muted-foreground">{tr('hyperTaskHub.origin.triageItem')}</Badge>
          )}
          {model.channelLabel && (
            <Badge variant="secondary" size="sm" className="font-normal">{model.channelLabel}</Badge>
          )}
          {model.relativeTime && (
            <span
              title={model.formattedDate}
              className="ms-auto shrink-0 text-2xs tabular-nums text-muted-foreground"
            >
              {model.relativeTime}
            </span>
          )}
        </div>
        {(model.subject || model.sourceLabel) && (
          <p dir="auto" className="mt-1.5 truncate text-xs font-semibold text-foreground">
            {model.subject || model.sourceLabel}
          </p>
        )}
        {model.sender && (
          <p dir="auto" className="mt-0.5 truncate text-2xs text-muted-foreground">{tr('hyperTaskHub.focus.from') + ' '}<bdi>{model.sender}</bdi>
          </p>
        )}
      </div>

      <div className="max-h-60 overflow-y-auto px-3.5 py-2.5">
        {model.description && (
          <div className="mb-2.5">
            <p className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">{tr('hyperTaskHub.origin.taskDescription')}</p>
            <p
              dir="auto"
              data-hyper-triage-description
              className="mt-1.5 whitespace-pre-line break-words text-xs leading-relaxed text-foreground select-text [unicode-bidi:plaintext]"
            >
              {model.description}
            </p>
          </div>
        )}
        <p className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
          {model.rawText ? tr('hyperTaskHub.origin.originalMessage') : tr('hyperTaskHub.origin.sourceContext')}
        </p>
        <div
          dir="auto"
          data-hyper-triage-original-text
          className="mt-1.5 whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-2.5 text-xs leading-relaxed text-foreground select-text"
        >
          {model.rawText ? (
            model.highlightRange ? (
              <>
                {model.rawText.slice(0, model.highlightRange.start)}
                <mark className="rounded-sm bg-warning/20 px-0.5 text-foreground">
                  {model.rawText.slice(model.highlightRange.start, model.highlightRange.end)}
                </mark>
                {model.rawText.slice(model.highlightRange.end)}
              </>
            ) : (
              model.rawText
            )
          ) : (
            task.title
          )}
        </div>
        {showSeparateExcerpt && (
          <div className="mt-2">
            <p className="text-2xs font-medium text-muted-foreground">{tr('hyperTaskHub.origin.extractedRequest')}</p>
            <blockquote dir="auto" className="mt-1 border-s-2 border-border ps-2 text-xs text-muted-foreground">
              {model.excerpt}
            </blockquote>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3.5 py-2 text-2xs text-muted-foreground">
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          {model.rule && <span>{model.rule}</span>}
          {!model.rule && model.rawStatus && <span>{model.rawStatus}</span>}
          {model.inferredOwner && <span>{tr('hyperTaskHub.board.suggestedFor') + ' '}<bdi>{model.inferredOwner}</bdi></span>}
          {model.dueText && <span>{tr('hyperTaskHub.origin.due') + ' '}{model.dueText}</span>}
        </span>
        {model.openableSource && onOpenSource && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            data-hyper-triage-origin-open
            className="ms-auto h-6 shrink-0 gap-1 px-1.5 text-2xs"
            onClick={() => onOpenSource(model.openableSource!)}
          >
            <SquareArrowOutUpRight className="size-3" />{tr('hyperTaskHub.board.goToSource')}</Button>
        )}
      </div>
    </div>
  );
}

export interface HyperTriageOriginPopoverProps {
  task: HyperHubTaskView;
  nowMs: number;
  zone: string;
  onOpenSource?: (source: HyperHubSourceRef) => void;
  disabled?: boolean;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  inline?: boolean;
  triggerClassName?: string;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export function HyperTriageOriginPopover({
  task,
  nowMs,
  zone,
  onOpenSource,
  disabled = false,
  side = 'right',
  align = 'start',
  sideOffset = 8,
  inline = false,
  triggerClassName,
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  children,
}: HyperTriageOriginPopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isControlled = controlledOpen !== undefined;
  const open = disabled ? false : (isControlled ? controlledOpen : uncontrolledOpen);

  const handleOpenChange = (next: boolean) => {
    if (disabled && next) return;
    if (!isControlled) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  return (
    <HoverCard open={open} onOpenChange={handleOpenChange}>
      <HoverCardTrigger
        delay={250}
        closeDelay={250}
        render={
          inline
            ? <span data-hyper-triage-origin-trigger className={triggerClassName} />
            : <div data-hyper-triage-origin-trigger className={triggerClassName} />
        }
      >
        {children}
      </HoverCardTrigger>
      <HoverCardContent
        side={side}
        align={align}
        sideOffset={sideOffset}
        className="w-96 max-w-[min(26rem,calc(100vw-2rem))] p-0 shadow-lg"
        onPointerDown={event => event.stopPropagation()}
        onKeyDown={event => event.stopPropagation()}
      >
        <HyperTriageOriginContent task={task} nowMs={nowMs} zone={zone} onOpenSource={onOpenSource} />
      </HoverCardContent>
    </HoverCard>
  );
}
