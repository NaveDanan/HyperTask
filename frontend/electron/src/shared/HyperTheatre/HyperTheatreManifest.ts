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
  { name: 'Stage', signature: "Stage({backdrop?:'aurora'|'mesh'|'grain'|'stars'|'waves'|'none', mood?:number, width?:'narrow'|'normal'|'wide'})" },
  { name: 'Hero', signature: 'Hero({title, subtitle?, kicker?, actions?})' },
  { name: 'Tabs', signature: 'Tabs({tabs:{id, label, icon?, content}[], value?, onChange?(id)})' },
  { name: 'Card', signature: "Card({title?, actions?, tone?:'plain'|'raised'|'accent'|'glass', ...div})" },
  { name: 'Stack', signature: 'Stack({gap?}) (gap: Tailwind step, e.g. 4 = 16px)' },
  { name: 'Row', signature: "Row({gap?, justify?:'start'|'center'|'between'|'end', wrap?:true}) (wraps unless wrap={false})" },
  { name: 'Grid', signature: 'Grid({min?:240, gap?}) (equal auto-fit columns at least min px wide)' },
  { name: 'Opening', signature: 'Opening()' },
  // Controls
  { name: 'Button', signature: "Button({variant?:'primary'|'soft'|'ghost'|'danger', size?:'sm'|'md'|'lg', icon?:string, ...button}) (default type=\"button\" outside a form)" },
  { name: 'Input', signature: 'Input({label?, ...input}) (native onChange event)' },
  { name: 'Textarea', signature: 'Textarea({label?, ...textarea}) (native onChange event)' },
  { name: 'Select', signature: 'Select({label?, value, options:(string|{value, label})[], onValueChange(v)})' },
  { name: 'Segmented', signature: 'Segmented({label?, value, options, onValueChange})' },
  { name: 'Switch', signature: 'Switch({checked, onCheckedChange(b), label})' },
  { name: 'Checkbox', signature: 'Checkbox({checked, onCheckedChange(b), label})' },
  { name: 'Slider', signature: 'Slider({label, value, min, max, step?, onValueChange(n)})' },
  { name: 'Dialog', signature: 'Dialog({open, onOpenChange(b), title}) (native dialog)' },
  // Display
  { name: 'Stat', signature: 'Stat({label, value, delta?, icon?})' },
  { name: 'Badge', signature: "Badge({tone?:'neutral'|'accent'|'success'|'warning'|'danger'})" },
  { name: 'Progress', signature: 'Progress({value, max?:100, label?})' },
  { name: 'Ring', signature: 'Ring({value, max?:100, size?, label?})' },
  { name: 'CountUp', signature: 'CountUp({value, format?})' },
  { name: 'Empty', signature: 'Empty({title, hint?, icon?, action?})' },
  { name: 'Icon', signature: 'Icon({name, size?})' },
  { name: 'Reveal', signature: 'Reveal({delay?})' },
  { name: 'Chart', signature: "Chart({type:'bar'|'line'|'area'|'donut', data:{label, value}[], height?:220, label})" },
  { name: 'Canvas', signature: "Canvas({height?:320, animate?:true, label, draw(ctx, {width, height, time, delta, colors:{bg, surface, ink, muted, accent, accent2, success, warning, danger} as rgb() strings, pointer:{x, y, down}}), onPointer?({x, y, type:'down'|'move'|'up'}), onKey?(key)}) (the canvas is cleared and reset before every draw)" },
  // Data and helpers
  { name: 'useCollection', signature: "useCollection<T>(key, {fields?:{[name]:'text'|'number'|'date'|'boolean'|'list'}, seed?}) -> {items:(T & {id:string, createdAt:number})[], ready, add(value):id, update(id, patch|fn), remove(id), clear()}" },
  { name: 'useStored', signature: 'useStored<T>(key, initial) -> [value, setValue]' },
  { name: 'useAttachments', hidden: true, signature: 'useAttachments() -> {files:{id, name, type, size}[], pick():Promise<files>, url(id, maxSize?):string|undefined (re-renders when loaded), blob(id):Promise<Blob>}' },
  { name: 'useProjectTasks', signature: 'useProjectTasks() -> {linked, loading, tasks}' },
  { name: 'useNow', signature: 'useNow(ms?) -> Date' },
  { name: 'toast', signature: 'toast(text, {undo?})' },
  { name: 'confirmAction', signature: 'confirmAction(text): Promise<boolean>' },
  { name: 'celebrate', signature: 'celebrate()' },
  { name: 'play', signature: "play('tap'|'success'|'error'|'pop')" },
  { name: 'can', signature: 'can {saveFile, removeBackground} (booleans: whether this HyperTask can do it now; show a control that needs one only when it is true)' },
  { name: 'format', signature: 'format.{number, currency(n, code?), percent(0..1), date, time, relative}' },
  { name: 'today', signature: 'today() (local YYYY-MM-DD)' },
  { name: 'locale', signature: "locale {language, dir}" },
  { name: 'cn', signature: 'cn(...classes)' },
  { name: 'motion', signature: 'motion (from motion/react)' },
  { name: 'AnimatePresence', signature: 'AnimatePresence (from motion/react)' },
];

/** Every export of the `hyper` module: the core list, then each capability's in HYPER_APP_CONTRACTS order. */
export const HYPER_THEATRE_MANIFEST: HyperTheatreManifestEntry[] = [...HYPER_THEATRE_CORE_MANIFEST, ...hyperAppCapabilityManifest()];

export const HYPER_THEATRE_MANIFEST_NAMES: ReadonlySet<string> = new Set(HYPER_THEATRE_MANIFEST.map(entry => entry.name));
