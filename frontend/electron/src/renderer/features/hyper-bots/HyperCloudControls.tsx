import { useTr, tr as trNow } from '@/i18n';
import type { HyperCloudRunStatus } from '@shared/HyperCloud';
import type { HyperBotConfig } from '@shared/HyperBots';
import { Button } from '@/components/ui/button';
import { LoaderCircle } from 'lucide-react';

export function cloudStatusLabel(status: HyperCloudRunStatus, tr: typeof trNow) {
  return tr('hyperBots.cloud.status.' + status);
}

export const cloudInputClass = 'min-w-0 w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60';


export function hyperCloudError(error: unknown) {
  const code = error instanceof Error ? (error as Error & { code?: string }).code : undefined;
  const key = 'hyperBots.cloud.error.' + code;
  return code && trNow(key) !== key ? key : 'hyperBots.cloud.error.general';
}

export function HyperCloudNotice({ loading, error, retry }: { loading?: boolean; error?: string | null; retry?: () => void }) {
  const { tr } = useTr();
  if (error) return <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
    {tr(error)}{retry && <Button variant="outline" type="button" size="sm" onClick={retry}>{tr('hyperBots.common.retry')}</Button>}
  </div>;
  if (loading) return <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" />{tr('hyperBots.common.loading')}</p>;
  return null;
}

export function HyperCloudBotSelect({ bots, value, onChange }: { bots: HyperBotConfig[]; value: string; onChange(id: string): void }) {
  const { tr } = useTr();
  return <select className={cloudInputClass} value={value} onChange={event => onChange(event.target.value)} required>
    <option value="">{tr('hyperBots.cloud.chooseBot')}</option>
    {bots.map(bot => <option dir="auto" key={bot.id} value={bot.id}>{bot.name}</option>)}
  </select>;
}
