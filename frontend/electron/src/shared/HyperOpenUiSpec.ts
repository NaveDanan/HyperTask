import {
  action,
  createLibrary,
  createParser,
  defineAction,
  defineComponent,
  markReactive,
  mergeStatements,
  parseExpression,
  split,
  tagSchemaId,
  tokenize,
  type ASTNode,
  type ComponentGroup,
  type Parser,
  type StateField,
  type ToolDescriptor,
} from '@openuidev/lang-core';
import { z } from 'zod';

/**
 * Marks an optional Zod v4 prop schema as reactive (`$binding<T>`) for OpenUI Lang without importing React.
 * OpenUI checks the prop's outermost schema, so the optional wrapper itself is marked: marking the inner
 * schema and wrapping it afterwards leaves the prop unbound and actions read stale `$variable` values.
 */
export function hyperReactive<T extends z.ZodType>(schema: T): z.ZodOptional<z.ZodType<StateField<z.infer<T>>>> {
  const optional = schema.optional();
  markReactive(optional);
  return optional as unknown as z.ZodOptional<z.ZodType<StateField<z.infer<T>>>>;
}

/** Shared child slot schema accepting any registered OpenUI component. */
export const HyperOpenUiNodeSchema = z.any();
tagSchemaId(HyperOpenUiNodeSchema, 'Component');

export const HyperOpenUiOptionSchema = z.object({
  label: z.string(),
  value: z.string(),
});
tagSchemaId(HyperOpenUiOptionSchema, 'Option');

export const HyperOpenUiBadgeVariantSchema = z.enum(['default', 'secondary', 'outline', 'info', 'success', 'warning', 'danger']);
export const HyperOpenUiCalloutVariantSchema = z.enum(['default', 'info', 'success', 'warning', 'danger']);
export const HyperOpenUiButtonVariantSchema = z.enum(['default', 'primary', 'secondary', 'outline', 'ghost', 'destructive']);

export const HyperOpenUiChartSeriesSchema = z.object({
  name: z.string(),
  data: z.array(z.number()),
  color: z.string().optional(),
});
tagSchemaId(HyperOpenUiChartSeriesSchema, 'ChartSeries');

export const HyperOpenUiPieSliceSchema = z.object({
  label: z.string(),
  value: z.number(),
  color: z.string().optional(),
});
tagSchemaId(HyperOpenUiPieSliceSchema, 'PieSlice');

export const HyperOpenUiKeyValueItemSchema = z.object({
  label: z.string(),
  value: z.union([z.string(), z.number(), z.boolean()]),
});
tagSchemaId(HyperOpenUiKeyValueItemSchema, 'KeyValueItem');

export const HyperOpenUiTableCellSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

// --- Layout schemas ---

export const HyperOpenUiRootProps = z.object({
  children: z.array(HyperOpenUiNodeSchema),
});

export const HyperOpenUiCardProps = z.object({
  children: z.array(HyperOpenUiNodeSchema),
  title: z.string().optional(),
  subtitle: z.string().optional(),
});

export const HyperOpenUiStackProps = z.object({
  children: z.array(HyperOpenUiNodeSchema),
  direction: z.enum(['vertical', 'horizontal']).optional(),
  gap: z.enum(['none', 'xs', 'sm', 'md', 'lg']).optional(),
  align: z.enum(['start', 'center', 'end', 'stretch']).optional(),
  justify: z.enum(['start', 'center', 'end', 'between', 'around', 'evenly']).optional(),
  wrap: z.boolean().optional(),
});

export const HyperOpenUiGridProps = z.object({
  children: z.array(HyperOpenUiNodeSchema),
  columns: z.number().int().min(1).max(4).optional(),
  gap: z.enum(['sm', 'md', 'lg']).optional(),
});

export const HyperOpenUiSectionProps = z.object({
  title: z.string(),
  children: z.array(HyperOpenUiNodeSchema),
  defaultOpen: z.boolean().optional(),
  description: z.string().optional(),
});

export const HyperOpenUiTabItemProps = z.object({
  value: z.string(),
  label: z.string(),
  children: z.array(HyperOpenUiNodeSchema),
});

export const HyperOpenUiDividerProps = z.object({
  label: z.string().optional(),
});

export const HyperOpenUiCalloutProps = z.object({
  title: z.string(),
  description: z.string().optional(),
  variant: HyperOpenUiCalloutVariantSchema.optional(),
});

// --- Display & Charts schemas ---

export const HyperOpenUiHeadingProps = z.object({
  text: z.string(),
  level: z.enum(['h1', 'h2', 'h3', 'h4']).optional(),
});

