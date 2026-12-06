// One chip per connection: fresh, syncing, partial or stale with its time, error or unconfigured with a
// settings link (spec D9.7). Per-source problems live here and never block the views.
import { Settings } from 'lucide-react';
import type { HyperHubConnectionStatus } from '@shared/HyperTaskHub';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { openSettings } from '@/features/home/notifiers';
import { cn } from '@/lib/utils';
import { hyperHubRelative } from './HyperTaskHubFormat';
import { HyperHubSourceIcon, hyperHubSettingsPage } from './HyperHubSource';
import { useTr, tr } from '@/i18n';

const hyperHubStatusDot: Record<HyperHubConnectionStatus['status'], string> = {
  fresh: 'bg-success',
  syncing: '',
  partial: 'bg-warning',
  stale: 'bg-warning',
  error: 'bg-destructive',
  unconfigured: 'bg-muted-foreground/50',
};

export function hyperHubStatusText(source: HyperHubConnectionStatus, nowMs: number): string {
  const when = hyperHubRelative(source.lastSuccess?.iso, nowMs);
  switch (source.status) {
    case 'fresh': return when;
    case 'syncing': return tr('hyperTaskHub.sources.statusSyncing');
    case 'partial': return tr('hyperTaskHub.sources.statusPartial', { namedArgs: { when } });
    case 'stale': return tr('hyperTaskHub.sources.statusStale', { namedArgs: { when } });
    case 'error': return source.lastSuccess ? tr('hyperTaskHub.sources.statusFailedCached', { namedArgs: { when } }) : tr('hyperTaskHub.sources.statusFailed');
    case 'unconfigured': return tr('hyperTaskHub.sources.statusUnconfigured');
  }
}

function hyperHubStatusDetail(source: HyperHubConnectionStatus): string {
  switch (source.status) {
    case 'fresh': return tr('hyperTaskHub.sources.current');
    case 'syncing': return tr('hyperTaskHub.sources.refreshing');
    case 'partial': return tr('hyperTaskHub.sources.partial');
    case 'stale': return tr('hyperTaskHub.sources.cached');
    case 'error': return tr('hyperTaskHub.sources.failed');
    case 'unconfigured': return tr('hyperTaskHub.sources.unconfigured');
  }
}

export function HyperSourceStatusBar({ sources, nowMs, onSetup, compact = false, className }: {
  sources: HyperHubConnectionStatus[];
  nowMs: number;
  onSetup?: () => void;
  compact?: boolean;
  className?: string;
}) {
  const { tr } = useTr();
  if (!sources.length) return null;
  return <div role="list" aria-label={tr('hyperTaskHub.sources.sources')} className={cn('flex min-w-0 flex-wrap items-center gap-1', className)}>
    {sources.map(source => {
      const settingsPage = hyperHubSettingsPage(source.kind);
      const actionable = source.status === 'error' || source.status === 'unconfigured';
      const open = actionable ? () => settingsPage ? openSettings.emit(settingsPage) : onSetup?.() : undefined;
      const statusText = hyperHubStatusText(source, nowMs);
      const label = `${source.label}: ${statusText}`;
      const isFresh = source.status === 'fresh';
      return <div role="listitem" key={source.connectionId} className="min-w-0">
        <Tooltip>
          <TooltipTrigger render={<Button type="button" variant="ghost" size="sm" aria-label={label} onClick={open}
            className={cn(
              'h-7 bg-muted/60 font-normal text-muted-foreground',
              compact ? cn(isFresh ? 'max-w-48' : 'max-w-56', 'gap-1 px-1.5 text-[11px]') : 'max-w-96 gap-1.5 px-2 text-xs',
              !open && 'cursor-default hover:bg-muted/60',
            )} />}>
            {source.status === 'syncing' ? <Spinner className="size-3" /> : <span aria-hidden="true" className={cn(compact ? 'size-1.5' : 'size-2', 'shrink-0 rounded-full', hyperHubStatusDot[source.status])} />}
            <HyperHubSourceIcon kind={source.kind} className={compact ? 'size-3' : undefined} />
            <bdi className={cn('truncate', compact && 'max-w-28 @max-5xl:sr-only')}>{source.label}</bdi>
            <span className={cn('shrink-0 tabular-nums text-muted-foreground/80', compact && (isFresh ? '@max-7xl:sr-only' : '@max-5xl:sr-only'))}>{statusText}</span>
            {actionable && <Settings aria-hidden="true" className="size-3 shrink-0" />}
          </TooltipTrigger>
          <TooltipContent className="max-w-72 flex-col items-start gap-0.5">
            <span className="font-medium"><bdi>{source.label}</bdi> · {statusText}</span>
            <span className="opacity-85">{hyperHubStatusDetail(source)}{actionable ? tr('hyperTaskHub.sources.openSettingsSuffix') : ''}</span>
          </TooltipContent>
        </Tooltip>
      </div>;
    })}
  </div>;
}
