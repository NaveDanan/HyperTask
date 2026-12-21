import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type { HyperAppProgram, HyperWidget } from '@shared/HyperAppProgram';
import { hyperAddWidget, hyperComposeApp, hyperLocalWidgets, hyperWidgetLine, hyperWidgetTitles } from './HyperLocalApp';
import { hyperAppLabel, useAppTr } from './HyperAppLocale';

const fields = ['text', 'number', 'category', 'date'] as const;
function HyperColumnEditor({ value }: { value: string[] }) {
  const { tr } = useAppTr();
  const [columns, setColumns] = useState(value.map((column, id) => ({
    id, label: column.slice(0, column.lastIndexOf(':')), type: column.slice(column.lastIndexOf(':') + 1),
  })));
  const [next, setNext] = useState(value.length);
  return <fieldset className="ha-columns">
    <legend>{tr('hyperApps.columns')}</legend>
    {columns.map((column, index) => <div className="ha-row" key={column.id}>
      <input name="label" required maxLength={60} defaultValue={column.label} aria-label={tr('hyperApps.label') + ' ' + (index + 1)} />
      <select name="type" aria-label={tr('hyperApps.type') + ' ' + (index + 1)} defaultValue={column.type}>
        {fields.map(type => <option key={type} value={type}>{tr('hyperApps.' + type)}</option>)}
      </select>
      <button type="button" disabled={columns.length === 1} aria-label={tr('hyperApps.remove') + ' ' + (index + 1)}
        onClick={() => setColumns(columns.filter(item => item !== column))}><Trash2 /></button>
    </div>)}
    {columns.length < 6 && <button type="button" onClick={() => {
      setColumns([...columns, { id: next, label: '', type: 'text' }]); setNext(next + 1);
    }}><Plus />{tr('hyperApps.addColumn')}</button>}
  </fieldset>;
}