export const HyperOpenUiTextProps = z.object({
  text: z.string(),
  variant: z.enum(['body', 'caption', 'muted', 'lead']).optional(),
});

export const HyperOpenUiMarkdownProps = z.object({
  content: z.string(),
});

export const HyperOpenUiBadgeProps = z.object({
  label: z.string(),
  variant: HyperOpenUiBadgeVariantSchema.optional(),
});

export const HyperOpenUiMetricProps = z.object({
  label: z.string(),
  value: z.union([z.string(), z.number()]),
  delta: z.string().optional(),
  trend: z.enum(['up', 'down', 'neutral']).optional(),
  caption: z.string().optional(),
});

export const HyperOpenUiProgressProps = z.object({
  value: z.number(),
  max: z.number().positive().optional(),
  label: z.string().optional(),
  showValue: z.boolean().optional(),
});

export const HyperOpenUiListItemProps = z.object({
  title: z.string(),
  subtitle: z.string().optional(),
  badge: z.string().optional(),
  badgeVariant: HyperOpenUiBadgeVariantSchema.optional(),
  action: action().optional(),
});

export const HyperOpenUiListProps = z.object({
  items: z.array(HyperOpenUiNodeSchema),
  ordered: z.boolean().optional(),
  direction: z.enum(['vertical', 'horizontal']).optional(),
});

export const HyperOpenUiKeyValueListProps = z.object({
  items: z.array(HyperOpenUiKeyValueItemSchema),
});

export const HyperOpenUiTableProps = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(HyperOpenUiTableCellSchema)),
  caption: z.string().optional(),
});

export const HyperOpenUiBarChartProps = z.object({
  labels: z.array(z.string()),
  series: z.array(HyperOpenUiChartSeriesSchema),
  title: z.string().optional(),
  horizontal: z.boolean().optional(),
});

export const HyperOpenUiLineChartProps = z.object({
  labels: z.array(z.string()),
  series: z.array(HyperOpenUiChartSeriesSchema),
  title: z.string().optional(),
  area: z.boolean().optional(),
});

export const HyperOpenUiPieChartProps = z.object({
  slices: z.array(HyperOpenUiPieSliceSchema),
  title: z.string().optional(),
  donut: z.boolean().optional(),
});

// --- Interactive & Forms schemas ---

export const HyperOpenUiFormProps = z.object({
  name: z.string(),
  children: z.array(HyperOpenUiNodeSchema),
});

export const HyperOpenUiButtonProps = z.object({
  label: z.string(),
  action: action().optional(),
  variant: HyperOpenUiButtonVariantSchema.optional(),
});

export const HyperOpenUiTextFieldProps = z.object({
  name: z.string(),
  label: z.string().optional(),
  placeholder: z.string().optional(),
  variant: z.enum(['shortText', 'longText', 'number']).optional(),
  value: hyperReactive(z.string()),
  required: z.boolean().optional(),
});

export const HyperOpenUiCheckBoxProps = z.object({
  name: z.string(),
  label: z.string(),
  checked: hyperReactive(z.boolean()),
  required: z.boolean().optional(),
});

export const HyperOpenUiSwitchProps = z.object({
  name: z.string(),
  label: z.string(),
  checked: hyperReactive(z.boolean()),
});

export const HyperOpenUiChoicePickerProps = z.object({
  name: z.string(),
  options: z.array(HyperOpenUiOptionSchema),
  label: z.string().optional(),
  multiple: z.boolean().optional(),
  displayStyle: z.enum(['radio', 'checkbox', 'chips']).optional(),
  filterable: z.boolean().optional(),
  value: hyperReactive(z.union([z.string(), z.array(z.string())])),
  required: z.boolean().optional(),
});

export const HyperOpenUiSelectProps = z.object({
  name: z.string(),
  options: z.array(HyperOpenUiOptionSchema),
  label: z.string().optional(),
  placeholder: z.string().optional(),
  value: hyperReactive(z.string()),
  required: z.boolean().optional(),
});

export const HyperOpenUiSliderProps = z.object({
  name: z.string(),
  min: z.number(),
  max: z.number(),
  label: z.string().optional(),
  step: z.number().positive().optional(),
  value: hyperReactive(z.number()),
});

export const HyperOpenUiDateTimeInputProps = z.object({
  name: z.string(),
  label: z.string().optional(),
  mode: z.enum(['date', 'time', 'datetime']).optional(),
  min: z.string().optional(),
  max: z.string().optional(),
  value: hyperReactive(z.string()),
  required: z.boolean().optional(),
});

