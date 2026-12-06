// Adapted from CopilotKit OpenBot, MIT. See REUSE.md and ../LICENSE.
import { hyperInvalidateAppAccess, hyperSubscribeAppAccess } from './HyperAccessRefresh';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ExternalLink, Plug, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { hyperStoreMcpToken } from '../vault/HyperVaultApi';
import { HyperConnectionSecrets } from './HyperConnectionSecrets';
import { HyperAppAccessRequests } from './HyperAppAccessAction';
import { HyperSharedAccessRequests } from './HyperSharedAccessRequests';
import { HyperPluginGrants, HyperSharedApprovalFields } from './HyperPluginGrants';
import * as details from './HyperPluginDetailsApi';
import { hyperOpenBotRequest } from '../transport';
import { hyperAddServerOutcome, hyperAuthorizationUrl, hyperConnectionStateLabel, hyperLoadConnections, hyperServerPath, hyperStartConnection, type HyperConnectionRow } from './HyperConnectionsApi';
import { useTr, useI18nStore } from '@/i18n';

export function HyperConnectionsPanel({ admin = false, embedded = false, selection, onSelectionChange, onConnectionStarted }: { admin?: boolean; embedded?: boolean } & details.HyperConnectionNavigationProps) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const [rows, setRows] = useState<HyperConnectionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(() => selection && 'key' in selection ? selection.key : null);
  const [adding, setAdding] = useState(selection?.page === 'new');
  const [title, setTitle] = useState('');
  const [address, setAddress] = useState('');
  const [addRefusal, setAddRefusal] = useState<import('./HyperConnectionsApi').HyperAddServerRefusal>();
  const [configureCurated, setConfigureCurated] = useState(false);
  const [savedCredential, setSavedCredential] = useState<{ key: string; id: string }>();
  const [needsToken, setNeedsToken] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const [nested, setNested] = useState<details.HyperConnectionSelection>(selection ?? { page: 'list' });
  const [directory, setDirectory] = useState<details.HyperBrokerApp[]>();
  const [provider, setProvider] = useState<'arcade' | 'composio'>('composio');
  const [fields, setFields] = useState<{ id: string; fields: details.HyperBrokerField[]; guide?: { steps: string; url: string | null } }>();
  const [accounts, setAccounts] = useState<Awaited<ReturnType<typeof details.hyperLoadAccounts>>>();
  const [modeState, setModeState] = useState<details.HyperModePreview & { serverId: string; epoch: number }>();
  const [siblings, setSiblings] = useState<{ siblings: string[]; unanswered: number }>();
  const [disconnectAccount, setDisconnectAccount] = useState<string>();
  const modeEpoch = useRef(0);
  const modeTarget = useRef<string | null>(selected);
  const selectionKey = JSON.stringify([admin, selection ?? { page: 'list' }]);
  const previousSelection = useRef(selectionKey);
  if (previousSelection.current !== selectionKey) {
    previousSelection.current = selectionKey; modeEpoch.current++;
    modeTarget.current = selection && 'key' in selection ? selection.key : null;
  }
  const frameEpoch = modeEpoch.current, frameTarget = modeTarget.current;
  const setMode = (next: details.HyperModePreview | undefined) => {
    if (modeEpoch.current !== frameEpoch || modeTarget.current !== frameTarget) return;
    setModeState(next && frameTarget ? { ...next, serverId: frameTarget, epoch: frameEpoch } : undefined);
  };
  useEffect(() => () => { modeEpoch.current++; }, []);
  function navigate(value: details.HyperConnectionSelection) {
    modeEpoch.current++; modeTarget.current = 'key' in value ? value.key : null;
    setNested(value); onSelectionChange?.(value); setAdding(value.page === 'new'); setSelected('key' in value ? value.key : null); setFields(undefined); setModeState(undefined); setConfigureCurated(false); setRemoving(false); setDisconnecting(null); setDisconnectAccount(undefined); setSiblings(undefined); setError('');
  }
  useEffect(() => {
    const next = selection ?? { page: 'list' as const }, key = 'key' in next ? next.key : null;
    setNested(next); setAdding(next.page === 'new'); setSelected(key);
    setModeState(undefined); setConfigureCurated(false); setRemoving(false); setDisconnecting(null); setDisconnectAccount(undefined); setSiblings(undefined);
    setFields(current => current?.id === key ? current : undefined);
  }, [selectionKey]);
  useEffect(() => { let active = true; if (nested.page === 'browse') { setDirectory(undefined); hyperOpenBotRequest<{ provider?: 'arcade' | 'composio' }>('/api/plugins').then(page => { if (active) setProvider(page.provider ?? 'composio'); }).catch(() => {}); const timer = setTimeout(() => { void details.hyperBrowseApps(search).then(result => { if (active) setDirectory(result.apps); }).catch(() => { if (active) setError(tr('hyperOpenBot.connections.directoryFailed')); }); }, 250); return () => { active = false; clearTimeout(timer); }; } return () => { active = false; }; }, [nested.page, search]);
  useEffect(() => { let active = true; setAccounts(undefined); if (selected) details.hyperLoadAccounts(selected).then(result => { if (active) setAccounts(result); }).catch(() => {}); return () => { active = false; }; }, [selected, rows]);
  const sequence = useRef(0);
  const reconcileWanted = useRef(false);
  const pendingReturn = useRef(false);
  const load = useCallback(async (confirm = true) => {
    if (confirm) reconcileWanted.current = true;
    const request = ++sequence.current;
    setLoading(true);
    try {
      let next = await hyperLoadConnections();
      if (request !== sequence.current) return;
      let confirmationFailed = false, asked = false;
      if (reconcileWanted.current) {
        for (const row of next) {
          const server = row.server;
          if (!server || !row.brokerConfigured || !['composio', 'arcade'].includes(server.provenance ?? '') || server.authScheme === 'NO_AUTH' || (!admin && (server.accountMode === 'shared' || server.sharedOnly))) continue;
          if (request !== sequence.current) return;
          asked = true;
          try { const result = await details.hyperConfirmConnection(row.key); if (typeof result?.connected !== 'boolean') throw new Error(tr('hyperOpenBot.connections.invalidConfirmation')); }
          catch { confirmationFailed = true; }
        }
        if (request !== sequence.current) return;
        if (asked) next = await hyperLoadConnections();
      }
      if (request === sequence.current) {
        reconcileWanted.current = false; setRows(next);
        setError(confirmationFailed ? tr('hyperOpenBot.connections.providerConfirmationFailed') : '');
      }
    }
    catch (e) { if (request === sequence.current) setError(tr('hyperOpenBot.connections.connectionsFailed')); }
    finally { if (request === sequence.current) setLoading(false); }
  }, [admin]);
  useEffect(() => hyperSubscribeAppAccess(() => { void load(false); }), [load]);
  useEffect(() => { void load(); return () => { sequence.current++; }; }, [load]);
  useEffect(() => { const refresh = () => { const confirm = pendingReturn.current; pendingReturn.current = false; void load(confirm); }; window.addEventListener('focus', refresh); return () => window.removeEventListener('focus', refresh); }, [load]);
  useEffect(() => {
    if (!embedded) return;
    return window.hypertask.hyperOpenBot.onNativeDestination(destination => {
      if (destination.kind === 'connections' && destination.confirmation === 'native-confirmed') {
        pendingReturn.current = false;
        void load();
      }
    });
  }, [embedded, load]);
  async function action(run: () => Promise<void>) {
    if (modeEpoch.current !== frameEpoch || modeTarget.current !== frameTarget) return;
    setBusy(true); setError(''); setNotice('');
    let failure = '';
    try { await run(); } catch (e) { failure = tr('hyperOpenBot.connections.connectionRequestFailed'); }
    finally { hyperInvalidateAppAccess(); await load(false); if (failure) setError(failure); setBusy(false); }
  }
  async function connect(id: string, another = false) {
    const result = await hyperStartConnection(id, admin, another);
    if (result.authorizationUrl) {
      pendingReturn.current = true;
      onConnectionStarted?.(id);
      await window.hypertask.shell.openExternal(hyperAuthorizationUrl(result.authorizationUrl));
      setNotice(tr('hyperOpenBot.connections.finishSignIn'));
    } else if (result.connected) setNotice(tr('hyperOpenBot.connections.accountConnected'));
    else if (result.fields) setFields({ id, fields: result.fields, guide: result.guide });
    else throw new Error(tr('hyperOpenBot.connections.missingConnectionResult'));
  }
  const row = rows.find(r => r.key === selected);
  const mode = modeState?.serverId === row?.key && modeState?.epoch === modeEpoch.current ? modeState : undefined;
  const disabled = busy || loading;
  return <section className={embedded ? 'flex flex-col gap-5 text-foreground' : 'mx-auto flex h-full w-full max-w-6xl flex-col gap-5 overflow-y-auto px-8 py-6 text-foreground'} aria-label={tr('hyperOpenBot.connections.connections')}>
    <header className="flex flex-wrap items-center gap-3">
      <Plug className="size-5 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1"><h2 className="break-words text-lg font-semibold">{adding ? tr('hyperOpenBot.connections.addServer') : row?.title ?? (embedded ? tr('hyperOpenBot.connections.openBotApps') : tr('hyperOpenBot.connections.connections'))}</h2><p className="text-xs text-muted-foreground">{tr('hyperOpenBot.connections.connectAccountsHelp')}</p></div>
      <Button variant="outline" disabled={disabled} onClick={() => void load()}><RefreshCw className={loading ? 'animate-spin' : ''} />{tr('hyperOpenBot.connections.refresh')}</Button>
      {!adding && <Button onClick={() => { navigate({ page: 'new' }); }} disabled={busy}><Plus />{tr('hyperOpenBot.connections.addServer')}</Button>}
    </header>
    {(selected || adding) && <Button className="self-start" variant="ghost" disabled={busy} onClick={() => { navigate({ page: 'list' }); }}><ArrowLeft className="hyper-mirror-icon" />{embedded ? tr('hyperOpenBot.connections.allOpenBotApps') : tr('hyperOpenBot.connections.allConnections')}</Button>}
    {error && <p role="alert" className="rounded-lg border border-border bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
    {notice && <p role="status" className="rounded-lg bg-muted p-3 text-sm">{notice}</p>}
    {loading && <p role="status" className="text-sm text-muted-foreground">{tr('hyperOpenBot.connections.loadingConnections')}</p>}
    <div className="flex gap-2"><Button variant="outline" disabled={busy} onClick={() => navigate({ page: 'browse' })}>{tr('hyperOpenBot.connections.browse') + ' '}{provider === 'arcade' ? 'Arcade' : 'Composio'}{' ' + tr('hyperOpenBot.connections.appsLabel')}</Button></div>
    {nested.page === 'browse' ? <div className="space-y-3"><Button variant="outline" onClick={() => navigate({ page: 'list' })}>{tr('hyperOpenBot.connections.allConnections')}</Button><Input aria-label={tr('hyperOpenBot.connections.searchAppDirectory')} value={search} onChange={e => setSearch(e.target.value)} />{!directory ? <p role="status">{tr('hyperOpenBot.connections.loadingDirectory')}</p> : !directory.length ? <p>{tr('hyperOpenBot.connections.noAppsMatch')}</p> : directory.map(app => <div key={app.slug} className="space-y-2 rounded-lg border border-border p-4"><h2>{app.name}</h2><p>{app.description}</p><p>{app.categories.join(', ')} · {app.actionCount}{' ' + tr('hyperOpenBot.connections.actionCount') + ' '}{app.connection.kind}</p>{app.classifiedCount !== null && app.classifiedCount < app.actionCount && <p>{tr('hyperOpenBot.connections.unknownActions')}</p>}{app.permissionCount !== null && <p>{app.permissionCount}{' ' + tr('hyperOpenBot.connections.permissionCount') + ' '}{app.scopedActionCount}{' ' + tr('hyperOpenBot.connections.scopedActions')}</p>}<Button disabled={disabled || app.connection.kind === 'unsupported'} onClick={() => void action(async () => { const existing = rows.find(row => row.server?.url === `${provider}://${app.slug}`); const id = existing?.key ?? (await details.hyperEnableBrokerApp(app.slug)).server.id; navigate({ page: 'app', key: id }); await connect(id); })}>{app.enabled ? tr('hyperOpenBot.connections.openAndConnect') : tr('hyperOpenBot.connections.addAndConnect')}</Button></div>)}</div> : adding ? <form className="flex max-w-xl flex-col gap-4 rounded-lg border border-border bg-card p-4" onSubmit={e => { e.preventDefault(); const values = new FormData(e.currentTarget); const token = String(values.get('token') ?? ''); e.currentTarget.reset(); void action(async () => {
      const result = await hyperAddServerOutcome(title, address, token);
      if (!result.ok || !result.server) { setAddRefusal(result); setNeedsToken(result.code === 'needs-key'); if (result.serverId) { navigate({ page: 'app', key: result.serverId }); setNotice(tr('hyperOpenBot.connections.thisServerWasAlreadyAdded')); } else setNotice(result.code === 'needs-key' ? tr('hyperOpenBot.connections.serverKeyRequired') : result.code === 'not-approved' ? tr('hyperOpenBot.connections.addressNotApproved') : tr('hyperOpenBot.connections.addServerFailed')); return; }
      navigate({ page: 'app', key: result.server.id }); setTitle(''); setAddress('');
      if (result.signIn) await connect(result.server.id);
    }); }}>
      <label className="flex flex-col gap-2 text-sm font-medium">{tr('hyperOpenBot.connections.name')}<Input required value={title} onChange={e => setTitle(e.target.value)} disabled={busy} /></label>
      <label className="flex flex-col gap-2 text-sm font-medium">{tr('hyperOpenBot.connections.serverAddress')}<Input type="url" required placeholder="https://example.com/mcp" value={address} onChange={e => setAddress(e.target.value)} disabled={busy} /></label>
      <p className="text-xs text-muted-foreground">{tr('hyperOpenBot.connections.serverAddressHelp')}</p>
      {needsToken && admin && <label className="block">{tr('hyperOpenBot.connections.serverKey')}<Input name="token" required type="password" autoComplete="off" /></label>}{needsToken && !admin && <p>{tr('hyperOpenBot.connections.anAdministratorMustAddThisKey')}</p>}
      {addRefusal?.code === 'not-approved' && addRefusal.canApprove && admin && <Button type="button" variant="outline" disabled={disabled} onClick={() => void action(async () => { const controls = await hyperOpenBotRequest<{ settings: { mcpAllowlist: { enabled: boolean; servers: string[] } } }>('/api/admin/enterprise'); await hyperOpenBotRequest('/api/admin/enterprise/settings/mcpAllowlist', 'PUT', { value: { ...controls.settings.mcpAllowlist, servers: [...new Set([...controls.settings.mcpAllowlist.servers, address.trim()])] } }); setAddRefusal(undefined); setNotice(tr('hyperOpenBot.connections.addressApproved')); })}>{tr('hyperOpenBot.connections.approveThisAddress')}</Button>}
      <Button type="submit" disabled={disabled || !title.trim() || !address.trim()}>{busy ? 'Adding…' : tr('hyperOpenBot.connections.addServer')}</Button>
    </form> : row ? <div className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4">
      <p className="text-sm text-muted-foreground">{row.summary}</p><p className="text-sm font-medium">{hyperConnectionStateLabel(row.state, tr)}</p>
      {row.server?.lastError && <p role="alert" className="text-sm text-destructive">{tr('hyperOpenBot.connections.toolRefreshFailed')}</p>}
      {row.server && <p className="break-all font-mono text-xs text-muted-foreground">{row.server.url}</p>}
      <div className="flex flex-wrap gap-2">
        {!row.server && row.app && <Button disabled={disabled} onClick={() => void action(async () => { if (row.app?.auth === 'deployment-bearer' || row.app?.perInstance) { setConfigureCurated(true); return; } await hyperOpenBotRequest('/api/plugins/servers', 'POST', { key: row.key }); setNotice(tr('hyperOpenBot.connections.appAdded')); })}>{tr('hyperOpenBot.connections.addApp')}</Button>}
        {row.server && (admin || (row.server.accountMode !== 'shared' && !row.server.sharedOnly)) && row.state !== 'On' && <Button disabled={disabled} onClick={() => void action(() => connect(row.key))}>{row.state === 'Connected' ? tr('hyperOpenBot.connections.connectAgain') : tr('hyperOpenBot.access.connectAccount')}</Button>}
        {row.connections.some(c => c.holder !== 'deployment' && c.checkable) && <Button variant="outline" disabled={disabled} onClick={() => void action(async () => { await hyperOpenBotRequest(`${hyperServerPath(row.key)}/connection/recheck`, 'POST'); setNotice(tr('hyperOpenBot.connections.connectionChecked')); })}>{tr('hyperOpenBot.access.checkConnection')}</Button>}
        {row.connections.some(c => c.holder !== 'deployment' || admin) && <Button variant="destructive" disabled={disabled} onClick={() => void action(async () => { setSiblings(await details.hyperConnectionSiblings(row.key)); setDisconnecting(row.key); })}>{tr('hyperOpenBot.browser.disconnect')}</Button>}
        {(row.server?.docsUrl || row.app?.docsUrl) && <Button variant="outline" disabled={disabled} onClick={() => void action(async () => { await window.hypertask.shell.openExternal(hyperAuthorizationUrl((row.server?.docsUrl || row.app?.docsUrl)!)); })}><ExternalLink />{tr('hyperOpenBot.connections.documentation')}</Button>}
      </div>
      {disconnecting === row.key && <div className="flex flex-wrap items-center gap-3 rounded-lg bg-muted p-3"><p className="text-sm">{tr('hyperOpenBot.connections.disconnectThisAccountAtTheProvider')}{siblings?.siblings.length ? tr('hyperOpenBot.connections.alsoDisconnects', { namedArgs: { accounts: siblings.siblings.join(', ') } }) : ''}{siblings?.unanswered ? ` ${siblings.unanswered} apps could not be checked.` : ''}</p><Button variant="destructive" disabled={disabled} onClick={() => void action(async () => { await hyperOpenBotRequest(`${hyperServerPath(row.key)}/connection`, 'DELETE'); setDisconnecting(null); })}>{tr('hyperOpenBot.connections.confirmDisconnect')}</Button><Button variant="outline" disabled={disabled} onClick={() => setDisconnecting(null)}>{tr('hyperOpenBot.browser.cancel')}</Button></div>}
      {admin && row.server && row.app?.auth === 'deployment-bearer' && <Button disabled={disabled} variant="outline" onClick={() => setConfigureCurated(true)}>{tr('hyperOpenBot.connections.updateAccessToken')}</Button>}
      {configureCurated && row.app && <HyperConnectionSecrets key={`curated-${row.key}`} busy={busy} fields={[...(row.app.perInstance ? [{ name: 'instanceHost', label: tr('hyperOpenBot.connections.instanceHostname'), help: tr('hyperOpenBot.connections.instanceHostnameHelp'), required: true, secret: false }] : []), ...(row.app.auth === 'deployment-bearer' ? [{ name: 'token', label: tr('hyperOpenBot.connections.accessToken'), help: savedCredential?.key === row.key ? tr('hyperOpenBot.connections.reuseCredential') : tr('hyperOpenBot.connections.vaultCredentialHelp'), required: savedCredential?.key !== row.key, secret: true }] : [])]} onCancel={() => setConfigureCurated(false)} onSubmit={values => action(async () => {
        try {
          let credentialId = savedCredential?.key === row.key ? savedCredential.id : undefined;
          if (values.token) { credentialId = await hyperStoreMcpToken(row.key, values.token); if (credentialId) setSavedCredential({ key: row.key, id: credentialId }); }
          await hyperOpenBotRequest('/api/plugins/servers', 'POST', { key: row.key, ...(values.instanceHost ? { instanceHost: values.instanceHost } : {}), ...(credentialId ? { credentialId } : {}) }); setConfigureCurated(false); setSavedCredential(undefined);
        } finally { for (const key of Object.keys(values)) delete values[key]; }
      })} />}
      {fields?.id === row.key && <div className="space-y-2">{fields.guide && <p>{fields.guide.steps}</p>}<HyperConnectionSecrets fields={fields.fields} busy={busy} onCancel={() => setFields(undefined)} onSubmit={values => action(async () => { const result = await details.hyperConnectFields(row.key, values); setFields(undefined); setNotice(result.verified ? tr('hyperOpenBot.connections.accountChecked') : result.probe ? tr('hyperOpenBot.connections.accountKeyFailed') : tr('hyperOpenBot.connections.accountCheckUnavailable')); })} /></div>}
      {row.server?.authScheme && (row.server.accountMode !== 'shared' || admin) && <Button variant="outline" disabled={disabled} onClick={() => void action(async () => { const result = await details.hyperConfirmConnection(row.key); setNotice(result.connected ? tr('hyperOpenBot.connections.connectionConfirmedByTheProvider') : tr('hyperOpenBot.connections.theProviderHasNotConfirmedThis')); })}>{tr('hyperOpenBot.connections.checkSignInCompletion')}</Button>}
      {accounts && <div className="space-y-3"><h2>{tr('hyperOpenBot.connections.accounts')}</h2>{accounts.accounts.map(account => <div key={account.id} className="rounded-lg border border-border p-3"><p>{account.label}{account.isDefault ? tr('hyperOpenBot.connections.defaultAccountSuffix') : ''}{account.connectedAt ? ` · ${new Date(account.connectedAt).toLocaleString(locale)}` : ''}</p><Button disabled={disabled || account.isDefault} variant="outline" onClick={() => void action(async () => { await details.hyperAccountDefault(row.key, account.id); })}>{tr('hyperOpenBot.connections.makeDefault')}</Button><Button disabled={disabled} variant="destructive" onClick={() => setDisconnectAccount(account.id)}>{tr('hyperOpenBot.connections.disconnectAccount')}</Button></div>)}{accounts.canAddAnother && <Button disabled={disabled} onClick={() => void action(() => connect(row.key, true))}>{tr('hyperOpenBot.connections.connectAnotherAccount')}</Button>}{disconnectAccount && <div role="alertdialog" aria-label={tr('hyperOpenBot.connections.disconnectAccount')}><p>{tr('hyperOpenBot.connections.disconnectThisAccountAndKeepThe')}</p><Button disabled={disabled} variant="destructive" onClick={() => void action(async () => { await details.hyperDisconnectAccount(row.key, disconnectAccount); setDisconnectAccount(undefined); })}>{tr('hyperOpenBot.connections.confirmDisconnectAccount')}</Button><Button disabled={disabled} variant="outline" onClick={() => setDisconnectAccount(undefined)}>{tr('hyperOpenBot.browser.cancel')}</Button></div>}</div>}
      {admin && <HyperAppAccessRequests app={row.key} busy={disabled} run={action} />}
      {admin && row.server && <HyperSharedAccessRequests serverId={row.key} busy={disabled} run={action} />}
      {admin && row.server && <div className="space-y-3"><h2>{tr('hyperOpenBot.connections.accountAndAccessSettings')}</h2><p>{row.server.accountMode === 'shared' ? tr('hyperOpenBot.connections.sharedAccountHelp') : tr('hyperOpenBot.connections.personalAccountHelp')}</p><Button disabled={disabled} variant="outline" onClick={() => void action(async () => setMode((await details.hyperPreviewMode(row.key, row.server?.accountMode === 'shared' ? 'personal' : 'shared')).preview))}>{tr('hyperOpenBot.connections.modeSwitch', { namedArgs: { mode: tr(row.server.accountMode === 'shared' ? 'hyperOpenBot.connections.personal' : 'hyperOpenBot.connections.shared') } })}</Button><label className="block">{tr('hyperOpenBot.connections.whoMayGiveThisAppTo')}<select disabled={disabled} value={row.server.ownerGrants ?? 'admin'} onChange={e => void action(async () => { await details.hyperOwnerGrants(row.key, e.target.value as 'any' | 'admin'); })}><option value="any">{tr('hyperOpenBot.connections.anyBotOwner')}</option><option value="admin">{tr('hyperOpenBot.connections.adminsOnly')}</option></select></label>{mode && <div role="alertdialog" aria-label={tr('hyperOpenBot.connections.switchAccountMode')} className="space-y-3 rounded-lg border border-border p-4"><p>{tr('hyperOpenBot.connections.modeWarning', { namedArgs: { mode: tr(mode.mode === 'shared' ? 'hyperOpenBot.connections.shared' : 'hyperOpenBot.connections.personal'), holder: tr(`hyperOpenBot.connections.holder.${mode.wouldRevoke.holder}`), count: new Intl.NumberFormat(locale).format(mode.wouldRevoke.count) } })}</p>{mode.bots.map((bot, index) => <div key={bot.botId}><p>{bot.botId}</p><HyperSharedApprovalFields disabled={busy} value={bot.exposure} onChange={value => setMode({ ...mode, bots: mode.bots.map((item, i) => i === index ? { ...item, exposure: value } : item) })} /></div>)}<Button disabled={disabled || mode.bots.some(b => b.exposure.audience === 'people' && !b.exposure.members.length)} variant="destructive" onClick={() => void action(async () => { await details.hyperCommitMode(row.key, mode); setMode(undefined); })}>{tr('hyperOpenBot.connections.confirmSwitch')}</Button><Button disabled={disabled} variant="outline" onClick={() => setMode(undefined)}>{tr('hyperOpenBot.browser.cancel')}</Button></div>}
      {row.server.dynamicClient === false && <HyperConnectionSecrets key={`oauth-${row.key}`} busy={busy} fields={[{ name: 'clientId', label: tr('hyperOpenBot.connections.oAuthClientID'), help: tr('hyperOpenBot.connections.oauthClientHelp'), required: true, secret: false }, { name: 'clientSecret', label: tr('hyperOpenBot.connections.oAuthClientSecret'), help: tr('hyperOpenBot.connections.oauthSecretHelp'), required: true, secret: true }]} onCancel={() => setNotice(tr('hyperOpenBot.connections.credentialCancelled'))} onSubmit={values => action(async () => { try { await details.hyperRegisterOAuth(row.key, values.clientId, values.clientSecret); } finally { for (const key of Object.keys(values)) delete values[key]; } })} />}</div>}
      {row.server?.skippedTools?.length ? <p role="alert">{tr('hyperOpenBot.connections.toolRefreshSkippedNames') + ' '}{row.server.skippedTools.join(', ')}{tr('hyperOpenBot.connections.otherToolsWereSaved')}</p> : null}
      {row.server && <HyperPluginGrants server={row.server} busy={disabled} selection={nested} navigate={navigate} run={action} callbackAllowed={row.callbackAllowed} admin={admin} />}
      {row.connections.map((c, i) => <div key={i} className="rounded-md bg-muted p-3 text-xs"><p>{c.holder === 'deployment' ? tr('hyperOpenBot.connections.teamAccount') : tr('hyperOpenBot.connections.yourAccount')}{c.displayName ? ` · ${c.displayName}` : ''}</p>{c.scope && <p className="mt-1 break-all text-muted-foreground">{tr('hyperOpenBot.connections.grantedScopes') + ' '}{c.scope}</p>}{c.connectedAt && <p className="mt-1 text-muted-foreground">{tr('hyperOpenBot.connections.connected') + ' '}{c.connectedAt}</p>}</div>)}
      {admin && row.server && row.key !== 'routines' && <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={disabled} onClick={() => void action(async () => { await hyperOpenBotRequest(`${hyperServerPath(row.key)}/refresh`, 'POST', {}); })}>{tr('hyperOpenBot.connections.refreshTools')}</Button><Button variant="destructive" disabled={disabled} onClick={() => setRemoving(true)}>{tr('hyperOpenBot.connections.removeApp')}</Button></div>}
      {admin && removing && <div role="alertdialog" aria-label={tr('hyperOpenBot.connections.removeApp')} className="space-y-3 rounded-lg bg-muted p-3"><p>{tr('hyperOpenBot.connections.removeThisAppAndItsGrants')}</p><Button disabled={disabled} variant="destructive" onClick={() => void action(async () => { await hyperOpenBotRequest(hyperServerPath(row.key), 'DELETE'); setRemoving(false); setSelected(null); })}>{tr('hyperOpenBot.connections.confirmRemoval')}</Button><Button disabled={disabled} variant="outline" onClick={() => setRemoving(false)}>{tr('hyperOpenBot.browser.cancel')}</Button></div>}
      <h2 className="text-sm font-medium">{tr('hyperOpenBot.connections.tools')}</h2>
      {row.server?.tools.length ? <ul className="divide-y divide-border">{row.server.tools.map(tool => <li key={tool.name} className="py-3"><p className="text-sm font-medium">{tool.name}</p><p className="text-xs text-muted-foreground">{tool.description}</p>{tool.effect && <p className="text-xs text-muted-foreground">{tool.effect}</p>}</li>)}</ul> : <p className="text-sm text-muted-foreground">{tr('hyperOpenBot.connections.noToolsReportedByTheService')}</p>}
    </div> : !loading && !error && <>
      <Input aria-label={tr('hyperOpenBot.connections.searchConnections')} placeholder={tr('hyperOpenBot.connections.searchConnections')} value={search} onChange={e => setSearch(e.target.value)} />
      {(['yourApps', 'availableApps'] as const).map(section => { const matching = rows.filter(r => (section === 'availableApps' ? r.state === 'Available' : r.state !== 'Available') && `${r.title} ${r.summary}`.toLowerCase().includes(search.toLowerCase())); return <div key={section}><h2 className="mb-3 text-sm font-medium">{tr(`hyperOpenBot.connections.${section}`)}</h2>{matching.length ? <div className="grid gap-3 md:grid-cols-2">{matching.map(item => <button type="button" key={item.key} className="flex flex-col gap-2 rounded-lg border border-border bg-card p-4 text-start transition-colors hover:bg-accent focus-visible:outline focus-visible:outline-ring" onClick={() => { navigate({ page: 'app', key: item.key }); }}><span dir="auto" className="text-sm font-medium">{item.title}</span><span dir="auto" className="text-xs text-muted-foreground">{item.summary}</span><span className="text-xs">{hyperConnectionStateLabel(item.state, tr)}</span></button>)}</div> : <p className="text-sm text-muted-foreground">{tr('hyperOpenBot.connections.noAppsToShow')}</p>}</div>; })}
    </>}
  </section>;
}
