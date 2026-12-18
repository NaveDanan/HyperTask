// Ported from bot-hq (web/src/components/DetailsPanel.tsx), Copyright (c) 2026 Nick Vasilescu, MIT License. See features/hyper-bots/NOTICE.md.
import { useState } from 'react';
import { hyperBotIsCoreTool, hyperBotIsFileTool, HYPER_BOTS_CORE_GROUPS, HYPER_BOTS_TOOLS, HYPER_BOTS_TOOL_GROUPS, hyperBotsPermissions, hyperBotsAlwaysAsk, hyperBotsToolPolicy, hyperBotSetPermissionLevel, type HyperBotConfig, type HyperBotsSettings, type HyperBotsToolGroup, type HyperBotsToolName } from '@shared/HyperBots';
import { tr as trNow, useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import { useHyperDeveloperMode } from '../settings/HyperDeveloperMode';
import { HyperBotToolLogo } from './HyperBotBrandLogos';
import { HYPER_BOT_TOOL_ORDER, hyperBotUpdate } from './HyperBotSettings';
import { HyperBotPermissions } from './HyperBotPermissions';
import { hyperBotToolGroupLabel, hyperBotToolLabel } from './HyperBotApprovalFormat';
export function HyperBotToggle({ on, onChange, label, disabled }: { on: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={cn('toggle', on && 'is-on')} onClick={() => onChange(!on)}><span className="toggle__knob" /></button>;
}
/** Core tool groups appear only in Developer mode, under their own heading; every bot has those tools either way. */
const CORE_GROUPS = Object.keys(HYPER_BOTS_CORE_GROUPS) as HyperBotsToolGroup[];
/** Groups and tool labels with locale strings; other labels use the Bots catalog. */
const TRANSLATED_GROUPS: Partial<Record<HyperBotsToolGroup, string>> = { 'live-excel': 'hyperBotLiveExcel.group' };
const TRANSLATED_TOOLS: Partial<Record<HyperBotsToolName, string>> = {
  excel_live_list: 'hyperBotLiveExcel.tools.list', excel_live_read: 'hyperBotLiveExcel.tools.read',
  excel_live_write: 'hyperBotLiveExcel.tools.write', excel_live_save: 'hyperBotLiveExcel.tools.save',
  outlook_list_mail_folders: 'hyperBotMailOrganize.tools.listFolders', outlook_list_categories: 'hyperBotMailOrganize.tools.listCategories',
  outlook_move_messages: 'hyperBotMailOrganize.tools.move', outlook_create_mail_folder: 'hyperBotMailOrganize.tools.createFolder',
  outlook_update_messages: 'hyperBotMailOrganize.tools.update',
};
/** `tr` comes from the caller's useTr() so the form follows locale changes; it is a plain function, not a hook. */
export function HyperBotToolsForm({ settings, bot, disabled, onChange, developerMode = false, tr = trNow }: { settings: HyperBotsSettings; bot: HyperBotConfig; disabled?: boolean; onChange: (settings: HyperBotsSettings) => void; developerMode?: boolean; tr?: typeof trNow }) {
  const groupLabel = (group: HyperBotsToolGroup) => TRANSLATED_GROUPS[group] ? tr(TRANSLATED_GROUPS[group]) : hyperBotToolGroupLabel(group, tr);
  const toolLabel = (name: HyperBotsToolName) => TRANSLATED_TOOLS[name] ? tr(TRANSLATED_TOOLS[name]) : hyperBotToolLabel(name, tr);
  const update = (next: HyperBotConfig) => onChange(hyperBotUpdate(settings, next));
  const toggle = (name: HyperBotsToolName, ask: boolean) => update({ ...bot, toolPolicies: { ...bot.toolPolicies, [name]: ask ? 'ask' : 'allow' } });
  const section = (group: HyperBotsToolGroup) => {
    const names = HYPER_BOT_TOOL_ORDER.filter(name => HYPER_BOTS_TOOLS[name].group === group && (bot.tools.includes(name) || hyperBotIsFileTool(name) || hyperBotIsCoreTool(name)));
    if (!names.length) return null;
    return <section key={group} role="group" aria-label={tr('hyperBots.tools.groupOf', { namedArgs: { group: hyperBotToolGroupLabel(group, tr), id: bot.id } })}>
      <h3 className="section-label">{groupLabel(group)}</h3>
      {group === 'bot-files' && <p className="tools__intro">{tr('hyperBots.tools.filesIntro')}</p>}
      <div className="panel-card">{names.map(name => {
        const tool = HYPER_BOTS_TOOLS[name];
        const label = toolLabel(name);
        return <div key={name} className="panel-row tool-row">
          <span className="panel-row__text"><span className="tool-label hb-tool-name"><HyperBotToolLogo tool={name} />{label}</span></span>
          <span className={cn('tool-tag', tool.access === 'write' && 'is-write')}>{tool.access === 'read' ? tr('hyperBots.common.read') : tr('hyperBots.common.write')}</span>
          {tool.destructive && <span className="tool-tag is-write" title={tr('hyperBots.tools.destructiveHint')}>{tr('hyperBots.approval.destructive')}</span>}
          {hyperBotsAlwaysAsk(name) ? <span className="tool-tag">{tr('hyperBots.tools.alwaysAsk')}</span>
            : group === 'vault' ? <span className="tool-tag">{name === 'vault_http_request' ? tr('hyperBots.tools.alwaysAsk') : name === 'vault_request_secret' ? tr('hyperBots.tools.secureCard') : tr('hyperBots.tools.metadata')}</span> : hyperBotIsFileTool(name) ? <>
            {/* Two switches on one row: visible captions tell Ask (approval) from Enable (availability). */}
            {(name === 'bot_apply_patch' || name === 'bot_artifact_template_create') && <><span className="tool-tag" aria-hidden="true">{tr('hyperBots.tools.ask')}</span><HyperBotToggle label={name === 'bot_apply_patch' ? tr('hyperBots.tools.askEditFiles') : tr('hyperBots.tools.askSaveTemplate')} on={hyperBotsToolPolicy(settings, bot, name) === 'ask'}
              disabled={disabled || !bot.tools.includes(name)} onChange={ask => toggle(name, ask)} /><span className="tool-tag" aria-hidden="true">{tr('hyperBots.tools.enable')}</span></>}
            <HyperBotToggle label={tr('hyperBots.tools.enableLabel', { namedArgs: { label: label.toLowerCase() } })} on={bot.tools.includes(name)} disabled={disabled}
              onChange={enabled => update({ ...bot, tools: enabled ? [...new Set([...bot.tools, name])] : bot.tools.filter(tool => tool !== name) })} />
            </>
            : <HyperBotToggle label={tr('hyperBots.tools.askBefore', { namedArgs: { label } })} on={hyperBotsToolPolicy(settings, bot, name) === 'ask'} onChange={ask => toggle(name, ask)} disabled={disabled} />}
        </div>;
      })}</div>
    </section>;
  };
  return <div className="details__sections tools">
    <HyperBotPermissions disabled={disabled} selection={{ permissions: hyperBotsPermissions(settings, bot), onChange: level => update(hyperBotSetPermissionLevel(bot, level)) }} />
    <p className="tools__intro">{tr('hyperBots.tools.switches')}</p>
    {(Object.keys(HYPER_BOTS_TOOL_GROUPS) as HyperBotsToolGroup[]).filter(group => !CORE_GROUPS.includes(group)).map(section)}
    {developerMode && <div role="region" aria-label={tr('hyperBotTools.coreRegion', { namedArgs: { botId: bot.id } })} className="details__sections">
      <h2 className="section-label">{tr('hyperBotTools.coreTitle')}</h2>
      <p className="tools__intro">{tr('hyperBotTools.coreIntro')}</p>
      {CORE_GROUPS.map(section)}
    </div>}
  </div>;
}
export function HyperBotTools({ settings, bot, saving, error, onSave }: { settings: HyperBotsSettings; bot: HyperBotConfig; saving: boolean; error?: string; onSave: (settings: HyperBotsSettings) => Promise<boolean> }) {
  const [optimistic, setOptimistic] = useState<HyperBotsSettings | null>(null);
  const developerMode = useHyperDeveloperMode();
  const { tr } = useTr();
  const current = optimistic ?? settings;
  return <><HyperBotToolsForm settings={current} bot={current.bots.find(row => row.id === bot.id) ?? bot} disabled={saving || !!optimistic} developerMode={developerMode} tr={tr} onChange={next => {
    setOptimistic(next); void onSave(next).finally(() => setOptimistic(null));
  }} />{error && <p role="alert" className="card__error">{error}</p>}</>;
}