// Core TabItem definition first so Tabs references TabItem.ref cleanly.
const coreTabItem = defineComponent({
  name: 'TabItem',
  props: HyperOpenUiTabItemProps,
  description: 'A single tab panel inside Tabs, with a unique value, label, and children.',
  component: null,
});

export const HyperOpenUiTabsProps = z.object({
  tabs: z.array(coreTabItem.ref),
  defaultTab: z.string().optional(),
});

export const HYPER_OPENUI_DESCRIPTIONS = {
  Root: 'Top-level container for an OpenUI Lang program.',
  Card: 'Elevated card container with optional title and subtitle.',
  Stack: 'Flex container laying out children vertically or horizontally with spacing and alignment.',
  Grid: 'Responsive 1–4 column grid ideal for KPI cards, dashboards, and side-by-side panels.',
  Section: 'Collapsible section with a heading and optional description.',
  Tabs: 'Tabbed container switching between TabItem panels.',
  TabItem: 'A single tab panel inside Tabs, with a unique value, label, and children.',
  Divider: 'Horizontal rule separating content, with an optional centered label.',
  Callout: 'Highlighted notice or alert banner with title, description, and semantic variant.',
  Heading: 'Heading text (h1–h4).',
  Text: 'Plain text block (body, caption, muted, or lead).',
  Markdown: 'Rich Markdown content block supporting headings, lists, links, tables, and code.',
  Badge: 'Compact status pill or tag.',
  Metric: 'KPI stat card displaying a label, prominent value, optional delta, trend direction, and caption.',
  Progress: 'Horizontal progress bar with optional label and numeric percentage.',
  List: 'Ordered or unordered list of ListItem or child components.',
  ListItem: 'Structured list row with title, optional subtitle, badge, and click action.',
  KeyValueList: 'Compact definition list of label/value pairs.',
  Table: 'Structured data table with column headers, rows, and optional caption.',
  BarChart: 'Vertical or horizontal bar chart for comparing series across category labels.',
  LineChart: 'Line or filled area chart showing trends across category labels.',
  PieChart: 'Pie or donut chart displaying proportional slices.',
  Form: 'Form container grouping named inputs with validation.',
  Button: 'Interactive button executing an @ToAssistant, @Set, @Reset, @OpenUrl, or custom action.',
  TextField: 'Short text, long multiline text, or numeric input bound to a $variable or form field. Never ask for passwords or secrets.',
  CheckBox: 'Boolean checkbox control with label.',
  Switch: 'Boolean toggle switch control with label.',
  ChoicePicker: 'Single or multiple selection control rendered as radio buttons, checkboxes, or pill chips with optional search filter.',
  Select: 'Dropdown select control for choosing one option from a list.',
  Slider: 'Numeric range slider between min and max.',
  DateTimeInput: 'Date, time, or combined date-and-time picker.',
} as const;

export const HYPER_OPENUI_COMPONENT_GROUPS: ComponentGroup[] = [
  {
    name: 'Layout',
    components: ['Root', 'Card', 'Stack', 'Grid', 'Section', 'Tabs', 'TabItem', 'Divider', 'Callout'],
    notes: ['Always define `root = Root([...])` as the entry statement.'],
  },
  {
    name: 'Display & Charts',
    components: ['Heading', 'Text', 'Markdown', 'Badge', 'Metric', 'Progress', 'List', 'ListItem', 'KeyValueList', 'Table', 'BarChart', 'LineChart', 'PieChart'],
  },
  {
    name: 'Interactive & Forms',
    components: ['Form', 'Button', 'TextField', 'CheckBox', 'Switch', 'ChoicePicker', 'Select', 'Slider', 'DateTimeInput'],
    notes: [
      'Bind inputs to $variables (`$focus = "Release"`) and pass values back with `@ToAssistant("Label", {focus: $focus})`, or wrap inputs inside `Form("name", [...])`.',
      'Never ask for passwords, API keys, tokens, or sign-in credentials.',
    ],
  },
];

export const HyperOpenUiNavigateViewAction = defineAction({
  name: 'NavigateView',
  description: 'Open another HyperTask view (Kanban board, Gantt, Calendar, Grid, or Document) by viewId.',
  params: z.object({
    viewId: z.string(),
    label: z.string().optional(),
  }),
});

export const HYPER_OPENUI_INPUT_COMPONENTS = new Set([
  'TextField',
  'CheckBox',
  'Switch',
  'ChoicePicker',
  'Select',
  'Slider',
  'DateTimeInput',
]);

