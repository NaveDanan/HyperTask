// The setup form's sections, shared by the first-run sheet and Settings → Task Hub (M5 E5). Each section
// renders fields over one HyperHubSetupForm; neither host keeps its own copy of the form state.
import { CalendarDays, ChartGantt, Mail, SquareCheckBig, SquareKanban } from 'lucide-react';
import { ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { hyperTaskViewKind } from '@shared/HyperTaskView';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { hyperIsGeneralCalendar } from '@/features/hyper-outlook/HyperGeneralCalendar';
import { nameOrDefault } from '@/features/view/view-ext';
import { cn } from '@/lib/utils';
import { hyperHubNotMe, type HyperHubSetupForm, type HyperHubWeek } from './useHyperHubSetupForm';
import { useTr } from '@/i18n';

function HyperSetupViewList({ views, selected, onToggle, empty, badge }: {
  views: ViewPB[] | null; selected: ReadonlySet<string>; onToggle: (id: string, on: boolean) => void; empty: string; badge: (view: ViewPB) => string | null;
}) {
  if (views === null) return <>{[0, 1].map(id => <Skeleton key={id} className="h-8 w-full" />)}</>;
  if (!views.length) return <p className="text-xs text-muted-foreground">{empty}</p>;
  return <div className="flex max-h-48 flex-col divide-y overflow-y-auto rounded-lg border">
    {views.map(view => {
      const kind = hyperTaskViewKind(view);
      const label = badge(view);
      return <label key={view.id} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/50">
        <Checkbox checked={selected.has(view.id)} onCheckedChange={value => onToggle(view.id, !!value)} />
        {view.layout === ViewLayoutPB.Calendar ? <CalendarDays className="size-4 shrink-0 text-muted-foreground" /> : kind === 'gantt' ? <ChartGantt className="size-4 shrink-0 text-muted-foreground" /> : <SquareKanban className="size-4 shrink-0 text-muted-foreground" />}
        <bdi className="min-w-0 truncate">{nameOrDefault(view)}</bdi>
        {label && <span className="ms-auto shrink-0 text-xs text-muted-foreground">{label}</span>}
      </label>;
    })}
  </div>;
}

/** Jira projects, HyperTask boards, calendars, Newsletter resources and the mail opt-in. */
export function HyperHubSourcesSection({ form }: { form: HyperHubSetupForm }) {
  const { tr } = useTr();
  const { options } = form;
  const newsletterProjects = options?.newsletter.configured && options.newsletter.gantt ? options.newsletter.projects : [];
  return <>
    <Field>
      <FieldLabel htmlFor="hyper-hub-jira"><SquareCheckBig className="size-4 text-muted-foreground" />{tr('hyperTaskHub.setup.jiraProjects')}</FieldLabel>
      <Input id="hyper-hub-jira" className="font-mono text-xs" placeholder="ENG, OPS" value={form.jiraProjects} onChange={event => form.setJiraProjects(event.target.value)} aria-invalid={!form.keysValid} />
      <FieldDescription>{tr('hyperTaskHub.setup.jiraProjectsHelp')}</FieldDescription>
    </Field>
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 flex items-center gap-2 text-sm font-medium"><SquareKanban className="size-4 text-muted-foreground" />{tr('hyperTaskHub.setup.hyperTaskBoardsAndGanttCharts')}</legend>
      <HyperSetupViewList views={form.taskViews} selected={form.selectedViews} onToggle={form.toggle(form.setSelectedViews)} empty={tr('hyperTaskHub.setup.emptyBoards')} badge={view => hyperTaskViewKind(view) === 'general' ? 'Hyper-Kanban' : null} />
    </fieldset>
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 flex items-center gap-2 text-sm font-medium"><CalendarDays className="size-4 text-muted-foreground" />{tr('hyperTaskHub.setup.calendarsForFreeTime')}</legend>
      <label className="flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm">
        <Switch checked={form.outlookCalendar} disabled={!options?.outlook.available} onCheckedChange={form.setOutlookCalendar} aria-label={tr('hyperTaskHub.setup.useMyOutlookCalendar')} />
        <span className="min-w-0 flex-1">{tr('hyperTaskHub.setup.outlookCalendar')}<span className="block text-xs text-muted-foreground">{options === null ? tr('hyperTaskHub.setup.checkingOutlook') : options.outlook.available ? tr('hyperTaskHub.setup.privateMeetingHelp') : options.outlook.reason ?? tr('hyperTaskHub.setup.classicOutlookIsNotAvailable')}</span></span>
      </label>
      <HyperSetupViewList views={form.calendarViews} selected={form.selectedCalendars} onToggle={form.toggle(form.setSelectedCalendars)} empty={tr('hyperTaskHub.setup.emptyCalendars')} badge={view => hyperIsGeneralCalendar(view) ? 'Hyper-Event' : null} />
      <p className="text-xs text-muted-foreground">{tr('hyperTaskHub.setup.timedEventsHelp')}</p>
    </fieldset>
    {newsletterProjects.length > 0 && <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 flex items-center gap-2 text-sm font-medium"><ChartGantt className="size-4 text-muted-foreground" />{tr('hyperTaskHub.sources.newsletterGantt')}</legend>
      <p className="text-xs text-muted-foreground">{tr('hyperTaskHub.setup.resourceHelp')}</p>
      <div className="flex flex-col divide-y rounded-lg border">
        {newsletterProjects.map(project => <div key={project.id} className="flex items-center gap-2 px-3 py-2 text-sm">
          <bdi className="min-w-0 flex-1 truncate">{project.name}</bdi>
          <Select value={form.newsletter[project.id] ?? hyperHubNotMe} onValueChange={value => form.setNewsletter(previous => ({ ...previous, [project.id]: String(value) }))}>
            <SelectTrigger size="sm" className="w-40" aria-label={tr('hyperTaskHub.setup.projectResource', { namedArgs: { project: project.name } })}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={hyperHubNotMe}>{tr('hyperTaskHub.setup.notIncluded')}</SelectItem>
              {project.resources.map(resource => <SelectItem key={resource.id} value={resource.id}>{resource.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>)}
      </div>
    </fieldset>}
    <HyperHubMailFields form={form} />
  </>;
}

/** Mail opt-in (spec D4.5): off until the owner turns it on and confirms folders and retention. */
export function HyperHubMailFields({ form }: { form: HyperHubSetupForm }) {
  const { tr } = useTr();
  const { options } = form;
  return <fieldset className="flex flex-col gap-2">
    <legend className="mb-2 flex items-center gap-2 text-sm font-medium"><Mail className="size-4 text-muted-foreground" />{tr('hyperTaskHub.setup.suggestionsFromMail')}</legend>
    <label className="flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm">
      <Switch checked={form.mailEnabled} disabled={!options?.mailbox?.available} onCheckedChange={form.setMailEnabled} aria-label={tr('hyperTaskHub.setup.suggestTasksFromMyMail')} />
      <span className="min-w-0 flex-1">{tr('hyperTaskHub.setup.suggestTasksFromMyMail')}<span className="block text-xs text-muted-foreground">{options === null ? tr('hyperTaskHub.setup.checkingOutlook') : options.mailbox?.available ? tr('hyperTaskHub.setup.mailOptIn') : tr('hyperTaskHub.setup.classicOutlookMailIsNotAvailable')}</span></span>
    </label>
    {form.mailEnabled && options?.mailbox?.available && <div className="flex flex-col gap-3 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-4">
        <span className="text-xs text-muted-foreground">{tr('hyperTaskHub.setup.read')}</span>
        {(['inbox', 'sent'] as const).map(folder => <label key={folder} className="flex items-center gap-2">
          <Checkbox checked={form.mailFolders.has(folder)} onCheckedChange={value => form.setMailFolders(previous => { const next = new Set(previous); if (value) next.add(folder); else next.delete(folder); return next; })} />
          {folder === 'inbox' ? tr('hyperTaskHub.setup.inboxRequestsToYou') : tr('hyperTaskHub.setup.sentYourPromises')}
        </label>)}
      </div>
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">{tr('hyperTaskHub.setup.keepExcerptsFor')}</span>
        <Select value={String(form.retentionDays)} onValueChange={value => form.setRetentionDays(Number(value))}>
          <SelectTrigger size="sm" className="w-28" aria-label={tr('hyperTaskHub.setup.keepMailExcerptsFor')}><SelectValue /></SelectTrigger>
          <SelectContent>{[7, 14, 30].map(days => <SelectItem key={days} value={String(days)}>{days}{' ' + tr('hyperTaskHub.setup.days')}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <label className={cn('flex items-center gap-2', !options.mailbox.flagsVerified && 'opacity-60')}>
        <Checkbox checked={form.importFlags && options.mailbox.flagsVerified} disabled={!options.mailbox.flagsVerified} onCheckedChange={value => form.setImportFlags(!!value)} />{tr('hyperTaskHub.setup.importFlaggedMessagesAsTasks')}{!options.mailbox.flagsVerified && <span className="text-xs text-muted-foreground">{' ' + tr('hyperTaskHub.setup.notAvailableYet')}</span>}
      </label>
      <p className="text-xs text-muted-foreground">{tr('hyperTaskHub.setup.mailPrivacy')}</p>
    </div>}
  </fieldset>;
}

export function HyperHubAliasesField({ form }: { form: HyperHubSetupForm }) {
  const { tr } = useTr();
  return <Field>
    <FieldLabel htmlFor="hyper-hub-aliases">{tr('hyperTaskHub.setup.namesYouGoBy')}</FieldLabel>
    <Input id="hyper-hub-aliases" dir="auto" placeholder="Yael Cohen, יעל כהן, Yael" value={form.aliases} onChange={event => form.setAliases(event.target.value)} />
    <FieldDescription>{tr('hyperTaskHub.setup.namesHelp')}</FieldDescription>
  </Field>;
}

export function HyperHubAiConsentField({ form }: { form: HyperHubSetupForm }) {
  const { tr } = useTr();
  return <label className="flex items-start gap-2.5 rounded-lg border px-3 py-2 text-sm">
    <Switch className="mt-0.5" checked={form.aiSummaries} onCheckedChange={form.setAiSummaries} aria-label={tr('hyperTaskHub.setup.allowAISummariesOfMeetingBriefs')} />
    <span className="min-w-0 flex-1">{tr('hyperTaskHub.setup.allowAISummariesOfMeetingBriefs')}<span className="block text-xs text-muted-foreground">{tr('hyperTaskHub.setup.summaryPrivacy')}</span></span>
  </label>;
}

/** Privacy: whether Hyper-Bot may receive Task Hub's mail and brief excerpts (titles, subjects, dates and people always reach it). */
export function HyperHubBotExcerptsField({ form }: { form: HyperHubSetupForm }) {
  const { tr } = useTr();
  return <label className="flex items-start gap-2.5 rounded-lg border px-3 py-2 text-sm">
    <Switch className="mt-0.5" checked={form.botExcerpts} onCheckedChange={form.setBotExcerpts} aria-label={tr('hyperTaskHub.setup.allowHyperBotExcerpts')} />
    <span className="min-w-0 flex-1">{tr('hyperTaskHub.setup.allowHyperBotExcerpts')}<span className="block text-xs text-muted-foreground">{tr('hyperTaskHub.setup.botExcerptsPrivacy')}</span></span>
  </label>;
}

export function HyperHubWeekFields({ form }: { form: HyperHubSetupForm }) {
  const { tr } = useTr();
  return <>
    <Field>
      <FieldLabel>{tr('hyperTaskHub.setup.workingWeek')}</FieldLabel>
      <ToggleGroup variant="outline" className="max-w-full flex-wrap" value={[form.week]} onValueChange={value => { if (value[0]) form.setWeek(value[0] as HyperHubWeek); }}>
        <ToggleGroupItem value="sun-thu">{tr('hyperTaskHub.setup.sundayThursday')}</ToggleGroupItem>
        <ToggleGroupItem value="mon-fri">{tr('hyperTaskHub.setup.mondayFriday')}</ToggleGroupItem>
      </ToggleGroup>
      {form.week === 'custom' && <FieldDescription>{tr('hyperTaskHub.setup.customWeekHelp')}</FieldDescription>}
    </Field>
    {/* Side by side when there is room; one under the other on a narrow page, so the times are never cut off. */}
    <div className="grid max-w-sm grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-3">
      <Field><FieldLabel htmlFor="hyper-hub-start">{tr('hyperTaskHub.setup.starts')}</FieldLabel><Input id="hyper-hub-start" type="time" value={form.start} onChange={event => form.setStart(event.target.value)} aria-invalid={!form.hoursValid} /></Field>
      <Field><FieldLabel htmlFor="hyper-hub-end">{tr('hyperTaskHub.setup.ends')}</FieldLabel><Input id="hyper-hub-end" type="time" value={form.end} onChange={event => form.setEnd(event.target.value)} aria-invalid={!form.hoursValid} /></Field>
    </div>
    <Field>
      <FieldLabel htmlFor="hyper-hub-zone">{tr('hyperTaskHub.setup.timeZone')}</FieldLabel>
      <Input id="hyper-hub-zone" className="max-w-sm font-mono text-xs" value={form.zone} onChange={event => form.setZone(event.target.value.trim())} aria-invalid={!form.zoneValid} />
      <FieldDescription>{form.zoneValid ? tr('hyperTaskHub.setup.timeZoneHelp') : tr('hyperTaskHub.setup.invalidTimeZone')}</FieldDescription>
    </Field>
  </>;
}
