/**
 * Every export of the `hyper` module that apps may import (docs/HYPER_THEATRE.md section 8.2).
 * It drives the system prompt, the compiler's "did you mean" and a runtime test, so the
 * runtime must export exactly these names.
 */
import { hyperAppCapabilityManifest } from '../HyperAppCapabilities/HyperAppCapabilityIndex';

/** `hidden`: still exported, but not offered to the model (for example while the host cannot serve it yet). */
export interface HyperTheatreManifestEntry { name: string; signature: string; hidden?: boolean }

/** The runtime's own exports. Capabilities add theirs in their contracts (src/shared/HyperAppCapabilities). */
export const HYPER_THEATRE_CORE_MANIFEST: HyperTheatreManifestEntry[] = [
  // Layout
  { name: 'Stage', signature: "Stage({backdrop?:'aurora'|'mesh'|'grain'|'stars'|'waves'|'none', mood?:number, width?:'narrow'|'normal'|'wide', children})" },
  { name: 'Hero', signature: 'Hero({title, subtitle?, kicker?, actions?, children?, ...div}) (children render below the actions)' },
  { name: 'Tabs', signature: 'Tabs({tabs:{id, label, icon?, content}[], value?, onChange?(id)}) (each tab shows its content)' },
  { name: 'Card', signature: "Card({title?, actions?, tone?:'plain'|'raised'|'accent'|'glass', children, ...div})" },
  { name: 'Stack', signature: 'Stack({gap?, children}) (gap: Tailwind step, e.g. 4 = 16px)' },
  { name: 'Row', signature: "Row({gap?, justify?:'start'|'center'|'between'|'end', wrap?:true, children}) (wraps unless wrap={false})" },
  { name: 'Grid', signature: 'Grid({min?:240, gap?, children}) (equal auto-fit columns at least min px wide)' },
  { name: 'Opening', signature: 'Opening()' },
  // Controls
  { name: 'Button', signature: "Button({variant?:'primary'|'soft'|'ghost'|'danger', size?:'sm'|'md'|'lg', icon?:IconName, children?, ...button}) (default type=\"button\" outside a form; icon alone needs aria-label)" },
  { name: 'Input', signature: 'Input({label?, ...input}) (native onChange event)' },
  { name: 'Textarea', signature: 'Textarea({label?, ...textarea}) (native onChange event)' },
  { name: 'Select', signature: 'Select({label?, value, options:(string|{value, label})[], onValueChange(v)})' },
  { name: 'Segmented', signature: 'Segmented({label?, value, options, onValueChange})' },
  { name: 'Switch', signature: 'Switch({checked, onCheckedChange(b), label})' },
  { name: 'Checkbox', signature: 'Checkbox({checked, onCheckedChange(b), label})' },
  { name: 'Slider', signature: 'Slider({label, value, min, max, step?, onValueChange(n)})' },
  { name: 'Dialog', signature: 'Dialog({open, onOpenChange(b), title, children}) (native dialog)' },
  // Display
  { name: 'Stat', signature: 'Stat({label, value, delta?, icon?:IconName})' },
  { name: 'Badge', signature: "Badge({tone?:'neutral'|'accent'|'success'|'warning'|'danger', children})" },
  { name: 'Progress', signature: 'Progress({value, max?:100, label?})' },
  { name: 'Ring', signature: 'Ring({value, max?:100, size?, label?, children?}) (children replace the percentage in the centre)' },
  { name: 'CountUp', signature: 'CountUp({value:number, format?(n):string})' },
  { name: 'Empty', signature: 'Empty({title, hint?, icon?:IconName, action?})' },
  { name: 'Icon', signature: "Icon({name:IconName, size?:20}) (IconName: any Lucide icon name in kebab-case, such as 'plus', 'trash-2', 'calendar-days', 'chart-column', 'book-open'; an unknown name written on Icon, Button, Stat or Empty comes back as a warning and draws the closest icon when one is close, else a dashed circle; any other unknown name draws a dashed circle)" },
  { name: 'Reveal', signature: 'Reveal({delay?, children})' },
  { name: 'Chart', signature: "Chart({type:'bar'|'line'|'area'|'donut', data:{label, value}[], height?:220, label})" },
  { name: 'Canvas', signature: "Canvas({height?:320, animate?:true, label, draw(ctx, {width, height, time, delta, colors:{bg, surface, ink, muted, accent, accent2, success, warning, danger} as rgb() strings, pointer:{x, y, down}}), onPointer?({x, y, type:'down'|'move'|'up'}), onKey?(key)}) (the canvas is cleared and reset before every draw)" },
  // Data and helpers
  { name: 'useCollection', signature: "useCollection<T>(key, {fields?:{[name]:'text'|'number'|'date'|'boolean'|'list'}, seed?}) -> {items:(T & {id:string, createdAt:number})[], ready, add(value):id, update(id, patch|fn), remove(id), clear()}" },
  { name: 'useStored', signature: 'useStored<T>(key, initial) -> [value, setValue]' },
  { name: 'useAttachments', hidden: true, signature: 'useAttachments() -> {files:{id, name, type, size}[], ready, pick():Promise<files>, url(id, maxSize?):string|undefined (re-renders when loaded), blob(id):Promise<Blob>}' },
  { name: 'useProjectTasks', signature: 'useProjectTasks() -> {linked, loading, tasks}' },
  { name: 'useNow', signature: 'useNow(ms?) -> Date' },
  { name: 'toast', signature: 'toast(text, {undo?})' },
  { name: 'confirmAction', signature: 'confirmAction(text): Promise<boolean>' },
  { name: 'celebrate', signature: 'celebrate()' },
  { name: 'play', signature: "play('tap'|'success'|'error'|'pop')" },
  { name: 'can', signature: 'can {saveFile, removeBackground} (booleans: whether this HyperTask can do it now; show a control that needs one only when it is true)' },
  { name: 'format', signature: "format.number(n, Intl.NumberFormatOptions?), format.currency(amount, code?) (amount in whole units, not cents; code defaults to 'ILS' in Hebrew, else 'USD'), format.percent(fraction 0..1, digits?:0), format.date(value, Intl.DateTimeFormatOptions?), format.time(value, options?), format.relative(value): each returns a string. value: a Date, epoch milliseconds, an ISO string or 'YYYY-MM-DD' (a local day); an invalid value gives ''" },
  { name: 'today', signature: 'today() (local YYYY-MM-DD)' },
  { name: 'locale', signature: "locale {language, dir}" },
  { name: 'cn', signature: 'cn(...classes)' },
  { name: 'motion', signature: 'motion (from motion/react)' },
  { name: 'AnimatePresence', signature: 'AnimatePresence (from motion/react)' },
];

