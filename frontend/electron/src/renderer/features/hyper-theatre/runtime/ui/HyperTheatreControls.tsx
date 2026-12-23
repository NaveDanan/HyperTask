import * as React from 'react';
import { motion } from 'motion/react';
import { cn } from '../HyperTheatreFormat';
import { hyperText } from '../HyperTheatreState';
import { HyperBoundary, Icon } from './HyperTheatreSlots';

/* ------------------------------------------------------------------ Button */

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'soft' | 'ghost' | 'danger'; size?: 'sm' | 'md' | 'lg'; icon?: string;
}

/** `type` defaults to "button" outside a form (and the native "submit" inside one). */
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = 'primary', size = 'md', icon, type, className, children, ...rest }, forwarded) {
  const own = React.useRef<HTMLButtonElement | null>(null);
  React.useLayoutEffect(() => {
    const element = own.current;
    if (element && !type) element.type = element.form ? 'submit' : 'button';
  });
  const ref = (element: HTMLButtonElement | null) => {
    own.current = element;
    if (typeof forwarded === 'function') forwarded(element); else if (forwarded) forwarded.current = element;
  };
  const iconOnly = icon && (children === undefined || children === null || children === false || children === '');
  return (
    <button ref={ref} type={type} className={cn('hy-btn', className)} data-variant={variant} data-size={size} data-icon-only={iconOnly ? '' : undefined} data-hyper-kind="Button" {...rest}>
      {icon ? <Icon name={icon} size={size === 'sm' ? 15 : size === 'lg' ? 20 : 17} /> : null}
      {iconOnly ? null : children}
    </button>
  );
});

/* ------------------------------------------------------------------ Fields */

function Field({ label, children, className, kind }: { label?: React.ReactNode; children: React.ReactNode; className?: string; kind: string }) {
  if (!label) return <>{children}</>;
  return (
    <label className={cn('hy-field', className)} data-hyper-kind={kind}>
      <span className="hy-label" dir="auto">{label}</span>
      {children}
    </label>
  );
}

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> { label?: React.ReactNode }
export const Input = React.forwardRef<HTMLInputElement, InputProps>(function Input({ label, className, type = 'text', ...rest }, ref) {
  const textual = ['text', 'search', 'email', 'url', 'tel', 'password'].includes(type);
  const input = <input ref={ref} type={type} className={cn('hy-input', !label && className)} dir={textual && type !== 'email' && type !== 'url' ? 'auto' : undefined} {...rest} />;
  return <Field label={label} className={className} kind="Input">{input}</Field>;
});

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> { label?: React.ReactNode }
export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea({ label, className, rows = 3, ...rest }, ref) {
  const area = <textarea ref={ref} rows={rows} dir="auto" className={cn('hy-input', 'hy-textarea', !label && className)} {...rest} />;
  return <Field label={label} className={className} kind="Textarea">{area}</Field>;
});

type Option = string | number | { value: string | number; label?: React.ReactNode };
const options = (list: unknown): { value: string; label: React.ReactNode }[] => (Array.isArray(list) ? list : []).map((option: Option) => (
  typeof option === 'object' && option !== null ? { value: String(option.value), label: option.label ?? String(option.value) } : { value: String(option), label: String(option) }
));

export interface SelectProps extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange'> {
  label?: React.ReactNode; value?: string | number; options: Option[]; onValueChange?: (value: string) => void; onChange?: React.ChangeEventHandler<HTMLSelectElement>;
}
export function Select({ label, value, options: list, onValueChange, onChange, className, ...rest }: SelectProps) {
  const items = options(list);
  const control = (
    <span className={cn('hy-select', !label && className)}>
      <select className="hy-input hy-select__control" value={value === undefined ? undefined : String(value)} onChange={event => { onChange?.(event); onValueChange?.(event.target.value); }} {...rest}>
        {items.map(item => <option key={item.value} value={item.value}>{typeof item.label === 'string' ? item.label : item.value}</option>)}
      </select>
      <Icon name="chevron-down" size={16} className="hy-select__chevron" />
    </span>
  );
  return <Field label={label} className={className} kind="Select">{control}</Field>;
}

export interface SegmentedProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> {
  label?: React.ReactNode; value?: string | number; options: Option[]; onValueChange?: (value: string) => void;
}
/** A compact single choice with a sliding thumb. */
export function Segmented({ label, value, options: list, onValueChange, className, ...rest }: SegmentedProps) {
  const items = options(list);
  const id = React.useId();
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const current = value === undefined ? items[0]?.value : String(value);
  const onKey = (event: React.KeyboardEvent, index: number) => {
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? (rtl && event.key === 'ArrowRight' ? -1 : 1) : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? (rtl && event.key === 'ArrowLeft' ? 1 : -1) : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + items.length) % items.length;
    refs.current[next]?.focus();
    onValueChange?.(items[next].value);
  };
  const group = (
    <div role="radiogroup" aria-labelledby={label ? `${id}-label` : undefined} className={cn('hy-segmented', className)} data-hyper-kind="Segmented" {...rest}>
      {items.map((item, index) => {
        const checked = item.value === current;
        return (
          <button key={item.value} ref={element => { refs.current[index] = element; }} type="button" role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1}
            className="hy-segment" onClick={() => onValueChange?.(item.value)} onKeyDown={event => onKey(event, index)}>
            {checked ? <motion.span layoutId={`${id}-thumb`} className="hy-segment__thumb" transition={{ type: 'spring', stiffness: 460, damping: 36 }} /> : null}
            <span className="hy-segment__label">{item.label}</span>
          </button>
        );
      })}
    </div>
  );
  if (!label) return group;
  return <div className="hy-field"><span className="hy-label" id={`${id}-label`} dir="auto">{label}</span>{group}</div>;
}

