import { Component, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { Minus, Pause, Play, Plus, RotateCcw, X } from 'lucide-react';
import { type HyperWidget, hyperCalculate, type HyperAppProgram } from '@shared/HyperAppProgram';
import { hyperAppLabel, useAppTr } from './HyperAppLocale';
import { HyperAppResources } from './HyperAppResources';
import { HyperAgenda, HyperActions, HyperReview } from './HyperAppMeeting';
import { HyperMatrix, HyperRaci, HyperStatus, HyperRisks } from './HyperAppPlanning';
import { HyperWriting, HyperBrief } from './HyperAppDocuments';
import { HyperAppLog, HyperAppTasks } from './HyperAppTables';
import { HyperAppContext, HyperAppPanel, useHyperValue, useToday, type HyperAppSession, type WidgetProps } from './HyperAppSession';

function HyperList({ props, statementId }: WidgetProps<'HyperList'>) {
  const { tr, locale } = useAppTr();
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
        <bdi className={checked(item) ? 'line-through opacity-60' : ''}>{item.manual === false ? hyperAppLabel(item.text, locale) : item.text}</bdi>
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
  const { tr } = useAppTr();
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
  const { tr } = useAppTr();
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
  const { locale } = useAppTr();
  const [values, set] = useHyperValue<string[]>('calc:' + statementId, []);
  const numbers = props.inputs.map((_, i) => Number(values[i] || 0));
  const result = props.inputs.every((_, i) => values[i]) ? hyperCalculate(props.formula, numbers) : undefined;
  return <HyperAppPanel title={props.title}>
    <output className="ha-total">{result?.toLocaleString(locale, { maximumFractionDigits: 4 }) ?? '—'} {props.unit}</output>
    <div className="ha-calc">{props.inputs.map((label, i) => <label key={i}>{label}
      <input type="number" step="any" placeholder="0" value={values[i] ?? ''} onChange={e => {
        const next = [...values]; next[i] = e.target.value; set(next);
      }} /></label>)}</div>
  </HyperAppPanel>;
}

const components = {
  HyperAgenda, HyperActions, HyperBrief, HyperReview, HyperWriting, HyperMatrix, HyperStatus, HyperRisks, HyperRaci,
  HyperList, HyperCounter, HyperTimer, HyperNote, HyperCalc, HyperLog: HyperAppLog, HyperProject: HyperAppTasks,
} satisfies { [K in Exclude<HyperWidget, 'HyperFiles'>]: ComponentType<WidgetProps<K>> };

class HyperWidgetBoundary extends Component<{ children: ReactNode; fallback: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p role="alert">{this.props.fallback}</p> : this.props.children; }
}

export function HyperAppRuntime({ program, session, streaming }: {
  program: HyperAppProgram; session: HyperAppSession; streaming: boolean;
}) {
  const [selections, setSelections] = useState<Record<string, string | number>>({});
  const { tr } = useAppTr();
  const library = program.widgets.find(widget => widget.name === 'HyperFiles');
  return <HyperAppContext.Provider value={{ ...session, program, selections,
    select: (id, value) => setSelections(current => ({ ...current, [id]: value })) }}>
    <div inert={streaming} data-hyper-app="native">
      {!library && <HyperAppResources />}
      <div className="ha-widgets">
        {program.widgets.map(({ name, id, title }) => {
          if (name === 'HyperFiles') return <HyperAppResources key={id} title={title} />;
          // Each id and its literal props come from the same validated statement.
          const Widget = components[name] as ComponentType<WidgetProps<typeof name>>;
          return <HyperWidgetBoundary key={id} fallback={tr('hyperApps.readFailed')}>
            <Widget props={program.props[id]!} statementId={id} />
          </HyperWidgetBoundary>;
        })}
        {!streaming && session.project.project && !program.widgets.some(widget => widget.name === 'HyperProject') &&
          <HyperAppTasks statementId="project" props={{ title: tr('hyperApps.projectTasks'), filter: 'all' }} />}
      </div>
    </div>
  </HyperAppContext.Provider>;
}
