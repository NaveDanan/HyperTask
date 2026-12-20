import { Fragment, useEffect, useState } from 'react';
import { createLibrary, defineComponent, Renderer } from '@openuidev/react-lang';
import { Minus, Pause, Play, Plus, RotateCcw, X } from 'lucide-react';
import { z } from 'zod';
import { HyperAppHeader, HyperAppWidgets as widgets, hyperCalculate, type HyperAppProgram } from '@shared/HyperAppProgram';
import { HyperOpenUiErrorBoundary } from '@/features/hyper-openui/HyperOpenUiRenderer';
import { HyperOpenUiNodeSchema } from '@shared/HyperOpenUiSpec';
import { useTr } from '@/i18n';
import { HyperAgenda, HyperActions, HyperReview } from './HyperAppMeeting';
import { HyperMatrix, HyperRaci, HyperStatus, HyperRisks } from './HyperAppPlanning';
import { HyperWriting, HyperBrief } from './HyperAppDocuments';
import { HyperAppLog, HyperAppTasks } from './HyperAppTables';
import { HyperAppContext, HyperAppPanel, useHyperValue, useToday, type HyperAppSession, type WidgetProps } from './HyperAppSession';

function HyperList({ props, statementId }: WidgetProps<'HyperList'>) {
  const { tr } = useTr();
  const today = useToday();
  const [items, update] = useHyperValue('list:' + statementId, props.items.map(text => ({ text, checked: '', manual: false })));
  const [draft, setDraft] = useState('');
  const checked = (item: typeof items[number]) => props.daily ? item.checked === today : !!item.checked;
  const count = items.filter(checked).length;
  return <HyperAppPanel title={props.title}>
    <div className="ha-row"><progress max={items.length || 1} value={count} /><small>{count} / {items.length}</small></div>
    {items.map((item, i) => <div className="ha-row" key={i}>
      <label className="ha-row grow">
        <input type="checkbox" checked={checked(item)} onChange={e => update(items.map((value, j) =>
          j === i ? { ...item, checked: e.target.checked ? today : '' } : value))} />
        <bdi className={checked(item) ? 'line-through opacity-60' : ''}>{item.text}</bdi>
      </label>
      <button aria-label={tr('hyperApps.remove')} onClick={() => update(items.filter((_, j) => i !== j))}><X /></button>
    </div>)}
    <form className="ha-row" onSubmit={event => {
      event.preventDefault();
      if (draft.trim()) { update([...items, { text: draft.trim(), checked: '', manual: true }]); setDraft(''); }
    }}>
      <input aria-label={tr('hyperApps.addItem')} placeholder={tr('hyperApps.addItem')} value={draft} maxLength={200} onChange={e => setDraft(e.target.value)} />
      <button className="ha-solid" disabled={!draft.trim()} aria-label={tr('hyperApps.addItem')}><Plus /></button>
    </form>
  </HyperAppPanel>;
}

function HyperCounter({ props, statementId }: WidgetProps<'HyperCounter'>) {
  const { tr } = useTr();
  const today = useToday();
  const [stored, set] = useHyperValue('counter:' + statementId, { value: 0, date: today });
  const value = props.daily && stored.date !== today ? 0 : stored.value;
  const change = (n: number) => set({ value: Math.max(0, Number(n.toPrecision(12))), date: today });
  return <HyperAppPanel title={props.title}>
    <div className="ha-row justify-center">
      <button aria-label={tr('hyperApps.decrease')} disabled={!value} onClick={() => change(value - props.step)}><Minus /></button>
      <div className="ha-dial" style={{ background: 'conic-gradient(var(--ink) ' + Math.min(100, value / props.goal * 100) + '%, var(--wash) 0)' }}>
        <div><strong>{value}</strong><small>/ {props.goal} {props.unit}</small></div>
      </div>
      <button className="ha-solid" aria-label={tr('hyperApps.increase')} onClick={() => change(value + props.step)}><Plus /></button>
    </div>
    <div className="ha-row justify-center"><small>{props.daily && tr('hyperApps.today')} +{props.step} {props.unit}</small>
      <button aria-label={tr('hyperApps.reset')} onClick={() => change(0)}><RotateCcw /></button></div>
  </HyperAppPanel>;
}

function HyperTimer({ props, statementId }: WidgetProps<'HyperTimer'>) {
  const { tr } = useTr();
  const duration = props.minutes * 60;
  const initial = { seconds: duration, end: 0 };
  const [timer, set] = useHyperValue('timer:' + statementId + ':' + duration, initial);
  const [now, tick] = useState(Date.now);
  const left = timer.end ? Math.max(0, Math.ceil((timer.end - now) / 1000)) : timer.seconds;
  const running = !!timer.end && left > 0;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => tick(Date.now()), 250);
    return () => clearInterval(id);
  }, [running]);
  return <HyperAppPanel title={props.title}>
    <div className="ha-time" dir="ltr">{[Math.floor(left / 60), left % 60].map(n => String(n).padStart(2, '0')).join(':')}</div>
    <progress max={duration} value={duration - left} />
    <div className="ha-row justify-center">
      <button className="ha-solid" onClick={() => {
        tick(Date.now());
        set(running ? { seconds: left, end: 0 } : { seconds: left || duration, end: Date.now() + (left || duration) * 1000 });
      }}>{running ? <Pause /> : <Play />}{tr(running ? 'hyperApps.pause' : 'hyperApps.start')}</button>
      <button onClick={() => set(initial)}><RotateCcw />{tr('hyperApps.reset')}</button>
    </div>
  </HyperAppPanel>;
}

