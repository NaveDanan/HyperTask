import { useTr } from '@/i18n';
import { lazy, Suspense, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, Globe, Mail, Mic, Newspaper, Plug, Server, ShieldCheck, Sparkles, SquareCheckBig } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SettingsGroup, SettingsPageHeader, SettingsSection } from '@/components/app/settings-layout';
import { HyperEntraSettings } from '@/features/hyper-entra/HyperEntraSettings';
import { HyperServiceStatus, useHyperOpenBotService } from '@/features/hyper-openbot/HyperServiceStatus';
import { VoiceSettingsPanel } from '@/features/hyper-voice/settings/VoiceSettingsPanel';
import { AIPage } from '../ai/AIPage';
import { SelfHostedSettingsView } from '../SelfHostedSettingsView';
import { HyperJiraSettingsPage, useHyperJiraConnection } from '../jira/HyperJiraSettingsPage';
import type { SettingsPageProps } from '../page-props';
import { SettingsPage, settingsDialogActions, useSettingsDialogStore, type HyperConnectionPage } from '../settings-dialog-store';
import { HyperOutlookSettings, useHyperOutlookConnection } from './HyperOutlookSettings';
import { HyperNewsletterSettings } from './HyperNewsletterSettings';

const HyperOpenBotApps = lazy(() => import('@/features/hyper-openbot/connections/HyperConnectionsPanel')
  .then(module => ({ default: module.HyperConnectionsPanel })));
const HyperConnectedBrowsers = lazy(() => import('@/features/hyper-openbot/computer-browser/HyperBrowsersSection'));

const connections = {
  outlook: { title: 'Microsoft Outlook', icon: Mail, description: 'hyperSettings.connectionsPage.calendarAndMailFromClassicOutlook' },
  jira: { title: 'Jira', icon: SquareCheckBig, description: 'hyperSettings.connectionsPage.syncJiraToHyperKanbanAnd' },
  newsletter: { title: 'Newsletter', icon: Newspaper, description: 'hyperSettings.connectionsPage.connectHyperBotToNewslettersAnd' },
  ai: { title: 'hyperSettings.connectionsPage.aiEndpoint', icon: Sparkles, description: 'hyperSettings.connectionsPage.openaiCompatibleApiCredentialsAndModels' },
  entra: { title: 'Microsoft Entra ID', icon: ShieldCheck, description: 'hyperSettings.connectionsPage.setUpCompanySignIn' },
  openbot: { title: 'hyperSettings.connectionsPage.openbotApps', icon: Plug, description: 'hyperSettings.connectionsPage.manageAccountsAndAppAccessOn' },
  browsers: { title: 'hyperSettings.connectionsPage.connectedBrowsers', icon: Globe, description: 'hyperSettings.connectionsPage.viewAndDisconnectBrowsersPairedWith' },
  voice: { title: 'hyperSettings.connectionsPage.voiceProviders', icon: Mic, description: 'hyperSettings.connectionsPage.chooseATranscriptionProviderAndManage' },
  server: { title: 'hyperSettings.connectionsPage.storageServer', icon: Server, description: 'hyperSettings.connectionsPage.chooseLocalStorageOrConnectA' },
} satisfies Record<HyperConnectionPage, { title: string; icon: typeof Plug; description: string }>;

function ConnectionRow({ id, status }: { id: HyperConnectionPage; status?: string }) {
  const { tr } = useTr();
  const { title, icon: Icon, description } = connections[id];
  return <Button type="button" variant="ghost" className="h-auto w-full justify-start gap-3 whitespace-normal rounded-none px-3 py-2 text-start first:rounded-t-lg last:rounded-b-lg sm:px-4"
    onClick={() => settingsDialogActions.setSelectedPage(`connections/${id}`)}>
    <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    <span className="min-w-0 flex-1">
      <span className="block text-sm font-medium text-foreground">{tr(title)}</span>
      <span className="block text-xs font-normal leading-relaxed text-muted-foreground">{tr(description)}</span>
      {status && <span role="status" className="mt-1 block break-words text-xs font-medium">{status}</span>}
    </span>
    <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground hyper-mirror-icon" />
  </Button>;
}

function ConnectionsOverview({ userId }: { userId: string }) {
  const { tr } = useTr();
  const outlook = useHyperOutlookConnection();
  const jira = useHyperJiraConnection(userId);
  const account = outlook.status?.email || outlook.status?.userName;
  return <>
    <SettingsPageHeader title={tr('hyperSettings.navigation.connections')} description={tr('hyperSettings.connectionsPage.manageTheServicesAndAccountsHypertask')} />
    <SettingsSection><SettingsGroup>
      <ConnectionRow id="outlook" status={outlook.status?.available && account ? `${outlook.label} · ${account}` : outlook.label} />
      <ConnectionRow id="jira" status={jira.config?.projectKey ? `${jira.label} · ${jira.config.projectKey}` : jira.label} />
      <ConnectionRow id="newsletter" />
      <ConnectionRow id="openbot" />
      <ConnectionRow id="browsers" />
      <ConnectionRow id="ai" />
      <ConnectionRow id="voice" />
      <ConnectionRow id="entra" />
      <ConnectionRow id="server" />
    </SettingsGroup></SettingsSection>
  </>;
}

function OpenBotConnection({ title, children }: { title: string; children: ReactNode }) {
  const { tr } = useTr();
  const service = useHyperOpenBotService();
  return service.state.ready ? <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">{tr('hyperSettings.connectionsPage.loadingConnectionSettings')}</p>}>{children}</Suspense>
    : <><SettingsPageHeader title={title} /><HyperServiceStatus {...service} /></>;
}

function ConnectionDetails({ id, props }: { id: HyperConnectionPage; props: SettingsPageProps }) {
  const { tr } = useTr();
  switch (id) {
    case 'outlook': return <HyperOutlookSettings key={String(props.user.id)} />;
    case 'jira': return <HyperJiraSettingsPage userId={String(props.user.id)} />;
    case 'newsletter': return <HyperNewsletterSettings />;
    case 'ai': return <AIPage key={props.workspace?.workspaceId ?? ''} {...props} />;
    case 'entra': return <HyperEntraSettings />;
    case 'openbot': return <OpenBotConnection title={tr(connections.openbot.title)}><HyperOpenBotApps embedded /></OpenBotConnection>;
    case 'browsers': return <OpenBotConnection title={tr(connections.browsers.title)}><HyperConnectedBrowsers embedded /></OpenBotConnection>;
    case 'voice': return <>
      <SettingsPageHeader title={tr('hyperSettings.connectionsPage.voiceProviders')} />
      <VoiceSettingsPanel connectionsOnly />
    </>;
    case 'server': return <SelfHostedSettingsView restartApp={props.restartApp} showCompanySignIn={false} />;
  }
}

export function HyperConnectionsPage(props: SettingsPageProps) {
  const { tr } = useTr();
  const connection = useSettingsDialogStore(state => state.connection);
  if (!connection) return <ConnectionsOverview userId={String(props.user.id)} />;
  return <>
    <Button type="button" size="sm" variant="ghost" className="mb-4 -ms-2" onClick={() => settingsDialogActions.setSelectedPage(SettingsPage.connections)}>
      <ArrowLeft className="hyper-mirror-icon" />{tr('hyperSettings.connectionsPage.allConnections')}</Button>
    <ConnectionDetails key={connection} id={connection} props={props} />
  </>;
}
