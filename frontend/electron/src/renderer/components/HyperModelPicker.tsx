import { useEffect, useRef, useState, type RefObject } from 'react';
import { Brain, Cpu, Image, Wrench, Zap } from 'lucide-react';
import { hyperDecode, hyperEncode, hyperOptions, hyperResolveModel, type HyperEffort, type HyperModel, type HyperModelGroup } from '@shared/HyperModels';
import { useTr } from '@/i18n';
import { Combobox, ComboboxContent, ComboboxGroup, ComboboxInput, ComboboxItem, ComboboxLabel, ComboboxList, ComboboxTrigger } from './ui/combobox';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from './ui/select';
import './HyperModelPicker.css';

export const hyperModelsChanged = 'hyper-models-changed';

export function useHyperCatalog(enabled = true) {
  return useHyperCatalogState(enabled).catalog;
}

// Apps can start with the saved registry, including LAN models, without contacting every provider.
// A user-requested refresh uses the same discovery path as the other model pickers.
export function useHyperCatalogState(enabled = true, autoDiscover = true) {
  const [catalog, setCatalog] = useState<HyperModelGroup[]>();
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    setFailed(false);
    setRefreshing(false);
    if (!enabled) return setCatalog(undefined);
    let generation = 0;
    const reload = async (discover: boolean) => {
      const current = ++generation;
      const api = window.hypertask?.aiEndpoint;
      // An older bridge can supply a primary model list without implementing the catalog.
      // Keep that list usable. A successful, empty catalog still means no configured models.
      if (!api?.catalog) { setCatalog(undefined); setFailed(true); return; }
      setRefreshing(discover);
      setFailed(false);
      try {
        const result = await api.catalog();
        if (current !== generation) return;
        if (!result.ok) throw new Error();
        setCatalog(result.value);
        if (!discover || !result.value.length) return;
        const fresh = await api.catalog(true).catch(() => undefined);
        if (current !== generation) return;
        if (fresh?.ok) setCatalog(fresh.value);
        else setFailed(true);
      } catch {
        if (current === generation) { setCatalog([]); setFailed(true); }
      } finally { if (current === generation) setRefreshing(false); }
    };
    const load = () => { void reload(autoDiscover); };
    refresh.current = () => { void reload(true); };
    load();
    window.addEventListener(hyperModelsChanged, load);
    return () => {
      generation++;
      refresh.current = () => {};
      window.removeEventListener(hyperModelsChanged, load);
    };
  }, [enabled, autoDiscover]);
  return { catalog: enabled ? catalog : emptyCatalog, refresh: () => refresh.current(), refreshing, failed };
}

const emptyCatalog: HyperModelGroup[] = [];

export function HyperModelBadges({ model, compact }: { model: HyperModel; compact?: boolean }) {
  const { tr } = useTr();
  const badges = [
    { icon: Brain, key: 'thinking', show: model.efforts?.length },
    { icon: Zap, key: 'fast', show: model.fast },
    { icon: Image, key: 'images', show: model.images },
    { icon: Wrench, key: 'tools', show: model.tools },
  ];
  return <span className="hyper-model-badges">{badges.map(({ icon: Icon, key, show }) => {
    const label = tr('hyperSettings.models.' + key);
    const detail = key === 'thinking' ? model.efforts?.map(level => tr('hyperSettings.models.' + level)).join(' · ') : label;
    return show ? <span key={key} title={detail}><Icon aria-hidden="true" size={13} />
      <span className={compact ? 'sr-only' : undefined}>{label}</span></span> : null;
  })}</span>;
}

interface Props {
  model: string;
  onModel: (value: string) => void;
  models?: string[];
  groups?: HyperModelGroup[];
  label?: string;
  defaultLabel?: string;
  fallback?: string;
  modelRef?: RefObject<HTMLButtonElement | null>;
  disabled?: boolean;
}

export function HyperBotModelPicker(props: Props) {
  const catalog = useHyperCatalog();
  return <HyperModelPicker {...props} groups={catalog} />;
}

