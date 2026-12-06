import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import { useDirection } from '@base-ui/react/direction-provider';
import { textDirection } from '@/lib/HyperTextDirection';
import {
  createLibrary,
  defineComponent,
  FormNameContext,
  FormValidationContext,
  useCreateFormValidation,
  useFormName,
  useFormValidation,
  useGetFieldValue,
  useIsStreaming,
  useSetDefaultValue,
  useSetFieldValue,
  useStateField,
  useTriggerAction,
  type ActionPlan,
  type BindSource,
  type ComponentRenderProps,
} from '@openuidev/react-lang';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
  Minus,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { z } from 'zod';
import {
  HYPER_OPENUI_COMPONENT_GROUPS,
  HYPER_OPENUI_DESCRIPTIONS,
  HyperOpenUiBadgeProps,
  HyperOpenUiBarChartProps,
  HyperOpenUiButtonProps,
  HyperOpenUiCalloutProps,
  HyperOpenUiCardProps,
  HyperOpenUiCheckBoxProps,
  HyperOpenUiChoicePickerProps,
  HyperOpenUiDateTimeInputProps,
  HyperOpenUiDividerProps,
  HyperOpenUiFormProps,
  HyperOpenUiGridProps,
  HyperOpenUiHeadingProps,
  HyperOpenUiKeyValueListProps,
  HyperOpenUiLineChartProps,
  HyperOpenUiListItemProps,
  HyperOpenUiListProps,
  HyperOpenUiMarkdownProps,
  HyperOpenUiMetricProps,
  HyperOpenUiNavigateViewAction,
  HyperOpenUiPieChartProps,
  HyperOpenUiProgressProps,
  HyperOpenUiRootProps,
  HyperOpenUiSectionProps,
  HyperOpenUiSelectProps,
  HyperOpenUiSliderProps,
  HyperOpenUiStackProps,
  HyperOpenUiSwitchProps,
  HyperOpenUiTabItemProps,
  HyperOpenUiTableProps,
  HyperOpenUiTextFieldProps,
  HyperOpenUiTextProps,
} from '@shared/HyperOpenUiSpec';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/alert';
import { Badge, type BadgeProps } from '@/components/reui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress, ProgressLabel, ProgressValue } from '@/components/ui/progress';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { HyperMarkdown } from '@/features/hyper-openbot/transcript/HyperMarkdown';
import { cn } from '@/lib/utils';
import { HyperOpenUiBarChart, HyperOpenUiLineChart, HyperOpenUiPieChart } from './HyperOpenUiCharts';
import { useTr } from '@/i18n';

/** Shares the program identity of the most recent trusted button/item click with HyperOpenUiRenderer. */
export const HyperOpenUiActionSourceContext = createContext<MutableRefObject<string | undefined> | null>(null);

type HyperOpenUiSubmitEntry = { primary: boolean; activate: () => void };

/** Lets a Form find its buttons, so Enter in a single-field form runs the form's primary button. */
const HyperOpenUiFormSubmitContext = createContext<Map<symbol, HyperOpenUiSubmitEntry> | null>(null);

/**
 * The node's identity in the program: its statement id, or the parser's component id (`stmt.N`) for inline
 * and conditional components. The main process derives the same ids from the stored program.
 */
function sourceIdOf(statementId: string | undefined, bindSource: BindSource<never> | undefined): string | undefined {
  const id = (bindSource?.() as Record<string, unknown> | undefined)?.['data-openui-source'];
  return typeof id === 'string' && id ? id : statementId;
}

/** Runs a button/item action with its identity, which stays readable for every step the action sends. */
function useHyperOpenUiTrigger(sourceId: string | undefined) {
  const triggerAction = useTriggerAction();
  const sourceRef = useContext(HyperOpenUiActionSourceContext);
  return (label: string, formName: string | undefined, actionValue: unknown) => {
    if (sourceRef) sourceRef.current = sourceId;
    void Promise.resolve(triggerAction(label, formName, asActionArg(actionValue))).finally(() => {
      if (sourceRef && sourceRef.current === sourceId) sourceRef.current = undefined;
    });
  };
}

function sameFieldValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b);
  return Object.is(a, b);
}

/**
 * Keeps the form's copy of a field equal to the value the control shows. It writes only when they differ;
 * passing a fresh value each render (e.g. a selection array) with no existing value rewrote the store on
 * every render and looped.
 */
function useFormFieldSync(componentType: string, name: string, value: unknown) {
  const formName = useFormName();
  const getFieldValue = useGetFieldValue();
  const stored = getFieldValue(formName, name);
  const key = JSON.stringify(value ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stable = useMemo(() => value, [key]);
  useSetDefaultValue({
    formName,
    componentType,
    name,
    existingValue: sameFieldValue(stored, stable) ? stored : undefined,
    defaultValue: stable,
  });
}

const ALIGN_MAP = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  stretch: 'stretch',
} as const;

const JUSTIFY_MAP = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  between: 'space-between',
  around: 'space-around',
  evenly: 'space-evenly',
} as const;

const GAP_CLASS = {
  none: 'gap-0',
  xs: 'gap-1',
  sm: 'gap-2',
  md: 'gap-3',
  lg: 'gap-5',
} as const;

const GRID_COLS_CLASS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
  4: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4',
};