export function HyperAppEditor({ program, linked, apply }: {
  program?: HyperAppProgram; linked: boolean; apply: (next: HyperAppProgram) => boolean;
}) {
  const { tr, locale } = useAppTr();
  const t = (key: string) => tr('hyperApps.' + key);
  const [widget, choose] = useState<HyperWidget>('HyperLog');
  const [id, edit] = useState('');
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (id) form.current?.scrollIntoView?.({ block: 'nearest' });
  }, [id]);
  const [error, fail] = useState('');
  const lines = program?.source.split('\n').slice(1) ?? [];
  const index = program?.widgets.findIndex(item => item.id === id) ?? -1;
  const selected = program?.widgets[index];
  const props = id ? program?.props[id] : undefined;
  function label(key: string, value: string) {
    if (key === 'fields') {
      const index = value.lastIndexOf(':');
      return hyperAppLabel(value.slice(0, index), locale) + value.slice(index);
    }
    return ['title', 'unit', 'items', 'topics', 'inputs', 'placeholder', 'addLabel'].includes(key)
      ? hyperAppLabel(value, locale) : value;
  }
  // A translated caption is for display only. Keep the original field identifier on unrelated edits.
  function original(key: string, input: string, previous: string[]) {
    return previous.find(value => label(key, value) === input) ?? input;
  }
  function change(build: () => HyperAppProgram) {
    try {
      if (apply(build())) { fail(''); edit(''); }
      else fail(t('logConflict'));
    } catch { fail(t('checkFields')); }
  }
  function move(i: number, delta: number) {
    if (!program) return;
    const next = [...lines];
    next.splice(i + delta, 0, ...next.splice(i, 1));
    change(() => hyperComposeApp(program, next));
  }
  return <div className="ha-design" lang={locale} dir={locale === 'he' ? 'rtl' : 'ltr'}>
    {lines.length < 8 && <div className="ha-row">
      <select className="grow" aria-label={t('widget')} value={widget} onChange={event => choose(event.target.value as HyperWidget)}>
        {hyperLocalWidgets.map(name => <option key={name} value={name}>{t(hyperWidgetTitles[name])}</option>)}
      </select>
      <button disabled={widget === 'HyperFiles' && program?.widgets.some(item => item.name === widget)}
        onClick={() => change(() => hyperAddWidget(program, widget, locale, '', linked))}>
        <Plus />{t('addWidget')}
      </button>
    </div>}
    {program && <>
      <form className="ha-row" key={program.name} onSubmit={event => {
        event.preventDefault();
        const name = String(new FormData(event.currentTarget).get('name')).trim();
        change(() => hyperComposeApp({ ...program, name: original('title', name, [program.name]) }, lines));
      }}>
        <input name="name" aria-label={t('appName')} defaultValue={label('title', program.name)} dir="auto" required maxLength={36} />
        <button>{t('rename')}</button>
      </form>
      {program.widgets.map((item, i) => <div key={item.id} className="ha-row">
        <button className="ha-source-item" aria-pressed={item.id === id} onClick={() => { edit(id === item.id ? '' : item.id); fail(''); }}>
          <bdi>{label('title', item.title)}</bdi>
        </button>
        <button disabled={!i} aria-label={t('up') + ' ' + label('title', item.title)} onClick={() => move(i, -1)}><ArrowUp /></button>
        <button disabled={i === lines.length - 1} aria-label={t('down') + ' ' + label('title', item.title)} onClick={() => move(i, 1)}><ArrowDown /></button>
        {item.name !== 'HyperProject' && <button disabled={lines.length === 1} aria-label={t('remove') + ' ' + label('title', item.title)}
          onClick={() => change(() => hyperComposeApp(program, lines.filter((_, j) => j !== i)))}><Trash2 /></button>}
      </div>)}
      {selected && props && <form key={id} ref={form} className="ha-fields" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const field = (key: string) => String(form.get(key) ?? '').trim();
        const args = Object.entries(props).map(([key, value]) => {
          if (key === 'fields' && Array.isArray(value)) {
            const types = form.getAll('type');
            return form.getAll('label').map((text, i) => original(key, String(text).trim() + ':' + types[i], value));
          }
          if (Array.isArray(value)) return field(key).split('\n').map(line => original(key, line.trim(), value)).filter(Boolean);
          if (typeof value === 'boolean') return form.has(key);
          if (typeof value === 'number') return Number(field(key));
          return original(key, field(key), [value]);
        });
        change(() => hyperComposeApp(program, lines.map((line, i) => i === index ? hyperWidgetLine(id, selected.name, args) : line)));
      }}>
        {Object.entries(props).map(([key, value]) => {
          if (key === 'fields' && Array.isArray(value)) return <HyperColumnEditor key={key} value={value.map(text => label(key, text))} />;
          const options = key === 'kind' ? ['minutes', 'status', 'review', 'plan'] :
            key === 'filter' ? ['all', 'open', 'done', 'overdue', 'upcoming'] : undefined;
          return <label key={key}>{t(key)}
            {Array.isArray(value) ? <textarea name={key} dir="auto" rows={3} defaultValue={value.map(text => label(key, text)).join('\n')} /> :
              typeof value === 'boolean' ? <input name={key} type="checkbox" defaultChecked={value} /> :
              options ? <select name={key} defaultValue={String(value)}>{options.map(option =>
                <option key={option} value={option}>{t(key === 'kind' ? option + 'Title' : option)}</option>)}</select> :
                <input name={key} type={typeof value === 'number' ? 'number' : 'text'} dir={key === 'formula' ? 'ltr' : 'auto'}
                  step={key === 'minutes' ? 1 : 'any'} defaultValue={label(key, String(value))} required={!['placeholder', 'unit'].includes(key)} />}
          </label>;
        })}
        <div className="ha-row">
          <button className="ha-solid">{t('apply')}</button>
          <button type="button" onClick={() => { edit(''); fail(''); }}>{t('cancel')}</button>
        </div>
      </form>}
    </>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
