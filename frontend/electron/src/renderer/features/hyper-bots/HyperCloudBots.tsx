import { useTr } from '@/i18n';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CalendarClock, Globe2, LockKeyhole } from 'lucide-react';
import type { HyperBotConfig, HyperBotsApproval, HyperBotsDelivery } from '@shared/HyperBots';
import type { HyperCloudContext } from '@shared/HyperCloud';
import { Button } from '@/components/ui/button';
import { HyperBotsApprovalCard } from './HyperBotApproval';
import { cloudInputClass, HyperCloudNotice } from './HyperCloudControls';
import { HyperCloudRooms } from './HyperCloudRooms';
import { HyperCloudSchedules } from './HyperCloudSchedules';

const tabs = [
  { id: 'private', Icon: LockKeyhole },
  { id: 'rooms', Icon: Globe2 },
  { id: 'schedules', Icon: CalendarClock },
] as const;

export function HyperCloudBots({ children }: { children: ReactNode }) {
  const { tr } = useTr();
  const [context, setContext] = useState<HyperCloudContext>();
  const [tab, setTab] = useState<(typeof tabs)[number]['id']>('private');
  const [workspaceId, setWorkspaceId] = useState('');
  const [bots, setBots] = useState<HyperBotConfig[]>([]);
  const [approvals, setApprovals] = useState<HyperBotsApproval[]>([]);
  const [deciding, setDeciding] = useState('');
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const approvalRefresh = useRef(0);
  const refreshApprovals = useCallback(async () => {
    const request = ++approvalRefresh.current;
    try {
      const cards = await window.hypertask.hyperCloud.approvals();
      if (request === approvalRefresh.current) setApprovals(cards);
    } catch { if (request === approvalRefresh.current) setApprovals([]); }
  }, []);

  useEffect(() => {
    const client = window.hypertask.hyperCloud;
    const local = window.hypertask.hyperBots;
    if (!client) return;
    let active = true;
    const refresh = async () => {
      try {
        const value = await client.act({ type: 'context' });
        if (!active) return;
        setContext(value);
        setWorkspaceId(previous => value.workspaces.some(workspace => workspace.id === previous) ? previous : value.workspaces[0]?.id ?? '');
        if (!value.userId) { approvalRefresh.current++; setTab('private'); setApprovals([]); }
      } catch { if (active) setContext(undefined); }
    };
    const loadBots = async () => {
      try {
        const reply = await local.open({ limit: 1 });
        if (active && reply.ok) setBots(reply.value.settings.bots);
      } catch { /* The private tab reports runtime errors. */ }
    };
    void refresh();
    void refreshApprovals();
    void loadBots();
    const unsubCloud = client.onEvent(event => {
      if (event.type === 'connection' || event.type === 'workspaces_changed') void refresh();
      if (event.type === 'connection' || event.type === 'approvals_changed') void refreshApprovals();
    });
    const unsubBots = local.onEvent(event => { if (event.type === 'settings') void loadBots(); });
    return () => { active = false; approvalRefresh.current++; unsubCloud(); unsubBots(); };
  }, [refreshApprovals]);

  async function decide(approvalId: string, approved: boolean, delivery?: HyperBotsDelivery) {
    setDeciding(approvalId);
    setApprovalError(null);
    try {
      const result = await window.hypertask.hyperBots.decide({ approvalId, approved, delivery });
      if (!result.ok) throw new Error(result.message);
    } catch { setApprovalError('hyperBots.cloud.error.approval'); }
    finally { await refreshApprovals(); setDeciding(''); }
  }

  if (!context?.userId) return children;
  const { userId } = context;
  return <section className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background">
    <header className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
      <nav aria-label={tr('hyperBots.cloud.views')} className="flex flex-wrap gap-1">
        {tabs.map(({ id, Icon }) => <Button key={id} type="button" size="sm" variant={id === tab ? 'secondary' : 'ghost'}
          aria-pressed={id === tab} onClick={() => setTab(id)}><Icon className="size-4" />{tr('hyperBots.cloud.tabs.' + id)}</Button>)}
      </nav>
      {tab !== 'private' && <div className="flex flex-wrap items-center gap-2">
        {context.status !== 'connected' && <span role="status" className="text-xs text-muted-foreground">
          {context.status === 'offline' ? tr('hyperBots.cloud.reconnecting') : tr('hyperBots.cloud.connecting')}
        </span>}
        <label className="flex items-center gap-2 text-xs">{tr('hyperBots.cloud.workspace')}
          <select className={cloudInputClass} value={workspaceId} onChange={event => setWorkspaceId(event.target.value)} disabled={!context.workspaces.length}>
            {!context.workspaces.length && <option value="">{tr('hyperBots.cloud.noWorkspaces')}</option>}
            {context.workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          </select>
        </label>
      </div>}
    </header>
    {!!approvals.length && <div aria-label={tr('hyperBots.cloud.approvals')} className="max-h-[42%] shrink-0 space-y-2 overflow-auto border-b bg-muted/25 px-3 py-2">
      <h2 className="text-sm font-semibold">{tr('hyperBots.cloud.ownerApproval')}</h2>
      <HyperCloudNotice error={approvalError} />
      {approvals.map(approval => <HyperBotsApprovalCard key={approval.id}
        approval={approval}
        botName={bots.find(bot => bot.id === approval.botId)?.name ?? approval.botId}
        busy={deciding === approval.id} onDecide={(id, approved, delivery) => void decide(id, approved, delivery)} />)}
    </div>}
    {tab === 'private' ? <div className="min-h-0 flex-1">{children}</div>
      : !workspaceId ? <p className="p-4 text-sm text-muted-foreground">{tr('hyperBots.cloud.noWorkspaceForAccount')}</p>
      : tab === 'rooms' ? <HyperCloudRooms key={workspaceId} workspaceId={workspaceId} userId={userId} bots={bots} />
      : <HyperCloudSchedules key={workspaceId} workspaceId={workspaceId} bots={bots} />}
  </section>;
}
