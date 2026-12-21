import { useTr } from '@/i18n';
import { useEffect, useState } from 'react';
import type { HyperOutlookPresenceState, HyperOutlookStatus } from '@shared/api';
import { Button } from '@/components/ui/button';
import { SettingsGroup, SettingsPageHeader, SettingsRow, SettingsSection } from '@/components/app/settings-layout';
import { hyperOutlookClient } from '@/features/hyper-outlook/hyper-outlook-client';
import { hyperOutlookReasonText } from '@/features/hyper-outlook/HyperOutlookReason';
import { HyperSignatureSettingsPanel } from './HyperSignatureSettingsPanel';

export function useHyperOutlookConnection() {
  const { tr } = useTr();
  const [presence, setPresence] = useState<HyperOutlookPresenceState>();
  const [status, setStatus] = useState<HyperOutlookStatus>();
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const api = window.hypertask?.outlook;
    if (!api) {
      setChecking(false);
      setError(tr('hyperSettings.outlookSettings.theOutlookDesktopConnectionIsUnavailable'));
      return;
    }
    let request = 0;
    let active = true;
    let receivedPresence = false;
    async function check() {
      const current = ++request;
      setChecking(true);
      setError('');
      try {
        const next = await hyperOutlookClient.status();
        if (current === request) setStatus(next);
      } catch (failure) {
        if (current === request) {
          setStatus(undefined);
          setError(failure instanceof Error ? failure.message : tr('hyperSettings.outlookSettings.couldNotCheckOutlook'));
        }
      } finally {
        if (current === request) setChecking(false);
      }
    }
    const unsubscribe = api.onPresence(next => {
      receivedPresence = true;
      setPresence(next);
      if (next.running) void check();
      else {
        request++;
        setStatus(undefined);
        setError('');
        setChecking(false);
      }
    });
    void api.presence().then(result => {
      if (active && !receivedPresence && result.ok) setPresence(result.value);
    }).catch(() => {});
    void check();
    return () => { active = false; request++; unsubscribe(); };
  }, [revision]);

  const label = checking ? tr('hyperSettings.outlookSettings.checking') : status?.available ? tr('hyperSettings.outlookSettings.connected')
    : presence?.installed && !presence.running ? tr('hyperSettings.outlookSettings.closed') : tr('hyperSettings.outlookSettings.unavailable');
  return { label, status, presence, checking, error, refresh: () => setRevision(value => value + 1) };
}

export function HyperOutlookSettings() {
  const { tr } = useTr();
  const { label, status, presence, checking, error, refresh } = useHyperOutlookConnection();
  const [opening, setOpening] = useState(false);
  const [launchError, setLaunchError] = useState('');

  async function openOutlook() {
    setOpening(true);
    setLaunchError('');
    try {
      const result = await window.hypertask.outlook.launch();
      if (!result.ok) throw new Error(result.message);
      refresh();
    } catch (failure) {
      setLaunchError(failure instanceof Error ? failure.message : tr('hyperSettings.outlookSettings.openFailed'));
    } finally {
      setOpening(false);
    }
  }

  return <>
    <SettingsPageHeader title="Microsoft Outlook" description={tr('hyperSettings.outlookSettings.hypertaskUsesTheActiveProfileIn')} />
    <SettingsSection><SettingsGroup>
      <SettingsRow label={tr('hyperSettings.outlookSettings.desktopConnection')} description={<span role="status" className="break-words">{label}{status?.available && (status.email || status.userName) ? ` · ${status.email || status.userName}` : ''}</span>}>
        {!status?.available && !checking && <p className="text-sm text-muted-foreground">{(status?.reason && hyperOutlookReasonText(status.reason, tr)) || tr('hyperSettings.outlookSettings.openClassicOutlookAndSignIn')}</p>}
        <div className="flex flex-wrap gap-2">
          {!status?.available && presence?.installed && <Button size="sm" disabled={opening} onClick={() => void openOutlook()}>{opening ? tr('hyperSettings.outlookSettings.openingOutlook') : tr('hyperSettings.outlookSettings.openOutlook')}</Button>}
          <Button size="sm" variant="outline" disabled={checking || opening} onClick={() => { setLaunchError(''); refresh(); }}>{tr('hyperSettings.outlookSettings.checkConnection')}</Button>
        </div>
        {(error || launchError) && <p role="alert" className="break-words text-sm text-destructive">{hyperOutlookReasonText(launchError || error, tr)}</p>}
      </SettingsRow>
    </SettingsGroup></SettingsSection>
    <HyperSignatureSettingsPanel key={status?.email} connected={!!status?.available} checking={checking} />
  </>;
}
