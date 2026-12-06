import { useTr } from '@/i18n';
import { useId, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { JiraAuthType, JiraConfig, JiraCredentials, asJiraException, type JiraException } from '../..';
import { HyperJiraError, HyperJiraField, HyperJiraIconButton, HyperJiraModal, HyperJiraNotice, type HyperJiraStoreHook } from '../jira-ui';

export function HyperJiraSettingsDialog({ store, onClose, inline }: { store: HyperJiraStoreHook; onClose: () => void; inline?: boolean }) {
  const [initial] = useState(() => store.getState());
  return <HyperJiraSettingsForm config={initial.config} hasCredentials={initial.hasCredentials} credentialsPersist={initial.credentialsPersist} actions={store.getState()} onClose={onClose} inline={inline} />;
}

export function HyperJiraSettingsForm({ config, hasCredentials, credentialsPersist, actions, onClose, inline = false }: {
  config: JiraConfig | null; hasCredentials: boolean; credentialsPersist: boolean;
  actions: Pick<ReturnType<HyperJiraStoreHook['getState']>, 'testConnection' | 'saveSettings'>; onClose: () => void; inline?: boolean;
}) {
  const { tr } = useTr();
  const id = useId();
  const suggested = JiraConfig.fromUserUrl('https://jira.example.com/projects/DEMO/');
  const [url, setUrl] = useState(config?.baseUrl || suggested.baseUrl);
  const [project, setProject] = useState(config?.projectKey || suggested.projectKey);
  const [authType, setAuthType] = useState(config?.authType ?? JiraAuthType.personalAccessToken);
  const [username, setUsername] = useState(config?.username ?? '');
  const [secret, setSecret] = useState('');
  const [visible, setVisible] = useState(false);
  const [jql, setJql] = useState(config?.customJql ?? '');
  const [viewId, setViewId] = useState(config?.databaseViewId ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<JiraException | null>(null);
  const basic = authType === JiraAuthType.basic;
  const control = (name: string) => ({ id: id + name, 'aria-invalid': !!errors[name], 'aria-describedby': errors[name] || name === 'url' || name === 'secret' ? id + name + '-help' : undefined });
  function buildConfig() {
    const parsed = JiraConfig.parseJiraUrl(url);
    const key = project.trim().toUpperCase() || parsed.projectKey || '';
    const nextErrors: Record<string, string> = {};
    if (!parsed.baseUrl) nextErrors.url = tr('hyperJira.settingsDialog.invalidUrl');
    if (!key) nextErrors.project = tr('hyperJira.settingsDialog.missingProject');
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return null;
    return (config ?? suggested).copyWith({ baseUrl: parsed.baseUrl, projectKey: key, authType, username: basic ? username.trim() : '', customJql: jql.trim(), databaseViewId: viewId.trim() });
  }
  function credentials() { return secret.trim() ? new JiraCredentials({ secret: secret.trim(), username: basic ? username.trim() : '' }) : null; }
  async function test() {
    const next = buildConfig(); if (!next) return;
    setTesting(true); setResult(null); setError(null);
    try {
      const { user, project: connectedProject } = await actions.testConnection(next, credentials());
      setResult(tr('hyperJira.settingsDialog.connectedAs', { namedArgs: { user: user.displayName || user.name, project: connectedProject.key, name: connectedProject.name } }));
    } catch (e) { setError(asJiraException(e)); } finally { setTesting(false); }
  }
  async function save() {
    const next = buildConfig(); if (!next) return;
    const value = credentials();
    const keepsSecret = hasCredentials && config?.scopeId === next.scopeId && config.authType === next.authType && config.username === next.username;
    if (!value && !keepsSecret) { setErrors({ secret: tr('hyperJira.settingsDialog.missingToken') }); return; }
    if (basic && !next.username) { setErrors({ secret: tr('hyperJira.settingsDialog.missingUsername') }); return; }
    setSaving(true);
    try { await actions.saveSettings(next, value); }
    finally { setSaving(false); }
    onClose();
  }
  const footer = <>
    <Button type="button" variant="outline" className="sm:me-auto" disabled={testing || saving} onClick={() => void test()}>{testing ? tr('hyperJira.settingsDialog.testing') : tr('hyperJira.settingsDialog.testConnection')}</Button>
    <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{tr('button.cancel')}</Button>
    <Button type="submit" disabled={testing || saving} form={id + '-form'}>{saving ? tr('hyperJira.settingsDialog.savingAndSyncing') : tr('button.save')}</Button>
  </>;
  const form = <form id={id + '-form'} onSubmit={event => { event.preventDefault(); if (!testing && !saving) void save(); }}>
    <fieldset disabled={saving} className="flex min-w-0 flex-col gap-4">
      <HyperJiraField id={id + 'url'} label={tr('hyperJira.settingsDialog.jiraUrl')} required error={errors.url} helper={tr('hyperJira.settingsDialog.serverHelp')}>
        <Input {...control('url')} dir="ltr" data-testid="jira-settings-url" className="font-mono text-xs" placeholder="https://jira.example.com/projects/KEY" value={url} onChange={event => { const value = event.target.value; setUrl(value); if (!project.trim()) setProject(JiraConfig.parseJiraUrl(value).projectKey ?? ''); }} />
      </HyperJiraField>
      <HyperJiraField id={id + 'project'} label={tr('hyperJira.settingsDialog.projectKey')} required error={errors.project}>
        <Input {...control('project')} dir="ltr" data-testid="jira-settings-project" placeholder="DEMO" value={project} onChange={event => setProject(event.target.value)} />
      </HyperJiraField>
      <HyperJiraField id={id + 'auth'} label={tr('hyperJira.settingsDialog.authentication')}>
        <ToggleGroup id={id + 'auth'} aria-labelledby={id + 'auth-label'} variant="outline" className="flex-wrap" value={[authType]} onValueChange={values => { const value = values[0]; if (value) setAuthType(value as JiraAuthType); }}>
          {Object.values(JiraAuthType).map(type => <ToggleGroupItem key={type} value={type} className="h-auto whitespace-normal py-2 text-xs">{tr(`hyperJira.auth.${type}`)}</ToggleGroupItem>)}
        </ToggleGroup>
      </HyperJiraField>
      {basic && <HyperJiraField id={id + 'username'} label={tr('hyperJira.settingsDialog.username')} required><Input id={id + 'username'} autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} /></HyperJiraField>}
      <HyperJiraField id={id + 'secret'} label={basic ? tr('hyperJira.settingsDialog.passwordOrToken') : tr('hyperJira.settingsDialog.personalAccessToken')} required={!hasCredentials} error={errors.secret} helper={[hasCredentials ? tr('hyperJira.settingsDialog.keepSecret') : '', credentialsPersist ? tr('hyperJira.settingsDialog.secretSecure') : tr('hyperJira.settingsDialog.secretTemporary'), tr('hyperJira.settingsDialog.secretDestination')].filter(Boolean).join(' ')}>
        <InputGroup><InputGroupInput {...control('secret')} dir="ltr" data-testid="jira-settings-secret" type={visible ? 'text' : 'password'} autoComplete="current-password" placeholder={hasCredentials ? '••••••••' : undefined} value={secret} onChange={event => setSecret(event.target.value)} />
          <InputGroupAddon align="inline-end"><HyperJiraIconButton label={visible ? tr('hyperJira.settingsDialog.hidePassword') : tr('hyperJira.settingsDialog.showPassword')} size="icon-xs" aria-pressed={visible} onClick={() => setVisible(value => !value)}>{visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}</HyperJiraIconButton></InputGroupAddon>
        </InputGroup>
      </HyperJiraField>
      <HyperJiraField id={id + 'jql'} label={tr('hyperJira.settingsDialog.customJqlOptional')} helper={tr('hyperJira.settingsDialog.jqlHelp')}>
        <Textarea id={id + 'jql'} dir="ltr" aria-describedby={id + 'jql-help'} className="font-mono text-xs" value={jql} onChange={event => setJql(event.target.value)} />
      </HyperJiraField>
      <HyperJiraField id={id + 'database'} label={tr('hyperJira.settingsDialog.mirrorIntoHypertaskDatabaseOptional')} helper={tr('hyperJira.settingsDialog.databaseHelp')}>
        <Input id={id + 'database'} dir="ltr" aria-describedby={id + 'database-help'} className="font-mono text-xs" value={viewId} onChange={event => setViewId(event.target.value)} />
      </HyperJiraField>
      {result && <HyperJiraNotice variant="success" message={result} />}
      {error && <HyperJiraError error={error} />}
    </fieldset>
  </form>;
  return inline ? <div className="flex flex-col gap-4">{form}<div className="flex flex-wrap gap-2">{footer}</div></div>
    : <HyperJiraModal title={tr('hyperJira.settingsDialog.jiraConnection')} onClose={onClose} footer={footer}>{form}</HyperJiraModal>;
}
export { HyperJiraSettingsDialog as JiraSettingsDialog };
