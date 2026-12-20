import { Check, Pencil, Plus, X } from 'lucide-react';
import { useRef, useState, type InputHTMLAttributes } from 'react';
import type { HyperRow } from '@shared/HyperAppOffice';
import { useI18nStore, useTr } from '@/i18n';

export function useOffice() {
  const { tr } = useTr();
  const locale = useI18nStore(s => s.locale);
  const n = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 2 });
  const t = (key: string) => tr('hyperApps.' + key);
  const day = (date: string) => date && new Date(date + 'T12:00:00').toLocaleDateString(locale);
  const clock = (seconds: number) => [Math.floor(seconds / 60), seconds % 60]
    .map(v => v.toLocaleString(locale, { minimumIntegerDigits: 2, useGrouping: false })).join(':');
  return { locale, t, n, day, clock };
}

// Chromium's native picker follows the OS locale. Keep its keyboard and calendar controls
// while displaying the app's date format whenever the field isn't being edited.
export function HyperDateInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const { t, day, locale } = useOffice();
  const [draft, set] = useState(String(props.defaultValue ?? ''));
  const value = String(props.value ?? draft);
  return <span className="ha-date">
    <input {...props} lang={locale} type="date" dir="ltr" onChange={event => {
      set(event.target.value);
      props.onChange?.(event);
    }} />
    <span aria-hidden="true" dir="auto">{value ? day(value) : t('chooseDate')}</span>
  </span>;
}

type Field = string | [string, 'date' | 'scale' | 'hours' | 'percent' | 'checkbox' | 'textarea' | string[]];
export function useHyperRows<T extends HyperRow>(rows: T[], set: (rows: T[]) => void) {
  const { t, n } = useOffice();
  const [editing, edit] = useState<T>();
  const [revision, reset] = useState(0);
  const ref = useRef<HTMLFormElement>(null);
  const change = (row: T) => set(rows.map(old => old.id === row.id ? row : old));
  function controls(row: T) {
    return <span className="ha-tools">
      <button aria-label={t('edit')} onClick={() => {
        edit(row);
        requestAnimationFrame(() => {
          ref.current?.scrollIntoView({ block: 'nearest' });
          ref.current?.querySelector('input')?.focus();
        });
      }}><Pencil /></button>
      <button aria-label={t('remove')} onClick={() => {
        set(rows.filter(r => r.id !== row.id));
        if (editing?.id === row.id) edit(undefined);
      }}><X /></button>
    </span>;
  }
  function form(add: string, fields: Field[], defaults?: Partial<T>) {
    const values = (editing ?? defaults ?? {}) as Record<string, string | boolean | number>;
    return <form className="ha-form ha-editor" key={editing?.id ?? revision} ref={ref} onSubmit={e => {
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      const row = { ...defaults, ...editing, id: editing?.id ?? crypto.randomUUID() } as T;
      for (const field of fields) {
        const [key, type] = typeof field === 'string' ? [field, 'text'] as const : field;
        const value = String(data.get(key) ?? '').trim();
        if (!value && type === 'text') return;
        Object.assign(row, { [key]: type === 'checkbox' ? data.has(key) :
          ['hours', 'scale', 'percent'].includes(String(type)) ? Number(value) : value });
      }
      if (editing) change(row);
      else { set([...rows, row]); reset(i => i + 1); }
      edit(undefined);
    }}>
      {fields.map(field => {
        const [key, type] = typeof field === 'string' ? [field, 'text'] as const : field;
        const value = String(values[key] ?? '');
        const label = t(key);
        if (type === 'checkbox') return <label className="ha-row" key={key}>
          <input type="checkbox" name={key} defaultChecked={!!values[key]} />{label}</label>;
        const numeric = type === 'percent' || type === 'hours';
        return <label key={key} className={type === 'textarea' ? 'ha-prose' : undefined}>{label}
          {type === 'scale' || Array.isArray(type) ?
            <select name={key} defaultValue={value || (type === 'scale' ? '3' : type[0])}>
              {type === 'scale' ? [1,2,3,4,5].map(i => <option key={i} value={i}>{n(i)}</option>) :
                type.map(option => <option key={option} value={option}>{t(option)}</option>)}
            </select> : type === 'date' ? <HyperDateInput name={key} defaultValue={value} /> : type === 'textarea' ?
              <textarea name={key} rows={2} defaultValue={value} dir="auto" /> :
              <input name={key} type={numeric ? 'number' : type} required
                defaultValue={value} min={0} max={type === 'percent' ? 100 : undefined} step={type === 'hours' ? '0.01' : undefined}
                maxLength={250} dir={type === 'text' ? 'auto' : undefined} />}
        </label>;
      })}
      <button className="ha-solid">{editing ? <><Check />{t('save')}</> : <><Plus />{t(add)}</>}</button>
      {editing && <button type="button" onClick={() => edit(undefined)}>{t('cancel')}</button>}
    </form>;
  }
  return { controls, form, change };
}

export function HyperAdd({ label, add, existing = [] }: { label: string; add: (value: string) => void; existing?: string[] }) {
  const { t } = useOffice();
  const [text, set] = useState('');
  return <form className="ha-row" onSubmit={event => {
    event.preventDefault();
    add(text.trim());
    set('');
  }}>
    <input dir="auto" maxLength={100} required aria-label={t(label)} placeholder={t(label)} value={text} onChange={e => set(e.target.value)} />
    <button className="ha-solid" disabled={!text.trim() || existing.includes(text.trim())} aria-label={t(label)}><Plus /></button>
  </form>;
}

export function HyperNumber({ label, value, set, max, step = 1 }: {
  label: string; value: number; set: (n: number) => void; max?: number; step?: number;
}) {
  return <input type="number" aria-label={label} min={0} max={max} step={step} value={value || ''}
    placeholder="0" onChange={e => {
      if (e.target.validity.valid) set(Number(e.target.value));
    }} />;
}

export function HyperSelect({ label, options, value, set }: {
  label: string; options: string[]; value: string; set: (key: string) => void;
}) {
  const { t } = useOffice();
  return <select aria-label={t(label)} value={value} onChange={e => set(e.target.value)}>
    {options.map(key => <option key={key} value={key}>{t(key)}</option>)}
  </select>;
}
