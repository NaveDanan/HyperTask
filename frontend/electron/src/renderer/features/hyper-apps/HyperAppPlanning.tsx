import { X } from 'lucide-react';
import {
  hyperBand, hyperMatrix, hyperRaci, hyperRisks, hyperRoles, hyperStatus,
  type HyperPlanner, type HyperResponsibilities, type HyperRisk, type HyperStream, type HyperWeeks,
} from '@shared/HyperAppOffice';
import { HyperAppPanel, useHyperSelection, useHyperValue, useToday, type WidgetProps } from './HyperAppSession';
import { HyperAdd, HyperNumber, HyperSelect, useHyperRows, useOffice } from './HyperAppOfficeControls';

export function HyperMatrix({ props, statementId }: WidgetProps<'HyperMatrix'>) {
  const { t, n, day } = useOffice();
  const today = useToday();
  const [plan, set] = useHyperValue<HyperPlanner>('matrix:' + statementId, { tasks: [], capacity: 0 });
  const { tasks, capacity } = plan;
  const { ranked, hours, overload } = hyperMatrix(plan, today);
  const { form, controls, change } = useHyperRows(tasks, tasks => set({ ...plan, tasks }));
  function taskRow(id: string, score?: number, urgency?: number) {
    const task = tasks.find(row => row.id === id)!;
    return <div key={id} className="ha-wrap ha-line">
      <label className="ha-row ha-expand">
        <input type="checkbox" checked={task.done} onChange={() => change({ ...task, done: !task.done })} />
        <span><bdi>{task.task}</bdi><small>{n(task.hours)} {t('hourUnit')} {day(task.due)}
          {score && <> · {t('score')} {n(score)} {urgency !== task.urgency && t('escalated')}</>}</small></span>
      </label>{controls(task)}
    </div>;
  }
  return <HyperAppPanel title={props.title} wide>
    <div className="ha-banner">
      <label>{t('capacity')}<HyperNumber label={t('capacity')} step={0.01} value={capacity} set={capacity => set({ ...plan, capacity })} /></label>
      <div className="ha-expand"><small>{t('committed')}</small><strong className="ha-total">{n(hours)} / {n(capacity)} {t('hourUnit')}</strong>
        <progress value={hours} max={capacity || 1} aria-label={t('committed')} /></div>
      {overload > 0 && <span className="ha-warning">{capacity ? t('overload') + ' ' + n(overload) + ' ' + t('hourUnit') : t('setCapacity')}</span>}
    </div>
    {form('addTask', ['task', ['importance', 'scale'], ['urgency', 'scale'], ['hours', 'hours'], ['due', 'date']], { done: false })}
    <div className="ha-quadrants">{['do', 'schedule', 'delegate', 'drop'].map(key => {
      const rows = ranked.filter(row => row.quadrant === key);
      return <section key={key}>
        <h3>{t(key)} · {n(rows.length)}</h3>
        <p>{t(key + 'Hint')}</p>
        {rows.map(row => taskRow(row.id, row.score, row.urgency))}
      </section>;
    })}</div>
    {tasks.some(task => task.done) && <details><summary>{t('done')}</summary>
      {tasks.filter(task => task.done).map(row => taskRow(row.id))}</details>}
  </HyperAppPanel>;
}

const riskStates = ['open', 'mitigating', 'accepted', 'closed'];
export function HyperRisks({ props, statementId }: WidgetProps<'HyperRisks'>) {
  const { t, n } = useOffice();
  const [rows, set] = useHyperValue<HyperRisk[]>('risks:' + statementId, []);
  const { ranked, heat, top } = hyperRisks(rows);
  const { form, controls, change } = useHyperRows(rows, set);
  return <HyperAppPanel title={props.title} wide>
    <div className="ha-risk-view">
      <div>
        <table className="ha-heat" dir="ltr">
          <caption>{t('probability')} ↑ · {t('impact')} →</caption>
          <tbody>{heat.map((row, i) => <tr key={i}><th scope="row">{n(5 - i)}</th>
            {row.map((count, j) => <td key={j} data-band={hyperBand((5 - i) * (j + 1))}
              title={t(hyperBand((5 - i) * (j + 1)))}>{count ? n(count) : '·'}</td>)}</tr>)}</tbody>
          <tfoot><tr><td />{heat[0]!.map((_, j) => <th scope="col" key={j}>{n(j + 1)}</th>)}</tr></tfoot>
        </table>
      </div>
      <div>{top ? <><small>{t('topRisk')}</small>
        <h2 dir="auto">{top.risk}</h2>
        <b data-band={top.band}>{t(top.band)} · {n(top.score)}</b> · <bdi>{top.owner}</bdi>
        <p dir="auto">{top.mitigation}</p></> : <p>{t('riskHint')}</p>}</div>
    </div>
    {form('addRisk', ['risk', 'owner', ['probability', 'scale'], ['impact', 'scale'], ['state', riskStates], ['mitigation', 'textarea']])}
    {ranked.map(({ id, band, score, ...rest }) => {
      const row = { id, ...rest };
      return <div className="ha-wrap ha-line" key={id}>
        <b data-band={band}>{t(band)} · {n(score)}</b>
        <div className="ha-expand"><bdi>{row.risk}</bdi> · <bdi>{row.owner}</bdi><p dir="auto">{row.mitigation}</p></div>
        <HyperSelect label="state" options={riskStates} value={row.state} set={state => change({ ...row, state })} />
        {controls(row)}
      </div>;
    })}
  </HyperAppPanel>;
}