export const hyperOpenUiCoreLibrary = createLibrary({
  id: 'hypertask-openui-v1',
  root: 'Root',
  componentGroups: HYPER_OPENUI_COMPONENT_GROUPS,
  components: [
    defineComponent({ name: 'Root', props: HyperOpenUiRootProps, description: HYPER_OPENUI_DESCRIPTIONS.Root, component: null }),
    defineComponent({ name: 'Card', props: HyperOpenUiCardProps, description: HYPER_OPENUI_DESCRIPTIONS.Card, component: null }),
    defineComponent({ name: 'Stack', props: HyperOpenUiStackProps, description: HYPER_OPENUI_DESCRIPTIONS.Stack, component: null }),
    defineComponent({ name: 'Grid', props: HyperOpenUiGridProps, description: HYPER_OPENUI_DESCRIPTIONS.Grid, component: null }),
    defineComponent({ name: 'Section', props: HyperOpenUiSectionProps, description: HYPER_OPENUI_DESCRIPTIONS.Section, component: null }),
    coreTabItem,
    defineComponent({ name: 'Tabs', props: HyperOpenUiTabsProps, description: HYPER_OPENUI_DESCRIPTIONS.Tabs, component: null }),
    defineComponent({ name: 'Divider', props: HyperOpenUiDividerProps, description: HYPER_OPENUI_DESCRIPTIONS.Divider, component: null }),
    defineComponent({ name: 'Callout', props: HyperOpenUiCalloutProps, description: HYPER_OPENUI_DESCRIPTIONS.Callout, component: null }),
    defineComponent({ name: 'Heading', props: HyperOpenUiHeadingProps, description: HYPER_OPENUI_DESCRIPTIONS.Heading, component: null }),
    defineComponent({ name: 'Text', props: HyperOpenUiTextProps, description: HYPER_OPENUI_DESCRIPTIONS.Text, component: null }),
    defineComponent({ name: 'Markdown', props: HyperOpenUiMarkdownProps, description: HYPER_OPENUI_DESCRIPTIONS.Markdown, component: null }),
    defineComponent({ name: 'Badge', props: HyperOpenUiBadgeProps, description: HYPER_OPENUI_DESCRIPTIONS.Badge, component: null }),
    defineComponent({ name: 'Metric', props: HyperOpenUiMetricProps, description: HYPER_OPENUI_DESCRIPTIONS.Metric, component: null }),
    defineComponent({ name: 'Progress', props: HyperOpenUiProgressProps, description: HYPER_OPENUI_DESCRIPTIONS.Progress, component: null }),
    defineComponent({ name: 'ListItem', props: HyperOpenUiListItemProps, description: HYPER_OPENUI_DESCRIPTIONS.ListItem, component: null }),
    defineComponent({ name: 'List', props: HyperOpenUiListProps, description: HYPER_OPENUI_DESCRIPTIONS.List, component: null }),
    defineComponent({ name: 'KeyValueList', props: HyperOpenUiKeyValueListProps, description: HYPER_OPENUI_DESCRIPTIONS.KeyValueList, component: null }),
    defineComponent({ name: 'Table', props: HyperOpenUiTableProps, description: HYPER_OPENUI_DESCRIPTIONS.Table, component: null }),
    defineComponent({ name: 'BarChart', props: HyperOpenUiBarChartProps, description: HYPER_OPENUI_DESCRIPTIONS.BarChart, component: null }),
    defineComponent({ name: 'LineChart', props: HyperOpenUiLineChartProps, description: HYPER_OPENUI_DESCRIPTIONS.LineChart, component: null }),
    defineComponent({ name: 'PieChart', props: HyperOpenUiPieChartProps, description: HYPER_OPENUI_DESCRIPTIONS.PieChart, component: null }),
    defineComponent({ name: 'Form', props: HyperOpenUiFormProps, description: HYPER_OPENUI_DESCRIPTIONS.Form, component: null }),
    defineComponent({ name: 'Button', props: HyperOpenUiButtonProps, description: HYPER_OPENUI_DESCRIPTIONS.Button, component: null }),
    defineComponent({ name: 'TextField', props: HyperOpenUiTextFieldProps, description: HYPER_OPENUI_DESCRIPTIONS.TextField, component: null }),
    defineComponent({ name: 'CheckBox', props: HyperOpenUiCheckBoxProps, description: HYPER_OPENUI_DESCRIPTIONS.CheckBox, component: null }),
    defineComponent({ name: 'Switch', props: HyperOpenUiSwitchProps, description: HYPER_OPENUI_DESCRIPTIONS.Switch, component: null }),
    defineComponent({ name: 'ChoicePicker', props: HyperOpenUiChoicePickerProps, description: HYPER_OPENUI_DESCRIPTIONS.ChoicePicker, component: null }),
    defineComponent({ name: 'Select', props: HyperOpenUiSelectProps, description: HYPER_OPENUI_DESCRIPTIONS.Select, component: null }),
    defineComponent({ name: 'Slider', props: HyperOpenUiSliderProps, description: HYPER_OPENUI_DESCRIPTIONS.Slider, component: null }),
    defineComponent({ name: 'DateTimeInput', props: HyperOpenUiDateTimeInputProps, description: HYPER_OPENUI_DESCRIPTIONS.DateTimeInput, component: null }),
  ],
});

