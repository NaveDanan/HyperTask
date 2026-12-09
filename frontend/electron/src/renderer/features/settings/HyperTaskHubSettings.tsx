// Settings → Task Hub (M5 E5). Edits the same setup scope as the first-run sheet, through the shared form and
// sections, and adds write-back opt-ins (E1.2), ranking weights with a live preview, and privacy choices.
import { useTr } from '@/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import type { HyperHubRejectCode, HyperHubSetupScope, HyperHubWriteSource } from '@shared/HyperTaskHub';
import { SettingsGroup, SettingsPageHeader, SettingsRow, SettingsSection } from '@/components/app/settings-layout';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { getHyperJiraStore } from '@/features/jira/logic/HyperJiraRegistry';
import { HyperHubWeightsEditor } from '@/features/hyper-task-hub/settings/HyperHubWeightsEditor';
import { HyperHubAiConsentField, HyperHubAliasesField, HyperHubBotExcerptsField, HyperHubSourcesSection, HyperHubWeekFields } from '@/features/hyper-task-hub/setup/HyperHubSetupSections';
import { useHyperHubSetupForm } from '@/features/hyper-task-hub/setup/useHyperHubSetupForm';
import { HyperTaskHubClient } from '@/features/hyper-task-hub/state/HyperTaskHubClient';
import { useHyperTaskHub } from '@/features/hyper-task-hub/state/useHyperTaskHub';

const hyperHubSaveErrors: Partial<Record<HyperHubRejectCode, string>> = {
  'scope-changed': 'hyperSettings.taskHubSettings.scopeChanged',
  'revision-conflict': 'hyperSettings.taskHubSettings.revisionConflict',
  unavailable: 'hyperSettings.taskHubSettings.unavailable',
};

const hyperWriteBackRows: { source: HyperHubWriteSource; label: string; description: string }[] = [
  { source: 'jira', label: 'hyperSettings.taskHubSettings.allowStatusChangesInJira', description: 'hyperSettings.taskHubSettings.changeAnIssueSStatusFrom' },
  { source: 'newsletter', label: 'hyperSettings.taskHubSettings.allowStatusChangesInNewsletter', description: 'hyperSettings.taskHubSettings.changeTheStatusOfYourGantt' },
];

