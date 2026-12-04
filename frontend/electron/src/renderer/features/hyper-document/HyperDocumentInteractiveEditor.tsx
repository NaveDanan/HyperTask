import { useCallback, useMemo, useState } from 'react';
import { BuiltinActionType } from '@openuidev/react-lang';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  Code2,
  Columns2,
  Eye,
  Home,
  LayoutDashboard,
  LineChart as LineChartIcon,
  Sparkles,
} from 'lucide-react';
import { hyperOpenUiValidate } from '@shared/HyperOpenUiSpec';
import { hyperProjectForView } from '@shared/HyperGeneralProject';
import { hyperTaskViewExtra } from '@shared/HyperTaskView';
import { ViewLayoutPB, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/alert';
import { Badge } from '@/components/reui/badge';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { HyperOpenUi, type HyperOpenUiActionEvent } from '@/features/hyper-openui';
import { cn } from '@/lib/utils';
import { createHyperDocumentProjectToolProvider } from './HyperDocumentProjectTools';

export type HyperDocumentInteractiveViewMode = 'preview' | 'source' | 'split';

export interface HyperDocumentStarterLink {
  id: string;
  name: string;
}

/** Real views of the current project a starter links to; a starter leaves out the links it has no view for. */
export interface HyperDocumentStarterLinks {
  board?: HyperDocumentStarterLink;
  timeline?: HyperDocumentStarterLink;
  calendar?: HyperDocumentStarterLink;
  /** Another document page of the project (not the project homepage or the page being edited). */
  page?: HyperDocumentStarterLink;
}

export interface HyperDocumentInteractiveStarter {
  id: 'dashboard' | 'homepage' | 'metrics' | 'intake';
  title: string;
  description: string;
  buildCode: (projectName?: string, links?: HyperDocumentStarterLinks) => string;
}

function escapeOpenUiString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim();
}

/** The first board, timeline, calendar and other page of a project, in workspace order, for the starter links. */
export function hyperDocumentStarterLinks(views: readonly ViewPB[], projectId: string | undefined, currentViewId?: string): HyperDocumentStarterLinks {
  if (!projectId) return {};
  const byId = new Map(views.map(view => [view.id, view]));
  const links: HyperDocumentStarterLinks = {};
  for (const view of views) {
    if (view.id === projectId || view.id === currentViewId || hyperProjectForView(view, views, byId)?.id !== projectId) continue;
    const link = { id: view.id, name: view.name || 'Untitled' };
    if (view.layout === ViewLayoutPB.Board) links.board ??= link;
    else if (view.layout === ViewLayoutPB.Calendar) links.calendar ??= link;
    else if (view.layout === ViewLayoutPB.Grid && hyperTaskViewExtra(view)?.hyper_layout === 'gantt') links.timeline ??= link;
    else if (view.layout === ViewLayoutPB.Document) links.page ??= link;
  }
  return links;
}

/** `@NavigateView(id, label)` for a real view of the project. */
const navigate = (link: HyperDocumentStarterLink) => `@NavigateView("${escapeOpenUiString(link.id)}", "${escapeOpenUiString(link.name)}")`;
/** OpenUI statements for the named components that exist, and the names to reference. */
function present(entries: ReadonlyArray<readonly [name: string, statement: string | false]>) {
  const kept = entries.filter((entry): entry is readonly [string, string] => entry[1] !== false);
  return { names: kept.map(([name]) => name).join(', '), statements: kept.map(([name, statement]) => `${name} = ${statement}`) };
}