export const hyperOpenUiDocumentLibrary = hyperOpenUiCoreLibrary.extend({
  actions: { add: [HyperOpenUiNavigateViewAction] },
});

const DOCUMENT_EXAMPLES = [
  [
    '```openui-lang',
    '$filter = "all"',
    'root = Root([header, kpis, filterBar, details])',
    'header = Stack([title, sub], "vertical", "xs")',
    'title = Heading("Project Overview", "h1")',
    'sub = Text("Live milestones, task health, and quick navigation.", "muted")',
    'kpis = Grid([m1, m2, m3], 3, "md")',
    'm1 = Metric("Open Tasks", 12, "-2 this week", "down")',
    'm2 = Metric("Completed", 34, "+18%", "up")',
    'm3 = Metric("Milestone Progress", "74%", null, "neutral")',
    'filterBar = Stack([statusSelect, boardBtn], "horizontal", "sm", "end")',
    'statusSelect = Select("status", [{label: "All", value: "all"}, {label: "In Progress", value: "active"}], "View", null, $filter)',
    'boardBtn = Button("Open Kanban Board", @NavigateView("board-view-id", "Kanban"), "primary")',
    'details = Grid([chartCard, summaryCard], 2, "md")',
    'chartCard = Card([chart], "Status Breakdown")',
    'chart = BarChart(["Backlog", "Active", "Done"], [{name: "Tasks", data: [5, 7, 34]}])',
    'summaryCard = Card([kv], "Project Info")',
    'kv = KeyValueList([{label: "Owner", value: "Team"}, {label: "Target", value: "Q4"}])',
    '```',
  ].join('\n'),
];

/** Generates a concise OpenUI Lang prompt for interactive Project Document pages (dashboards, homepages). */
export function hyperOpenUiDocumentPrompt(options: { editMode?: boolean; tools?: ToolDescriptor[] } = {}): string {
  const hasTools = Boolean(options.tools?.length);
  return hyperOpenUiDocumentLibrary.prompt({
    preamble: 'You author interactive HyperTask project pages (dashboards, homepages, status trackers, and calculators) using OpenUI Lang.',
    bindings: true,
    toolCalls: hasTools,
    tools: options.tools,
    editMode: options.editMode === true,
    inlineMode: false,
    examples: DOCUMENT_EXAMPLES,
    additionalRules: [
      'Output valid OpenUI Lang starting with `root = Root([...])`.',
      'Use Grid(children, columns) with Metric cards, BarChart/LineChart/PieChart, Table, Progress, Callout, and Tabs to build crisp dashboards and homepages.',
      'Use `$variables` with Select, ChoicePicker, Switch, or Slider and `@Set`/`@Reset` for client-side interactive filters and toggles.',
      'Use `@NavigateView(viewId, label)` on Button or ListItem to link directly to existing project views (Kanban, Gantt, Calendar, or Documents).',
      'Never ask for passwords, API keys, or sign-in credentials.',
    ],
  });
}

let cachedChatParser: Parser | null = null;
let cachedDocParser: Parser | null = null;

export function hyperOpenUiParser(kind: 'chat' | 'document' = 'chat'): Parser {
  if (kind === 'document') {
    cachedDocParser ??= createParser(hyperOpenUiDocumentLibrary.toJSONSchema(), 'Root');
    return cachedDocParser;
  }
  cachedChatParser ??= createParser(hyperOpenUiCoreLibrary.toJSONSchema(), 'Root');
  return cachedChatParser;
}

/** Most AST nodes a program may evaluate once every reference and `@Each` loop is expanded. */
export const HYPER_OPENUI_MAX_EXPANDED_NODES = 20_000;
/** Most component occurrences a program may render once every reference and `@Each` loop is expanded. */
export const HYPER_OPENUI_MAX_EXPANDED_COMPONENTS = 1_000;

type HyperOpenUiToken = ReturnType<typeof tokenize>[number];

