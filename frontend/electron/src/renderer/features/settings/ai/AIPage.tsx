import { useEffect, useState } from 'react';
import { ChevronDown, Eye, EyeOff, Plus, Server, Trash2 } from 'lucide-react';
import { hyperModels, type HyperProvider, type HyperRegistry } from '@shared/HyperModels';
import { validateEndpointUrl } from '@shared/openai-endpoint';
import { useTr } from '@/i18n';
import { SettingsPageHeader, SettingsSection, SettingsGroup } from '@/components/app/settings-layout';
import { hyperModelsChanged } from '@/components/HyperModelPicker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupInput, InputGroupAddon, InputGroupButton } from '@/components/ui/input-group';
import { Switch } from '@/components/ui/switch';
import { Spinner } from '@/components/ui/spinner';
import type { SettingsPageProps } from '../page-props';
import { HyperEndpointModelInput } from './HyperEndpointModelInput';
import { HyperEndpointModels } from './HyperEndpointModels';
import {
  encryptKey, discoverEndpointModels, loadEndpointSettings, saveEndpointSettings, testEndpointConnection,
  type OpenAIEndpointSettings,
} from './openai-endpoint-settings';

type Card = HyperProvider & Pick<OpenAIEndpointSettings, 'embeddingModel' | 'imageModel'>;
const blank: Card = {
  id: 'primary', name: '', enabled: false, baseUrl: '', protectedKey: '', model: '', embeddingModel: '', imageModel: '',
  overrides: [], discovered: [],
};

