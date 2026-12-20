import type { HyperAppProgram } from './HyperAppProgram';
import {
  hyperAgenda, hyperMatrix, hyperMeeting, hyperReview, hyperRisks, hyperSeverities, hyperStatus,
  type HyperAction, type HyperMeeting, type HyperPlanner, type HyperResponsibilities,
  type HyperRisk, type HyperVersion, type HyperWeeks,
} from './HyperAppOffice';

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll('\n', '<br>');

export function hyperBrief(program: HyperAppProgram, data: Record<string, unknown>, kind: string,
  t: (key: string) => string, locale: string, rtl: boolean, today: string, now: number, selections: Record<string, string | number> = {}) {
  const n = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 2 });
  const day = (date: string) => date && new Date(date + 'T12:00:00').toLocaleDateString(locale);
  // Agenda actuals read like the meeting clock (m:ss), not fractional minutes.
  const clock = (ms: number) => {
    const seconds = Math.max(0, Math.round(ms / 1000));
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  };
  const heading = t(kind + 'Title');
  const text = [program.name, heading, day(today)];
  const html = ['<div dir="' + (rtl ? 'rtl' : 'ltr') + '" style="font-family:Calibri,Arial,sans-serif;font-size:11pt">',
    '<h1 style="font-size:20pt;margin:0">' + escape(program.name) + '</h1>',
    '<p>' + escape(heading + ' · ' + day(today)) + '</p>'];
  function section(title: string, labels: string[], rows: string[][]) {
    if (!rows.length) return;
    text.push('', title, labels.join('\t'), ...rows.map(row => row.join('\t')));
    html.push('<h2 style="font-size:14pt;margin:16pt 0 5pt">' + escape(title) + '</h2>',
      '<table style="width:100%;border-collapse:collapse">');
    for (const [i, row] of [labels, ...rows].entries()) {
      const tag = i ? 'td' : 'th';
      const style = 'border:1px solid #acb8c4;padding:5pt;text-align:' + (rtl ? 'right' : 'left')
        + (i ? '' : ';background-color:#e1eaf4;color:#203953;font-weight:bold');
      html.push('<tr>' + row.map(cell => '<' + tag + ' style="' + style + '">' + escape(cell) + '</' + tag + '>').join('') + '</tr>');
    }
    html.push('</table>');
  }
  for (const widget of program.widgets) {
    const { name, title, id } = widget;
    const value = data[name.slice(5).toLowerCase() + ':' + id];
    switch (name) {
      case 'HyperAgenda': {
        const meeting = value as HyperMeeting ?? hyperMeeting(widget.topics ?? []);
        section(title, ['topic', 'presenter', 'minutesUnit', 'actual'].map(t),
          hyperAgenda(meeting, now).rows.map(r => [r.topic, r.presenter, n(r.minutes), clock(r.elapsed)]));
        break;
      }
      case 'HyperLog':
        section(title, widget.fields!.map(field => field.slice(0, field.lastIndexOf(':'))),
          ((value ?? []) as { values: string[] }[]).map(row => row.values.map((v, i) =>
            widget.fields![i]?.endsWith(':date') ? day(v) : v)));
        break;
      case 'HyperActions':
        section(title, ['task', 'owner', 'due', 'state'].map(t),
          ((value ?? []) as HyperAction[]).map(r => [r.task, r.owner, day(r.due), t(r.state)]));
        break;
      case 'HyperReview': {
        const versions = value as HyperVersion[] | undefined;
        const version = versions?.find(v => v.id === selections[id]) ?? versions?.at(-1);
        if (!version) break;
        const review = hyperReview(version, today);
        section(title + ' · ' + version.version + ' · ' + n(review.score) + '% · ' + t(review.next),
          ['severity', 'comments', 'resolved'].map(t), hyperSeverities.map(key =>
            [t(key), n(version.comments[key].total), n(version.comments[key].resolved)]));
        section(t('reviewers'), ['reviewer', 'role', 'due', 'state'].map(t),
          version.reviewers.map(r => [r.reviewer, r.role + (r.required ? ' · ' + t('required') : ''), day(r.due), t(r.state)]));
        break;
      }
      case 'HyperStatus': {
        const week = hyperStatus((value ?? {}) as HyperWeeks, today, Number(selections[id] ?? 0));
        section(title + ' · ' + week.key + ' · ' + (week.overall ? t(week.overall) : ''),
          ['stream', 'rag', 'percent', 'trend', 'wins', 'nextSteps'].map(t),
          week.rows.map((r, i) => [r.stream, t(r.rag), n(r.percent) + '%',
            week.trends[i] == null ? '—' : n(week.trends[i]!), r.wins, r.nextSteps]));
        break;
      }
      case 'HyperRisks':
        section(title, ['risk', 'owner', 'score', 'mitigation', 'state'].map(t),
          hyperRisks((value ?? []) as HyperRisk[]).ranked.map(r =>
            [r.risk, r.owner, n(r.score) + ' · ' + t(r.band), r.mitigation, t(r.state)]));
        break;
      case 'HyperRaci': {
        const grid = value as HyperResponsibilities | undefined;
        if (grid) section(title, [t('deliverable'), ...grid.people], grid.rows.map(r => [r.task, ...r.roles]));
        break;
      }
      case 'HyperMatrix': {
        if (!value) break;
        const plan = value as HyperPlanner;
        const { ranked } = hyperMatrix(plan, today);
        section(title, ['task', 'state', 'hours', 'due'].map(t), [
          ...ranked.map(r => [r.task, t(r.quadrant), n(r.hours), day(r.due)]),
          ...plan.tasks.filter(r => r.done).map(r => [r.task, t('done'), n(r.hours), day(r.due)]),
        ]);
        break;
      }
      case 'HyperList':
        section(title, [t('task'), t('state')], ((value ?? widget.items!.map(text => ({ text, checked: '' }))) as
          { text: string; checked: string }[]).map(r => [r.text, t(r.checked ? 'done' : 'open')]));
        break;
      case 'HyperWriting':
      case 'HyperNote': {
        const note = name === 'HyperNote' ? value as string : (value as { text: string } | undefined)?.text;
        if (note) section(title, [t('draft')], [[note]]);
      }
    }
  }
  html.push('</div>');
  return { html: html.join(''), text: text.join('\n') };
}
