import { useState } from 'react';
import type { HyperAppRequest } from '@shared/HyperApps';
import { hyperDecode, hyperEncode, hyperEfforts, hyperOpenCodeId, type HyperModelGroup } from '@shared/HyperModels';
import { HyperModelPicker, useHyperCatalog } from '@/components/HyperModelPicker';
import { useTr } from '@/i18n';

const storageKey = 'hypertask.hyperApps.model.v1';
const fallback = hyperEncode({ endpoint: 'opencode', id: hyperOpenCodeId, effort: 'xhigh' });

export function useHyperAppModels(busy: boolean) {
  const { tr } = useTr();
  const catalog = useHyperCatalog();
  const [model, setModel] = useState(() => {
    try { return localStorage.getItem(storageKey) || fallback; } catch { return fallback; }
  });
  const openCode: HyperModelGroup = {
    id: 'opencode', name: 'OpenCode', defaultModel: hyperOpenCodeId,
    models: [{ id: hyperOpenCodeId, name: tr('hyperSettings.models.nemotron'), efforts: [...hyperEfforts], defaultEffort: 'xhigh' }],
  };
  const groups = [openCode, ...catalog ?? []];
  const choice = hyperDecode(model);
  const owner = groups.find(g => g.id === choice.endpoint && g.models.some(m => !m.hidden && m.id === choice.id));
  const cli = choice.endpoint === 'opencode';
  const transport: HyperAppRequest['transport'] = cli ? { kind: 'opencode', effort: choice.effort ?? 'xhigh' } : { kind: 'endpoint', model };
  const select = (value: string) => {
    setModel(value);
    try { localStorage.setItem(storageKey, value); } catch { /* Keep the choice for this session. */ }
  };
  const privacy = cli ? tr('hyperApps.privacy') : owner
    ? tr('hyperSettings.models.privacy', { namedArgs: { name: owner.name || tr('hyperSettings.models.primary') } })
    : tr(catalog ? 'hyperSettings.models.unavailable' : 'hyperApps.loading');
  return {
    transport, privacy, ready: !!owner,
    picker: <HyperModelPicker model={model} groups={groups} onModel={select} label={tr('hyperBots.common.model')} disabled={busy} />,
  };
}