// Token kinds of @openuidev/lang-core 1.2 (`T` is a const enum that is not exported as a value).
const TK = {
  Newline: 0, LParen: 1, RParen: 2, LBrack: 3, RBrack: 4, LBrace: 5, RBrace: 6, Comma: 7, Colon: 8, Equals: 9,
  True: 10, False: 11, Null: 12, EOF: 13, Str: 14, Num: 15, Ident: 16, Type: 17, StateVar: 18, Dot: 19,
  Minus: 21, Not: 33, Question: 34, BuiltinCall: 35,
} as const;
export function hyperOpenUiStringLiterals(source: string): string[] {
  return tokenize(source).flatMap(token => token.t === TK.Str && typeof token.v === 'string' ? [token.v] : []);
}

const BINARY_TOKENS = new Set([20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]);
const MEMBER_FIELD_TOKENS = new Set<number>([TK.Ident, TK.Type, TK.Str, TK.Num, TK.StateVar]);
// A PascalCase name followed by `(` is a call unless it names a builtin (those need `@`); the lenient parser
// reads `Count(x)` as a reference to `Count` and silently drops `(x)`.
const BUILTIN_NAMES = new Set([
  'Count', 'First', 'Last', 'Sum', 'Avg', 'Min', 'Max', 'Sort', 'Filter', 'Round', 'Abs', 'Floor', 'Ceil', 'Each',
  'Run', 'ToAssistant', 'OpenUrl', 'Set', 'Reset',
]);
/** Names of every component in the HyperTask OpenUI libraries. */
export const HYPER_OPENUI_COMPONENT_NAMES: ReadonlySet<string> = new Set(Object.keys(HYPER_OPENUI_DESCRIPTIONS));

/**
 * Finds characters the OpenUI lexer drops without a token: anything outside strings and comments that is not
 * part of the language, and `$`/`@` that do not start a name.
 */
function unknownCharacter(source: string): string | null {
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (c === '"' || c === "'") {
      for (i++; i < source.length && source[i] !== c; i++) if (source[i] === '\\') i++;
      continue;
    }
    if (c === '#' || (c === '/' && source[i + 1] === '/')) {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (c === '$' || c === '@') {
      if (!/[A-Za-z_]/.test(source[i + 1] ?? '')) return c;
      continue;
    }
    if (!/[A-Za-z0-9_\s()[\]{},:=!<>&|.?+\-*/%]/.test(c)) return c;
  }
  return null;
}

/** Reads one statement's tokens with OpenUI Lang's grammar and fails where the lenient parser would guess. */
function strictStatementError(tokens: readonly HyperOpenUiToken[]): string | null {
  let pos = 0;
  const kind = () => tokens[pos]?.t ?? TK.EOF;
  const fail = (message: string): never => { throw new Error(message); };
  const take = (expected: number, what: string) => {
    if (kind() !== expected) fail(`expected ${what}`);
    pos++;
  };
  const list = (close: number, what: string) => {
    while (kind() !== close) {
      if (kind() === TK.EOF) fail(`missing ${what}`);
      expression();
      if (kind() === TK.Comma) pos++;
      else if (kind() !== close) fail(`expected "," or ${what}`);
    }
    pos++;
  };
  const prefix = () => {
    const token = tokens[pos];
    switch (kind()) {
      case TK.Str: case TK.Num: case TK.True: case TK.False: case TK.Null: case TK.Ident:
        pos++;
        return;
      case TK.StateVar:
        pos++;
        if (kind() === TK.Equals) { pos++; expression(); }
        return;
      case TK.Type: case TK.BuiltinCall: {
        const name = String(token?.v ?? '');
        const call = tokens[pos + 1]?.t === TK.LParen && (kind() === TK.BuiltinCall || !BUILTIN_NAMES.has(name) || name === 'Action');
        pos++;
        if (call) { pos++; list(TK.RParen, '")"'); }
        return;
      }
      case TK.LBrack:
        pos++;
        list(TK.RBrack, '"]"');
        return;
      case TK.LBrace:
        pos++;
        while (kind() !== TK.RBrace) {
          if (!MEMBER_FIELD_TOKENS.has(kind())) fail('expected an object key');
          pos++;
          take(TK.Colon, '":" after an object key');
          expression();
          if (kind() === TK.Comma) pos++;
          else if (kind() !== TK.RBrace) fail('expected "," or "}"');
        }
        pos++;
        return;
      case TK.LParen:
        pos++;
        expression();
        take(TK.RParen, '")"');
        return;
      case TK.Not: case TK.Minus:
        pos++;
        prefix();
        postfix();
        return;
      default:
        fail('unexpected token');
    }
  };
  const postfix = () => {
    for (;;) {
      if (kind() === TK.Dot) {
        pos++;
        if (!MEMBER_FIELD_TOKENS.has(kind())) fail('expected a field name after "."');
        pos++;
      } else if (kind() === TK.LBrack) {
        pos++;
        expression();
        take(TK.RBrack, '"]"');
      } else return;
    }
  };
  function expression(): void {
    prefix();
    postfix();
    for (;;) {
      if (BINARY_TOKENS.has(kind())) {
        pos++;
        prefix();
        postfix();
      } else if (kind() === TK.Question) {
        pos++;
        expression();
        take(TK.Colon, '":" in a conditional');
        expression();
        return;
      } else return;
    }
  }
  try {
    expression();
    if (pos < tokens.length) fail('unexpected text after the expression');
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

type Expansion = { nodes: number; components: number };

function childNodes(node: ASTNode): ASTNode[] {
  const out: ASTNode[] = [];
  const add = (value: unknown) => {
    if (value && typeof value === 'object' && typeof (value as { k?: unknown }).k === 'string') out.push(value as ASTNode);
  };
  for (const [key, value] of Object.entries(node)) {
    if (key === 'mappedProps') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (Array.isArray(item)) item.forEach(add);
        else add(item);
      }
    } else add(value);
  }
  return out;
}

