import { useContext, useEffect, useMemo, useState } from 'react';
import { Copy } from 'lucide-react';
import { hyperBrief } from '@shared/HyperAppBrief';
import { hyperWriting } from '@shared/HyperAppWriting';
import { useHyperDirection } from '@/i18n';
import { HyperAppContext, HyperAppPanel, useHyperValue, useToday, type WidgetProps } from './HyperAppSession';
import { HyperNumber, useOffice } from './HyperAppOfficeControls';

export function HyperBrief({ props }: WidgetProps<'HyperBrief'>) {
  const { data, program, selections } = useContext(HyperAppContext)!;
  const { t, locale } = useOffice();
  const [message, set] = useState('');
  const [, refresh] = useState(0);
  const running = program.widgets.some(w => w.name === 'HyperAgenda' && (data['agenda:' + w.id] as { since?: number })?.since);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => refresh(value => value + 1), 1000);
    return () => clearInterval(id);
  }, [running]);
  const direction = useHyperDirection();
  const today = useToday();
  const compose = () => hyperBrief(program, data, props.kind, t, locale, direction === 'rtl', today, Date.now(), selections);
  async function copy() {
    const { html, text } = compose();
    try {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      })]);
      set('copied');
    } catch {
      try { await navigator.clipboard.writeText(text); set('plainCopied'); }
      catch { set('copyFailed'); }
    }
  }
  useEffect(() => {
    if (!message) return;
    const id = setTimeout(() => set(''), 3500);
    return () => clearTimeout(id);
  }, [message]);
  return <HyperAppPanel title={props.title} wide>
    <div className="ha-wrap">
      <button className="ha-solid" onClick={copy}><Copy />{t('copy')}</button>
      <span role="status">{message && t(message)}</span>
    </div>
    {/* Only hyperBrief builds markup, escaping every dynamic cell and heading. */}
    <article className="ha-paper ha-overflow" dangerouslySetInnerHTML={{ __html: compose().html }} />
  </HyperAppPanel>;
}

export function HyperWriting({ props, statementId }: WidgetProps<'HyperWriting'>) {
  const { t, n, clock } = useOffice();
  const [draft, set] = useHyperValue('writing:' + statementId, { text: '', target: 0 });
  const { text, target } = draft;
  const [delayed, update] = useState(text);
  useEffect(() => {
    if (text.length < 1500) return;
    const id = setTimeout(() => update(text), 300);
    return () => clearTimeout(id);
  }, [text]);
  const input = text.length < 1500 ? text : delayed;
  const stats = useMemo(() => hyperWriting(input, target), [input, target]);
  const metrics = {
    words: n(stats.count), characters: n(stats.characters), compact: n(stats.compact),
    sentences: n(stats.sentences), paragraphs: n(stats.paragraphs), average: n(stats.average),
    read: clock(stats.read), speak: clock(stats.speak),
    ...(stats.ease !== undefined ? { ease: n(stats.ease), grade: n(stats.grade!) } : {}),
  };
  return <HyperAppPanel title={props.title} wide>
    <textarea dir="auto" rows={8} value={text} aria-label={props.title} placeholder={t('paste')}
      onChange={e => set({ text: e.target.value, target })} />
    <div className="ha-banner">
      <label>{t('target')}<HyperNumber label={t('target')} value={target} set={target => set({ text, target })} /></label>
      <div className="ha-expand">
        <b>{n(stats.count)} {t('words')}</b>
        {target > 0 && <> · {stats.difference === 0 ? t('reached') : n(Math.abs(stats.difference)) + ' ' + t(stats.difference > 0 ? 'over' : 'under')}
          <progress aria-label={t('target')} value={stats.count} max={target} /></>}
      </div>
    </div>
    <dl className="ha-metrics">
      {Object.entries(metrics).map(([key, value]) => <div key={key}><dt>{t(key)}</dt><dd dir="ltr">{value}</dd></div>)}
    </dl>
    {text && stats.ease === undefined && <p>{t('noEnglish')}</p>}
    {(['long', 'passive', 'fillers', 'repeats'] as const).map(key =>
      <details key={key}><summary>{t(key)} · {n(stats[key].length)}</summary>
        {stats[key].length ? stats[key].slice(0, 100).map((item, i) => <p key={i} dir="auto">{item}</p>) : <p>{t('none')}</p>}
        {stats[key].length > 100 && <p>{t('firstHundred')}</p>}
      </details>)}
  </HyperAppPanel>;
}