export const HYPER_DOCUMENT_INTERACTIVE_STARTERS: readonly HyperDocumentInteractiveStarter[] = [
  {
    id: 'dashboard',
    title: 'Project Dashboard',
    description: 'KPI metrics, status bar & pie charts, progress, tabs, and view navigation.',
    buildCode: (projectName, links = {}) => {
      const title = escapeOpenUiString(projectName ? `${projectName} Dashboard` : 'Project Dashboard');
      const actions = present([
        ['openBoardBtn', !!links.board && `Button("Open Board", ${navigate(links.board)}, "primary")`],
        ['openTimelineBtn', !!links.timeline && `Button("Open Timeline", ${navigate(links.timeline)}, "outline")`],
        ['askBtn', `Button("Refresh with Hyper-Bot", @ToAssistant("Refresh this project dashboard with the latest project tasks and milestones."), "secondary")`],
      ]);
      return [
        `root = Root([header, kpis, tabs])`,
        `header = Stack([title, badge, subtitle], "vertical", "xs")`,
        `title = Heading("${title}", "h1")`,
        `badge = Badge("Live Overview", "info")`,
        `subtitle = Text("Track milestones, task distribution, and quick project actions.", "muted")`,
        `kpis = Grid([mOpen, mDone, mProgress], 3, "md")`,
        `mOpen = Metric("Open Tasks", 12, "-3 this week", "down", "Active across boards")`,
        `mDone = Metric("Completed", 34, "+18%", "up", "Delivered this sprint")`,
        `mProgress = Metric("Milestone Health", "74%", "On schedule", "neutral", "Target Q4")`,
        `tabs = Tabs([overviewTab, breakdownTab], "overview")`,
        `overviewTab = TabItem("overview", "Overview", [readiness, chartsGrid, actionsRow])`,
        `readiness = Progress(74, 100, "Release readiness", true)`,
        `chartsGrid = Grid([statusChart, typeChart], 2, "md")`,
        `statusChart = BarChart(["Backlog", "In Progress", "Review", "Done"], [{name: "Tasks", data: [5, 7, 4, 34]}], "Task Status")`,
        `typeChart = PieChart([{label: "Feature", value: 26}, {label: "Improvement", value: 14}, {label: "Bug", value: 10}], "Work Mix", true)`,
        `actionsRow = Stack([${actions.names}], "horizontal", "sm")`,
        ...actions.statements,
        `breakdownTab = TabItem("breakdown", "Milestones", [milestonesCard])`,
        `milestonesCard = Card([milestonesList], "Upcoming Milestones")`,
        `milestonesList = List([ms1, ms2, ms3], false, "vertical")`,
        `ms1 = ListItem("Design sign-off", "Core workflows & assets", "Done", "success")`,
        `ms2 = ListItem("Integration testing", "End-to-end QA pass", "In Progress", "info")`,
        `ms3 = ListItem("Production launch", "Rollout checklist", "Planned", "outline")`,
      ].join('\n');
    },
  },
  {
    id: 'homepage',
    title: 'Project Homepage',
    description: 'Welcome hero card, status callout, quick links grid, key info, and Markdown overview.',
    buildCode: (projectName, links = {}) => {
      const title = escapeOpenUiString(projectName ? `Welcome to ${projectName}` : 'Project Homepage');
      const actions = present([
        ['boardBtn', !!links.board && `Button("Go to Kanban", ${navigate(links.board)}, "primary")`],
        ['calendarBtn', !!links.calendar && `Button("Project Calendar", ${navigate(links.calendar)}, "outline")`],
        ['botBtn', `Button("Ask Hyper-Bot", @ToAssistant("Summarize current priorities and blockers for this project."), "secondary")`],
      ]);
      const resources = present([
        ['docLink1', !!links.page && `ListItem("${escapeOpenUiString(links.page.name)}", "Project page with specs and notes", "Docs", "secondary", ${navigate(links.page)})`],
        ['docLink2', !!links.timeline && `ListItem("${escapeOpenUiString(links.timeline.name)}", "Timeline with goals and release dates", "Plan", "info", ${navigate(links.timeline)})`],
      ]);
      return [
        `root = Root([hero, notice, quickLinks, infoRow])`,
        `hero = Card([heroStack], "${title}", "Central hub for goals, documentation, and links.")`,
        `heroStack = Stack([introMd, heroActions], "vertical", "md")`,
        `introMd = Markdown("### Mission\\nAlign the team around clear deliverables, shared docs, and transparent milestones.\\n\\n- Review the **Kanban Board** for active sprint tasks\\n- Check **Timeline** for upcoming deadlines")`,
        `heroActions = Stack([${actions.names}], "horizontal", "sm")`,
        ...actions.statements,
        `notice = Callout("Current Focus", "Milestone 2 review is scheduled for Friday. Keep task statuses updated before standup.", "info")`,
        `quickLinks = Grid([cardDocs, cardDelivery], 2, "md")`,
        `cardDocs = Card([docsList], "Key Resources")`,
        resources.statements.length
          ? `docsList = List([${resources.names}], false, "vertical")`
          : `docsList = Text("Add pages, a board or a timeline to this project and link them here.", "muted")`,
        ...resources.statements,
        `cardDelivery = Card([kv], "Project Snapshot")`,
        `kv = KeyValueList([{label: "Status", value: "On Track"}, {label: "Cadence", value: "2-Week Sprints"}, {label: "Owner", value: "Product & Engineering"}])`,
        `infoRow = Progress(65, 100, "Quarter completion", true)`,
      ].join('\n');
    },
  },
  {
    id: 'metrics',
    title: 'Status & Metrics',
    description: 'Executive KPI grid, structured delivery table, and velocity trend area chart.',
    buildCode: projectName => {
      const title = escapeOpenUiString(projectName ? `${projectName} Status & Metrics` : 'Status & Metrics');
      return [
        `root = Root([title, kpis, velocity, tableCard])`,
        `title = Heading("${title}", "h1")`,
        `kpis = Grid([k1, k2, k3, k4], 4, "sm")`,
        `k1 = Metric("Velocity", "42 pts", "+14%", "up")`,
        `k2 = Metric("Cycle Time", "2.4 d", "-0.6 d", "down")`,
        `k3 = Metric("Blocked", 2, "Needs review", "neutral")`,
        `k4 = Metric("SLA Met", "96%", "+2%", "up")`,
        `velocity = LineChart(["Sprint 1", "Sprint 2", "Sprint 3", "Sprint 4", "Sprint 5"], [{name: "Completed Points", data: [24, 29, 35, 37, 42]}, {name: "Committed", data: [30, 32, 36, 40, 44]}], "Sprint Velocity Trend", true)`,
        `tableCard = Card([statusTable], "Workstream Breakdown")`,
        `statusTable = Table(["Workstream", "Owner", "Progress", "Status"], [["Core Platform", "Alex", "90%", "On Track"], ["UI Polish", "Maya", "75%", "On Track"], ["Docs & QA", "Sam", "50%", "At Risk"]], "Updated weekly")`,
      ].join('\n');
    },
  },
  {
    id: 'intake',
    title: 'Interactive Form / Intake',
    description: 'Reactive form with text, select, priority chips, checkbox, and Hyper-Bot submission.',
    buildCode: projectName => {
      const title = escapeOpenUiString(projectName ? `${projectName} Request Intake` : 'Project Request Intake');
      return [
        `$summary = ""`,
        `$category = "feature"`,
        `$priority = "medium"`,
        `$urgent = false`,
        `root = Root([card])`,
        `card = Card([form], "${title}", "Submit a structured request or proposal to Hyper-Bot.")`,
        `form = Form("intake", [summaryField, categoryField, priorityField, urgentField, actions])`,
        `summaryField = TextField("summary", "Request Summary", "Describe the feature, task, or issue...", "longText", $summary, true)`,
        `categoryField = Select("category", [{label: "Feature", value: "feature"}, {label: "Bug Fix", value: "bug"}, {label: "Research", value: "research"}, {label: "Documentation", value: "docs"}], "Category", "Select category", $category, true)`,
        `priorityField = ChoicePicker("priority", [{label: "Low", value: "low"}, {label: "Medium", value: "medium"}, {label: "High", value: "high"}], "Priority", false, "chips", false, $priority)`,
        `urgentField = CheckBox("urgent", "Needs attention in the current sprint", $urgent)`,
        `actions = Stack([submitBtn, resetBtn], "horizontal", "sm")`,
        `submitBtn = Button("Send to Hyper-Bot", @ToAssistant("Create a task from this intake request", {summary: $summary, category: $category, priority: $priority, urgent: $urgent}), "primary")`,
        `resetBtn = Button("Reset", @Reset($summary, $category, $priority, $urgent), "outline")`,
      ].join('\n');
    },
  },
];

