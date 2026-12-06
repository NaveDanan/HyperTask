// Ported from bot-hq (web/src/components/Sidebar.tsx), Copyright (c) 2026 Nick Vasilescu, MIT License. See features/hyper-bots/NOTICE.md.
import { useTr } from '@/i18n';
import { ChevronUp, KeyRound, Plug, Plus, Sparkles } from 'lucide-react';
import type { HyperBotsConnections, HyperBotsRoom, HyperBotsSettings } from '@shared/HyperBots';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { HyperBotAvatarFor, HyperBotMembersAvatar } from './HyperBotAvatar';
import type { HyperBotsRoomSummary } from './HyperBotsController';
import { hyperBotType } from './HyperBotSettings';
import { HyperBotProviderLogo } from './HyperBotBrandLogos';
export function HyperBotStatusDot({ summary }: { summary?: HyperBotsRoomSummary }) {
  const { tr, plural } = useTr();
  if (!summary || !summary.pendingApprovals && !summary.activeRun && !summary.unread) return null;
  return <span className={cn('status-dot', summary.pendingApprovals ? 'is-attention' : summary.activeRun ? 'is-working' : 'is-unread')} role="img" aria-label={summary.pendingApprovals ? plural('hyperBots.sidebar.waiting', summary.pendingApprovals) : summary.activeRun ? tr('hyperBots.sidebar.working') : tr('hyperBots.sidebar.unread')} />;
}
// Desktop Excel is an opt-in per bot, so its status shows under that switch in Bot settings, not in this list.
type HyperBotListedConnection = Exclude<keyof HyperBotsConnections, 'excel'>;
const connectionKeys = ['model', 'outlook', 'jira', 'newsletter'] as const satisfies readonly HyperBotListedConnection[];

function HyperBotConnectionList({ connections, compact, connectedOnly = false }: { connections: HyperBotsConnections; compact: boolean; connectedOnly?: boolean }) {
  const { tr } = useTr();
  const keys = connectedOnly ? connectionKeys.filter(key => connections[key]?.ready) : connectionKeys;
  if (!keys.length) {
    const checking = connectionKeys.some(key => {
      const state = connections[key];
      return state && !state.ready && state.checking;
    });
    return <p className="panel-empty" role={checking ? 'status' : undefined}>{checking ? tr('hyperBots.connections.checking') : tr('hyperBots.connections.noServices')}</p>;
  }
  return <ul className={compact ? undefined : 'panel-card connections'}>{keys.map(key => {
    const state = connections[key];
    if (!state) return null;
    const status = state.ready ? 'ready' : state.checking ? 'checking' : 'problem';
    const detail = state.ready ? state.detail : state.problem;
    return <li key={key} className={compact ? 'hb-connection-row' : 'panel-row'} title={detail}>
      <span aria-hidden="true" className={`connection-dot is-${status}`} />
      {compact && key === 'model' && <Sparkles size={14} aria-hidden="true" />}
      <HyperBotProviderLogo provider={key === 'model' ? null : key} />
      <span className="panel-row__text">
        <span className="panel-row__title">{tr(key === 'model' ? 'hyperBots.common.model' : 'hyperBots.connections.brand.' + key)}</span>
        {!compact && <span className="connection-detail" dir="auto">{detail}</span>}
      </span>
      <span className={compact ? 'hb-connection-status' : 'sr-only'}>{tr('hyperBots.connections.status.' + status)}</span>
    </li>;
  })}</ul>;
}