export function AIPage(_: SettingsPageProps) {
  const { tr } = useTr();
  const [cards, setCards] = useState<Card[]>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [expanded, expand] = useState('primary');
  const [adding, add] = useState<Card>();
  useEffect(() => {
    let cancelled = false;
    void Promise.all([loadEndpointSettings(), window.hypertask.aiEndpoint.registry()]).then(([primary, result]) => {
      if (cancelled) return;
      if (!result.ok) throw new Error();
      setCards([{ ...blank, ...primary, ...result.value.primary }, ...result.value.endpoints.map(ep => ({ ...blank, ...ep }))]);
    }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, []);

  async function persist(card: Card, remove: boolean) {
    if (!cards) return;
    const next = cards.filter(c => !remove || c.id !== card.id).map(c => c.id === card.id ? card : c);
    if (!remove && adding?.id === card.id) next.push(card);
    const [primary, ...endpoints] = next;
    const registry: HyperRegistry = {
      primary: { name: primary.name, overrides: primary.overrides, discovered: primary.discovered, reported: primary.reported }, endpoints,
    };
    setBusy(true);
    try {
      if (card.id === 'primary') await saveEndpointSettings(card);
      const result = await window.hypertask.aiEndpoint.saveRegistry(registry);
      if (!result.ok) throw new Error();
      setCards(next);
      if (adding?.id === card.id) add(undefined);
      if (remove) expand('');
      window.dispatchEvent(new Event(hyperModelsChanged));
    } finally { setBusy(false); }
  }

  return <>
    <SettingsPageHeader title={tr('hyperSettings.aiPage.aiEndpoint')} description={tr('hyperSettings.models.intro')}
      actions={<Button size="sm" variant="outline" disabled={!cards || busy || !!adding} onClick={() => {
        const id = crypto.randomUUID();
        add({ ...blank, id, enabled: true });
        expand(id);
      }}><Plus />{tr('hyperSettings.models.add')}</Button>} />
    <SettingsSection>
      {error ? <p role="alert">{tr('hyperSettings.aiPage.couldNotLoadAiSettingsEnter')}</p> : !cards ? <Spinner /> :
        [...cards, ...adding ? [adding] : []].map(card => <HyperEndpointCard key={card.id} initial={card}
          expanded={expanded === card.id} toggle={() => expand(expanded === card.id ? '' : card.id)}
          locked={busy} save={persist} cancel={adding?.id === card.id ? () => add(undefined) : undefined} />)}
    </SettingsSection>
  </>;
}

function HyperEndpointCard({ initial, expanded, toggle, locked, save, cancel }: {
  initial: Card; expanded: boolean; toggle: () => void; locked: boolean;
  save: (card: Card, remove: boolean) => Promise<void>; cancel?: () => void;
}) {
  const { tr } = useTr();
  const t = (key: string) => tr('hyperSettings.models.' + key);
  const ai = (key: string) => tr('hyperSettings.aiPage.' + key);
  const [card, set] = useState(initial);
  const [key, setKey] = useState('');
  const [visible, reveal] = useState(false);
  const [removeKey, remove] = useState(false);
  const [confirm, ask] = useState(false);
  const [pending, wait] = useState<'save' | 'test' | 'discover' | 'remove' | null>(null);
  const [notice, notify] = useState<{ error?: boolean; text: string }>();
  const primary = card.id === 'primary';
  const busy = locked || pending !== null;
  const prefix = 'hyper-ai-' + card.id + '-';
  const models = hyperModels({ ...card, model: card.model.trim() });
  const ids = models.map(m => m.id);
  const name = card.name.trim() || t(primary ? 'primary' : 'new');
  const dirty = card !== initial || !!key || removeKey;
  function change(values: Partial<Card>) {
    set({ ...card, ...values });
    notify(undefined);
  }
  async function act(action: 'save' | 'test' | 'discover' | 'remove') {
    wait(action);
    notify(undefined);
    try {
      if (action === 'remove') return await save(card, true);
      const baseUrl = card.baseUrl.trim();
      try { validateEndpointUrl(baseUrl); } catch { return notify({ error: true, text: t('invalidUrl') }); }
      if (initial.protectedKey && baseUrl !== initial.baseUrl && !key && !removeKey) return notify({ error: true, text: t('newKey') });
      const protectedKey = removeKey ? '' : key ? await encryptKey(key) : initial.protectedKey;
      if (action === 'discover') {
        const result = await discoverEndpointModels({ baseUrl, protectedKey });
        const discovered = result.discovered.filter(id => id.length <= 200);
        change({ discovered, reported: result.reported });
        notify({ text: discovered.length ? tr('hyperSettings.aiPage.valueModelsAvailableFromThisEndpoint', { namedArgs: { value: String(discovered.length) } }) : ai('theEndpointReturnedNoModelsEnter') });
        return;
      }
      const current = { ...card, name: card.name.trim(), baseUrl, protectedKey, model: card.model.trim(),
        embeddingModel: card.embeddingModel.trim(), imageModel: card.imageModel.trim() };
      if (!current.model || current.model.length > 200) return notify({ error: true, text: ai('chooseAChatModelFromYour') });
      if (action === 'test') {
        await testEndpointConnection(current);
        notify({ text: ai('endpointRespondedSuccessfully') });
      } else {
        if (!primary && !current.name) return notify({ error: true, text: t('needName') });
        await save(current, false);
        set(current);
        setKey('');
        remove(false);
        reveal(false);
        notify({ text: ai('aiSettingsSaved') });
      }
    } catch {
      notify({ error: true, text: action === 'discover' ? ai('loadModelsFailed') : t(action === 'test' ? 'testFailed' : 'saveFailed') });
    } finally { wait(null); }
  }
  const field = (key: 'model' | 'embeddingModel' | 'imageModel', label: string, help?: string) =>
    <div className="min-w-0 space-y-1.5">
      <label className="text-sm font-medium" htmlFor={prefix + key}>{ai(label)}</label>
      <HyperEndpointModelInput id={prefix + key} value={card[key]} models={ids} disabled={busy} onChange={v => change({ [key]: v })} />
      {help && <p className="text-xs text-muted-foreground">{ai(help)}</p>}
    </div>;
  return <SettingsGroup>
    <div className="flex items-center gap-3 px-4 py-3">
      <button type="button" aria-expanded={expanded} aria-controls={prefix + 'content'} onClick={toggle}
        className="flex min-w-0 grow items-center gap-3 rounded-md text-start focus-visible:ring-2">
        <span className="rounded-lg bg-muted p-2"><Server size={17} /></span>
        <span className="min-w-0 grow">
          <span className="block truncate text-sm font-semibold"><bdi>{name}</bdi>
            {dirty && <span className="ms-2 text-xs font-normal text-muted-foreground">{t('unsaved')}</span>}
          </span>
          <span className="block truncate text-xs text-muted-foreground">{t(primary ? 'workspace' : 'chat')}
            {card.baseUrl && <> · <bdi dir="ltr">{card.baseUrl}</bdi></>}</span>
        </span>
        <ChevronDown size={16} className={expanded ? 'rotate-180' : ''} />
      </button>
      <Switch aria-label={ai('enableAiEndpoint') + ' · ' + name} checked={card.enabled} disabled={busy}
        onCheckedChange={enabled => { change({ enabled }); if (!expanded) toggle(); }} />
    </div>
    <div id={prefix + 'content'} hidden={!expanded} className="divide-y">
      <div className="grid gap-3 p-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-sm font-medium">{t('name')}
          <Input autoFocus={!!cancel} dir="auto" maxLength={80} disabled={busy} placeholder={t(primary ? 'primary' : 'new')} value={card.name}
            onChange={e => change({ name: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">{ai('apiBaseUrl')}
          <Input dir="ltr" spellCheck={false} autoComplete="off" type="url" className="font-mono text-xs" placeholder="http://localhost:8000/v1"
            value={card.baseUrl} disabled={busy} onChange={e => change({ baseUrl: e.target.value, discovered: [], reported: [] })} />
        </label>
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor={prefix + 'key'}>{ai('apiKeyOptional')}</label>
          <InputGroup><InputGroupInput dir="ltr" spellCheck={false} autoComplete="off" id={prefix + 'key'} type={visible ? 'text' : 'password'}
            value={key} disabled={busy || removeKey} onChange={e => setKey(e.target.value)} />
            <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label={ai(visible ? 'hideApiKey' : 'showApiKey')}
              onClick={() => reveal(!visible)}>{visible ? <EyeOff /> : <Eye />}</InputGroupButton></InputGroupAddon>
          </InputGroup>
          <p className="text-xs text-muted-foreground">{ai(initial.protectedKey ? 'aKeyIsSavedUsingWindows' : 'leaveEmptyIfYourEndpointDoes')}</p>
          {!!initial.protectedKey && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={removeKey} disabled={busy}
            onChange={e => remove(e.target.checked)} />{ai('removeSavedApiKey')}</label>}
        </div>
        {field('model', 'chatModelId', 'chooseAChatModelFromYour')}
        {primary && <details className="col-span-full text-sm">
          <summary className="cursor-pointer font-medium">{t('advanced')}</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {field('embeddingModel', 'embeddingsModelIdOptional', 'leaveEmptyForLocalTextSearch')}
            {field('imageModel', 'imageGenerationModelIdOptional', 'requiresPostImagesGenerationsGeneratedImages')}
          </div>
        </details>}
      </div>
      <HyperEndpointModels models={models} overrides={card.overrides} reported={card.reported} disabled={busy} refreshing={pending === 'discover'} refresh={() => void act('discover')}
        change={(overrides, added, removed) => change({ overrides, model: removed === card.model ? ids.find(id => id !== removed) ?? '' : card.model || added || '' })} />
      <div className="space-y-2 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy} onClick={() => void act('save')}>{ai('saveAiSettings')}</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void act('test')}>{ai('testEndpoint')}</Button>
          {pending && <Spinner />}
          {!primary && <div className="ms-auto flex items-center gap-1">
            {(cancel || confirm) && <Button size="sm" variant="ghost" disabled={busy} onClick={cancel ?? (() => ask(false))}>{tr('button.cancel')}</Button>}
            {!cancel && <Button size="sm" variant={confirm ? 'destructive' : 'ghost'} disabled={busy}
              onClick={() => confirm ? void act('remove') : ask(true)}><Trash2 />{t(confirm ? 'confirm' : 'remove')}</Button>}
          </div>}
        </div>
        {notice && <p role={notice.error ? 'alert' : 'status'} className={notice.error ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>{notice.text}</p>}
      </div>
    </div>
  </SettingsGroup>;
}