function mapBadgeVariant(variant?: z.infer<typeof HyperOpenUiBadgeProps>['variant']): BadgeProps['variant'] {
  switch (variant) {
    case 'secondary': return 'secondary';
    case 'outline': return 'outline';
    case 'info': return 'info-light';
    case 'success': return 'success-light';
    case 'warning': return 'warning-light';
    case 'danger': return 'destructive-light';
    default: return 'primary-light';
  }
}

function renderChildList(children: unknown, renderNode: (value: unknown) => ReactNode): ReactNode {
  if (!Array.isArray(children)) return renderNode(children);
  return children.map((child, index) => <Fragment key={index}>{renderNode(child)}</Fragment>);
}

function asActionArg(value: unknown): ActionPlan | { type?: string; params?: Record<string, unknown> } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  return value as ActionPlan | { type?: string; params?: Record<string, unknown> };
}

function useRequiredField(name: string, required: boolean | undefined, value: unknown) {
  const validation = useFormValidation();
  const latest = useRef(value);
  latest.current = value;

  useEffect(() => {
    if (!validation || !required || !name) return;
    validation.registerField(name, [{ type: 'required' }], () => latest.current);
    return () => validation.unregisterField(name);
  }, [validation, required, name]);

  return {
    error: validation?.getFieldError(name),
    onUpdated: (next: unknown) => {
      if (!validation || !name) return;
      if (required) validation.validateField(name, next, [{ type: 'required' }]);
      else validation.clearFieldError(name);
    },
  };
}

// --- Layout Components ---