/**
 * Upper bound of the work a program does once references are inlined and `@Each` loops run. Every runtime
 * array is at most as long as the longest array literal, so each loop multiplies its template by that length.
 */
function expandedSize(statements: Map<string, ASTNode>, rootId: string): Expansion {
  const cap = (value: number) => Math.min(value, Number.MAX_SAFE_INTEGER);
  let longestArray = 1;
  for (const ast of statements.values()) {
    const stack = [ast];
    while (stack.length) {
      const node = stack.pop()!;
      if (node.k === 'Arr') longestArray = Math.max(longestArray, node.els.length);
      stack.push(...childNodes(node));
    }
  }
  const memo = new Map<string, Expansion>();
  const active = new Set<string>();
  const sizeOfStatement = (name: string): Expansion => {
    const known = memo.get(name);
    if (known) return known;
    const ast = statements.get(name);
    if (!ast || active.has(name)) return { nodes: 0, components: 0 };
    active.add(name);
    const size = sizeOf(ast);
    active.delete(name);
    memo.set(name, size);
    return size;
  };
  const sizeOf = (node: ASTNode): Expansion => {
    if (node.k === 'Ref') {
      const target = sizeOfStatement(node.n);
      return { nodes: cap(1 + target.nodes), components: target.components };
    }
    const own = { nodes: 1, components: node.k === 'Comp' && HYPER_OPENUI_COMPONENT_NAMES.has(node.name) ? 1 : 0 };
    const children = childNodes(node);
    if (node.k === 'Comp' && node.name === 'Each') {
      const [array, variable, template] = node.args;
      for (const part of [array, variable]) {
        if (!part) continue;
        const size = sizeOf(part);
        own.nodes = cap(own.nodes + size.nodes);
        own.components = cap(own.components + size.components);
      }
      if (template) {
        const size = sizeOf(template);
        own.nodes = cap(own.nodes + longestArray * size.nodes);
        own.components = cap(own.components + longestArray * size.components);
      }
      return own;
    }
    for (const child of children) {
      const size = sizeOf(child);
      own.nodes = cap(own.nodes + size.nodes);
      own.components = cap(own.components + size.components);
    }
    return own;
  };
  const total = { ...sizeOfStatement(rootId) };
  for (const name of statements.keys()) {
    if (!name.startsWith('$')) continue;
    const size = sizeOfStatement(name);
    total.nodes = cap(total.nodes + size.nodes);
    total.components = cap(total.components + size.components);
  }
  return total;
}

/**
 * Checks what OpenUI's lenient parser accepts silently: with `syntax`, text that is not a complete statement
 * (trailing garbage, skipped lines, dropped characters); always, programs whose expansion exceeds the budget.
 * Runs in linear time, so call it before walking a parsed tree.
 */
