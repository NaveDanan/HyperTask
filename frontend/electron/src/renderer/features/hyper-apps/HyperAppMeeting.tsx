import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import {
  hyperAdvance, hyperAgenda, hyperDue, hyperMeeting, hyperOwners, hyperReview, hyperSeverities, hyperVersion,
  type HyperAction, type HyperTopic, type HyperVersion,
} from '@shared/HyperAppOffice';
import { HyperAppPanel, useHyperSelection, useHyperValue, useToday, type WidgetProps } from './HyperAppSession';
import { HyperAdd, HyperNumber, HyperSelect, useHyperRows, useOffice } from './HyperAppOfficeControls';

export function HyperAgenda({ props, statementId }: WidgetProps<'HyperAgenda'>) {
  const { t, n, locale, clock } = useOffice();
  const [meeting, set] = useHyperValue('agenda:' + statementId, hyperMeeting(props.topics));
  const { items, active, since, ended } = meeting;
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => tick(Date.now()), since ? 500 : 30000);
    return () => clearInterval(id);
  }, [since]);
  const { rows, planned, elapsed, end, trim } = hyperAgenda(meeting, now);
  const update = (index: number, patch: Partial<HyperTopic>) =>
    set({ ...meeting, items: items.map((item, i) => i === index ? { ...item, ...patch } : item) });
  function move(from: number, to: number) {
    const next = [...items];
    next.splice(to, 0, ...next.splice(from, 1));
    set({ ...meeting, items: next });
  }
  const started = !!since || !!elapsed || active > 0 || ended;
  const locked = started ? active + 1 : 0;
  const duration = (ms: number) => clock(Math.floor(ms / 1000));
  function command(key: Parameters<typeof hyperAdvance>[1], primary = false) {
    return <button disabled={!items.length} className={primary ? 'ha-solid' : undefined} onClick={() => {
      const time = Date.now();
      tick(time);
      set(hyperAdvance(meeting, key, time));
    }}>{t(key)}</button>;
  }
  return <HyperAppPanel title={props.title} wide>
    <div className="ha-banner">
      <div><small>{t('elapsed')}</small><strong className="ha-total" dir="ltr">{duration(elapsed)} / {duration(planned)}</strong></div>
      <div>{ended ? t('ended') : <>{t('ends')} <b>{new Date(end).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}</b></>}</div>
      <div className="ha-wrap">{ended ? command('reset', true) : <>
        {command(since ? 'pause' : 'start', true)}
        {started && active < items.length - 1 && command('next')}
        {started && command('end')}
      </>}</div>
    </div>
    <progress aria-label={t('elapsed')} value={elapsed} max={planned || 1} />
    {trim > 0 && <div className="ha-warning">{t('trim')} {n(trim)} {t('minutesUnit')}</div>}
    {rows.map(({ id, topic, presenter, minutes, elapsed, over }, i) =>
      <div className="ha-topic" key={id} aria-current={!ended && i === active && started}>
        <label>{t('topic')}<input dir="auto" value={topic} onChange={e => update(i, { topic: e.target.value })} /></label>
        <label>{t('presenter')}<input dir="auto" value={presenter} onChange={e => update(i, { presenter: e.target.value })} /></label>
        <label>{t('minutesUnit')}<HyperNumber label={t('minutesUnit')} value={minutes} set={minutes => update(i, { minutes })} /></label>
        <span className={over ? 'ha-warning' : ''}><bdi dir="ltr">{duration(elapsed)}</bdi> {over && t('overrun')}</span>
        <span className="ha-tools">
          <button aria-label={t('up')} disabled={ended || i <= locked} onClick={() => move(i, i - 1)}><ArrowUp /></button>
          <button aria-label={t('down')} disabled={ended || i < locked || i === items.length - 1} onClick={() => move(i, i + 1)}><ArrowDown /></button>
          <button aria-label={t('remove')} disabled={ended || i < locked} onClick={() => set({ ...meeting, items: items.filter(item => item.id !== id) })}><X /></button>
        </span>
      </div>)}
    {!ended && <button className="ha-add-row" onClick={() => set({ ...meeting, items: [...items,
      { id: crypto.randomUUID(), topic: '', presenter: '', minutes: 5, elapsed: 0 }] })}><Plus />{t('addTopic')}</button>}
  </HyperAppPanel>;
}