interface ToggleProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> {
  checked?: boolean; onCheckedChange?: (checked: boolean) => void; label?: React.ReactNode; onChange?: (checked: boolean) => void;
}

export function Switch({ checked = false, onCheckedChange, onChange, label, className, disabled, ...rest }: ToggleProps) {
  const toggle = () => { if (disabled) return; onCheckedChange?.(!checked); onChange?.(!checked); };
  return (
    <label className={cn('hy-toggle', className)} data-disabled={disabled ? '' : undefined} data-hyper-kind="Switch">
      <button type="button" role="switch" aria-checked={checked} disabled={disabled} className="hy-switch" data-checked={checked ? '' : undefined} onClick={toggle} {...rest}>
        <span className="hy-switch__thumb" />
      </button>
      {label ? <span className="hy-toggle__label" dir="auto">{label}</span> : null}
    </label>
  );
}

export function Checkbox({ checked = false, onCheckedChange, onChange, label, className, disabled, ...rest }: ToggleProps) {
  const toggle = () => { if (disabled) return; onCheckedChange?.(!checked); onChange?.(!checked); };
  return (
    <label className={cn('hy-toggle', className)} data-disabled={disabled ? '' : undefined} data-hyper-kind="Checkbox">
      <button type="button" role="checkbox" aria-checked={checked} disabled={disabled} className="hy-checkbox" data-checked={checked ? '' : undefined} onClick={toggle} {...rest}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5 10 17.5 19 7.5" pathLength={1} /></svg>
      </button>
      {label ? <span className="hy-toggle__label" dir="auto">{label}</span> : null}
    </label>
  );
}

export interface SliderProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'min' | 'max' | 'step'> {
  label?: React.ReactNode; value: number; min?: number; max?: number; step?: number; onValueChange?: (value: number) => void; onChange?: React.ChangeEventHandler<HTMLInputElement>;
}
export function Slider({ label, value, min = 0, max = 100, step = 1, onValueChange, onChange, className, ...rest }: SliderProps) {
  const low = Number(min), high = Number(max) > Number(min) ? Number(max) : Number(min) + 1;
  const current = Math.max(low, Math.min(high, Number(value) || 0));
  const percent = ((current - low) / (high - low)) * 100;
  return (
    <label className={cn('hy-field', 'hy-slider', className)} data-hyper-kind="Slider">
      {label !== undefined ? <span className="hy-slider__head"><span className="hy-label" dir="auto">{label}</span><span className="hy-slider__value">{current.toLocaleString(document.documentElement.lang || undefined)}</span></span> : null}
      <input type="range" className="hy-slider__input" min={low} max={high} step={step} value={current} style={{ '--p': `${percent}%` } as React.CSSProperties}
        onChange={event => { onChange?.(event); onValueChange?.(Number(event.target.value)); }} {...rest} />
    </label>
  );
}

/* ------------------------------------------------------------------ Dialog */

export interface DialogProps extends Omit<React.HTMLAttributes<HTMLDialogElement>, 'title'> {
  open: boolean; onOpenChange?: (open: boolean) => void; title?: React.ReactNode;
}

/** A native modal dialog; content mounts only while open and has its own error boundary. */
export function Dialog({ open, onOpenChange, title, children, className, ...rest }: DialogProps) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const change = React.useRef(onOpenChange);
  change.current = onOpenChange;
  const id = React.useId();
  React.useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
    } else if (!open && dialog.open) {
      try { dialog.close(); } catch { dialog.removeAttribute('open'); }
    }
  }, [open]);
  return (
    <dialog ref={ref} className={cn('hy-dialog', className)} aria-labelledby={title ? `${id}-title` : undefined} data-hyper-kind="Dialog"
      onClose={() => { if (open) change.current?.(false); }}
      onCancel={event => { event.preventDefault(); change.current?.(false); }}
      onClick={event => { if (event.target === event.currentTarget) change.current?.(false); }} {...rest}>
      {open ? (
        <div className="hy-dialog__frame">
          <div className="hy-dialog__head">
            {title ? <h2 id={`${id}-title`} className="hy-dialog__title" dir="auto">{title}</h2> : <span />}
            <button type="button" className="hy-icon-btn" aria-label={hyperText('close')} onClick={() => change.current?.(false)}><Icon name="x" size={18} /></button>
          </div>
          <div className="hy-dialog__body"><HyperBoundary scope="dialog">{children}</HyperBoundary></div>
        </div>
      ) : null}
    </dialog>
  );
}
