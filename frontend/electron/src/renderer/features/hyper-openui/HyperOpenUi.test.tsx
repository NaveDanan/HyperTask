import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BuiltinActionType } from '@openuidev/react-lang';
import { HYPER_BOTS_DEFAULT_SETTINGS, type HyperBotsSnapshot } from '@shared/HyperBots';
import { HyperOpenUi, HyperOpenUiErrorBoundary } from './HyperOpenUiRenderer';
import { HyperBotOpenUi, hyperBotOpenUiBuildAction } from '@/features/hyper-bots/HyperBotOpenUi';
import { HyperBotTranscript } from '@/features/hyper-bots/HyperBotTranscript';

describe('HyperOpenUi renderer & chat adapter', () => {
  it('renders layout, dashboard metrics, charts, tables, lists, sections, and form controls on document surface', () => {
    const dashboard = [
      '$filter = "all"',
      'root = Root([header, kpis, div, section, tabs, charts, formCard])',
      'header = Stack([title, badge, subtitle], "vertical", "xs")',
      'title = Heading("Alpha Launch Dashboard", "h1")',
      'badge = Badge("Active", "success")',
      'subtitle = Text("Live overview for Q4 launch", "muted")',
      'div = Divider("Summary")',
      'kpis = Grid([m1, m2], 2, "md")',
      'm1 = Metric("Open Tasks", 14, "-3 this week", "down", "Across 2 boards")',
      'm2 = Metric("Completion", "78%", "+9%", "up")',
      'section = Section("Highlights", [list, md], true, "Key updates")',
      'list = List([li1, li2], false, "vertical")',
      'li1 = ListItem("Ship OpenUI renderer", "Chat + Document unified", "Done", "success")',
      'li2 = ListItem("Open board", "Jump to Kanban", "Link", "info", @NavigateView("board-1", "Kanban"))',
      'md = Markdown("**Bold update** with inline `code`.")',
      'tabs = Tabs([tab1, tab2], "overview")',
      'tab1 = TabItem("overview", "Overview", [prog, callout, kv])',
      'tab2 = TabItem("table", "Details", [tbl])',
      'prog = Progress(78, 100, "Release readiness", true)',
      'callout = Callout("On Track", "All critical milestones are green.", "success")',
      'kv = KeyValueList([{label: "Lead", value: "Maya"}, {label: "Target", value: "Q4"}])',
      'tbl = Table(["Task", "Status"], [["API", "Done"], ["UI", "In Progress"]], "Sprint items")',
      'charts = Grid([bar, hbar, line, pie], 2, "sm")',
      'bar = BarChart(["Todo", "Doing", "Done"], [{name: "Tasks", data: [4, 6, 22]}], "Status")',
      'hbar = BarChart(["Eng", "Design"], [{name: "Points", data: [18, 9]}], "By Team", true)',
      'line = LineChart(["W1", "W2", "W3"], [{name: "Velocity", data: [8, 12, 15]}], "Trend", true)',
      'pie = PieChart([{label: "Feature", value: 12}, {label: "Bug", value: 4}], "Mix", true)',
      'formCard = Card([form], "Quick Filters")',
      'form = Form("filters", [txt, chk, sw, choice, sel, sld, dt, btn])',
      'txt = TextField("search", "Search", "Keyword", "shortText", $filter)',
      'chk = CheckBox("active", "Active only", true)',
      'sw = Switch("compact", "Compact view", false)',
      'choice = ChoicePicker("priority", [{label: "High", value: "high"}, {label: "Low", value: "low"}], "Priority", false, "chips")',
      'sel = Select("owner", [{label: "All", value: "all"}], "Owner", "Choose owner", $filter)',
      'sld = Slider("limit", 5, 50, "Max items", 5, 20)',
      'dt = DateTimeInput("since", "Since", "date")',
      'btn = Button("Open Board", @NavigateView("board-1", "Board"), "primary")',
    ].join('\n');

    const html = renderToStaticMarkup(<HyperOpenUi code={dashboard} surface="document" />);
    expect(html).toContain('data-hyper-openui="document"');
    expect(html).toContain('Alpha Launch Dashboard');
    expect(html).toContain('Open Tasks');
    expect(html).toContain('78%');
    expect(html).toContain('Ship OpenUI renderer');
    expect(html).toContain('Bold update');
    expect(html).toContain('All critical milestones are green.');
    expect(html).toContain('Maya');
    expect(html).toContain('Status bar chart');
    expect(html).toContain('By Team bar chart');
    expect(html).toContain('Trend line chart');
    expect(html).toContain('Mix donut chart');
    expect(html).toContain('Open Board');
  });

  it('renders compact interactive chat panels via HyperBotOpenUi and HyperBotTranscript', () => {
    const code = [
      '$topic = "Roadmap"',
      'root = Root([card])',
      'card = Card([stack], "Choose next step")',
      'stack = Stack([summary, input, submit], "vertical", "sm")',
      'summary = Text("Confirm the focus topic below.", "caption")',
      'input = TextField("topic", "Topic", null, "shortText", $topic)',
      'submit = Button("Continue", @ToAssistant("Continue", {topic: $topic}), "primary")',
    ].join('\n');

    const panelHtml = renderToStaticMarkup(
      <HyperBotOpenUi roomId="ops" messageId="00000000-0000-4000-8000-000000000001" code={code} />,
    );
    expect(panelHtml).toContain('class="hyper-bot-openui"');
    expect(panelHtml).toContain('data-hyper-openui="chat"');
    expect(panelHtml).toContain('Choose next step');
    expect(panelHtml).toContain('Continue');

    const snapshot: HyperBotsSnapshot = {
      settings: HYPER_BOTS_DEFAULT_SETTINGS,
      roomId: 'ops',
      messages: [
        {
          id: '00000000-0000-4000-8000-000000000001',
          roomId: 'ops',
          clientMessageId: 'run:1',
          author: { kind: 'bot', botId: 'scout' },
          text: 'Pick a focus.',
          openui: code,
          model: 'test-model',
          runId: 'run-1',
          hop: 1,
          createdAt: '2026-12-04T06:00:00.000Z',
        },
      ],
      runs: [],
      approvals: [],
      connections: {
        model: { ready: true, detail: 'test', defaultModel: 'test' },
        outlook: { ready: false, problem: '' },
        jira: { ready: false, problem: '' },
      },
    };
    const transcriptHtml = renderToStaticMarkup(
      <HyperBotTranscript
        snapshot={snapshot}
        name="Ops"
        members={HYPER_BOTS_DEFAULT_SETTINGS.bots}
        deciding={[]}
        onDecide={() => {}}
      />,
    );
    expect(transcriptHtml).toContain('has-openui');
    expect(transcriptHtml).toContain('hyper-bot-openui');
    expect(transcriptHtml).toContain('Choose next step');
  });

  it('normalizes OpenUI Renderer ActionEvent payloads cleanly into HyperBotOpenUiAction', () => {
    const built = hyperBotOpenUiBuildAction({
      type: BuiltinActionType.ContinueConversation,
      humanFriendlyMessage: 'Build my plan',
      sourceStatementId: 'submit',
      formName: 'planner',
      params: { context: { focus: 'QA', count: 3 } },
      formState: {
        planner: {
          focus: { value: 'QA', componentType: 'TextField' },
          urgent: { value: true, componentType: 'CheckBox' },
        },
        $focus: 'QA',
      },
    });
    expect(built?.success).toBe(true);
    if (built?.success) {
      expect(built.data).toEqual({
        type: 'continue_conversation',
        label: 'Build my plan',
        sourceStatementId: 'submit',
        formName: 'planner',
        context: { focus: 'QA', count: 3 },
        formState: { focus: 'QA', urgent: true },
      });
    }

    const scalar = hyperBotOpenUiBuildAction({
      type: BuiltinActionType.ContinueConversation,
      humanFriendlyMessage: 'Pick A',
      params: { context: 'optionA' },
    });
    expect(scalar?.success).toBe(true);
    if (scalar?.success) {
      expect(scalar.data.context).toEqual({ value: 'optionA' });
    }

    expect(hyperBotOpenUiBuildAction({
      type: BuiltinActionType.OpenUrl,
      humanFriendlyMessage: '',
      params: { url: 'https://example.com' },
    })).toBeNull();
  });

  it('shows the raw OpenUI Lang source when rendering fails', () => {
    const source = ['root = Root([broken])\nbroken = Card(', '<', 'script', '>)'].join('');
    const boundary = new HyperOpenUiErrorBoundary({ resetKey: 'chat:x', source, children: null });
    boundary.state = { failed: true };
    const html = renderToStaticMarkup(<>{boundary.render()}</>);
    expect(html).toContain('This interactive view could not be displayed.');
    expect(html).toContain('Show raw content');
    expect(html).toContain('broken = Card(&lt;script&gt;)');
    expect(html).not.toContain(['<', 'script', '>'].join(''));
  });
});
