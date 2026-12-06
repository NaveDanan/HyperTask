// Adapted from OpenBot components/plugins/access-requests.tsx and lib/plugins/shared-use.ts.
// MIT Copyright (c) 2026 CopilotKit.
import { Button } from '@/components/ui/button';
import { hyperOpenBotRequest } from '../transport';
import type { HyperSharedApproval } from './HyperPluginDetailsApi';
import { useHyperAccessRequestList } from './HyperAccessRequestList';
import { useTr } from '@/i18n';
interface HyperAccessRequest { id: string; serverId: string; botName: string; reason: string; proposed: HyperSharedApproval; current: HyperSharedApproval | null }
export function HyperSharedAccessRequests({ serverId, busy, run }: { serverId: string; busy: boolean; run(action: () => Promise<void>): Promise<void> }) {
  const { tr } = useTr();
  const { requests, failed, decide } = useHyperAccessRequestList(serverId, busy, async () => (await hyperOpenBotRequest<{ requests: HyperAccessRequest[] }>('/api/approvals/shared-use')).requests.filter(request => request.serverId === serverId));
  return <div className="space-y-3"><h2>{tr('hyperOpenBot.grants.sharedAccountAccessRequests')}</h2>{failed && <p role="alert">{tr('hyperOpenBot.grants.couldNotLoadAccessRequests')}</p>}{!requests && !failed && <p role="status">{tr('hyperOpenBot.grants.loadingAccessRequests')}</p>}{requests?.length === 0 && <p>{tr('hyperOpenBot.grants.noPendingRequests')}</p>}{requests?.map(request => <div key={request.id} className="space-y-2 rounded-lg border border-border p-3"><p>{request.botName} · {request.reason}</p><p>{tr('hyperOpenBot.grants.requestedAudience') + ' '}{request.proposed.audience}{' ' + tr('hyperOpenBot.access.outsideInput') + ' '}{request.proposed.outsideInput ? tr('hyperOpenBot.grants.yes') : tr('hyperOpenBot.grants.no')}</p><p>{request.proposed.members.map(m => `${m.kind}: ${m.value}`).join(', ')}</p>{request.current && <p>{tr('hyperOpenBot.grants.currentAudience') + ' '}{request.current.audience}{' ' + tr('hyperOpenBot.access.outsideInput') + ' '}{request.current.outsideInput ? tr('hyperOpenBot.grants.yes') : tr('hyperOpenBot.grants.no')}</p>}{(['approve', 'decline'] as const).map(decision => <Button key={decision} disabled={busy} variant={decision === 'approve' ? 'default' : 'outline'} onClick={() => void decide(request, () => hyperOpenBotRequest(`/api/approvals/shared-use/${encodeURIComponent(request.id)}/${decision}`, 'POST'), run)}>{decision === 'approve' ? tr('hyperOpenBot.grants.approveRequestedAccess') : tr('hyperOpenBot.grants.decline')}</Button>)}</div>)}</div>;
}
