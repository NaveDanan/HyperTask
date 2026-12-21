// Ported from bot-hq (web/src/components/DetailsPanel.tsx), Copyright (c) 2026 Nick Vasilescu, MIT License. See features/hyper-bots/NOTICE.md.
import { hyperDecode } from '@shared/HyperModels';
import { hyperModelName } from '@/components/HyperModelCatalog';
import { useI18nStore, useTr } from '@/i18n';
import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, FolderOpen, Settings, X } from 'lucide-react';
import type { HyperBotConfig, HyperBotsSnapshot } from '@shared/HyperBots';
import type { HyperBotsViewState } from './HyperBotsController';
import type { HyperBotActions } from './HyperBotScreen';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { HyperBotAvatarFor, HyperBotMembersAvatar, hyperBotAvatarOf } from './HyperBotAvatar';
import { botVars } from './HyperBotColors';
import { hyperBotType } from './HyperBotSettings';
import { HyperBotConnections } from './HyperBotSidebar';
import { HyperBotEngine } from './HyperBotEngine';
import { HyperBotTools } from './HyperBotTools';
import { HyperBotMembers } from './HyperBotMembers';
import { HyperBotsDecided } from './HyperBotApproval';
import { HyperBotDedicatedAssets } from './HyperBotSkills';

function HyperBotActivitySection({ title, children, lazy = false }: { title: string; children: ReactNode; lazy?: boolean }) {
  const [opened, setOpened] = useState(false);
  return <details className="details__fold" onToggle={lazy && !opened ? event => {
    if (event.currentTarget.open) setOpened(true);
  } : undefined}>
    <summary className="details__summary">
      {title}<ChevronDown size={14} aria-hidden="true" className="details__chevron" />
    </summary>
    {(!lazy || opened) && <div className="details__fold-body">{children}</div>}
  </details>;
}

/** The bot's model by name, its raw ID as the tooltip. */
export function HyperBotModelChip({ model, fallback }: { model: string; fallback?: string }) {
  const { tr } = useTr();
  const id = hyperDecode(model).id || (fallback ? hyperDecode(fallback).id : '');
  return <span className="details__model" title={id || tr('hyperBots.common.endpointDefault')}>{id ? hyperModelName(id) : tr('hyperBots.details.default')}</span>;
}