export function hyperOpenUiSourceProblems(code: string, options: { syntax?: boolean } = {}): string[] {
  const problems: string[] = [];
  let tokens: HyperOpenUiToken[];
  let statements: ReturnType<typeof split>;
  try {
    tokens = tokenize(code);
    statements = split(tokens);
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  if (options.syntax !== false) {
    const character = unknownCharacter(code);
    if (character) problems.push(`Unexpected character ${JSON.stringify(character)}.`);
    const meaningful = tokens.filter(token => token.t !== TK.Newline && token.t !== TK.EOF).length;
    const used = statements.reduce((sum, statement) => sum + statement.tokens.length + 2, 0);
    if (meaningful !== used) problems.push('Every line must be a complete `name = expression` statement.');
    for (const statement of statements) {
      const error = strictStatementError(statement.tokens);
      if (error) problems.push(`${statement.id}: ${error}.`);
    }
  }
  const asts = new Map<string, ASTNode>();
  for (const statement of statements) {
    try {
      asts.set(statement.id, parseExpression(statement.tokens));
    } catch {
      problems.push(`${statement.id}: could not be read.`);
    }
  }
  const size = expandedSize(asts, 'root');
  if (size.nodes > HYPER_OPENUI_MAX_EXPANDED_NODES || size.components > HYPER_OPENUI_MAX_EXPANDED_COMPONENTS) {
    problems.push(
      `Program expands to too many elements (limit ${HYPER_OPENUI_MAX_EXPANDED_COMPONENTS} components and ${HYPER_OPENUI_MAX_EXPANDED_NODES} values). Reuse fewer references or shorten loops.`,
    );
  }
  return problems;
}

/** Validates an OpenUI Lang program against the chat or document library schema. */
export function hyperOpenUiValidate(
  code: string,
  kind: 'chat' | 'document' = 'chat',
): { valid: boolean; errors: string[]; incomplete: boolean } {
  const trimmed = code.trim();
  if (!trimmed) return { valid: false, errors: ['OpenUI Lang source is empty.'], incomplete: false };
  try {
    const sourceProblems = hyperOpenUiSourceProblems(trimmed);
    const result = hyperOpenUiParser(kind).parse(trimmed);
    const errors = result.meta.errors
      .filter(error => error.severity !== 'warning')
      .map(error => `${error.component}${error.path ? ` (${error.path})` : ''}: ${error.message}`);
    if (!result.root && !result.rootExpression) errors.unshift('Program must define a valid root = Root(...) statement.');
    if (result.meta.incomplete) errors.push('OpenUI Lang program is incomplete or truncated.');
    else errors.push(...sourceProblems);
    return {
      valid: errors.length === 0 && !result.meta.incomplete && Boolean(result.root || result.rootExpression),
      errors,
      incomplete: result.meta.incomplete,
    };
  } catch (error) {
    return {
      valid: false,
      errors: [error instanceof Error ? error.message : String(error)],
      incomplete: false,
    };
  }
}

/** Merges an OpenUI Lang patch into an existing program using `mergeStatements`. */
export function hyperOpenUiMerge(existing: string, patch: string): string {
  return mergeStatements(existing, patch, 'root');
}

// --- Shared wire/IPC schemas for Hyper-Bot chat interactive replies ---

const openUiScalar = z.union([z.string().max(2000), z.number().finite(), z.boolean(), z.null()]);
const openUiValue = z.union([openUiScalar, z.array(openUiScalar).max(24)]);

const boundedOpenUiRecord = (label: string) =>
  z.record(z.string().min(1).max(128), openUiValue)
    .refine(
      record => Object.keys(record).length <= 24 && JSON.stringify(record).length <= 8000,
      `${label} values are too large.`,
    );

export type HyperBotOpenUiValue = z.infer<typeof openUiValue>;

export const HyperBotOpenUiSourceSchema = z.string().min(1).max(32_000);

export const HyperBotOpenUiActionSchema = z.strictObject({
  type: z.literal('continue_conversation'),
  label: z.string().min(1).max(200),
  sourceStatementId: z.string().min(1).max(128).optional(),
  formName: z.string().min(1).max(128).optional(),
  context: boundedOpenUiRecord('Interactive reply').optional(),
  formState: boundedOpenUiRecord('Form').optional(),
});

export type HyperBotOpenUiAction = z.infer<typeof HyperBotOpenUiActionSchema>;

export const HyperBotOpenUiInteractionSchema = z.strictObject({
  messageId: z.uuid(),
  action: HyperBotOpenUiActionSchema,
});

export type HyperBotOpenUiInteraction = z.infer<typeof HyperBotOpenUiInteractionSchema>;

// --- A2UI-era records kept in bots.json; read-only, so older files round-trip without losing data ---

/** A click recorded before OpenUI replaced A2UI. Stored and shown as is; never validated or replayed. */
export const HyperBotLegacyA2uiInteractionSchema = z.strictObject({
  messageId: z.uuid(),
  action: z.strictObject({
    surfaceId: z.string().min(1).max(128),
    sourceComponentId: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
    context: z.record(z.string().min(1).max(128), z.unknown()),
  }),
});

export type HyperBotLegacyA2uiInteraction = z.infer<typeof HyperBotLegacyA2uiInteractionSchema>;

/** The A2UI messages of a reply made before OpenUI, kept opaque. */
export const HyperBotLegacyA2uiPayloadSchema = z.array(z.unknown()).min(1).max(64);