const STARTER_ICON: Record<HyperDocumentInteractiveStarter['id'], typeof LayoutDashboard> = {
  dashboard: LayoutDashboard,
  homepage: Home,
  metrics: LineChartIcon,
  intake: ClipboardList,
};

export interface HyperDocumentInteractiveEditorProps {
  value: string;
  onChange: (next: string) => void;
  readOnly?: boolean;
  projectId?: string;
  projectName?: string;
  onNavigateView?: (viewId: string) => void;
  /** Real views of the current project that the starters link to. */
  starterLinks?: HyperDocumentStarterLinks;
  onAskBot?: (prompt: string) => void;
  className?: string;
}

function formatBotActionPrompt(event: HyperOpenUiActionEvent, projectName?: string): string {
  const heading = (event.humanFriendlyMessage || '').trim() || 'Follow up on interactive page action';
  const details: Record<string, unknown> = {};
  if (event.params && 'context' in event.params && event.params.context !== undefined) {
    details.context = event.params.context;
  }
  if (event.formState && Object.keys(event.formState).length > 0) {
    details.formState = event.formState;
  }
  const scope = projectName ? ` (Project: ${projectName})` : '';
  return Object.keys(details).length > 0
    ? `${heading}${scope}\n\nSubmitted values:\n\`\`\`json\n${JSON.stringify(details, null, 2)}\n\`\`\``
    : `${heading}${scope}`;
}

