import { useContext, useId, useState } from 'react';
import { CheckCircle2, Circle, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { hyperAppLabel, useAppTr } from './HyperAppLocale';
import { HyperDateInput, useOffice } from './HyperAppOfficeControls';
import { hyperLogSummary } from './HyperAppShelf';
import { HyperAppContext, HyperAppPanel, useHyperValue, useToday, type WidgetProps } from './HyperAppSession';

function HyperBars({ groups, unit }: { groups: Map<string, number>; unit?: string }) {
  const { locale } = useAppTr();
  const top = [...groups].sort((a, b) => b[1] - a[1]);
  const max = top.reduce((n, [, value]) => Math.max(n, Math.abs(value)), 1);
  return <div className="ha-bars">
    {top.map(([label, value]) => <div key={label}>
      <bdi>{label}</bdi><progress max={max} value={Math.abs(value)} />
      <span>{value.toLocaleString(locale)} {unit}</span>
    </div>)}
  </div>;
}

export function HyperAppTasks({ props }: WidgetProps<'HyperProject'>) {
  const { tr, locale } = useAppTr();
  const { project: { project, tasks, loading, refresh, error } } = useContext(HyperAppContext)!;
  const [filter, setFilter] = useState<string>(props.filter);
  const [search, setSearch] = useState('');
  const today = useToday();
  const visible = tasks.filter(task => {
    if (!task.title.toLowerCase().includes(search.toLowerCase()) && !task.status.toLowerCase().includes(search.toLowerCase())) return false;
    if (filter === 'overdue') return !task.done && task.due && task.due < today;
    if (filter === 'upcoming') return !task.done && task.due && task.due >= today;
    return filter === 'all' || task.done === (filter === 'done');
  }).sort((a, b) => (a.due || 'z').localeCompare(b.due || 'z'));
  const done = tasks.filter(t => t.done).length;
  const statuses = new Map<string, number>();
  for (const task of tasks) statuses.set(task.status, (statuses.get(task.status) ?? 0) + 1);
  return <HyperAppPanel title={props.title} wide>
    <div className="ha-row">
      <bdi className="grow font-medium">{project?.name}</bdi>
      <button onClick={refresh} aria-label={tr('hyperApps.refresh')}><RefreshCw className={loading ? 'animate-spin' : ''} /></button>
    </div>
    {error || !project || loading ? <p role="status">{error ?? tr(loading ? 'hyperApps.loading' : 'hyperApps.chooseProject')}</p> : <>
      <div className="ha-summary">
        <div><strong className="ha-total">{tasks.length ? Math.round(done * 100 / tasks.length) : 0}%</strong>
          <span>{done} / {tasks.length} {tr('hyperApps.done')}</span>
        </div>
        <HyperBars groups={statuses} />
      </div>
      <div className="ha-row">
        <input type="search" aria-label={tr('hyperApps.searchTasks')} placeholder={tr('hyperApps.searchTasks')} value={search} onChange={e => setSearch(e.target.value)} />
        <select aria-label={tr('hyperApps.filter')} value={filter} onChange={e => setFilter(e.target.value)}>
          {['all','open','done','overdue','upcoming'].map(key => <option key={key} value={key}>{tr('hyperApps.' + key)}</option>)}
        </select>
      </div>
      <div className="ha-scroll">
        {visible.map(task => <div className="ha-row ha-line" key={task.id}>
          {task.done ? <CheckCircle2 /> : <Circle />}
          <bdi className="grow">{task.title}</bdi>
          <small>{task.status}</small>
          {task.due && <time dateTime={task.due} className={!task.done && task.due < today ? 'text-destructive' : ''}>{new Date(task.due + 'T12:00:00').toLocaleDateString(locale)}</time>}
        </div>)}
        {!visible.length && <p>{tr(tasks.length ? 'hyperApps.noMatch' : 'hyperApps.noTasks')}</p>}
      </div>
    </>}
  </HyperAppPanel>;
}

interface HyperRecord { id: string; values: string[] }
export function HyperAppLog({ props, statementId }: WidgetProps<'HyperLog'>) {
  const { tr, plural, locale } = useAppTr();
  const { day, n } = useOffice();
  const uid = useId();
  const today = useToday();
  const fields = props.fields.map(field => {
    const index = field.lastIndexOf(':');
    return { label: hyperAppLabel(field.slice(0, index), locale), type: field.slice(index + 1) };
  });
  const [records, update] = useHyperValue<HyperRecord[]>('log:' + statementId, []);
  const [draft, setDraft] = useState<HyperRecord>({ id: '', values: [] });
  const [search, setSearch] = useState('');
  const results = records.filter(r => r.values.some(v => v.toLowerCase().includes(search.toLowerCase())));
  const { data } = useContext(HyperAppContext)!;
  const summary = hyperLogSummary(props.fields, data['summary:' + statementId]);
  const amount = props.fields.indexOf(summary.amount ?? '');
  const category = props.fields.indexOf(summary.category ?? '');
  const groups = new Map<string, number>();
  let total = 0;
  for (const row of results) {
    const value = amount < 0 ? 1 : Number(row.values[amount]) || 0;
    const label = row.values[category];
    total += value;
    if (label) groups.set(label, (groups.get(label) ?? 0) + value);
  }
  function changeField(i: number, value: string) {
    const values = [...draft.values];
    values[i] = value;
    setDraft({ ...draft, values });
  }
  function clear() { setDraft({ id: '', values: [] }); }
  return <HyperAppPanel title={props.title} wide>
    <div className="ha-row"><strong className="ha-total">{n(total)} {props.unit}</strong>
      <small>{amount < 0 ? plural('hyperApps.entries', total) : fields[amount]!.label}</small></div>
    <HyperBars groups={groups} unit={props.unit} />
    <form className="ha-form" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const values = fields.map((_, i) => String(form.get(String(i))).trim());
      if (values.some(v => !v)) return;
      update(draft.id ? records.map(row => row.id === draft.id ? { ...draft, values } : row) : [{ id: crypto.randomUUID(), values }, ...records]);
      clear(); setSearch('');
    }}>
      {fields.map(({ label, type }, i) => <label key={i}>{label}
        {type === 'date' ? <HyperDateInput name={String(i)} required value={draft.values[i] ?? today}
          onChange={e => changeField(i, e.target.value)} /> : <input type={type === 'category' ? 'text' : type} list={type === 'category' ? uid + i : undefined}
          name={String(i)} required maxLength={250} step="any" value={draft.values[i] ?? ''}
          onChange={e => changeField(i, e.target.value)} />}
        {type === 'category' && <datalist id={uid + i}>{[...new Set(records.map(r => r.values[i]))].map(v => <option key={v} value={v} />)}</datalist>}
      </label>)}
      <button className="ha-solid">{draft.id ? tr('hyperApps.save') : <><Plus />{props.addLabel}</>}</button>
      {draft.id && <button type="button" onClick={clear}>{tr('hyperApps.cancel')}</button>}
    </form>
    {records.length > 0 && <input type="search" aria-label={tr('hyperApps.search')} placeholder={tr('hyperApps.search')} value={search} onChange={e => setSearch(e.target.value)} />}
    <div className="ha-scroll">
      {results.map(row => <div className="ha-row ha-line" key={row.id}>
        <div className="grow">{row.values.map((value, i) => <bdi key={i} className="me-3 inline-block">{fields[i]?.type === 'date' ? day(value) : fields[i]?.type === 'number' && value ? n(Number(value)) : value}{i === amount && ' ' + props.unit}</bdi>)}</div>
        <button aria-label={tr('hyperApps.edit')} onClick={() => setDraft(row)}><Pencil /></button>
        <button aria-label={tr('hyperApps.remove')} onClick={() => {
          if (draft.id === row.id) clear();
          update(records.filter(r => r.id !== row.id));
        }}><Trash2 /></button>
      </div>)}
      {search && !results.length && <p>{tr('hyperApps.noMatch')}</p>}
    </div>
  </HyperAppPanel>;
}