export function HyperBotDetails({ state, actions, bot, name, members, onClose, onSettings, onPersonalization, onFiles }: {
  state: HyperBotsViewState & { snapshot: HyperBotsSnapshot };
  actions: HyperBotActions;
  bot?: HyperBotConfig;
  name: string;
  members: HyperBotConfig[];
  onClose: () => void;
  onSettings: () => void;
  onPersonalization: () => void;
  onFiles?: () => void;
}) {
  const { tr, plural } = useTr();
  const locale = useI18nStore(state => state.locale);
  const [tab, setTab] = useState<'activity' | 'tools'>('activity'), snapshot = state.snapshot;
  const room = snapshot.settings.rooms.find(row => row.id === snapshot.roomId)!;
  const decided = snapshot.approvals.filter(row => row.status !== 'pending').slice(-20);
  return <aside className="details" style={botVars(bot && hyperBotAvatarOf(bot).color)} aria-label={tr('hyperBots.details.label')}><div className="details__top"><button type="button" className="icon-btn icon-btn--bordered details__gear" onClick={onSettings} aria-label={bot ? tr('hyperBots.common.botSettings') : tr('hyperBots.common.groupSettings')}><Settings size={16} /></button><button type="button" className="icon-btn icon-btn--bordered" onClick={onClose} aria-label={tr('hyperBots.details.close')}><X size={16} /></button></div>
  <div className="details__scroll"><div className="details__hero"><div className="details__who">{bot ? <HyperBotAvatarFor bot={bot} size={36} /> : <HyperBotMembersAvatar bots={members} size={36} />}<div className="details__who-text"><div className="details__who-head"><span className="details__who-name" dir="auto" title={name}>{name}</span>{bot && <HyperBotModelChip model={bot.model} fallback={snapshot.connections.model.defaultModel} />}</div><div className="details__who-sub">{bot ? hyperBotType(bot) : plural('hyperBots.details.memberCount', members.length)}</div></div></div>
    {bot && onFiles && <Button type="button" variant="outline" size="sm" className="w-full justify-start" onClick={onFiles}><FolderOpen aria-hidden="true" />{tr('hyperBots.common.files')}<ChevronRight className="ms-auto hyper-mirror-icon" aria-hidden="true" /></Button>}
  </div>
    {bot && <div className="details__tabs"><div className="segmented" role="tablist" aria-label={tr('hyperBots.details.sections')}><button type="button" role="tab" aria-selected={tab === 'activity'} className={cn(tab === 'activity' && 'is-active')} onClick={() => setTab('activity')}>{tr('hyperBots.details.activity')}</button>{bot && <button type="button" role="tab" aria-selected={tab === 'tools'} className={cn(tab === 'tools' && 'is-active')} onClick={() => setTab('tools')}>{tr('hyperBots.details.tools')}</button>}</div></div>}
    {tab === 'tools' && bot
      ? <HyperBotTools settings={snapshot.settings} bot={bot} saving={state.saving} error={state.settingsError} onSave={actions.saveSettings} />
      : <div className="details__sections details__activity">
        {bot ? <>
          <HyperBotActivitySection title={tr('hyperBots.connections.title')}>
            <HyperBotConnections connections={snapshot.connections} connectedOnly />
          </HyperBotActivitySection>
          <HyperBotActivitySection title={tr('hyperBots.details.engine')}>
            <HyperBotEngine bot={bot} settings={snapshot.settings} connection={snapshot.connections.model} models={state.models} saving={state.saving} error={state.settingsError} onSave={actions.saveSettings} />
          </HyperBotActivitySection>
          <HyperBotActivitySection title={tr('hyperBots.details.dedicated')} lazy>
            <HyperBotDedicatedAssets botId={bot.id} />
          </HyperBotActivitySection>
          <HyperBotActivitySection title={tr('hyperBots.common.memorySoul')}>
            <Button type="button" variant="ghost" className="panel-row panel-row--action" onClick={onPersonalization}>
              {tr('hyperBots.details.openMemorySoul')}<ChevronRight className="ms-auto hyper-mirror-icon" aria-hidden="true" />
            </Button>
          </HyperBotActivitySection>
        </> : <HyperBotActivitySection title={tr('hyperBots.details.members')}>
          <HyperBotMembers room={room} settings={snapshot.settings} saving={state.saving} error={state.settingsError} onSave={actions.saveSettings} />
        </HyperBotActivitySection>}
        {!!snapshot.memoryActivity?.length && <HyperBotActivitySection title={tr('hyperBots.details.updates')}>
          <ul className="panel-card hb-memory-activity">
            {[...snapshot.memoryActivity].reverse().map(update => <li key={update.id} className="panel-row">
              <span className="panel-row__text" dir="auto">{update.summary}</span>
              <time dateTime={update.at} className="hb-memory-time">{new Date(update.at).toLocaleString(locale)}</time>
            </li>)}
            {bot && <li><Button type="button" variant="ghost" className="panel-row panel-row--action" onClick={onPersonalization}>
              {tr('hyperBots.details.reviewMemorySoul')}<ChevronRight className="ms-auto hyper-mirror-icon" aria-hidden="true" />
            </Button></li>}
          </ul>
        </HyperBotActivitySection>}
        <HyperBotActivitySection title={tr('hyperBots.details.recentDecisions')}>
          <div className="panel-card decisions">
            {decided.length ? <HyperBotsDecided approvals={decided} settings={snapshot.settings} flat /> : <p className="panel-empty">{tr('hyperBots.details.noDecisions')}</p>}
          </div>
        </HyperBotActivitySection>
      </div>}
  </div></aside>;
}