const colors = ['green', 'amber', 'red'];
export function HyperStatus({ props, statementId }: WidgetProps<'HyperStatus'>) {
  const { t } = useOffice();
  const [weeks, set] = useHyperValue<HyperWeeks>('status:' + statementId, {});
  const [offset, select] = useHyperSelection<number>(statementId, 0);
  const week = hyperStatus(weeks, useToday(), offset);
  const update = (rows: HyperStream[]) => set({ ...weeks, [week.key]: rows });
  return <HyperAppPanel title={props.title} wide>
    <div className="ha-banner">
      <button onClick={() => select(offset + 1)}>{t('previous')}</button>
      <strong dir="ltr">{week.key}</strong>
      <button disabled={!offset} onClick={() => select(offset - 1)}>{t('nextWeek')}</button>
      {offset > 0 && <button onClick={() => select(0)}>{t('thisWeek')}</button>}
      {week.overall && <b data-band={week.overall}>{t('overall')} · {t(week.overall)}</b>}
    </div>
    {!week.rows.length && (week.previous.length ?
      <button className="ha-add-row" onClick={() => update(week.previous.map(r => ({ ...r, wins: '', nextSteps: '' })))}>
        {t('carry')}</button> : <p>{t('streamHint')}</p>)}
    <HyperStreams key={week.key} week={week} update={update} />
  </HyperAppPanel>;
}

function HyperStreams({ week, update }: { week: ReturnType<typeof hyperStatus>; update: (rows: HyperStream[]) => void }) {
  const { t, n } = useOffice();
  const { form, controls, change } = useHyperRows(week.rows, update);
  return <>
    {form('addStream', ['stream', ['rag', colors], ['percent', 'percent'], ['wins', 'textarea'], ['nextSteps', 'textarea']])}
    {week.rows.map((row, i) => {
      const diff = week.trends[i];
      return <div key={row.id} className="ha-line">
        <div className="ha-wrap">
          <bdi className="ha-expand">{row.stream}</bdi>
          <b data-band={row.rag}>{n(row.percent)}% {diff !== undefined &&
            <span title={t('trend')}>{diff > 0 ? '↑' : diff < 0 ? '↓' : '→'} {n(Math.abs(diff))}</span>}</b>
          <HyperSelect label="rag" options={colors} value={row.rag} set={rag => change({ ...row, rag })} />
          {controls(row)}
        </div>
        <progress aria-label={row.stream} max={100} value={row.percent} data-health={row.rag} />
        <div className="ha-pair"><div><small>{t('wins')}</small><div dir="auto">{row.wins}</div></div>
          <div><small>{t('nextSteps')}</small><div dir="auto">{row.nextSteps}</div></div></div>
      </div>;
    })}
  </>;
}

export function HyperRaci({ props, statementId }: WidgetProps<'HyperRaci'>) {
  const { t, n } = useOffice();
  const [value, set] = useHyperValue<HyperResponsibilities>('raci:' + statementId, { people: [], rows: [] });
  const { people, rows } = value;
  const { issues, load } = hyperRaci(value);
  return <HyperAppPanel title={props.title} wide>
    <p>{t('raciHint')}</p>
    <div className="ha-pair">
      <HyperAdd label="person" existing={people} add={person => set({ people: [...people, person],
        rows: rows.map(row => ({ ...row, roles: [...row.roles, ''] })) })} />
      <HyperAdd label="deliverable" existing={rows.map(row => row.task)}
        add={task => set({ people, rows: [...rows, { task, roles: people.map(() => '') }] })} />
    </div>
    <div className="ha-wrap">{hyperRoles.slice(1).map(role => <span key={role}><b>{role}</b> · {t(role)}</span>)}</div>
    {(!!people.length || !!rows.length) && <div className="ha-overflow">
      <table className="ha-raci">
        <thead><tr><th>{t('deliverable')}</th>{people.map((person, i) =>
          <th key={person}><bdi>{person}</bdi><button aria-label={t('remove') + ' ' + person} onClick={() =>
            set({ people: people.filter((_, j) => j !== i), rows: rows.map(row => ({ ...row, roles: row.roles.filter((_, j) => j !== i) })) })}><X /></button></th>)}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.task}>
          <th scope="row"><bdi>{row.task}</bdi><button aria-label={t('remove') + ' ' + row.task} onClick={() =>
            set({ people, rows: rows.filter(r => r !== row) })}><X /></button></th>
          {row.roles.map((role, i) => <td key={people[i]}><button data-role={role} aria-label={[row.task, people[i], t(role || 'blank')].join(' · ')}
            onClick={() => set({ people, rows: rows.map(r => r !== row ? r : { ...r, roles: r.roles.map((v, j) =>
              i === j ? hyperRoles[(hyperRoles.indexOf(v) + 1) % hyperRoles.length]! : v) }) })}>{role || '·'}</button></td>)}
        </tr>)}</tbody>
        <tfoot><tr><th>{t('load')}</th>{load.map(({ owned, overloaded }, i) =>
          <td key={people[i]} className={overloaded ? 'ha-warning' : ''}>{n(owned)} {overloaded && t('overloaded')}</td>)}</tr></tfoot>
      </table>
    </div>}
    {issues.map((errors, i) => errors.length ? <div className="ha-warning" key={rows[i]!.task}>
      <bdi>{rows[i]!.task}</bdi> · {errors.map(t).join(' ')}</div> : null)}
  </HyperAppPanel>;
}
