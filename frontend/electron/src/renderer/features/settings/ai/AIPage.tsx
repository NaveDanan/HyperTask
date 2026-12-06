import { useTr } from '@/i18n';
import { useEffect, useRef, useState } from 'react';
import type { SettingsPageProps } from '../page-props';
import { SettingsPageHeader, SettingsSection, SettingsGroup, SettingsRow } from '@/components/app/settings-layout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupInput, InputGroupAddon, InputGroupButton } from '@/components/ui/input-group';
import { Field, FieldLabel, FieldDescription } from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Spinner } from '@/components/ui/spinner';
import { Alert, AlertDescription } from '@/components/reui/alert';
import { Eye, EyeOff } from 'lucide-react';
import { validateEndpointUrl } from '@shared/openai-endpoint';
import { HyperEndpointModelInput } from './HyperEndpointModelInput';

import {
  encryptKey,
  discoverEndpointModels,
  SettingsError,
  endpointErrorMessage,
  loadEndpointSettings,
  saveEndpointSettings,
  testEndpointConnection,
  type OpenAIEndpointSettings,
} from './openai-endpoint-settings';


/**
 * LocalSettingsAIView → OpenAIEndpointSettingsView
 * (pages/setting_ai_view/openai_endpoint_settings_view.dart) [CUSTOM]. Hard-coded English, as
 * in Dart.
 */
