import { useEffect, useState, type RefObject } from 'react';
import { Brain, Cpu, Image, Wrench, Zap } from 'lucide-react';
import { hyperDecode, hyperEncode, hyperOptions, type HyperEffort, type HyperModel, type HyperModelGroup } from '@shared/HyperModels';
import { useTr } from '@/i18n';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from './ui/select';
import './HyperModelPicker.css';

export const hyperModelsChanged = 'hyper-models-changed';

export function useHyperCatalog() {
  const [catalog, setCatalog] = useState<HyperModelGroup[]>();
  useEffect(() => {
    let generation = 0;
    const reload = async () => {
      const current = ++generation;
      if (!window.hypertask?.aiEndpoint?.catalog) return;
      const result = await window.hypertask.aiEndpoint.catalog().catch(() => undefined);
      if (current !== generation) return;
      setCatalog(result?.ok ? result.value : []);
      if (!result?.ok || !result.value.length) return;
      const fresh = await window.hypertask.aiEndpoint.catalog(true).catch(() => undefined);
      if (current === generation && fresh?.ok) setCatalog(fresh.value);
    };
    void reload();
    window.addEventListener(hyperModelsChanged, reload);
    return () => {
      generation++;
      window.removeEventListener(hyperModelsChanged, reload);
    };
  }, []);
  return catalog;
}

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
    return show ? <span key={key} title={label}><Icon aria-hidden="true" size={13} />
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
  const options: HyperModelGroup[] = groups ?? [{ id: 'primary', name: '', defaultModel: '', models: models.map(id => ({ id })) }];
  const choice = hyperDecode(model || fallback || '');
  const group = options.find(g => g.id === choice.endpoint);
  const current = group?.models.find(m => m.id === choice.id);
  const { effort, fast } = hyperOptions(current, choice);
  const title = current?.name || choice.id;
  const groupName = (g: HyperModelGroup) => g.name || t('primary');
  const value = model ? hyperEncode({ endpoint: choice.endpoint, id: choice.id }) : '';
  const changeModel = (selected: string | null) => {
    if (!selected) return onModel('');
    const next = hyperDecode(selected);
    const entry = options.find(g => g.id === next.endpoint)?.models.find(m => m.id === next.id);
    onModel(hyperEncode({ ...next, ...hyperOptions(entry, next) }));
  };
  const visible = options.map(g => ({ ...g, models: g.models.filter(m => !m.hidden) })).filter(g => g.models.length);
  const selected = model ? title : defaultLabel ?? tr('hyperBots.composer.botDefault');
  const detail = group && title ? groupName(group) + ' · ' + title : selected;
  return <div className="hyper-model-picker">
    <Select value={value} onValueChange={changeModel} modal={false} disabled={disabled}>
      <SelectTrigger ref={modelRef} type="button" size="sm" aria-label={label ?? tr('hyperBots.composer.messageModel')} title={detail}>
        <Cpu aria-hidden="true" /><SelectValue dir="auto">{selected}</SelectValue>
      </SelectTrigger>
      <SelectContent side="top" align="end" sideOffset={8} alignItemWithTrigger={false} className="hyper-model-menu">
        {defaultLabel !== undefined && <SelectItem value="" label={defaultLabel}>{defaultLabel}</SelectItem>}
        {model && !current && defaultLabel !== undefined && <SelectItem value={value} label={title}><bdi>{title}</bdi></SelectItem>}
        {visible.map(g => <SelectGroup key={g.id}>
          <SelectLabel><bdi>{groupName(g)}</bdi></SelectLabel>
          {g.models.map(m => <SelectItem key={m.id} value={hyperEncode({ endpoint: g.id, id: m.id })} label={m.name || m.id}>
            <bdi>{m.name || m.id}</bdi><HyperModelBadges model={m} compact />
          </SelectItem>)}
        </SelectGroup>)}
      </SelectContent>
    </Select>
    {effort && <Select value={effort} onValueChange={next => next && onModel(hyperEncode({ ...choice, effort: next as HyperEffort, fast }))} modal={false} disabled={disabled}>
      <SelectTrigger type="button" size="sm" aria-label={t('thinking')} title={t('thinking')}>
        <Brain aria-hidden="true" /><SelectValue>{t(effort)}</SelectValue>
      </SelectTrigger>
      <SelectContent side="top" align="end" alignItemWithTrigger={false}>
        {current?.efforts?.map(level => <SelectItem key={level} value={level}>{t(level)}</SelectItem>)}
      </SelectContent>
    </Select>}
    {current?.fast && <button type="button" aria-label={t('fast')} title={t('fast')} aria-pressed={fast} disabled={disabled}
      onClick={() => onModel(hyperEncode({ ...choice, effort, fast: !fast }))}><Zap aria-hidden="true" /></button>}
  </div>;
}
