import { useI18nStore, useTr } from '@/i18n';
import { Eye, EyeOff, Mail, RefreshCw } from 'lucide-react';
import type { HyperOutlookStatus } from '@shared/api';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { openSettings } from '@/features/home/notifiers';
import { hyperOutlookReasonText } from './HyperOutlookReason';
export function HyperOutlookToolbar({ status, error, refreshing, shown, lastSyncedAt, onToggle, onRefresh }: { status: HyperOutlookStatus | null; error: string | null; refreshing: boolean; shown: boolean; lastSyncedAt: Date | null; onToggle: (value: boolean) => void; onRefresh: () => void }) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const loading = shown && refreshing && !lastSyncedAt && !error;
  const label = loading ? tr('hyperOutlook.toolbar.loading') : status?.available ? status.userName || status.email || 'Outlook' : status ? tr('hyperOutlook.toolbar.unavailable') : tr('hyperOutlook.toolbar.connecting');
  return <div className="flex h-8 shrink-0 items-center gap-0.5 border-e pe-1.5">
    <Tooltip><TooltipTrigger render={<Button variant="ghost" size="sm" aria-label={tr('hyperOutlook.toolbar.manageOutlookConnection')} className="h-7 max-w-36 bg-muted/60 px-2 text-xs text-muted-foreground" onClick={() => openSettings.emit('connections/outlook')} />}><Mail className="size-3.5 shrink-0" /><span className="hidden truncate xl:inline">{label}</span></TooltipTrigger><TooltipContent>{(error && hyperOutlookReasonText(error, tr)) || (status?.reason && hyperOutlookReasonText(status.reason, tr)) || status?.email || label}</TooltipContent></Tooltip>
    <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={tr('hyperOutlook.toolbar.showOutlook')} aria-pressed={shown} onClick={() => onToggle(!shown)} />}>{shown ? <Eye className="size-4" /> : <EyeOff className="size-4" />}</TooltipTrigger><TooltipContent>{shown ? tr('hyperOutlook.toolbar.hideOutlookEvents') : tr('hyperOutlook.toolbar.showOutlookEvents')}</TooltipContent></Tooltip>
    <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={tr('hyperOutlook.toolbar.refreshOutlook')} disabled={refreshing} onClick={onRefresh} />}><RefreshCw className={`size-4 ${refreshing ? 'animate-spin' : ''}`} /></TooltipTrigger><TooltipContent>{tr('hyperOutlook.toolbar.refreshOutlook')}{lastSyncedAt ? tr('hyperOutlook.toolbar.lastSyncedValue', { namedArgs: { value: lastSyncedAt.toLocaleTimeString(locale) } }) : ''}</TooltipContent></Tooltip>
  </div>;
}