export function HyperDocumentInteractiveEditor({
  value,
  onChange,
  readOnly = false,
  projectId,
  projectName,
  onNavigateView,
  starterLinks,
  onAskBot,
  className,
}: HyperDocumentInteractiveEditorProps) {
  const hasContent = value.trim().length > 0;
  const [mode, setMode] = useState<HyperDocumentInteractiveViewMode>(() => (readOnly || hasContent ? 'preview' : 'split'));
  const activeMode: HyperDocumentInteractiveViewMode = readOnly ? 'preview' : mode;

  const toolProvider = useMemo(
    () => createHyperDocumentProjectToolProvider(projectId),
    [projectId],
  );

  const validation = useMemo(
    () => (hasContent ? hyperOpenUiValidate(value, 'document') : null),
    [hasContent, value],
  );

  const handleAction = useCallback(
    (event: HyperOpenUiActionEvent) => {
      if (event.type === BuiltinActionType.ContinueConversation && onAskBot) {
        onAskBot(formatBotActionPrompt(event, projectName));
      }
    },
    [onAskBot, projectName],
  );

  const handleAskBotDesign = useCallback(() => {
    if (!onAskBot) return;
    const scope = projectName ? ` for project "${projectName}"` : '';
    const prompt = hasContent
      ? `Update this interactive OpenUI page${scope} based on our latest project progress and improve its layout, KPIs, or charts.`
      : `Create an interactive OpenUI dashboard page${scope} with KPI metrics, task breakdown charts, progress indicators, and quick navigation links.`;
    onAskBot(prompt);
  }, [hasContent, onAskBot, projectName]);

  const applyStarter = useCallback(
    (starter: HyperDocumentInteractiveStarter) => {
      if (readOnly) return;
      onChange(starter.buildCode(projectName, starterLinks));
      if (activeMode === 'source') setMode('split');
    },
    [activeMode, onChange, projectName, readOnly, starterLinks],
  );

  const showPreview = activeMode === 'preview' || activeMode === 'split';
  const showSource = !readOnly && (activeMode === 'source' || activeMode === 'split');

  return (
    <div data-hyper-document-interactive className={cn('flex h-full min-h-0 flex-col gap-3', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {!readOnly && (
            <ToggleGroup
              aria-label="Interactive editor view mode"
              value={[activeMode]}
              onValueChange={next => {
                const picked = next[0] as HyperDocumentInteractiveViewMode | undefined;
                if (picked) setMode(picked);
              }}
              variant="outline"
              size="sm"
              spacing={0}
            >
              <ToggleGroupItem value="preview" className="gap-1.5">
                <Eye className="size-3.5" aria-hidden />
                <span>Preview</span>
              </ToggleGroupItem>
              <ToggleGroupItem value="source" className="gap-1.5">
                <Code2 className="size-3.5" aria-hidden />
                <span>OpenUI Source</span>
              </ToggleGroupItem>
              <ToggleGroupItem value="split" className="gap-1.5">
                <Columns2 className="size-3.5" aria-hidden />
                <span>Split</span>
              </ToggleGroupItem>
            </ToggleGroup>
          )}

          {!hasContent ? (
            <Badge variant="outline" radius="full">Empty</Badge>
          ) : validation?.valid ? (
            <Badge variant="success-light" radius="full" className="gap-1">
              <CheckCircle2 className="size-3" aria-hidden />
              <span>Valid OpenUI</span>
            </Badge>
          ) : (
            <Badge variant="destructive-light" radius="full" className="gap-1">
              <AlertCircle className="size-3" aria-hidden />
              <span>{validation?.errors.length ?? 1} {(validation?.errors.length ?? 1) === 1 ? 'issue' : 'issues'}</span>
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!readOnly && hasContent && (
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Insert starter template">
              {HYPER_DOCUMENT_INTERACTIVE_STARTERS.map(starter => (
                <Button
                  key={starter.id}
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => applyStarter(starter)}
                >
                  {starter.title}
                </Button>
              ))}
            </div>
          )}

          {onAskBot && (
            <Button type="button" size="sm" variant="default" className="h-7 gap-1.5" onClick={handleAskBotDesign}>
              <Sparkles className="size-3.5" aria-hidden />
              <span>Generate / Edit with Hyper-Bot</span>
            </Button>
          )}
        </div>
      </div>

      <div className={cn('grid min-h-0 flex-1 gap-4', activeMode === 'split' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1')}>
        {showSource && (
          <div className="flex min-h-0 flex-col gap-2">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="hyper-openui-source-editor">
              OpenUI Lang Source
            </label>
            <textarea
              id="hyper-openui-source-editor"
              value={value}
              onChange={event => onChange(event.target.value)}
              spellCheck={false}
              placeholder={'root = Root([header, kpis])\nheader = Heading("Project Dashboard", "h1")\nkpis = Grid([m1, m2], 2)\nm1 = Metric("Open Tasks", 12)\nm2 = Metric("Completed", 34)'}
              className="min-h-[320px] flex-1 resize-none rounded-lg border border-input bg-muted/20 p-3 font-mono text-xs leading-relaxed text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40"
            />
            {validation && !validation.valid && (
              <Alert variant="destructive" className="py-2">
                <AlertCircle className="size-4" />
                <AlertTitle className="text-xs">OpenUI validation issues</AlertTitle>
                <AlertDescription className="text-xs">
                  <ul className="m-0 list-disc pl-4">
                    {validation.errors.slice(0, 5).map((err, idx) => <li key={idx}>{err}</li>)}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
          </div>
        )}

        {showPreview && (
          <div className="min-h-0 overflow-y-auto rounded-lg border border-border bg-background/60 p-4">
            {!hasContent ? (
              <div className="mx-auto grid max-w-2xl gap-4 py-4">
                <div className="grid gap-1 text-center">
                  <h3 className="text-base font-semibold text-foreground">Build an interactive OpenUI page</h3>
                  <p className="text-xs text-muted-foreground">
                    Choose a starter template below, write OpenUI Lang directly, or ask Hyper-Bot to generate a custom dashboard or homepage.
                  </p>
                </div>
                {!readOnly && (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {HYPER_DOCUMENT_INTERACTIVE_STARTERS.map(starter => {
                      const Icon = STARTER_ICON[starter.id];
                      return (
                        <button
                          key={starter.id}
                          type="button"
                          onClick={() => applyStarter(starter)}
                          className="flex flex-col items-start gap-1.5 rounded-lg border border-border bg-card p-3.5 text-start transition-colors hover:border-primary/40 hover:bg-muted/50"
                        >
                          <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                            <Icon className="size-4 text-primary" aria-hidden />
                            <span>{starter.title}</span>
                          </div>
                          <p className="m-0 text-xs text-muted-foreground">{starter.description}</p>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : validation && !validation.valid ? (
              <Alert variant="destructive">
                <AlertCircle className="size-4" />
                <AlertTitle>Cannot render interactive page</AlertTitle>
                <AlertDescription>
                  <p className="m-0 text-xs">Fix the OpenUI Lang syntax issues in OpenUI Source mode:</p>
                  <ul className="m-0 mt-1 list-disc pl-4 text-xs">
                    {validation.errors.slice(0, 5).map((err, idx) => <li key={idx}>{err}</li>)}
                  </ul>
                </AlertDescription>
              </Alert>
            ) : (
              <HyperOpenUi
                code={value}
                surface="document"
                toolProvider={toolProvider}
                onNavigateView={viewId => onNavigateView?.(viewId)}
                onAction={handleAction}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