export function HyperBotConnections({ connections, compact = false, connectedOnly = false }: { connections: HyperBotsConnections; compact?: boolean; connectedOnly?: boolean }) {
  const { tr } = useTr();
  if (!compact) return <HyperBotConnectionList connections={connections} compact={false} connectedOnly={connectedOnly} />;
  return <Popover>
    <PopoverTrigger type="button" className="hb-connections-trigger">
      <Plug size={15} aria-hidden="true" />
      {tr('hyperBots.connections.title')}
      <ChevronUp size={14} className="hb-connections-chevron" aria-hidden="true" />
    </PopoverTrigger>
    <PopoverContent side="top" align="start" sideOffset={6} aria-label={tr('hyperBots.connections.botConnections')}
      className="hb-connections-popup max-h-(--available-height) w-60 max-w-(--available-width) overflow-y-auto overscroll-contain p-1 motion-reduce:transition-none">
      <HyperBotConnectionList connections={connections} compact connectedOnly={connectedOnly} />
    </PopoverContent>
  </Popover>;
}
export function HyperBotSidebar({ settings, roomId, summaries, connections, onSelect, onCreate, onGroup, onVault, busy }: {
  settings: HyperBotsSettings; roomId: string; summaries?: Record<string, HyperBotsRoomSummary>; connections: HyperBotsConnections;
  onSelect: (id: string) => void; onCreate: () => void; onGroup: () => void; onVault?: () => void; busy?: boolean;
}) {
  const { tr, plural } = useTr();
  const primary = settings.bots[0], others = settings.bots.slice(1), capped = settings.bots.length >= 8;
  const direct = (id: string) => settings.rooms.find(room => room.kind === 'direct' && room.botIds[0] === id);
  const groups = settings.rooms.filter(room => room.kind !== 'direct');
  const pick = (room?: HyperBotsRoom) => { if (room && !busy) onSelect(room.id); };
  return <aside className="sidebar" aria-label={tr('hyperBots.sidebar.label')}><div className="sidebar__titlebar"><h1>Hyper-Bot</h1>{onVault && <button type="button" className="hb-vault-trigger" onClick={onVault}><KeyRound size={14} aria-hidden="true" />{tr('hyperBots.common.vault')}</button>}</div><div className="sidebar__scroll">
    {primary && <div className="pinned"><button type="button" className={cn('pinned__tile', direct(primary.id)?.id === roomId && 'is-selected')} aria-current={direct(primary.id)?.id === roomId || undefined} onClick={() => pick(direct(primary.id))} title={primary.name}><span className="pinned__avatar"><HyperBotAvatarFor bot={primary} size={60} /><HyperBotStatusDot summary={summaries?.[direct(primary.id)?.id ?? '']} /></span><span className="pinned__label" dir="auto">{primary.name}</span></button></div>}
    <div className="bot-list">{others.map(bot => { const room = direct(bot.id), summary = summaries?.[room?.id ?? '']; return <button key={bot.id} type="button" className={cn('bot-row', room?.id === roomId && 'is-selected')} aria-current={room?.id === roomId || undefined} title={bot.name} onClick={() => pick(room)}><span className="bot-row__avatar"><HyperBotAvatarFor bot={bot} size={36} /><HyperBotStatusDot summary={summary} /></span><span className="bot-row__text"><span className="bot-row__name" dir="auto">{bot.name}</span><span className="bot-row__preview" dir="auto">{summary?.preview || hyperBotType(bot)}</span></span></button>; })}</div>
    <section className="group-list" aria-label={tr('hyperBots.sidebar.groups')}><div className="hb-group-heading"><h2 className="section-label">{tr('hyperBots.sidebar.groups')}</h2><button type="button" className="hb-new-group" aria-label={tr('hyperBots.common.newGroup')} title={tr('hyperBots.common.newGroup')} onClick={onGroup} disabled={busy}><Plus size={14} /></button></div>{groups.map(room => <button key={room.id} type="button" className={cn('bot-row', room.id === roomId && 'is-selected')} aria-current={room.id === roomId || undefined} title={room.name} onClick={() => pick(room)}><span className="bot-row__avatar"><HyperBotMembersAvatar bots={settings.bots.filter(bot => room.botIds.includes(bot.id))} /><HyperBotStatusDot summary={summaries?.[room.id]} /></span><span className="bot-row__text"><span className="bot-row__name" dir="auto">{room.name}</span><span className="bot-row__preview" dir="auto">{summaries?.[room.id]?.preview || plural('hyperBots.common.botCount', room.botIds.length)}</span></span></button>)}</section>
    <button type="button" className="bot-list__empty" aria-disabled={capped || busy} onClick={capped || busy ? undefined : onCreate} title={capped ? tr('hyperBots.sidebar.capHelp') : undefined}><span className="bot-list__empty-plus"><Plus size={14} /></span><span><span className="bot-row__name" dir="auto">{capped ? tr('hyperBots.sidebar.cap') : tr('hyperBots.sidebar.create')}</span><span className="bot-row__preview">{capped ? tr('hyperBots.sidebar.makeRoom') : tr('hyperBots.sidebar.createHelp')}</span></span></button>
    </div><div className="sidebar__footer"><HyperBotConnections connections={connections} compact /></div>
  </aside>;
}
