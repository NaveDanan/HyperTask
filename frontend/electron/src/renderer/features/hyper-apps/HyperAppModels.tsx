import { useState } from 'react';
import type { HyperAppRequest } from '@shared/HyperApps';
import { hyperDecode, hyperEncode, hyperOptions, type HyperModelGroup } from '@shared/HyperModels';
import { HyperModelPicker, useHyperCatalog } from '@/components/HyperModelPicker';
import { useTr } from '@/i18n';

const storageKey = 'hypertask.hyperApps.model.v1';

function initialModel() {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved && hyperDecode(saved).endpoint !== 'opencode') return saved;
    if (saved) localStorage.removeItem(storageKey);
  } catch { /* Storage may be disabled. */ }
  return '';
}

function firstModel(groups: HyperModelGroup[]) {
  for (const group of groups) {
    const visible = group.models.filter(m => !m.hidden);
    const entry = visible.find(m => m.id === group.defaultModel) ?? visible[0];
    if (entry) return hyperEncode({ endpoint: group.id, id: entry.id });
  }
  return '';
}

export function useHyperAppModels(busy: boolean, enabled = true) {
  const { tr } = useTr();
  const catalog = useHyperCatalog(enabled);
  const [saved, setModel] = useState(initialModel);
  const groups = catalog ?? [];
  const fallback = firstModel(groups);
  const choice = hyperDecode(saved || fallback);
  const owner = groups.find(g => g.id === choice.endpoint && g.models.some(m => !m.hidden && m.id === choice.id));
  const current = owner?.models.find(m => m.id === choice.id);
  const model = current ? hyperEncode({ ...choice, ...hyperOptions(current, choice) }) : saved;
  const transport: HyperAppRequest['transport'] = { kind: 'endpoint', model: owner ? model : '' };
  const select = (value: string) => {
    setModel(value);
    try { localStorage.setItem(storageKey, value); } catch { /* Keep the choice for this session. */ }
  };
  const loading = !catalog && typeof window !== 'undefined' && typeof window.hypertask?.aiEndpoint?.catalog === 'function';
  const privacy = owner
    ? tr('hyperSettings.models.privacy', { namedArgs: { name: owner.name || tr('hyperSettings.models.primary') } })
    : tr(loading ? 'hyperApps.loading' : fallback ? 'hyperSettings.models.unavailable' : 'hyperSettings.models.setup');
  return {
    transport, privacy, ready: !!owner,
    picker: <HyperModelPicker model={model} groups={groups} onModel={select} label={tr('hyperBots.common.model')} disabled={busy || !fallback} />,
  };
}
