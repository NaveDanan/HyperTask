// Ported from bot-hq (web/src/components/EngineSettings.tsx), Copyright (c) 2026 Nick Vasilescu, MIT License. See features/hyper-bots/NOTICE.md.
import { useTr } from '@/i18n';
import { useEffect, useState } from 'react';
import type { HyperBotConfig, HyperBotsConnections, HyperBotsSettings } from '@shared/HyperBots';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { hyperBotUpdate } from './HyperBotSettings';
import { HyperModelPicker, useHyperCatalog } from '@/components/HyperModelPicker';
import { hyperDecode } from '@shared/HyperModels';
interface HyperBotModelProps {
  id: string; model: string; models: string[]; defaultModel?: string; onChange: (model: string) => void;
}

function useHyperBotModel({ id, model, models, defaultModel, onChange }: HyperBotModelProps) {
  const { tr } = useTr();
  const groups = useHyperCatalog();
  const choice = hyperDecode(model || defaultModel || '');
  const owner = groups?.find(group => group.id === choice.endpoint);
  const picker = <HyperModelPicker groups={groups} label={tr('hyperBots.engine.modelOf', { namedArgs: { id } })} model={model} models={models}
    defaultLabel={defaultModel ? tr('hyperBots.engine.endpointModel', { namedArgs: { model: defaultModel } }) : tr('hyperBots.common.endpointDefault')}
    fallback={defaultModel} onModel={onChange} />;
  return { picker, owner, choice, loading: !groups };
}

export function HyperBotModelSelect(props: HyperBotModelProps) {
  return useHyperBotModel(props).picker;
}
export function HyperBotEngine({ bot, settings, connection, models, saving, error, onSave }: { bot: HyperBotConfig; settings: HyperBotsSettings; connection: HyperBotsConnections['model']; models: string[]; saving: boolean; error?: string; onSave: (settings: HyperBotsSettings) => Promise<boolean> }) {
  const { tr } = useTr();
  const [model, setModel] = useState(bot.model);
  useEffect(() => setModel(bot.model), [bot.model]);
  const changed = model !== bot.model;
  const { picker, owner, choice, loading } = useHyperBotModel({ id: bot.id, model, models, defaultModel: connection.defaultModel, onChange: setModel });
  const primary = choice.endpoint === 'primary';
  const ready = primary ? connection.ready : !!owner;
  const checking = primary ? !connection.ready && connection.checking : loading;
  const detail = primary ? (connection.ready ? connection.detail : connection.problem)
    : owner ? choice.id : tr(checking ? 'hyperBots.connections.status.checking' : 'hyperSettings.models.chooseEndpoint');
  return <div className="panel-card engine">
    <div className="panel-row panel-row--setting engine__provider">
      <span>{tr('hyperBots.engine.provider')}</span>
      <bdi title={detail}>{owner?.name || tr(primary ? 'hyperBots.engine.providerName' : 'hyperBots.connections.status.problem')}</bdi>
    </div>
    <p className="engine__detail" dir="auto">{detail}</p>
    <div className="panel-row panel-row--setting"><span>{tr('hyperBots.common.model')}</span>{picker}</div>
    <div className="engine__actions"><Button size="sm" disabled={!changed || saving} onClick={() => void onSave(hyperBotUpdate(settings, { ...bot, model }))}>{saving ? tr('hyperBots.common.saving') : tr('button.save')}</Button><Button size="sm" variant="ghost" disabled={!changed || saving} onClick={() => setModel(bot.model)}>{tr('hyperBots.common.undo')}</Button></div>
    <div className="engine__meta"><span className={cn('engine__state', ready ? 'is-ready' : checking ? 'is-starting' : 'is-error')}><i aria-hidden="true" />{ready ? tr('hyperBots.engine.ready') : checking ? tr('hyperBots.connections.status.checking') : tr('hyperBots.connections.status.problem')}</span></div>{error && <p role="alert" className="engine__error">{error}</p>}
  </div>;
}
