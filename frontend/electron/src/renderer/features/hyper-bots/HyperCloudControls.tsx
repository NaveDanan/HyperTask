import type { HyperCloudRunStatus } from '@shared/HyperCloud';
import type { HyperBotConfig } from '@shared/HyperBots';
import { Button } from '@/components/ui/button';
import { LoaderCircle } from 'lucide-react';

export const cloudStatusLabel: Record<HyperCloudRunStatus, string> = {
  queued: 'Queued', claimed: 'Claimed', awaiting_owner_approval: 'Awaiting owner approval',
  running: 'Running', succeeded: 'Completed', failed: 'Failed', cancelled: 'Cancelled', expired: 'Expired',
};

export const cloudInputClass = 'min-w-0 w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60';
const errors: Record<string, string> = {
  offline: 'Could not reach HyperCloud. Check the connection and try again.',
  sign_in_required: 'Sign in to your HyperTask server and try again.',
  not_found: 'This item is no longer available.',
  workspace_access_denied: 'You no longer have access to this workspace.',
  invalid_request: 'Check the values and try again.',
  invalid_schedule: 'Check the schedule trigger and time zone.',
  invalid_capabilities: 'Check the tools enabled for this bot.',
  rate_limited: 'Too many requests. Wait a moment and retry.',
  live_updates_unavailable: 'Live updates for this room are unavailable. Retry to reconnect.',
};

export function hyperCloudError(error: unknown) {
  const code = error instanceof Error ? (error as Error & { code?: string }).code : undefined;
  return (code && errors[code]) || 'HyperCloud could not complete the request. Try again.';
}

export function HyperCloudNotice({ loading, error, retry }: { loading?: boolean; error?: string | null; retry?: () => void }) {
  if (error) return <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
    {error}{retry && <Button variant="outline" type="button" size="sm" onClick={retry}>Retry</Button>}
  </div>;
  if (loading) return <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" />Loading…</p>;
  return null;
}

export function HyperCloudBotSelect({ bots, value, onChange }: { bots: HyperBotConfig[]; value: string; onChange(id: string): void }) {
  return <select className={cloudInputClass} value={value} onChange={event => onChange(event.target.value)} required>
    <option value="">Choose a bot</option>
    {bots.map(bot => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
  </select>;
}