export function HyperTaskHubSettings({ userId }: { userId: string }) {
  const { tr } = useTr();
  const snapshot = useHyperTaskHub(s => s.snapshot);
  const [initial, setInitial] = useState<HyperHubSetupScope | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const loadOptions = useCallback(() => useHyperTaskHub.getState().getSetupOptions(), []);
  const defaultJiraProject = getHyperJiraStore(userId).getState().config?.projectKey;

  useEffect(() => {
    let cancelled = false;
    if (!useHyperTaskHub.getState().snapshot) void useHyperTaskHub.getState().load();
    void HyperTaskHubClient.getSetupScope().then(setup => { if (!cancelled) setInitial(setup.scope); }, () => {}).finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, []);

  const form = useHyperHubSetupForm({ active: loaded, initial, defaultJiraProject, loadOptions });
  const writeBack = snapshot?.settings.writeBack;
  // A setup changed elsewhere (a Hyper-Bot change the owner approved, another window) shows here unless the owner is
  // editing: the Hub restarts on every setup change, so its scope generation moves.
  const generation = snapshot?.scopeGeneration;
  const shownGeneration = useRef<number | undefined>(undefined);
  const reload = useCallback(() => {
    shownGeneration.current = useHyperTaskHub.getState().snapshot?.scopeGeneration;
    return HyperTaskHubClient.getSetupScope().then(setup => setup.scope);
  }, []);
  useEffect(() => {
    if (generation === undefined || !loaded) return;
    if (shownGeneration.current === undefined) { shownGeneration.current = generation; return; }
    if (generation === shownGeneration.current || form.dirty || saving) return;
    let cancelled = false;
    void reload().then(scope => { if (!cancelled) setInitial(scope); }, () => {});
    return () => { cancelled = true; };
  }, [generation, loaded, form.dirty, saving, reload]);
  // While the owner edits, a change from elsewhere is not loaded over the edits. Saving would silently undo it (and could
  // turn a consent back on), so the page says so and Save waits for a reload.
  const changedElsewhere = loaded && form.dirty && !saving && generation !== undefined && shownGeneration.current !== undefined && generation !== shownGeneration.current;
  const save = async () => {
    if (!form.canSave || saving) return;
    setSaving(true);
    try {
      const scope = await form.build();
      await useHyperTaskHub.getState().setSetupScope(scope);
      const failure = useHyperTaskHub.getState().error;
      if (failure) throw new Error(tr(hyperHubSaveErrors[failure as HyperHubRejectCode] ?? failure));
      setInitial(scope);
      // This page's own save is already shown.
      shownGeneration.current = useHyperTaskHub.getState().snapshot?.scopeGeneration;
      toast(tr('hyperSettings.taskHubSettings.taskHubSettingsSaved'));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tr('hyperSettings.taskHubSettings.couldNotSaveTaskHubSettings'));
    } finally { setSaving(false); }
  };

  return <div data-hyper-task-hub-settings className="flex flex-col">
    <SettingsPageHeader title="Task Hub" description={tr('hyperSettings.taskHubSettings.yourSourcesYourWorkingWeekHow')}
      actions={<>
        {form.dirty && <Button variant="ghost" size="sm" disabled={saving} onClick={() => { setLoaded(false); queueMicrotask(() => setLoaded(true)); }}>{tr('hyperSettings.taskHubSettings.discard')}</Button>}
        <Button size="sm" disabled={!loaded || !form.dirty || !form.canSave || saving || changedElsewhere} onClick={() => void save()}>{saving ? tr('hyperSettings.taskHubSettings.saving') : tr('hyperSettings.taskHubSettings.saveChanges')}</Button>
      </>} />
    {changedElsewhere && <div role="status" data-hyper-hub-changed-elsewhere className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm">
      <span className="min-w-0 flex-1">{tr('hyperSettings.taskHubSettings.changedElsewhere')}</span>
      <Button size="sm" variant="outline" onClick={() => void reload().then(setInitial, () => {})}>{tr('hyperSettings.taskHubSettings.reload')}</Button>
    </div>}
    {!loaded ? <div className="flex flex-col gap-3">{[0, 1, 2].map(id => <Skeleton key={id} className="h-24 w-full" />)}</div> : <>
      <SettingsSection title={tr('hyperSettings.taskHubSettings.sources')} description={tr('hyperSettings.taskHubSettings.whatCountsAsYoursChangingA')}>
        <div className="flex flex-col gap-5 rounded-lg border bg-card p-4"><HyperHubSourcesSection form={form} /></div>
      </SettingsSection>

      <SettingsSection title={tr('hyperSettings.taskHubSettings.you')}>
        <div className="rounded-lg border bg-card p-4"><HyperHubAliasesField form={form} /></div>
      </SettingsSection>

      <SettingsSection title={tr('hyperSettings.taskHubSettings.workingWeek')}>
        <div className="flex flex-col gap-4 rounded-lg border bg-card p-4"><HyperHubWeekFields form={form} /></div>
      </SettingsSection>

      <SettingsSection title={tr('hyperSettings.taskHubSettings.changesToYourSources')} description={tr('hyperSettings.taskHubSettings.offByDefaultTaskHubAsks')}>
        <SettingsGroup>
          {hyperWriteBackRows.map(row => {
            const status = writeBack?.[row.source];
            const checked = row.source === 'jira' ? form.writeBackJira : form.writeBackNewsletter;
            const set = row.source === 'jira' ? form.setWriteBackJira : form.setWriteBackNewsletter;
            const unavailable = status && !status.available && !checked;
            return <SettingsRow key={row.source} label={tr(row.label)}
              description={<>{tr(row.description)}{unavailable && <span className="mt-0.5 block">{tr('hyperSettings.taskHubSettings.connectFirst', { namedArgs: { service: row.source === 'jira' ? 'Jira' : 'Newsletter' } })}</span>}</>}
              control={<Switch checked={checked} disabled={!!unavailable} onCheckedChange={set} aria-label={tr(row.label)} />} />;
          })}
          <SettingsRow label="Outlook" description={tr('hyperSettings.taskHubSettings.outlookStaysReadOnlyTaskHub')} />
        </SettingsGroup>
        <p className="flex gap-2 text-xs text-muted-foreground">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
          <span>{tr('hyperSettings.taskHubSettings.eachChangeShowsAPreviewThen')}</span>
        </p>
      </SettingsSection>

      <SettingsSection title={tr('hyperSettings.taskHubSettings.ranking')} description={tr('hyperSettings.taskHubSettings.howMuchEachSignalCountsTask')}>
        <HyperHubWeightsEditor />
      </SettingsSection>

      <SettingsSection title={tr('hyperSettings.taskHubSettings.privacy')}>
        <HyperHubAiConsentField form={form} />
        <HyperHubBotExcerptsField form={form} />
        <p className="text-xs text-muted-foreground">{tr('hyperSettings.taskHubSettings.mailExcerptsAndTheirRetentionAre')}</p>
      </SettingsSection>
    </>}
  </div>;
}