export function AIPage(_: SettingsPageProps) {
  const { tr } = useTr();
  const [url, setUrl] = useState('');
  const [model, setModel] = useState('');
  const [key, setKey] = useState('');
  const [obscured, setObscured] = useState(true);
  const [embedding, setEmbedding] = useState('');
  const [imageModel, setImageModel] = useState('');
  const [protectedKey, setProtectedKey] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [removeKey, setRemoveKey] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [modelRefresh, setModelRefresh] = useState(0);

  useEffect(() => {
    mounted.current = true;
    void (async () => {
      try {
        const settings = await loadEndpointSettings();
        if (!mounted.current) return;
        setUrl(settings?.baseUrl ?? '');
        setModel(settings?.model ?? '');
        setEmbedding(settings?.embeddingModel ?? '');
        setImageModel(settings?.imageModel ?? '');
        setProtectedKey(settings?.protectedKey ?? '');
        setEnabled(settings?.enabled ?? false);
      } catch {
        setMessage(tr('hyperSettings.aiPage.couldNotLoadAiSettingsEnter'));
        setFailed(true);
      } finally {
        if (mounted.current) setLoading(false);
      }
    })();
    return () => {
      mounted.current = false;
      // _key.clear() on dispose.
      setKey('');
    };
  }, []);

  useEffect(() => {
    setModels([]);
    setModelsLoaded(false);
    setDiscoveryError(null);
    setDiscovering(false);
    if (loading) return;
    const baseUrl = url.trim();
    try { validateEndpointUrl(baseUrl); } catch { return; }
    let cancelled = false;
    setDiscovering(true);
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const credential = removeKey ? '' : key === '' ? protectedKey : await encryptKey(key);
          if (cancelled) return;
          const available = await discoverEndpointModels({ baseUrl, protectedKey: credential });
          if (!cancelled) { setModels(available); setModelsLoaded(true); }
        } catch (error) {
          if (!cancelled) setDiscoveryError(error instanceof SettingsError ? error.message : tr('hyperSettings.aiPage.loadModelsFailed'));
        } finally {
          if (!cancelled) setDiscovering(false);
        }
      })();
    }, 600);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [url, key, protectedKey, removeKey, loading, modelRefresh]);

  /** _settings(): the key text is not trimmed; an empty field keeps the saved key. */
  const settings = async (): Promise<OpenAIEndpointSettings> => ({
    baseUrl: url.trim(),
    model: model.trim(),
    embeddingModel: embedding.trim(),
    imageModel: imageModel.trim(),
    enabled,
    protectedKey: removeKey ? '' : key === '' ? protectedKey : await encryptKey(key),
  });

  const act = async (test: boolean) => {
    setBusy(true);
    setMessage(null);
    try {
      const current = await settings();
      if (test) {
        await testEndpointConnection(current);
      } else {
        await saveEndpointSettings(current);
        setProtectedKey(current.protectedKey);
        setKey('');
        setRemoveKey(false);
      }
      if (!mounted.current) return;
      setFailed(false);
      setMessage(test ? tr('hyperSettings.aiPage.endpointRespondedSuccessfully') : tr('hyperSettings.aiPage.aiSettingsSaved'));
    } catch (error) {
      if (!mounted.current) return;
      setFailed(true);
      setMessage(endpointErrorMessage(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <>
      <SettingsPageHeader title={tr('hyperSettings.aiPage.aiEndpoint')} description={tr('hyperSettings.aiPage.useYourOwnOpenaiCompatibleApi')} />
      <SettingsSection>
        {loading ? <Spinner /> : <>
          <SettingsGroup>
            <SettingsRow label={<label htmlFor="hyper-ai-enabled" className="cursor-pointer">{tr('hyperSettings.aiPage.enableAiEndpoint')}</label>} control={<Switch id="hyper-ai-enabled" aria-label={tr('hyperSettings.aiPage.enableAiEndpoint')} checked={enabled} disabled={busy} onCheckedChange={setEnabled} />} />
            <div className="flex flex-col gap-4 p-4">
              <Field><FieldLabel htmlFor="hyper-ai-url">{tr('hyperSettings.aiPage.apiBaseUrl')}</FieldLabel><Input spellCheck={false} autoComplete="off" id="hyper-ai-url" type="url" className="font-mono text-xs" placeholder="http://localhost:8000/v1" value={url} disabled={busy} onChange={(event) => setUrl(event.target.value)} /><FieldDescription className="text-xs">{tr('hyperSettings.aiPage.includeTheApiPrefixUsuallyV1')}</FieldDescription></Field>
              <div className="flex flex-wrap items-center gap-3 text-xs" aria-live="polite" aria-atomic="true">
                {discovering ? <span className="flex items-center gap-2 text-muted-foreground"><Spinner />{tr('hyperSettings.aiPage.loadingModels')}</span>
                  : discoveryError ? <span className="text-destructive">{discoveryError}{tr('hyperSettings.aiPage.youCanStillEnterModelIds')}</span>
                  : <span className="text-muted-foreground">{models.length > 0 ? tr('hyperSettings.aiPage.valueModelsAvailableFromThisEndpoint', { namedArgs: { value: String(models.length) } }) : modelsLoaded ? tr('hyperSettings.aiPage.theEndpointReturnedNoModelsEnter') : tr('hyperSettings.aiPage.enterAnEndpointUrlToDiscover')}</span>}
                <Button variant="outline" size="sm" disabled={busy || discovering || url.trim() === ''} onClick={() => setModelRefresh((value) => value + 1)}>{tr('hyperSettings.aiPage.refreshModels')}</Button>
              </div>
              <Field><FieldLabel htmlFor="hyper-ai-model">{tr('hyperSettings.aiPage.chatModelId')}</FieldLabel><HyperEndpointModelInput id="hyper-ai-model" value={model} models={models} disabled={busy} onChange={setModel} /><FieldDescription className="text-xs">{tr('hyperSettings.aiPage.chooseAChatModelFromYour')}</FieldDescription></Field>
              <Field><FieldLabel htmlFor="hyper-ai-embedding">{tr('hyperSettings.aiPage.embeddingsModelIdOptional')}</FieldLabel><HyperEndpointModelInput id="hyper-ai-embedding" value={embedding} models={models} disabled={busy} onChange={setEmbedding} /><FieldDescription className="text-xs">{tr('hyperSettings.aiPage.leaveEmptyForLocalTextSearch')}</FieldDescription></Field>
              <Field><FieldLabel htmlFor="hyper-ai-image">{tr('hyperSettings.aiPage.imageGenerationModelIdOptional')}</FieldLabel><HyperEndpointModelInput id="hyper-ai-image" value={imageModel} models={models} disabled={busy} onChange={setImageModel} /><FieldDescription className="text-xs">{tr('hyperSettings.aiPage.requiresPostImagesGenerationsGeneratedImages')}</FieldDescription></Field>
              <Field><FieldLabel htmlFor="hyper-ai-key">{tr('hyperSettings.aiPage.apiKeyOptional')}</FieldLabel>
                <InputGroup><InputGroupInput spellCheck={false} autoComplete="off" id="hyper-ai-key" type={obscured ? 'password' : 'text'} value={key} disabled={busy || removeKey} onChange={(event) => setKey(event.target.value)} />
                  <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label={obscured ? tr('hyperSettings.aiPage.showApiKey') : tr('hyperSettings.aiPage.hideApiKey')} onMouseDown={(event) => event.preventDefault()} onClick={() => setObscured(!obscured)}>{obscured ? <Eye /> : <EyeOff />}</InputGroupButton></InputGroupAddon>
                </InputGroup>
                <FieldDescription className="text-xs">{protectedKey === '' ? tr('hyperSettings.aiPage.leaveEmptyIfYourEndpointDoes') : tr('hyperSettings.aiPage.aKeyIsSavedUsingWindows')}</FieldDescription>
              </Field>
            </div>
            {protectedKey !== '' && <SettingsRow label={<label htmlFor="hyper-ai-remove-key" className="cursor-pointer">{tr('hyperSettings.aiPage.removeSavedApiKey')}</label>} control={<Checkbox id="hyper-ai-remove-key" aria-label={tr('hyperSettings.aiPage.removeSavedApiKey')} checked={removeKey} disabled={busy} onCheckedChange={setRemoveKey} />} />}
          </SettingsGroup>
          <p className="text-sm text-muted-foreground">{tr('hyperSettings.aiPage.workspaceAiActionsSummariesTranslationsAnd')}</p>
          <div className="flex flex-wrap items-center gap-3"><Button disabled={busy} onClick={() => void act(false)}>{tr('hyperSettings.aiPage.saveAiSettings')}</Button><Button variant="outline" disabled={busy} onClick={() => void act(true)}>{tr('hyperSettings.aiPage.testEndpoint')}</Button>{busy && <Spinner />}</div>
          {message !== null && <div aria-live="polite"><Alert variant={failed ? 'destructive' : 'success'}><AlertDescription>{message}</AlertDescription></Alert></div>}
        </>}
      </SettingsSection>
    </>
  );
}
