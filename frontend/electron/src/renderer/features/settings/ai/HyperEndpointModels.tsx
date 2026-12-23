import { useId, useState } from 'react';
import { Eye, EyeOff, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { hyperEditedOverride, hyperEfforts, hyperOverride, type HyperEffort, type HyperModel, type HyperRegistry } from '@shared/HyperModels';
import { hyperKnownEfforts } from '@shared/HyperReasoning';
import { HyperModelBadges } from '@/components/HyperModelPicker';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { useTr } from '@/i18n';

function HyperModelDialog({ initial, models, reported, close, apply }: {
  reported?: HyperEffort[];
  initial: HyperModel; models: HyperModel[]; close: () => void; apply: (model: HyperModel) => void;
}) {
  const { tr } = useTr();
  const t = (key: string) => tr('hyperSettings.models.' + key);
  const [model, set] = useState(initial);
  const id = useId();
  const duplicate = !initial.id && models.some(m => m.id === model.id.trim());
  const supported = reported ?? hyperKnownEfforts(model.id.trim()) ?? hyperEfforts;
  const levels = model.efforts ?? [];
  function toggle(level: HyperEffort) {
    const efforts = supported.filter(v => v === level ? !levels.includes(v) : levels.includes(v));
    set({ ...model, efforts, defaultEffort: model.defaultEffort && efforts.includes(model.defaultEffort) ? model.defaultEffort : undefined });
  }
  return <Dialog open onOpenChange={open => !open && close()}>
    <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{t(initial.id ? 'edit' : 'addModel')}</DialogTitle>
        <DialogDescription>{t('capabilityHelp')}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={event => {
        event.preventDefault();
        if (model.id.trim() && !duplicate) apply({ ...model, id: model.id.trim(), name: model.name?.trim() });
      }}>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1.5">{t('id')}
            <Input required dir="ltr" spellCheck={false} autoFocus={!initial.id} maxLength={200} readOnly={!!initial.id}
              value={model.id} onChange={e => set({ ...model, id: e.target.value, efforts: hyperKnownEfforts(e.target.value.trim()), defaultEffort: undefined })} />
          </label>
          <label className="flex flex-col gap-1.5">{t('display')}
            <Input dir="auto" maxLength={100} value={model.name ?? ''} placeholder={model.id} onChange={e => set({ ...model, name: e.target.value })} />
          </label>
        </div>
        {duplicate && <p role="alert" className="text-destructive">{t('duplicate')}</p>}
        {supported.length > 0 && <fieldset className="space-y-3">
          <legend className="font-medium">{t('levels')}</legend>
          <div className="flex flex-wrap gap-1.5">
            {supported.map(level => <Button key={level} type="button" size="sm" variant={levels.includes(level) ? 'default' : 'outline'}
              aria-pressed={levels.includes(level)} onClick={() => toggle(level)}>{t(level)}</Button>)}
          </div>
          {levels.length > 0 && <label className="flex items-center justify-between">{t('default')}
            <select className="rounded-md border bg-background px-2 py-1" value={model.defaultEffort ?? ''}
              onChange={e => set({ ...model, defaultEffort: levels.find(level => level === e.target.value) })}>
              <option value="">{t('auto')}</option>
              {levels.map(level => <option key={level} value={level}>{t(level)}</option>)}
            </select>
          </label>}
        </fieldset>}
        <div className="divide-y border-t">
          {(['fast', 'images', 'tools'] as const).map(key => <div key={key} className="flex items-center justify-between gap-3 py-2.5">
            <label htmlFor={id + key} className="grow">{t(key)}
              {key === 'fast' && <span className="block text-xs text-muted-foreground">{t('priority')}</span>}
            </label>
            <Switch id={id + key} aria-label={t(key)} checked={!!model[key]} onCheckedChange={v => set({ ...model, [key]: v })} />
          </div>)}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>{tr('button.cancel')}</Button>
          <Button type="submit" disabled={!model.id.trim() || !!duplicate}>{t('apply')}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

export function HyperEndpointModels({ models, overrides, reported, disabled, refreshing, refresh, change }: {
  reported?: HyperRegistry['primary']['reported'];
  models: HyperModel[]; overrides: HyperModel[]; disabled: boolean; refreshing?: boolean; refresh: () => void;
  change: (overrides: HyperModel[], added?: string, removed?: string) => void;
}) {
  const { tr } = useTr();
  const t = (key: string) => tr('hyperSettings.models.' + key);
  const [editing, edit] = useState<HyperModel>();
  return <div className="space-y-2 p-4">
    <div className="flex flex-wrap items-center gap-2">
      <h4 className="grow text-sm font-semibold">{t('models')} <span className="text-muted-foreground">{models.length}</span></h4>
      <Button variant="ghost" size="sm" disabled={disabled} onClick={refresh}><RefreshCw className={refreshing ? 'animate-spin' : undefined} />{t('discover')}</Button>
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => edit({ id: '', custom: true })}><Plus />{t('addModel')}</Button>
    </div>
    {models.length === 0 ? <p className="text-xs text-muted-foreground">{t('empty')}</p> :
      <div className="max-h-64 divide-y overflow-auto rounded-lg border">
        {models.map(m => <div key={m.id} className="flex flex-wrap items-center gap-2 px-2.5 py-2">
          <div className="min-w-28 flex-1 break-all text-sm">
            <bdi className={m.hidden ? 'text-muted-foreground line-through' : 'font-medium'}>{m.name || m.id}</bdi>
            {m.custom && <span className="ms-1.5 text-xs text-muted-foreground">{t('custom')}</span>}
            {m.name && <div dir="ltr" className="font-mono text-xs text-muted-foreground">{m.id}</div>}
          </div>
          <HyperModelBadges model={m} />
          <div className="flex items-center">
            <Button size="icon-sm" variant="ghost" disabled={disabled} title={t('edit')} aria-label={t('edit') + ' ' + m.id} onClick={() => edit(m)}><Pencil /></Button>
            <Button size="icon-sm" variant="ghost" disabled={disabled} title={t(m.hidden ? 'show' : 'hide')} aria-label={t(m.hidden ? 'show' : 'hide') + ' ' + m.id}
              onClick={() => change(hyperOverride(overrides, { id: m.id, ...overrides.find(o => o.id === m.id), hidden: !m.hidden }))}>{m.hidden ? <EyeOff /> : <Eye />}</Button>
            {m.custom && <Button size="icon-sm" variant="ghost" disabled={disabled} title={t('removeModel')} aria-label={t('removeModel') + ' ' + m.id}
              onClick={() => change(overrides.filter(o => o.id !== m.id), undefined, m.id)}><Trash2 /></Button>}
          </div>
        </div>)}
      </div>}
    {editing && <HyperModelDialog initial={editing} models={models} reported={reported?.find(m => m.id === editing.id)?.efforts} close={() => edit(undefined)}
      apply={model => {
        const next = hyperEditedOverride(editing, model, overrides.find(previous => previous.id === editing.id));
        change(hyperOverride(overrides, next), model.id);
        edit(undefined);
      }} />}
  </div>;
}