export function HyperModelPicker({ model, onModel, label, defaultLabel, fallback, modelRef, disabled, groups, models = [] }: Props) {
  const { tr } = useTr();
  const t = (key: string) => tr('hyperSettings.models.' + key);
  const [query, setQuery] = useState('');
  const remembered = useRef(new Map<string, HyperEffort | undefined>());
  const options: HyperModelGroup[] = groups ?? [{ id: 'primary', name: '', defaultModel: '', models: models.map(id => hyperResolveModel(id)) }];
  const choice = hyperDecode(model || fallback || '');
  const group = options.find(g => g.id === choice.endpoint);
  const listed = group?.models.find(m => m.id === choice.id);
  const current = listed?.hidden ? undefined : listed;
  const { effort, fast } = hyperOptions(current, choice);
  const title = current?.name || choice.id;
  const groupName = (g: HyperModelGroup) => g.name || t('primary');
  const value = model ? hyperEncode({ endpoint: choice.endpoint, id: choice.id }) : '';
  const changeModel = (selected: string | null) => {
    if (selected === null) return;
    if (!selected) return onModel('');
    const next = hyperDecode(selected);
    const entry = options.find(g => g.id === next.endpoint)?.models.find(m => m.id === next.id);
    const same = choice.endpoint === next.endpoint && choice.id === next.id;
    remembered.current.set(value, effort);
    onModel(hyperEncode({ ...next, ...hyperOptions(entry, same ? { ...choice, effort } : { ...next, effort: remembered.current.get(selected) }) }));
  };
  const search = query.trim().toLocaleLowerCase();
  const matches = (text: string) => !search || text.toLocaleLowerCase().includes(search);
  const visible = options.flatMap(g => {
    const providers = new Map<string, HyperModel[]>();
    for (const m of g.models) {
      if (m.hidden || !matches([groupName(g), hyperModelProvider(m.id), m.name, m.id].join(' '))) continue;
      const provider = hyperModelProvider(m.id) || groupName(g);
      providers.set(provider, [...(providers.get(provider) ?? []), m]);
    }
    return [...providers].map(([provider, models]) => ({ ...g, provider, models }));
  });
  const showDefault = defaultLabel !== undefined && matches(defaultLabel);
  const showLegacy = !!model && !listed && defaultLabel !== undefined && matches(title);
  const selected = model ? title : defaultLabel ?? t('chooseModel');
  const detail = group && title ? groupName(group) + ' · ' + title : selected;
  const rowEffort = (endpoint: string, entry: HyperModel) => hyperOptions(entry, {
    endpoint, id: entry.id, effort: endpoint === choice.endpoint && entry.id === choice.id
      ? effort : remembered.current.get(hyperEncode({ endpoint, id: entry.id })),
  }).effort;
  return <div className="hyper-model-picker">
    <Combobox value={value} onValueChange={changeModel} filter={null} modal={false} disabled={disabled} autoHighlight
      inputValue={query} onInputValueChange={(text, details) => { if (details.reason === 'input-change') setQuery(text); }}
      onOpenChange={open => { if (open) setQuery(''); }}>
      <ComboboxTrigger ref={modelRef} type="button" aria-label={label ?? tr('hyperBots.composer.messageModel')} title={detail}>
        <Cpu aria-hidden="true" /><span data-slot="select-value" dir="auto">{selected}</span>
      </ComboboxTrigger>
      <ComboboxContent side="top" align="end" sideOffset={8} className="hyper-model-menu">
        <ComboboxInput aria-label={t('searchModels')} placeholder={t('searchModels')} showTrigger={false} autoComplete="off" />
        <ComboboxList>
          {showDefault && <ComboboxItem value="">{defaultLabel}</ComboboxItem>}
          {showLegacy && <ComboboxItem value={value}><bdi>{title}</bdi></ComboboxItem>}
          {visible.map(g => <ComboboxGroup key={g.id + g.provider}>
            <ComboboxLabel><bdi>{g.provider}</bdi>{g.provider !== groupName(g) && <span className="hyper-model-endpoint"><bdi>{groupName(g)}</bdi></span>}</ComboboxLabel>
            {g.models.map(m => <ComboboxItem key={m.id} value={hyperEncode({ endpoint: g.id, id: m.id })} title={m.id}>
              <span className="hyper-model-row-name"><bdi>{m.name || m.id}</bdi></span>
              {!!m.efforts?.length && <span className="hyper-model-row-effort" title={m.efforts.map(level => t(level)).join(' · ')}>
                <HyperEffortGlyph effort={rowEffort(g.id, m)} />{t(rowEffort(g.id, m) ?? 'auto')}</span>}
            </ComboboxItem>)}
          </ComboboxGroup>)}
        </ComboboxList>
        {!visible.length && !showDefault && !showLegacy && <p className="p-4 text-center text-xs text-muted-foreground" role="status">{t('noMatches')}</p>}
      </ComboboxContent>
    </Combobox>
    {!!current?.efforts?.length && <Select value={effort ?? ''} onValueChange={next => {
      if (next !== null) {
        const selected = current.efforts?.find(level => level === next);
        remembered.current.set(value, selected);
        onModel(hyperEncode({ ...choice, effort: selected, fast }));
      }
    }} modal={false} disabled={disabled}>
      <SelectTrigger type="button" size="sm" aria-label={t('thinking')} title={t('thinking') + ' · ' + t(effort ?? 'auto')}>
        <HyperEffortGlyph effort={effort} /><SelectValue>{t(effort ?? 'auto')}</SelectValue>
      </SelectTrigger>
      <SelectContent side="top" align="end" alignItemWithTrigger={false} className="hyper-effort-menu">
        <SelectGroup>
          <SelectLabel>{t('thinking')}</SelectLabel>
          {!current.defaultEffort && <SelectItem value="">{t('auto')}</SelectItem>}
          {current.efforts.map(level => <SelectItem key={level} value={level} label={t(level)}>
            <HyperEffortGlyph effort={level} />{t(level)}
            {level === current.defaultEffort && <span className="text-xs text-muted-foreground">{t('default')}</span>}
          </SelectItem>)}
        </SelectGroup>
      </SelectContent>
    </Select>}
    {current?.fast && <button type="button" aria-label={t('fast')} title={t('fast')} aria-pressed={fast} disabled={disabled}
      onClick={() => onModel(hyperEncode({ ...choice, effort, fast: !fast }))}><Zap aria-hidden="true" /></button>}
  </div>;
}

// IDs determine presentation only; effort support stays in the exact catalogue.
function hyperModelProvider(id: string) {
  const name = id.replace(/^[^/]+\//, '').toLowerCase();
  if (name.startsWith('claude-')) return 'Anthropic';
  if (name.startsWith('mai-')) return 'Microsoft';
  if (/^(gpt-|o[134](?:-|$))/.test(name)) return 'OpenAI';
  if (name.startsWith('gemini-')) return 'Google';
  return '';
}

/** Rising bars, following T3 Code's compact composer effort display. */
export function HyperEffortGlyph({ effort }: { effort?: HyperEffort }) {
  const filled = effort === 'max' ? 5 : ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].indexOf(effort ?? '');
  return <svg aria-hidden="true" className="hyper-effort-glyph" width="18" height="14" viewBox="0 0 18 14">
    {[4, 6, 8, 10, 12].map((height, index) => <rect key={height} x={index * 3.5} y={13 - height} width="2" height={height}
      fill="currentColor" opacity={index < filled ? 1 : .22} />)}
  </svg>;
}