/** Every export of the `hyper` module: the core list, then each capability's in HYPER_APP_CONTRACTS order. */
export const HYPER_THEATRE_MANIFEST: HyperTheatreManifestEntry[] = [...HYPER_THEATRE_CORE_MANIFEST, ...hyperAppCapabilityManifest()];

export const HYPER_THEATRE_MANIFEST_NAMES: ReadonlySet<string> = new Set(HYPER_THEATRE_MANIFEST.map(entry => entry.name));

/** Types apps may import from `hyper` (erased when compiled, so not runtime exports). */
export const HYPER_THEATRE_TYPES: HyperTheatreManifestEntry[] = [
  { name: 'HyperFile', signature: "type HyperFile = {id:string, name:string, type:string, size:number, modifiedAt?:number, attached?:boolean} (a file from useFiles; import type { HyperFile } from 'hyper')" },
  { name: 'IconName', signature: "type IconName = string (a Lucide icon name in kebab-case)" },
];
export const HYPER_THEATRE_TYPE_NAMES: ReadonlySet<string> = new Set(HYPER_THEATRE_TYPES.map(entry => entry.name));

/** Components that take no children: their content goes through props (Tabs tabs[].content, Empty action, Stat value, Input value). */
export const HYPER_THEATRE_CHILDLESS: ReadonlySet<string> = new Set([
  'Tabs', 'Opening', 'Input', 'Textarea', 'Select', 'Segmented', 'Switch', 'Checkbox', 'Slider', 'Stat', 'Progress', 'CountUp', 'Empty', 'Icon', 'Chart', 'Canvas',
]);
