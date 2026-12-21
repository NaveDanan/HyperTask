import { useEffect, useState } from 'react';
import type { HyperAppRequest } from '@shared/HyperApps';
import { hyperDecode, hyperEncode, hyperOptions, type HyperModelGroup } from '@shared/HyperModels';
import { HyperModelPicker, useHyperCatalogState } from '@/components/HyperModelPicker';
import { hyperModelName } from '@/components/HyperModelCatalog';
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
  const { catalog, refresh, refreshing, failed } = useHyperCatalogState(enabled, false);
  const [saved, setModel] = useState(initialModel);
  // Refresh events may arrive from Settings mid-build. Keep the submitted model visible until that build settles.
  const [lastIdle, remember] = useState(catalog);
  useEffect(() => { if (!busy) remember(catalog); }, [busy, catalog]);
  const groups = (busy ? lastIdle : catalog) ?? [];
  const fallback = firstModel(groups);
  const choice = hyperDecode(saved || fallback);
  const owner = groups.find(g => g.id === choice.endpoint && g.models.some(m => !m.hidden && m.id === choice.id));
  const current = owner?.models.find(m => m.id === choice.id);
  const options = hyperOptions(current, choice);
  const model = current ? hyperEncode({ ...choice, ...options }) : saved;
  // The picker shows an unchosen effort as "Default"; the request still carries the model's default level.
  const shown = current ? hyperEncode({ ...choice, effort: choice.effort && current.efforts?.includes(choice.effort) ? choice.effort : undefined, fast: options.fast }) : saved;
  const transport: HyperAppRequest['transport'] = {
    kind: 'endpoint', model: owner ? model : '',
    ...(typeof current?.tools === 'boolean' && { tools: current.tools }),
  };
  const select = (value: string) => {
    setModel(value);
    try { localStorage.setItem(storageKey, value); } catch { /* Keep the choice for this session. */ }
  };
  const loading = enabled && !catalog && !failed;
  const provider = owner && (owner.name || tr('hyperSettings.models.primary'));
  const effort = current?.efforts?.length ? tr('hyperSettings.models.' + (options.effort ?? 'auto')) : undefined;
  const identity = [provider, current?.name || hyperModelName(choice.id), effort, options.fast && tr('hyperSettings.models.fast')].filter(Boolean).join(' · ');
  const privacy = owner
    ? tr('hyperSettings.models.privacy', { namedArgs: { name: owner.name || tr('hyperSettings.models.primary') } })
    : tr(loading ? 'hyperApps.loading' : fallback ? 'hyperSettings.models.unavailable' : 'hyperSettings.models.setup');
  return {
    transport, privacy, provider, identity, effort, ready: !!owner, refresh, refreshing, loading, failed,
    picker: <HyperModelPicker model={shown} groups={groups} onModel={select} label={tr('hyperBots.common.model')} disabled={busy || !fallback} />,
  };
}
