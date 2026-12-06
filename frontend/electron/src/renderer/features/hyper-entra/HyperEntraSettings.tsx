import { useTr } from '@/i18n';
import { useState } from 'react';
import { HyperEntraConfigKey, HyperEntraConfigSchema, hyperEntraRedirectUri } from '@shared/HyperEntra';
import { KeyValueStorage } from '@/startup/kv';
import { SettingsSection, SettingsGroup } from '@/components/app/settings-layout';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
export function HyperEntraSettings() {
  const { tr } = useTr();
  const saved = KeyValueStorage.getJson<{ tenantId?: string; clientId?: string }>(HyperEntraConfigKey);
  const [tenantId, setTenant] = useState(saved?.tenantId ?? ''), [clientId, setClient] = useState(saved?.clientId ?? '');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [status, setStatus] = useState('');
  const save = async () => {
    const config = { tenantId: tenantId.trim(), clientId: clientId.trim() };
    const empty = !config.tenantId && !config.clientId;
    if (!empty && !HyperEntraConfigSchema.safeParse(config).success) { setError(tr('hyperEntra.settings.enterBothIdsAsGuidsOr')); return; }
    setBusy(true); setError(''); setStatus('');
    try { if (empty) await KeyValueStorage.remove(HyperEntraConfigKey); else await KeyValueStorage.set(HyperEntraConfigKey, JSON.stringify(config)); setStatus(empty ? tr('hyperEntra.settings.off') : tr('hyperEntra.settings.saved')); }
    catch { setError(tr('hyperEntra.settings.couldNotSaveCompanySignIn')); } finally { setBusy(false); }
  };
  return <SettingsSection title={tr('hyperEntra.settings.companySignInMicrosoftEntraId')}><p className="text-xs text-muted-foreground">{tr('hyperEntra.settings.useYourCompanySOwnApplication')}</p><SettingsGroup><div className="flex flex-col gap-4 p-4">
    <Field><FieldLabel htmlFor="hyper-entra-tenant">{tr('hyperEntra.settings.tenantId')}</FieldLabel><Input id="hyper-entra-tenant" value={tenantId} disabled={busy} spellCheck={false} autoComplete="off" placeholder={tr('hyperEntra.settings.directoryTenantId')} onChange={event => { setTenant(event.target.value); setStatus(''); }} /></Field>
    <Field><FieldLabel htmlFor="hyper-entra-client">{tr('hyperEntra.settings.applicationClientId')}</FieldLabel><Input id="hyper-entra-client" value={clientId} disabled={busy} spellCheck={false} autoComplete="off" placeholder={tr('hyperEntra.settings.applicationClientId')} onChange={event => { setClient(event.target.value); setStatus(''); }} /></Field>
    <div className="space-y-1 text-xs"><p className="font-medium">{tr('hyperEntra.settings.brokerRedirectUriForIt')}</p><p className="select-text break-all text-muted-foreground">{HyperEntraConfigSchema.shape.clientId.safeParse(clientId.trim()).success ? hyperEntraRedirectUri(clientId.trim()) : 'ms-appx-web://Microsoft.AAD.BrokerPlugin/<client-id>'}</p></div>
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}{status && <p role="status" className="text-xs text-muted-foreground">{status}</p>}<div><Button disabled={busy} onClick={() => void save()}>{busy ? tr('hyperEntra.settings.saving') : tr('hyperEntra.settings.saveCompanySignIn')}</Button></div>
  </div></SettingsGroup></SettingsSection>;
}