function HyperNote({ props, statementId }: WidgetProps<'HyperNote'>) {
  const [value, set] = useHyperValue('note:' + statementId, '');
  return <HyperAppPanel title={props.title}>
    <textarea aria-label={props.title} rows={5} dir="auto" placeholder={props.placeholder} value={value} onChange={e => set(e.target.value)} />
  </HyperAppPanel>;
}

function HyperCalc({ props, statementId }: WidgetProps<'HyperCalc'>) {
  const [values, set] = useHyperValue<string[]>('calc:' + statementId, []);
  const numbers = props.inputs.map((_, i) => Number(values[i] || 0));
  const result = props.inputs.every((_, i) => values[i]) ? hyperCalculate(props.formula, numbers) : undefined;
  return <HyperAppPanel title={props.title}>
    <output className="ha-total">{result?.toLocaleString(undefined, { maximumFractionDigits: 4 }) ?? '—'} {props.unit}</output>
    <div className="ha-calc">{props.inputs.map((label, i) => <label key={i}>{label}
      <input type="number" step="any" placeholder="0" value={values[i] ?? ''} onChange={e => {
        const next = [...values]; next[i] = e.target.value; set(next);
      }} /></label>)}</div>
  </HyperAppPanel>;
}

const library = createLibrary({
  id: 'hypertask-apps-v1', root: 'HyperApp',
  components: [
    defineComponent({
      name: 'HyperApp', description: 'HyperApp', props: HyperAppHeader.extend({ children: z.array(HyperOpenUiNodeSchema) }),
      component: ({ props, renderNode }) => <div className="ha-widgets">
        {props.children.map((node, i) => <Fragment key={i}>{renderNode(node)}</Fragment>)}
      </div>,
    }),
    defineComponent({ name: 'HyperAgenda', description: 'HyperAgenda', props: widgets.HyperAgenda, component: HyperAgenda }),
    defineComponent({ name: 'HyperActions', description: 'HyperActions', props: widgets.HyperActions, component: HyperActions }),
    defineComponent({ name: 'HyperBrief', description: 'HyperBrief', props: widgets.HyperBrief, component: HyperBrief }),
    defineComponent({ name: 'HyperReview', description: 'HyperReview', props: widgets.HyperReview, component: HyperReview }),
    defineComponent({ name: 'HyperWriting', description: 'HyperWriting', props: widgets.HyperWriting, component: HyperWriting }),
    defineComponent({ name: 'HyperMatrix', description: 'HyperMatrix', props: widgets.HyperMatrix, component: HyperMatrix }),
    defineComponent({ name: 'HyperStatus', description: 'HyperStatus', props: widgets.HyperStatus, component: HyperStatus }),
    defineComponent({ name: 'HyperRisks', description: 'HyperRisks', props: widgets.HyperRisks, component: HyperRisks }),
    defineComponent({ name: 'HyperRaci', description: 'HyperRaci', props: widgets.HyperRaci, component: HyperRaci }),
    defineComponent({ name: 'HyperList', description: 'HyperList', props: widgets.HyperList, component: HyperList }),
    defineComponent({ name: 'HyperCounter', description: 'HyperCounter', props: widgets.HyperCounter, component: HyperCounter }),
    defineComponent({ name: 'HyperTimer', description: 'HyperTimer', props: widgets.HyperTimer, component: HyperTimer }),
    defineComponent({ name: 'HyperNote', description: 'HyperNote', props: widgets.HyperNote, component: HyperNote }),
    defineComponent({ name: 'HyperCalc', description: 'HyperCalc', props: widgets.HyperCalc, component: HyperCalc }),
    defineComponent({ name: 'HyperLog', description: 'HyperLog', props: widgets.HyperLog, component: HyperAppLog }),
    defineComponent({ name: 'HyperProject', description: 'HyperProject', props: widgets.HyperProject, component: HyperAppTasks }),
  ],
});

export function HyperAppRuntime({ program, session, streaming }: {
  program: HyperAppProgram; session: HyperAppSession; streaming: boolean;
}) {
  const [selections, setSelections] = useState<Record<string, string | number>>({});
  return <HyperAppContext.Provider value={{ ...session, program, selections,
    select: (id, value) => setSelections(current => ({ ...current, [id]: value })) }}>
    <HyperOpenUiErrorBoundary resetKey={program.source} source={program.source}>
      <div inert={streaming} data-hyper-openui="apps">
        <Renderer library={library} response={program.source} isStreaming={streaming} toolProvider={null} publishObservability={false} />
      </div>
    </HyperOpenUiErrorBoundary>
  </HyperAppContext.Provider>;
}