function HyperOpenUiRoot({ props, renderNode, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiRootProps>>) {
  return (
    <div {...bindSource?.()} className="hyper-openui-root grid min-w-0 gap-3">
      {renderChildList(props.children, renderNode)}
    </div>
  );
}

function HyperOpenUiCard({ props, renderNode, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiCardProps>>) {
  return (
    <Card {...bindSource?.()} className="hyper-openui-card border border-border bg-card shadow-xs ring-0">
      {(props.title || props.subtitle) && (
        <CardHeader>
          {props.title && <CardTitle dir="auto" className="text-start [unicode-bidi:plaintext]">{props.title}</CardTitle>}
          {props.subtitle && <CardDescription dir="auto" className="text-start [unicode-bidi:plaintext]">{props.subtitle}</CardDescription>}
        </CardHeader>
      )}
      <CardContent className="grid min-w-0 gap-3">
        {renderChildList(props.children, renderNode)}
      </CardContent>
    </Card>
  );
}

function HyperOpenUiStack({ props, renderNode, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiStackProps>>) {
  const horizontal = props.direction === 'horizontal';
  const style: CSSProperties = {
    alignItems: ALIGN_MAP[props.align ?? (horizontal ? 'center' : 'stretch')],
    justifyContent: JUSTIFY_MAP[props.justify ?? 'start'],
  };
  return (
    <div
      {...bindSource?.()}
      className={cn(
        'hyper-openui-stack flex min-w-0',
        horizontal ? 'flex-row' : 'flex-col',
        horizontal && (props.wrap ?? true) && 'flex-wrap',
        GAP_CLASS[props.gap ?? 'md'],
      )}
      style={style}
    >
      {renderChildList(props.children, renderNode)}
    </div>
  );
}

function HyperOpenUiGrid({ props, renderNode, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiGridProps>>) {
  const cols = Math.min(4, Math.max(1, Math.round(props.columns ?? 2)));
  return (
    <div
      {...bindSource?.()}
      className={cn('hyper-openui-grid grid min-w-0', GRID_COLS_CLASS[cols] ?? GRID_COLS_CLASS[2], GAP_CLASS[props.gap ?? 'md'])}
    >
      {renderChildList(props.children, renderNode)}
    </div>
  );
}

function HyperOpenUiSection({ props, renderNode, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiSectionProps>>) {
  const [open, setOpen] = useState(props.defaultOpen ?? true);
  return (
    <Collapsible {...bindSource?.()} open={open} onOpenChange={setOpen} className="rounded-lg border border-border bg-card/50">
      <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-start text-sm font-medium text-foreground transition-colors hover:bg-muted/50">
        <span className="grid min-w-0 gap-0.5">
          <span dir="auto" className="truncate [unicode-bidi:plaintext]">{props.title}</span>
          {props.description && <span dir="auto" className="text-xs font-normal text-muted-foreground [unicode-bidi:plaintext]">{props.description}</span>}
        </span>
        {open ? <ChevronDown className="size-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-4 shrink-0 text-muted-foreground hyper-mirror-icon" />}
      </CollapsibleTrigger>
      <CollapsibleContent className="grid min-w-0 gap-3 border-t border-border px-3 py-3">
        {renderChildList(props.children, renderNode)}
      </CollapsibleContent>
    </Collapsible>
  );
}

function HyperOpenUiTabItem({ props, renderNode, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiTabItemProps>>) {
  return (
    <div {...bindSource?.()} className="grid min-w-0 gap-3">
      {renderChildList(props.children, renderNode)}
    </div>
  );
}

const reactTabItem = defineComponent({
  name: 'TabItem',
  props: HyperOpenUiTabItemProps,
  description: HYPER_OPENUI_DESCRIPTIONS.TabItem,
  component: HyperOpenUiTabItem,
});

const HyperOpenUiReactTabsProps = z.object({
  tabs: z.array(reactTabItem.ref),
  defaultTab: z.string().optional(),
});

function HyperOpenUiTabs({ props, renderNode, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiReactTabsProps>>) {
  const validTabs = (Array.isArray(props.tabs) ? props.tabs : []).filter(
    (tab): tab is NonNullable<typeof tab> => Boolean(tab && tab.props && typeof tab.props.value === 'string'),
  );
  if (!validTabs.length) return null;
  const initial = props.defaultTab && validTabs.some(tab => tab.props.value === props.defaultTab)
    ? props.defaultTab
    : validTabs[0]!.props.value;
  return (
    <Tabs {...bindSource?.()} defaultValue={initial} className="min-w-0">
      <TabsList className="max-w-full justify-start overflow-x-auto">
        {validTabs.map(tab => (
          <TabsTrigger key={tab.props.value} value={tab.props.value}>
            <bdi>{tab.props.label}</bdi>
          </TabsTrigger>
        ))}
      </TabsList>
      {validTabs.map(tab => (
        <TabsContent key={tab.props.value} value={tab.props.value} className="grid min-w-0 gap-3 pt-2">
          {renderChildList(tab.props.children, renderNode)}
        </TabsContent>
      ))}
    </Tabs>
  );
}

function HyperOpenUiDivider({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiDividerProps>>) {
  if (!props.label) return <Separator {...bindSource?.()} />;
  return (
    <div {...bindSource?.()} className="flex items-center gap-2 text-xs text-muted-foreground">
      <Separator className="flex-1" />
      <span dir="auto" className="shrink-0 [unicode-bidi:plaintext]">{props.label}</span>
      <Separator className="flex-1" />
    </div>
  );
}

function HyperOpenUiCallout({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiCalloutProps>>) {
  const variant = props.variant === 'danger' ? 'destructive' : (props.variant ?? 'default');
  const Icon = props.variant === 'danger'
    ? AlertCircle
    : props.variant === 'warning'
      ? AlertTriangle
      : props.variant === 'success'
        ? CheckCircle2
        : Info;
  return (
    <Alert {...bindSource?.()} variant={variant}>
      <Icon className="size-4" />
      <AlertTitle dir="auto" className="text-start [unicode-bidi:plaintext]">{props.title}</AlertTitle>
      {props.description && (
        <AlertDescription dir="auto" className="text-start [unicode-bidi:plaintext]">{props.description}</AlertDescription>
      )}
    </Alert>
  );
}

// --- Display & Charts Components ---

function HyperOpenUiHeading({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiHeadingProps>>) {
  const level = props.level ?? 'h2';
  const classes = level === 'h1'
    ? 'text-xl font-semibold tracking-tight text-foreground'
    : level === 'h2'
      ? 'text-base font-semibold tracking-tight text-foreground'
      : level === 'h3'
        ? 'text-sm font-semibold text-foreground'
        : 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';
  const shared = { ...bindSource?.(), dir: 'auto' as const, className: cn(classes, 'text-start [unicode-bidi:plaintext]') };
  if (level === 'h1') return <h1 {...shared}>{props.text}</h1>;
  if (level === 'h3') return <h3 {...shared}>{props.text}</h3>;
  if (level === 'h4') return <h4 {...shared}>{props.text}</h4>;
  return <h2 {...shared}>{props.text}</h2>;
}

function HyperOpenUiText({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiTextProps>>) {
  return (
    <p
      {...bindSource?.()}
      dir="auto"
      className={cn(
        'm-0 text-start whitespace-pre-wrap break-words [unicode-bidi:plaintext]',
        props.variant === 'caption' && 'text-xs text-muted-foreground',
        props.variant === 'muted' && 'text-sm text-muted-foreground',
        props.variant === 'lead' && 'text-base text-foreground',
        (!props.variant || props.variant === 'body') && 'text-sm text-foreground',
      )}
    >
      {props.text}
    </p>
  );
}

function HyperOpenUiMarkdown({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiMarkdownProps>>) {
  return (
    <div {...bindSource?.()} dir="auto" className="min-w-0 [unicode-bidi:plaintext]">
      <HyperMarkdown content={props.content ?? ''} directional />
    </div>
  );
}

function HyperOpenUiBadge({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiBadgeProps>>) {
  return (
    <Badge {...bindSource?.()} variant={mapBadgeVariant(props.variant)} radius="full">
      <bdi>{props.label}</bdi>
    </Badge>
  );
}

function HyperOpenUiMetric({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiMetricProps>>) {
  const TrendIcon = props.trend === 'up' ? TrendingUp : props.trend === 'down' ? TrendingDown : Minus;
  const trendColor = props.trend === 'up'
    ? 'text-emerald-600 dark:text-emerald-400'
    : props.trend === 'down'
      ? 'text-destructive'
      : 'text-muted-foreground';
  return (
    <div {...bindSource?.()} className="grid min-w-0 gap-1 rounded-lg border border-border bg-card p-3 shadow-xs">
      <span dir="auto" className="text-xs font-medium text-muted-foreground text-start [unicode-bidi:plaintext]">{props.label}</span>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">{String(props.value ?? '')}</span>
        {props.delta && (
          <span className={cn('inline-flex items-center gap-1 text-xs font-medium', trendColor)}>
            <TrendIcon className="size-3.5" aria-hidden />
            <span>{props.delta}</span>
          </span>
        )}
      </div>
      {props.caption && <span dir="auto" className="text-xs text-muted-foreground text-start [unicode-bidi:plaintext]">{props.caption}</span>}
    </div>
  );
}

function HyperOpenUiProgress({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiProgressProps>>) {
  const max = props.max && props.max > 0 ? props.max : 100;
  const raw = Number.isFinite(props.value) ? props.value : 0;
  const clamped = Math.max(0, Math.min(max, raw));
  const pct = Math.round((clamped / max) * 100);
  return (
    <Progress {...bindSource?.()} value={pct} max={100} className="w-full gap-1.5">
      {props.label && <ProgressLabel className="text-xs">{props.label}</ProgressLabel>}
      {(props.showValue ?? true) && <ProgressValue className="text-xs">{() => `${pct}%`}</ProgressValue>}
    </Progress>
  );
}

function HyperOpenUiListItem({ props, statementId, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiListItemProps>>) {
  const formName = useFormName();
  const isStreaming = useIsStreaming();
  const trigger = useHyperOpenUiTrigger(sourceIdOf(statementId, bindSource as BindSource<never> | undefined));
  const clickable = Boolean(props.action);

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (!event.nativeEvent.isTrusted || isStreaming) return;
    trigger(props.title, formName, props.action);
  };

  const inner = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="grid min-w-0 gap-0.5 text-start">
        <span dir="auto" className="truncate text-sm font-medium text-foreground [unicode-bidi:plaintext]">{props.title}</span>
        {props.subtitle && (
          <span dir="auto" className="text-xs text-muted-foreground [unicode-bidi:plaintext]">{props.subtitle}</span>
        )}
      </div>
      {props.badge && <Badge variant={mapBadgeVariant(props.badgeVariant)} radius="full"><bdi>{props.badge}</bdi></Badge>}
    </div>
  );

  if (clickable) {
    return (
      <button
        {...bindSource?.()}
        type="button"
        disabled={isStreaming}
        onClick={handleClick}
        className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-start transition-colors hover:bg-muted/60 disabled:opacity-60"
      >
        {inner}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground hyper-mirror-icon" aria-hidden />
      </button>
    );
  }

  return (
    <div {...bindSource?.()} className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-card/60 px-3 py-2">
      {inner}
    </div>
  );
}

function HyperOpenUiList({ props, renderNode, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiListProps>>) {
  const items = Array.isArray(props.items) ? props.items : [];
  const listClass = cn(
    'm-0 flex min-w-0 gap-2 p-0',
    props.ordered ? 'list-decimal ps-5' : 'list-none',
    props.direction === 'horizontal' ? 'flex-row flex-wrap' : 'flex-col',
  );
  if (props.ordered) {
    return (
      <ol {...bindSource?.()} className={listClass}>
        {items.map((item, idx) => <li key={idx} className="min-w-0">{renderNode(item)}</li>)}
      </ol>
    );
  }
  return (
    <ul {...bindSource?.()} className={listClass}>
      {items.map((item, idx) => <li key={idx} className="min-w-0">{renderNode(item)}</li>)}
    </ul>
  );
}

function HyperOpenUiKeyValueList({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiKeyValueListProps>>) {
  const items = Array.isArray(props.items) ? props.items : [];
  return (
    <dl {...bindSource?.()} className="m-0 grid min-w-0 divide-y divide-border rounded-lg border border-border bg-card/50">
      {items.map((item, idx) => (
        <div key={`${item.label}-${idx}`} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2 text-sm">
          <dt dir="auto" className="text-xs font-medium text-muted-foreground [unicode-bidi:plaintext]">{item.label}</dt>
          <dd dir="auto" className="m-0 font-medium text-foreground [unicode-bidi:plaintext]">{String(item.value ?? '')}</dd>
        </div>
      ))}
    </dl>
  );
}

function HyperOpenUiTable({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiTableProps>>) {
  const columns = Array.isArray(props.columns) ? props.columns : [];
  const rows = Array.isArray(props.rows) ? props.rows : [];
  return (
    <div {...bindSource?.()} className="min-w-0 overflow-hidden rounded-lg border border-border bg-card">
      <Table>
        {props.caption && <TableCaption dir="auto" className="pb-2 text-xs">{props.caption}</TableCaption>}
        {columns.length > 0 && (
          <TableHeader>
            <TableRow>
              {columns.map((col, idx) => (
                <TableHead key={`${col}-${idx}`} dir="auto" className="text-xs">{col}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
        )}
        <TableBody>
          {rows.map((row, rowIdx) => (
            <TableRow key={rowIdx}>
              {(Array.isArray(row) ? row : []).map((cell, cellIdx) => (
                <TableCell key={cellIdx} dir="auto" className="text-xs text-start">
                  {cell === null || cell === undefined ? '—' : String(cell)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

// --- Interactive & Form Components ---

function HyperOpenUiForm({ props, renderNode, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiFormProps>>) {
  const validation = useCreateFormValidation();
  const [buttons] = useState(() => new Map<symbol, HyperOpenUiSubmitEntry>());

  // The browser submits a form with a single text field when Enter is pressed in it: run the primary button,
  // or the only button.
  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!event.nativeEvent.isTrusted) return;
    const entries = [...buttons.values()];
    const target = entries.find(entry => entry.primary) ?? (entries.length === 1 ? entries[0] : undefined);
    target?.activate();
  };

  return (
    <FormNameContext.Provider value={props.name}>
      <FormValidationContext.Provider value={validation}>
        <HyperOpenUiFormSubmitContext.Provider value={buttons}>
          <form
            {...bindSource?.()}
            name={props.name}
            noValidate
            onSubmit={handleSubmit}
            className="grid min-w-0 gap-3"
          >
            {renderChildList(props.children, renderNode)}
          </form>
        </HyperOpenUiFormSubmitContext.Provider>
      </FormValidationContext.Provider>
    </FormNameContext.Provider>
  );
}

function HyperOpenUiButton({ props, statementId, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiButtonProps>>) {
  const formName = useFormName();
  const validation = useFormValidation();
  const isStreaming = useIsStreaming();
  const trigger = useHyperOpenUiTrigger(sourceIdOf(statementId, bindSource as BindSource<never> | undefined));
  const submitButtons = useContext(HyperOpenUiFormSubmitContext);

  const variant = props.variant === 'primary'
    ? 'default'
    : props.variant === 'destructive'
      ? 'destructive'
      : props.variant === 'outline'
        ? 'outline'
        : props.variant === 'ghost'
          ? 'ghost'
          : 'secondary';

  const activate = () => {
    if (isStreaming) return;
    if (validation && !validation.validateForm()) return;
    trigger(props.label, formName, props.action);
  };
  const latest = useRef(activate);
  latest.current = activate;
  const primary = props.variant === 'primary';

  useEffect(() => {
    if (!submitButtons) return;
    const key = Symbol('button');
    submitButtons.set(key, { primary, activate: () => latest.current() });
    return () => { submitButtons.delete(key); };
  }, [submitButtons, primary]);

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (!event.nativeEvent.isTrusted) return;
    activate();
  };

  return (
    <Button
      {...bindSource?.()}
      type="button"
      size="sm"
      variant={variant}
      disabled={isStreaming}
      className={cn(
        'h-8 max-w-full rounded-full px-3 whitespace-normal',
        props.variant === 'primary' && 'hyper-bot-openui-primary',
      )}
      onClick={handleClick}
    >
      <bdi>{props.label}</bdi>
    </Button>
  );
}

function HyperOpenUiTextField({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiTextFieldProps>>) {
  const id = useId();
  const direction = useDirection();
  const formName = useFormName();
  const setFieldValue = useSetFieldValue();
  const isStreaming = useIsStreaming();
  const field = useStateField(props.name, props.value);
  const currentValue = typeof field.value === 'string' ? field.value : field.value == null ? '' : String(field.value);
  const { error, onUpdated } = useRequiredField(props.name, props.required, currentValue);

  useFormFieldSync('TextField', props.name, currentValue);

  const handleChange = (next: string) => {
    field.setValue(next);
    if (field.isReactive && formName) setFieldValue(formName, 'TextField', props.name, next, false);
    onUpdated(next);
  };

  const shared = {
    id,
    value: currentValue,
    placeholder: props.placeholder,
    dir: currentValue ? 'auto' : textDirection(props.placeholder ?? '') ?? direction,
    className: 'text-start',
    disabled: isStreaming,
    autoComplete: 'off',
    'aria-invalid': Boolean(error) || undefined,
  };

  return (
    <div {...bindSource?.()} className="grid min-w-0 gap-1.5">
      {props.label && <Label htmlFor={id} className="text-xs"><bdi>{props.label}</bdi></Label>}
      {props.variant === 'longText'
        ? <Textarea {...shared} onChange={event => handleChange(event.target.value)} />
        : <Input {...shared} type={props.variant === 'number' ? 'number' : 'text'} onChange={event => handleChange(event.target.value)} />}
      {error && <p className="m-0 text-xs text-destructive" role="alert">{error}</p>}
    </div>
  );
}

function HyperOpenUiCheckBox({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiCheckBoxProps>>) {
  const id = useId();
  const formName = useFormName();
  const setFieldValue = useSetFieldValue();
  const isStreaming = useIsStreaming();
  const field = useStateField(props.name, props.checked);
  const checked = Boolean(field.value);
  const { error, onUpdated } = useRequiredField(props.name, props.required, checked || undefined);

  useFormFieldSync('CheckBox', props.name, checked);

  const handleChange = (next: boolean) => {
    field.setValue(next);
    if (field.isReactive && formName) setFieldValue(formName, 'CheckBox', props.name, next, false);
    onUpdated(next || undefined);
  };

  return (
    <div {...bindSource?.()} className="grid gap-1">
      <div className="flex items-center gap-2">
        <Checkbox id={id} checked={checked} disabled={isStreaming} onCheckedChange={value => handleChange(Boolean(value))} />
        <Label htmlFor={id} className="text-sm"><bdi>{props.label}</bdi></Label>
      </div>
      {error && <p className="m-0 text-xs text-destructive" role="alert">{error}</p>}
    </div>
  );
}

function HyperOpenUiSwitch({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiSwitchProps>>) {
  const id = useId();
  const formName = useFormName();
  const setFieldValue = useSetFieldValue();
  const isStreaming = useIsStreaming();
  const field = useStateField(props.name, props.checked);
  const checked = Boolean(field.value);

  useFormFieldSync('Switch', props.name, checked);

  const handleChange = (next: boolean) => {
    field.setValue(next);
    if (field.isReactive && formName) setFieldValue(formName, 'Switch', props.name, next, false);
  };

  return (
    <div {...bindSource?.()} className="flex items-center justify-between gap-2">
      <Label htmlFor={id} className="text-sm"><bdi>{props.label}</bdi></Label>
      <Switch id={id} checked={checked} disabled={isStreaming} onCheckedChange={value => handleChange(Boolean(value))} />
    </div>
  );
}

function HyperOpenUiChoicePicker({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiChoicePickerProps>>) {
  const { tr } = useTr();
  const [filter, setFilter] = useState('');
  const id = useId();
  const formName = useFormName();
  const setFieldValue = useSetFieldValue();
  const isStreaming = useIsStreaming();
  const field = useStateField(props.name, props.value);
  const multiple = Boolean(props.multiple);
  const selected = Array.isArray(field.value)
    ? field.value.map(String)
    : typeof field.value === 'string' && field.value
      ? [field.value]
      : [];
  const options = Array.isArray(props.options) ? props.options : [];
  const filtered = options.filter(
    option => !props.filterable || (option.label || option.value).toLocaleLowerCase().includes(filter.toLocaleLowerCase()),
  );
  const { error, onUpdated } = useRequiredField(props.name, props.required, multiple ? selected : selected[0]);

  useFormFieldSync('ChoicePicker', props.name, multiple ? selected : (selected[0] ?? ''));

  const pick = (value: string) => {
    const next = multiple
      ? (selected.includes(value) ? selected.filter(item => item !== value) : [...selected, value])
      : value;
    field.setValue(next);
    if (field.isReactive && formName) setFieldValue(formName, 'ChoicePicker', props.name, next, false);
    onUpdated(next);
  };

  const style = props.displayStyle ?? (multiple ? 'checkbox' : 'radio');

  return (
    <fieldset {...bindSource?.()} className="grid min-w-0 gap-2 border-0 p-0" disabled={isStreaming}>
      {props.label && <legend className="mb-1 text-xs font-medium text-foreground"><bdi>{props.label}</bdi></legend>}
      {props.filterable && (
        <Input
          type="search"
          dir="auto"
          className="text-start"
          aria-label={props.label ? tr('hyperOpenBot.interactive.filterLabel', { namedArgs: { label: props.label } }) : tr('hyperOpenBot.interactive.filterOptions')}
          placeholder={tr('hyperOpenBot.interactive.filterPlaceholder')}
          value={filter}
          onChange={event => setFilter(event.target.value)}
        />
      )}
      {style === 'chips' ? (
        <div className="flex flex-wrap gap-2">
          {filtered.map(option => {
            const active = selected.includes(option.value);
            return (
              <Button
                key={option.value}
                type="button"
                size="sm"
                variant={active ? 'secondary' : 'outline'}
                aria-pressed={active}
                className="rounded-full"
                onClick={() => pick(option.value)}
              >
                <bdi>{option.label || option.value}</bdi>
              </Button>
            );
          })}
        </div>
      ) : multiple || style === 'checkbox' ? (
        <div className="grid gap-2">
          {filtered.map((option, index) => (
            <div key={option.value} className="flex items-center gap-2">
              <Checkbox id={`${id}-${index}`} checked={selected.includes(option.value)} onCheckedChange={() => pick(option.value)} />
              <Label htmlFor={`${id}-${index}`}><bdi>{option.label || option.value}</bdi></Label>
            </div>
          ))}
        </div>
      ) : (
        <RadioGroup value={selected[0] ?? ''} onValueChange={value => pick(String(value))} aria-label={props.label}>
          {filtered.map((option, index) => (
            <div key={option.value} className="flex items-center gap-2">
              <RadioGroupItem id={`${id}-${index}`} value={option.value} />
              <Label htmlFor={`${id}-${index}`}><bdi>{option.label || option.value}</bdi></Label>
            </div>
          ))}
        </RadioGroup>
      )}
      {error && <p className="m-0 text-xs text-destructive" role="alert">{error}</p>}
    </fieldset>
  );
}

function HyperOpenUiSelect({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiSelectProps>>) {
  const { tr } = useTr();
  const id = useId();
  const direction = useDirection();
  const formName = useFormName();
  const setFieldValue = useSetFieldValue();
  const isStreaming = useIsStreaming();
  const field = useStateField(props.name, props.value);
  const currentValue = typeof field.value === 'string' ? field.value : '';
  const options = Array.isArray(props.options) ? props.options : [];
  const { error, onUpdated } = useRequiredField(props.name, props.required, currentValue);

  useFormFieldSync('Select', props.name, currentValue);

  const handleChange = (next: string | null) => {
    const val = next ?? '';
    field.setValue(val);
    if (field.isReactive && formName) setFieldValue(formName, 'Select', props.name, val, false);
    onUpdated(val);
  };

  return (
    <div {...bindSource?.()} className="grid min-w-0 gap-1.5">
      {props.label && <Label htmlFor={id} className="text-xs"><bdi>{props.label}</bdi></Label>}
      <Select value={currentValue || null} onValueChange={handleChange} disabled={isStreaming}>
        <SelectTrigger id={id} className="w-full" aria-invalid={Boolean(error) || undefined}>
          <SelectValue dir="auto" placeholder={props.placeholder ?? tr('hyperOpenBot.interactive.chooseAnOption')} />
        </SelectTrigger>
        <SelectContent dir={direction} className="hyper-openui-select-options">
          {options.map(option => (
            <SelectItem key={option.value} value={option.value}>
              <bdi>{option.label || option.value}</bdi>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error && <p className="m-0 text-xs text-destructive" role="alert">{error}</p>}
    </div>
  );
}

function HyperOpenUiSlider({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiSliderProps>>) {
  const formName = useFormName();
  const setFieldValue = useSetFieldValue();
  const isStreaming = useIsStreaming();
  const min = Number.isFinite(props.min) ? props.min : 0;
  const max = Math.max(min, Number.isFinite(props.max) ? props.max : 100);
  const field = useStateField(props.name, props.value);
  const currentValue = typeof field.value === 'number' && Number.isFinite(field.value) ? field.value : min;

  useFormFieldSync('Slider', props.name, currentValue);

  const handleChange = (raw: number | readonly number[]) => {
    const next = Array.isArray(raw) ? raw[0]! : (raw as number);
    field.setValue(next);
    if (field.isReactive && formName) setFieldValue(formName, 'Slider', props.name, next, false);
  };

  return (
    <div {...bindSource?.()} className="grid min-w-0 gap-2">
      <div className="flex items-center justify-between gap-2 text-xs">
        {props.label && <span className="font-medium text-foreground"><bdi>{props.label}</bdi></span>}
        <span className="tabular-nums text-muted-foreground" dir="ltr">{currentValue}</span>
      </div>
      <Slider
        value={[currentValue]}
        min={min}
        max={max}
        step={props.step ?? 1}
        disabled={isStreaming || min === max}
        aria-label={props.label ?? props.name}
        onValueChange={handleChange}
      />
    </div>
  );
}

function HyperOpenUiDateTimeInput({ props, bindSource }: ComponentRenderProps<z.infer<typeof HyperOpenUiDateTimeInputProps>>) {
  const { tr } = useTr();
  const id = useId();
  const formName = useFormName();
  const setFieldValue = useSetFieldValue();
  const isStreaming = useIsStreaming();
  const mode = props.mode ?? 'date';
  const type = mode === 'datetime' ? 'datetime-local' : mode === 'time' ? 'time' : 'date';
  const field = useStateField(props.name, props.value);
  const currentValue = typeof field.value === 'string' ? field.value : '';
  const { error, onUpdated } = useRequiredField(props.name, props.required, currentValue);

  useFormFieldSync('DateTimeInput', props.name, currentValue);

  const format = (value?: string) => {
    if (!value) return '';
    const day = value.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    const clock = value.match(/(?:^|T)(\d{2}:\d{2})/)?.[1];
    if (mode === 'datetime') return day && clock ? `${day}T${clock}` : '';
    return (mode === 'date' ? day : clock) ?? '';
  };

  const handleChange = (raw: string) => {
    const next = raw && mode === 'datetime' ? `${raw}:00` : raw;
    field.setValue(next);
    if (field.isReactive && formName) setFieldValue(formName, 'DateTimeInput', props.name, next, false);
    onUpdated(next);
  };

  return (
    <div {...bindSource?.()} className="grid min-w-0 gap-1.5">
      {props.label && <Label htmlFor={id} className="text-xs"><bdi>{props.label}</bdi></Label>}
      <Input
        id={id}
        type={type}
        value={format(currentValue)}
        min={format(props.min)}
        max={format(props.max)}
        disabled={isStreaming}
        aria-invalid={Boolean(error) || undefined}
        aria-label={props.label || (mode === 'datetime' ? tr('hyperOpenBot.interactive.dateAndTime') : mode === 'time' ? tr('hyperOpenBot.interactive.time') : tr('hyperOpenBot.interactive.date'))}
        onChange={event => handleChange(event.target.value)}
      />
      {error && <p className="m-0 text-xs text-destructive" role="alert">{error}</p>}
    </div>
  );
}

// --- Library Assembly ---

export const hyperOpenUiChatReactLibrary = createLibrary({
  id: 'hypertask-openui-v1',
  root: 'Root',
  componentGroups: HYPER_OPENUI_COMPONENT_GROUPS,
  components: [
    defineComponent({ name: 'Root', props: HyperOpenUiRootProps, description: HYPER_OPENUI_DESCRIPTIONS.Root, component: HyperOpenUiRoot }),
    defineComponent({ name: 'Card', props: HyperOpenUiCardProps, description: HYPER_OPENUI_DESCRIPTIONS.Card, component: HyperOpenUiCard }),
    defineComponent({ name: 'Stack', props: HyperOpenUiStackProps, description: HYPER_OPENUI_DESCRIPTIONS.Stack, component: HyperOpenUiStack }),
    defineComponent({ name: 'Grid', props: HyperOpenUiGridProps, description: HYPER_OPENUI_DESCRIPTIONS.Grid, component: HyperOpenUiGrid }),
    defineComponent({ name: 'Section', props: HyperOpenUiSectionProps, description: HYPER_OPENUI_DESCRIPTIONS.Section, component: HyperOpenUiSection }),
    reactTabItem,
    defineComponent({ name: 'Tabs', props: HyperOpenUiReactTabsProps, description: HYPER_OPENUI_DESCRIPTIONS.Tabs, component: HyperOpenUiTabs }),
    defineComponent({ name: 'Divider', props: HyperOpenUiDividerProps, description: HYPER_OPENUI_DESCRIPTIONS.Divider, component: HyperOpenUiDivider }),
    defineComponent({ name: 'Callout', props: HyperOpenUiCalloutProps, description: HYPER_OPENUI_DESCRIPTIONS.Callout, component: HyperOpenUiCallout }),
    defineComponent({ name: 'Heading', props: HyperOpenUiHeadingProps, description: HYPER_OPENUI_DESCRIPTIONS.Heading, component: HyperOpenUiHeading }),
    defineComponent({ name: 'Text', props: HyperOpenUiTextProps, description: HYPER_OPENUI_DESCRIPTIONS.Text, component: HyperOpenUiText }),
    defineComponent({ name: 'Markdown', props: HyperOpenUiMarkdownProps, description: HYPER_OPENUI_DESCRIPTIONS.Markdown, component: HyperOpenUiMarkdown }),
    defineComponent({ name: 'Badge', props: HyperOpenUiBadgeProps, description: HYPER_OPENUI_DESCRIPTIONS.Badge, component: HyperOpenUiBadge }),
    defineComponent({ name: 'Metric', props: HyperOpenUiMetricProps, description: HYPER_OPENUI_DESCRIPTIONS.Metric, component: HyperOpenUiMetric }),
    defineComponent({ name: 'Progress', props: HyperOpenUiProgressProps, description: HYPER_OPENUI_DESCRIPTIONS.Progress, component: HyperOpenUiProgress }),
    defineComponent({ name: 'ListItem', props: HyperOpenUiListItemProps, description: HYPER_OPENUI_DESCRIPTIONS.ListItem, component: HyperOpenUiListItem }),
    defineComponent({ name: 'List', props: HyperOpenUiListProps, description: HYPER_OPENUI_DESCRIPTIONS.List, component: HyperOpenUiList }),
    defineComponent({ name: 'KeyValueList', props: HyperOpenUiKeyValueListProps, description: HYPER_OPENUI_DESCRIPTIONS.KeyValueList, component: HyperOpenUiKeyValueList }),
    defineComponent({ name: 'Table', props: HyperOpenUiTableProps, description: HYPER_OPENUI_DESCRIPTIONS.Table, component: HyperOpenUiTable }),
    defineComponent({
      name: 'BarChart',
      props: HyperOpenUiBarChartProps,
      description: HYPER_OPENUI_DESCRIPTIONS.BarChart,
      component: ({ props, bindSource }) => <div {...bindSource?.()}><HyperOpenUiBarChart {...props} /></div>,
    }),
    defineComponent({
      name: 'LineChart',
      props: HyperOpenUiLineChartProps,
      description: HYPER_OPENUI_DESCRIPTIONS.LineChart,
      component: ({ props, bindSource }) => <div {...bindSource?.()}><HyperOpenUiLineChart {...props} /></div>,
    }),
    defineComponent({
      name: 'PieChart',
      props: HyperOpenUiPieChartProps,
      description: HYPER_OPENUI_DESCRIPTIONS.PieChart,
      component: ({ props, bindSource }) => <div {...bindSource?.()}><HyperOpenUiPieChart {...props} /></div>,
    }),
    defineComponent({ name: 'Form', props: HyperOpenUiFormProps, description: HYPER_OPENUI_DESCRIPTIONS.Form, component: HyperOpenUiForm }),
    defineComponent({ name: 'Button', props: HyperOpenUiButtonProps, description: HYPER_OPENUI_DESCRIPTIONS.Button, component: HyperOpenUiButton }),
    defineComponent({ name: 'TextField', props: HyperOpenUiTextFieldProps, description: HYPER_OPENUI_DESCRIPTIONS.TextField, component: HyperOpenUiTextField }),
    defineComponent({ name: 'CheckBox', props: HyperOpenUiCheckBoxProps, description: HYPER_OPENUI_DESCRIPTIONS.CheckBox, component: HyperOpenUiCheckBox }),
    defineComponent({ name: 'Switch', props: HyperOpenUiSwitchProps, description: HYPER_OPENUI_DESCRIPTIONS.Switch, component: HyperOpenUiSwitch }),
    defineComponent({ name: 'ChoicePicker', props: HyperOpenUiChoicePickerProps, description: HYPER_OPENUI_DESCRIPTIONS.ChoicePicker, component: HyperOpenUiChoicePicker }),
    defineComponent({ name: 'Select', props: HyperOpenUiSelectProps, description: HYPER_OPENUI_DESCRIPTIONS.Select, component: HyperOpenUiSelect }),
    defineComponent({ name: 'Slider', props: HyperOpenUiSliderProps, description: HYPER_OPENUI_DESCRIPTIONS.Slider, component: HyperOpenUiSlider }),
    defineComponent({ name: 'DateTimeInput', props: HyperOpenUiDateTimeInputProps, description: HYPER_OPENUI_DESCRIPTIONS.DateTimeInput, component: HyperOpenUiDateTimeInput }),
  ],
});

export const hyperOpenUiDocumentReactLibrary = hyperOpenUiChatReactLibrary.extend({
  actions: { add: [HyperOpenUiNavigateViewAction] },
});
