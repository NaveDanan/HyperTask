// Write-back state on a card (M5 E8): pending, accepted while readback runs, unknown (held, with Check in
// <source> and, once E1.7's conditions hold, I checked in <source>), failed, and owner-released. Always named
// with the write's own source, never a hard-coded "Jira".
import { CircleAlert, CircleCheck, CircleX, Hourglass, SquareArrowOutUpRight } from 'lucide-react';
import type { HyperHubWriteView } from '@shared/HyperTaskHub';
import { Badge } from '@/components/reui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { hyperWriteSourceName } from './HyperWriteBackDialog';
import { useTr } from '@/i18n';

export interface HyperWriteBadgeProps {
  write: HyperHubWriteView;
  /** Opens the written record in its source. */
  onCheckInSource?: () => void;
  /** Records the owner's release (E1.7). Offered only while `write.ownerReleaseAvailable`. */
  onRelease?: () => void;
  /** Failure text from the reasons formatter. */
  failureText?: string;
}

/** The card's one-line summary of the latest write. Returns null when there is nothing to say. */
export function HyperWriteBadge({ write, onCheckInSource, onRelease, failureText }: HyperWriteBadgeProps) {
  const { tr } = useTr();
  const source = hyperWriteSourceName[write.source];
  if (write.state === 'pending') {
    return <Badge variant="info-light" size="sm" className="gap-1" data-hyper-write="pending"><Spinner className="size-3" />{tr('hyperTaskHub.writeback.updating') + ' '}{source}…</Badge>;
  }
  if (write.state === 'succeeded' && write.readback !== 'verified') {
    return <Badge variant="info-light" size="sm" className="gap-1" data-hyper-write="checking" title={tr('hyperTaskHub.writeback.acceptedChecking', { namedArgs: { source } })}>
      <Hourglass className="size-3" />{tr('hyperTaskHub.board.waitingToConfirm', { namedArgs: { name: source } })}
    </Badge>;
  }
  if (write.state === 'failed') {
    return <Badge variant="destructive-light" size="sm" className="gap-1" data-hyper-write="failed" title={failureText}><CircleX className="size-3" />{source}{' ' + tr('hyperTaskHub.writeback.notUpdated')}</Badge>;
  }
  if (write.state === 'unknown') {
    const released = !!write.ownerReleasedAt;
    return <Popover>
      <PopoverTrigger render={<button type="button" className="inline-flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={tr('hyperTaskHub.writeback.unknownUpdate', { namedArgs: { source } })} />}>
        <Badge variant="warning-light" size="sm" className="cursor-pointer gap-1" data-hyper-write="unknown">
          <CircleAlert className="size-3" />{released ? tr('hyperTaskHub.writeback.releasedUnconfirmed', { namedArgs: { source } }) : tr('hyperTaskHub.writeback.updateUnknownShort', { namedArgs: { source } })}
        </Badge>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 gap-3 text-sm">
        <div className="flex flex-col gap-1">
          <p className="font-medium">{released ? tr('hyperTaskHub.writeback.youReleasedThisTask') : tr('hyperTaskHub.writeback.couldNotConfirm', { namedArgs: { source } })}</p>
          <p className="text-xs text-muted-foreground">
            {tr('hyperTaskHub.writeback.requestedChange', { namedArgs: { from: write.fromName, to: write.toName } })}{' '}
            {write.observedName ? <>{tr('hyperTaskHub.writeback.observedStatus', { namedArgs: { source, status: write.observedName } })}{' '}</> : null}{tr('hyperTaskHub.writeback.noRetry')}{released ? tr('hyperTaskHub.writeback.waitFurtherChanges') : '.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onCheckInSource && <Button size="sm" variant="outline" onClick={onCheckInSource}><SquareArrowOutUpRight className="size-4" />{tr('hyperTaskHub.writeback.checkIn') + ' '}{source}</Button>}
          {onRelease && write.ownerReleaseAvailable && !released && <Button size="sm" onClick={onRelease}><CircleCheck className="size-4" />{tr('hyperTaskHub.writeback.iCheckedIn') + ' '}{source}</Button>}
        </div>
        {!released && !write.ownerReleaseAvailable && <p className="text-2xs text-muted-foreground">{tr('hyperTaskHub.writeback.readAgainBeforeRelease', { namedArgs: { source } })}</p>}
      </PopoverContent>
    </Popover>;
  }
  return null;
}