const actionStates = ['open', 'progress', 'done', 'blocked'];
export function HyperActions({ props, statementId }: WidgetProps<'HyperActions'>) {
  const { t, n, day } = useOffice();
  const today = useToday();
  const [rows, set] = useHyperValue<HyperAction[]>('actions:' + statementId, []);
  const [owner, filter] = useState('');
  const [state, select] = useState('all');
  const owners = hyperOwners(rows);
  const { form, controls, change } = useHyperRows(rows, set);
  const filtered = rows.filter(row => (!owners.has(owner) || owner === row.owner) && (state === 'all' || state === row.state));
  return <HyperAppPanel title={props.title} wide>
    {!rows.length && <p>{t('actionsHint')}</p>}
    {form('addAction', ['task', 'owner', ['due', 'date'], ['state', actionStates]])}
    {!!rows.length && <div className="ha-wrap">
      <HyperSelect label="filter" options={['all', ...actionStates]} value={state} set={select} />
      <button aria-pressed={!owners.has(owner)} onClick={() => filter('')}>{t('allOwners')}</button>
      {[...owners].map(([name, load]) => <button key={name} aria-pressed={owner === name} onClick={() => filter(name)}>
        <bdi>{name}</bdi> · {n(load)} {t('outstanding')}</button>)}
    </div>}
    {!!rows.length && !filtered.length && <p>{t('noMatch')}</p>}
    {filtered.map(row => {
      const due = row.state !== 'done' && hyperDue(row.due, today);
      return <div className="ha-wrap ha-line" key={row.id}>
        <div className="ha-expand"><bdi>{row.task}</bdi><p><bdi>{row.owner}</bdi></p></div>
        <span data-band={due || undefined}>{day(row.due)} {due && t(due)}</span>
        <HyperSelect label="state" options={actionStates} value={row.state} set={state => change({ ...row, state })} />
        {controls(row)}
      </div>;
    })}
  </HyperAppPanel>;
}

export function HyperReview({ props, statementId }: WidgetProps<'HyperReview'>) {
  const { t } = useOffice();
  const [versions, set] = useHyperValue<HyperVersion[]>('review:' + statementId, []);
  const [selected, select] = useHyperSelection<string>(statementId, '');
  const version = versions.find(v => v.id === selected) ?? versions.at(-1);
  return <HyperAppPanel title={props.title} wide>
    {!version && <p>{t('reviewHint')}</p>}
    <div className="ha-wrap">
      {version && <select aria-label={t('version')} value={version.id} onChange={e => select(e.target.value)}>
        {versions.map(v => <option key={v.id} value={v.id}>{v.version}</option>)}
      </select>}
      <HyperAdd label="addVersion" existing={versions.map(v => v.version)} add={name => {
        const next = hyperVersion(crypto.randomUUID(), name);
        next.reviewers = versions.at(-1)?.reviewers.map(r => ({ ...r, state: 'pending', due: '' })) ?? [];
        set([...versions, next]);
        select(next.id);
      }} />
    </div>
    {version && <HyperVersionBoard key={version.id} version={version}
      update={next => set(versions.map(v => v.id === version.id ? next : v))} />}
  </HyperAppPanel>;
}

const states = ['pending', 'commented', 'approved', 'changes'];
function HyperVersionBoard({ version, update }: { version: HyperVersion; update: (v: HyperVersion) => void }) {
  const { t, n, day } = useOffice();
  const today = useToday();
  const { score, next, overdue, blockers } = hyperReview(version, today);
  const { reviewers, comments } = version;
  const { form, controls, change } = useHyperRows(reviewers, reviewers => update({ ...version, reviewers }));
  return <>
    <div className="ha-banner">
      <div><small>{t('readiness')}</small><strong className="ha-total">{n(score)}%</strong></div>
      <div className="ha-expand"><b>{t(next)}</b><p>{blockers.slice(1).map(t).join(' ')}</p></div>
    </div>
    <progress max={100} value={score} aria-label={t('readiness')} />
    <div className="ha-counts">{hyperSeverities.map(severity => {
      const { total, resolved } = comments[severity];
      const set = (total: number, resolved: number) => update({ ...version, comments: { ...comments, [severity]: { total, resolved } } });
      return <div key={severity}><b data-band={severity}>{t(severity)}</b>
        <div className="ha-row">
          <label>{t('comments')}<HyperNumber label={t(severity) + ' ' + t('comments')} value={total} set={v => set(v, Math.min(resolved, v))} /></label>
          <label>{t('resolved')}<HyperNumber label={t(severity) + ' ' + t('resolved')} value={resolved} set={v => set(total, v)} max={total} /></label>
        </div></div>;
    })}</div>
    {form('addReviewer', ['reviewer', 'role', ['due', 'date'], ['state', states], ['required', 'checkbox']], { required: true })}
    {reviewers.map(row => <div className="ha-line ha-wrap" key={row.id}>
      <div className="ha-expand"><bdi>{row.reviewer}</bdi><p>{row.role} {row.required && ' · ' + t('required')}</p></div>
      <span data-band={overdue.includes(row) ? 'overdue' : undefined}>{day(row.due)} {overdue.includes(row) && t('overdue')}</span>
      <HyperSelect label="state" options={states} value={row.state} set={state => change({ ...row, state })} />
      {controls(row)}
    </div>)}
  </>;
}
