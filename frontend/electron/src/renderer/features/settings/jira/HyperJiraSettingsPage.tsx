import { useTr } from '@/i18n';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { SettingsPageHeader, SettingsSection, SettingsGroup, SettingsRow } from '@/components/app/settings-layout';
import { getHyperJiraStore } from '@/features/jira/logic/HyperJiraRegistry';
import { formatHyperJiraRelative, HyperJiraError } from '@/features/jira/ui/jira-ui';
import { HyperJiraSettingsDialog } from '@/features/jira/ui/dialogs/JiraSettingsDialog';

export function useHyperJiraConnection(userId: string) {
  const { tr } = useTr();
  const store = getHyperJiraStore(userId);
  useEffect(() => { void store.getState().load(false); }, [store]);
  const loading = store(s => s.isLoading);
  const config = store(s => s.config);
  const configured = store(s => s.isConfigured);
  const hasCredentials = store(s => s.hasCredentials);
  const error = store(s => s.error);
  const lastSync = store(s => s.snapshot.lastSuccessAt);
  const syncError = store(s => s.snapshot.lastError);
  const label = loading ? tr('hyperSettings.jiraSettingsPage.checking') : !configured ? (error ? tr('hyperSettings.jiraSettingsPage.unavailable') : tr('hyperSettings.jiraSettingsPage.notConfigured'))
    : !hasCredentials ? tr('hyperSettings.jiraSettingsPage.credentialsNeeded') : syncError || error?.kind === 'auth' ? tr('hyperSettings.jiraSettingsPage.syncNeedsAttention') : lastSync ? tr('hyperSettings.jiraSettingsPage.connected') : tr('hyperSettings.jiraSettingsPage.configured');
  return { store, loading, config, hasCredentials, label, error, lastSync, syncError };
}

export function HyperJiraSettingsPage({ userId }: { userId: string }) {
  const { tr } = useTr();
  const { store, loading, config, hasCredentials, label, error, lastSync, syncError } = useHyperJiraConnection(userId);
  const enabled = store(s => s.kanbanEnabled);
  const syncing = store(s => s.isSyncing);
  const canSync = store(s => s.canSync);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  async function disconnect() {
    setBusy(true);
    try { await store.getState().forgetCredentials(); setConfirm(false); }
    catch { /* The store exposes the error. */ }
    finally { setBusy(false); }
  }

  return <>
    <SettingsPageHeader title="Jira" description={tr('hyperSettings.jiraSettingsPage.connectAJiraProjectToSync')} />
    <SettingsSection><SettingsGroup>
      <SettingsRow label={tr('hyperSettings.jiraSettingsPage.projectConnection')} description={<span role="status" className="break-words">{label}{config?.projectKey ? ` · ${config.projectKey}` : ''}{lastSync ? tr('hyperSettings.jiraSettingsPage.lastSyncedValue', { namedArgs: { value: String(formatHyperJiraRelative(lastSync)) } }) : ''}</span>}>
        {config?.baseUrl && !editing && <p className="break-all text-xs text-muted-foreground">{config.baseUrl}</p>}
        {editing ? <HyperJiraSettingsDialog store={store} inline onClose={() => setEditing(false)} /> : <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={loading || busy || confirm} onClick={() => setEditing(true)}>{hasCredentials ? tr('hyperSettings.jiraSettingsPage.editConnection') : tr('hyperSettings.jiraSettingsPage.connectJira')}</Button>
          {hasCredentials && <>
            <Button size="sm" variant="outline" disabled={!canSync || busy || confirm} onClick={() => void store.getState().sync(!lastSync)}>{syncing ? tr('hyperSettings.jiraSettingsPage.syncing') : tr('hyperSettings.jiraSettingsPage.syncNow')}</Button>
            <Button size="sm" variant="ghost" disabled={syncing || busy || confirm} onClick={() => setConfirm(true)}>{tr('hyperSettings.jiraSettingsPage.disconnect')}</Button>
          </>}
        </div>}
        {confirm && <div className="space-y-2" role="group" aria-label={tr('hyperSettings.jiraSettingsPage.disconnectJira')}>
          <p className="text-sm text-muted-foreground">{tr('hyperSettings.jiraSettingsPage.removeTheSavedCredentialsAndStop')}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="destructive" disabled={busy || syncing} onClick={() => void disconnect()}>{busy ? tr('hyperSettings.jiraSettingsPage.disconnecting') : tr('hyperSettings.jiraSettingsPage.disconnectJira')}</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(false)}>{tr('button.cancel')}</Button>
          </div>
        </div>}
      </SettingsRow>
      <SettingsRow label={tr('hyperSettings.jiraSettingsPage.addJiraIssuesToHyperKanban')}
        description={tr('hyperSettings.jiraSettingsPage.newAndUpdatedIssuesFromJira')}
        control={<Switch aria-label={tr('hyperSettings.jiraSettingsPage.addJiraIssuesToHyperKanban')} checked={enabled} disabled={loading} onCheckedChange={value => void store.getState().setKanbanEnabled(value)} />} />
    </SettingsGroup>
    {error ? <HyperJiraError error={error} /> : hasCredentials && syncError ? <p role="alert" className="text-sm text-destructive">{syncError}</p> : null}
    </SettingsSection>
  </>;
}
