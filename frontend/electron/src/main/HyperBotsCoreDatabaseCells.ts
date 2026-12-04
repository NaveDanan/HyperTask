import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { z } from 'zod';
import { hyperParseMentions, hyperSerializeMention, type HyperMention } from '@shared/HyperPeopleMentions';
import { hyperIsPeopleField } from '@shared/HyperPeopleProperty';
import type { CellPB } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { CheckboxCellDataPBSchema } from '@shared/protobuf/hyper-database2/checkbox_entities_pb';
import { CheckboxFilterConditionPB, CheckboxFilterPBSchema } from '@shared/protobuf/hyper-database2/checkbox_filter_pb';
import { ChecklistCellDataPBSchema } from '@shared/protobuf/hyper-database2/checklist_entities_pb';
import { ChecklistFilterConditionPB, ChecklistFilterPBSchema } from '@shared/protobuf/hyper-database2/checklist_filter_pb';
import { DateCellDataPBSchema, DateFormatPB, DateTypeOptionPBSchema, TimeFormatPB } from '@shared/protobuf/hyper-database2/date_entities_pb';
import { DateFilterConditionPB, DateFilterPBSchema } from '@shared/protobuf/hyper-database2/date_filter_pb';
import { FieldType, type FieldPB } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { MediaCellDataPBSchema } from '@shared/protobuf/hyper-database2/media_entities_pb';
import { MediaFilterConditionPB, MediaFilterPBSchema } from '@shared/protobuf/hyper-database2/media_filter_pb';
import { NumberFormatPB, NumberTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/number_entities_pb';
import { NumberFilterConditionPB, NumberFilterPBSchema } from '@shared/protobuf/hyper-database2/number_filter_pb';
import { RelationCellDataPBSchema, RelationTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/relation_entities_pb';
import {
  MultiSelectTypeOptionPBSchema, SelectOptionCellDataPBSchema, SelectOptionColorPB, SingleSelectTypeOptionPBSchema, type SelectOptionPB,
} from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import { SelectOptionFilterConditionPB, SelectOptionFilterPBSchema } from '@shared/protobuf/hyper-database2/select_option_filter_pb';
import { TextFilterConditionPB, TextFilterPBSchema } from '@shared/protobuf/hyper-database2/text_filter_pb';
import { TimeCellDataPBSchema } from '@shared/protobuf/hyper-database2/time_entities_pb';
import { TimeFilterPBSchema } from '@shared/protobuf/hyper-database2/time_filter_pb';
import { TimestampCellDataPBSchema, TimestampTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/timestamp_entities_pb';
import { URLCellDataPBSchema } from '@shared/protobuf/hyper-database2/url_entities_pb';
import { FilterType, type FilterDataPB, type FilterPB } from '@shared/protobuf/hyper-database2/util_pb';
import { HyperBotsToolError } from './HyperBotsRuntime';

// Field kinds, readable cell values and filter criteria for the core-database domain (HyperBotsCoreDatabase.ts).
// Cells are decoded as HyperCellCodec does in the renderer: UTF-8 for text, number and AI cells, protobuf otherwise.

export const HYPER_BOTS_DB_KINDS = ['text', 'number', 'date', 'single_select', 'multi_select', 'checkbox', 'url', 'checklist',
  'last_edited_time', 'created_time', 'relation', 'summary', 'translate', 'time', 'media', 'people'] as const;
export type HyperBotsDbKind = typeof HYPER_BOTS_DB_KINDS[number];
/** Kinds a bot may create or convert a field to (never the AI kinds or media). */
export const HYPER_BOTS_DB_CREATABLE = ['text', 'number', 'date', 'single_select', 'multi_select', 'checkbox', 'url', 'checklist',
  'created_time', 'last_edited_time', 'relation', 'time', 'people'] as const;
export type HyperBotsDbCreatable = typeof HYPER_BOTS_DB_CREATABLE[number];

const TYPE_KIND: Record<FieldType, HyperBotsDbKind> = {
  [FieldType.RichText]: 'text', [FieldType.Number]: 'number', [FieldType.DateTime]: 'date', [FieldType.SingleSelect]: 'single_select',
  [FieldType.MultiSelect]: 'multi_select', [FieldType.Checkbox]: 'checkbox', [FieldType.URL]: 'url', [FieldType.Checklist]: 'checklist',
  [FieldType.LastEditedTime]: 'last_edited_time', [FieldType.CreatedTime]: 'created_time', [FieldType.Relation]: 'relation',
  [FieldType.Summary]: 'summary', [FieldType.Translate]: 'translate', [FieldType.Time]: 'time', [FieldType.Media]: 'media',
};
export const HYPER_BOTS_DB_FIELD_TYPE: Record<HyperBotsDbCreatable, FieldType> = {
  text: FieldType.RichText, people: FieldType.RichText, number: FieldType.Number, date: FieldType.DateTime, single_select: FieldType.SingleSelect,
  multi_select: FieldType.MultiSelect, checkbox: FieldType.Checkbox, url: FieldType.URL, checklist: FieldType.Checklist,
  created_time: FieldType.CreatedTime, last_edited_time: FieldType.LastEditedTime, relation: FieldType.Relation, time: FieldType.Time,
};
export const hyperBotsDbKind = (field: Pick<FieldPB, 'fieldType' | 'icon'>): HyperBotsDbKind => hyperIsPeopleField(field) ? 'people' : TYPE_KIND[field.fieldType] ?? 'text';
export const hyperBotsDbIsSelect = (field: Pick<FieldPB, 'fieldType'>) => field.fieldType === FieldType.SingleSelect || field.fieldType === FieldType.MultiSelect;

export const HYPER_BOTS_DB_COLORS = ['purple', 'pink', 'light_pink', 'orange', 'yellow', 'lime', 'green', 'aqua', 'blue'] as const;
export type HyperBotsDbColor = typeof HYPER_BOTS_DB_COLORS[number];
export const hyperBotsDbColor = (color: SelectOptionColorPB): HyperBotsDbColor => HYPER_BOTS_DB_COLORS[color] ?? 'purple';
export const hyperBotsDbColorValue = (color: HyperBotsDbColor): SelectOptionColorPB => HYPER_BOTS_DB_COLORS.indexOf(color) as SelectOptionColorPB;

export function hyperBotsDbOptions(field: FieldPB): SelectOptionPB[] {
  if (!hyperBotsDbIsSelect(field)) return [];
  try { return fromBinary(SingleSelectTypeOptionPBSchema, field.typeOptionData).options; } catch { return []; }
}
/** The field's type option with these options, keeping its other settings (disableColor). */
export function hyperBotsDbOptionsData(field: FieldPB, options: SelectOptionPB[]): Uint8Array {
  if (field.fieldType === FieldType.SingleSelect) {
    const current = safe(() => fromBinary(SingleSelectTypeOptionPBSchema, field.typeOptionData)) ?? create(SingleSelectTypeOptionPBSchema);
    return toBinary(SingleSelectTypeOptionPBSchema, create(SingleSelectTypeOptionPBSchema, { disableColor: current.disableColor, options }));
  }
  const current = safe(() => fromBinary(MultiSelectTypeOptionPBSchema, field.typeOptionData)) ?? create(MultiSelectTypeOptionPBSchema);
  return toBinary(MultiSelectTypeOptionPBSchema, create(MultiSelectTypeOptionPBSchema, { disableColor: current.disableColor, options }));
}
function safe<T>(read: () => T): T | undefined { try { return read(); } catch { return undefined; } }

export const hyperBotsDbFold = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase();
export const hyperBotsDbClip = (text: string, max: number) => text.length > max ? text.slice(0, max) + '…' : text;

export const HYPER_BOTS_DB_NUMBER_FORMATS = Object.keys(NumberFormatPB).filter(key => Number.isNaN(Number(key))) as (keyof typeof NumberFormatPB)[];
export const HYPER_BOTS_DB_DATE_FORMATS = ['local', 'us', 'iso', 'friendly', 'day_month_year', 'friendly_full'] as const;
const DATE_FORMAT: Record<typeof HYPER_BOTS_DB_DATE_FORMATS[number], DateFormatPB> = {
  local: DateFormatPB.Local, us: DateFormatPB.US, iso: DateFormatPB.ISO, friendly: DateFormatPB.Friendly, day_month_year: DateFormatPB.DayMonthYear, friendly_full: DateFormatPB.FriendlyFull,
};
export const hyperBotsDbDateFormat = (format: typeof HYPER_BOTS_DB_DATE_FORMATS[number]) => DATE_FORMAT[format];
const dateFormatName = (format: DateFormatPB) => HYPER_BOTS_DB_DATE_FORMATS.find(name => DATE_FORMAT[name] === format) ?? 'local';

/** A field's type settings in readable form (select options, number/date formats, relation target). */
export function hyperBotsDbFormat(field: FieldPB): Record<string, unknown> | undefined {
  try {
    switch (field.fieldType) {
      case FieldType.SingleSelect: case FieldType.MultiSelect:
        return { options: hyperBotsDbOptions(field).map(option => ({ id: option.id, name: option.name, color: hyperBotsDbColor(option.color) })) };
      case FieldType.Number: {
        const option = fromBinary(NumberTypeOptionPBSchema, field.typeOptionData);
        return { numberFormat: NumberFormatPB[option.format] ?? 'Num' };
      }
      case FieldType.DateTime: {
        const option = fromBinary(DateTypeOptionPBSchema, field.typeOptionData);
        return { dateFormat: dateFormatName(option.dateFormat), timeFormat: option.timeFormat === TimeFormatPB.TwelveHour ? '12h' : '24h', ...(option.timezoneId && { timezone: option.timezoneId }) };
      }
      case FieldType.CreatedTime: case FieldType.LastEditedTime: {
        const option = fromBinary(TimestampTypeOptionPBSchema, field.typeOptionData);
        return { dateFormat: dateFormatName(option.dateFormat), timeFormat: option.timeFormat === TimeFormatPB.TwelveHour ? '12h' : '24h', includeTime: option.includeTime };
      }
      case FieldType.Relation: return { relatedDatabaseId: fromBinary(RelationTypeOptionPBSchema, field.typeOptionData).databaseId };
      default: return undefined;
    }
  } catch { return undefined; }
}

const timeZone = (field: FieldPB) => {
  if (field.fieldType !== FieldType.DateTime) return undefined;
  return safe(() => fromBinary(DateTypeOptionPBSchema, field.typeOptionData).timezoneId) || undefined;
};
/** All-day dates as the owner's calendar day (YYYY-MM-DD); times as UTC ISO instants. */
function dateText(seconds: bigint, includeTime: boolean, zone?: string): string | null {
  const date = new Date(Number(seconds) * 1000);
  if (Number.isNaN(date.getTime())) return null;
  if (includeTime) return date.toISOString();
  try { return new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(date); } catch { return new Intl.DateTimeFormat('sv-SE').format(date); }
}
const hhmm = (seconds: bigint) => `${String(seconds / 3600n).padStart(2, '0')}:${String(seconds % 3600n / 60n).padStart(2, '0')}`;
export const hyperBotsDbPlainText = (value: string) => hyperParseMentions(value).map(part => part.kind === 'mention' ? part.person.name : part.text).join('');
const people = (value: string) => hyperParseMentions(value).flatMap(part => part.kind === 'mention' ? [part.person] : []);

/**
 * A cell in readable form; null when empty. `detail` adds IDs (select options, checklist items) and longer text.
 * Relation cells list related row IDs; hypertask_db_get_row adds their names.
 */
export function hyperBotsDbCellValue(field: FieldPB, cell: CellPB, detail = false): unknown {
  const textMax = detail ? 10_000 : 500;
  const utf8 = () => new TextDecoder().decode(cell.data);
  if (!cell.data.length && field.fieldType !== FieldType.Checkbox) return null;
  try {
    switch (field.fieldType) {
      case FieldType.RichText: {
        const raw = utf8();
        if (!raw) return null;
        if (!hyperIsPeopleField(field)) return hyperBotsDbClip(raw, textMax);
        const found = people(raw);
        return found.length ? found.map(person => ({ name: person.name, email: person.email })) : hyperBotsDbClip(hyperBotsDbPlainText(raw), textMax);
      }
      case FieldType.Summary: case FieldType.Translate: return hyperBotsDbClip(utf8(), textMax) || null;
      case FieldType.Number: return utf8() || null;
      case FieldType.URL: return fromBinary(URLCellDataPBSchema, cell.data).content || null;
      case FieldType.Checkbox: return cell.data.length ? fromBinary(CheckboxCellDataPBSchema, cell.data).isChecked : false;
      case FieldType.DateTime: {
        const data = fromBinary(DateCellDataPBSchema, cell.data);
        if (data.oneOfTimestamp.case !== 'timestamp') return null;
        const zone = timeZone(field);
        const start = dateText(data.oneOfTimestamp.value, data.includeTime, zone);
        const end = data.isRange && data.oneOfEndTimestamp.case === 'endTimestamp' ? dateText(data.oneOfEndTimestamp.value, data.includeTime, zone) : null;
        return { start, ...(end && { end }), includeTime: data.includeTime };
      }
      case FieldType.SingleSelect: case FieldType.MultiSelect: {
        const selected = fromBinary(SelectOptionCellDataPBSchema, cell.data).selectOptions;
        if (detail) return selected.map(option => ({ id: option.id, name: option.name }));
        if (field.fieldType === FieldType.SingleSelect) return selected[0]?.name ?? null;
        return selected.length ? selected.map(option => option.name) : null;
      }
      case FieldType.Checklist: {
        const data = fromBinary(ChecklistCellDataPBSchema, cell.data);
        if (!data.options.length) return null;
        const done = new Set(data.selectedOptions.map(option => option.id));
        if (!detail) return `${done.size}/${data.options.length} done`;
        return data.options.map(option => ({ id: option.id, name: option.name, done: done.has(option.id) }));
      }
      case FieldType.CreatedTime: case FieldType.LastEditedTime: {
        const data = fromBinary(TimestampCellDataPBSchema, cell.data);
        return data.oneOfTimestamp.case === 'timestamp' ? dateText(data.oneOfTimestamp.value, true) : data.dateTime || null;
      }
      case FieldType.Relation: {
        const ids = fromBinary(RelationCellDataPBSchema, cell.data).rowIds;
        return ids.length ? ids.slice(0, detail ? 200 : 20) : null;
      }
      case FieldType.Time: return hhmm(fromBinary(TimeCellDataPBSchema, cell.data).time);
      case FieldType.Media: {
        const files = fromBinary(MediaCellDataPBSchema, cell.data).files;
        return files.length ? files.slice(0, 50).map(file => file.name) : null;
      }
      default: return null;
    }
  } catch { return { error: 'This cell could not be read.' }; }
}
/** One short line for approval cards and titles. */
export function hyperBotsDbCellText(field: FieldPB, cell: CellPB): string {
  const value = hyperBotsDbCellValue(field, cell);
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return field.fieldType === FieldType.RichText ? hyperBotsDbPlainText(value) : value;
  return JSON.stringify(value);
}
/**
 * A cell as CSV text, unshortened: text as written (mentions as names), select and media names, checklist items with
 * their state, related rows by name (`related`: row ID → name, IDs otherwise), dates in the field's zone.
 */
export function hyperBotsDbCellCsv(field: FieldPB, cell: CellPB | null, related?: ReadonlyMap<string, string>): string {
  if (!cell) return '';
  try {
    switch (field.fieldType) {
      case FieldType.RichText: return hyperBotsDbPlainText(new TextDecoder().decode(cell.data));
      case FieldType.Summary: case FieldType.Translate: case FieldType.Number: return new TextDecoder().decode(cell.data);
      case FieldType.Checkbox: return hyperBotsDbCellValue(field, cell) === true ? 'Yes' : 'No';
      case FieldType.Checklist: {
        const data = fromBinary(ChecklistCellDataPBSchema, cell.data);
        const done = new Set(data.selectedOptions.map(option => option.id));
        return data.options.map(option => `${done.has(option.id) ? '[x]' : '[ ]'} ${option.name}`).join('; ');
      }
      case FieldType.Relation: return fromBinary(RelationCellDataPBSchema, cell.data).rowIds.map(id => related?.get(id) ?? id).join(', ');
      case FieldType.Media: return fromBinary(MediaCellDataPBSchema, cell.data).files.map(file => file.name).join(', ');
      case FieldType.DateTime: {
        const value = hyperBotsDbCellValue(field, cell) as { start?: string | null; end?: string } | null;
        return value?.start ? value.end ? `${value.start} – ${value.end}` : value.start : '';
      }
      case FieldType.SingleSelect: case FieldType.MultiSelect:
        return fromBinary(SelectOptionCellDataPBSchema, cell.data).selectOptions.map(option => option.name).join(', ');
      default: {
        const value = hyperBotsDbCellValue(field, cell);
        return value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
      }
    }
  } catch { return ''; }
}

// ---- writes --------------------------------------------------------------------------------------------------------

const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?)?$/;
export const hyperBotsDbDate = z.string().regex(DATE, 'Use YYYY-MM-DD for a day or an ISO date-time (YYYY-MM-DDTHH:MM, optionally with Z or an offset).')
  .refine(value => Number.isFinite(hyperBotsDbSeconds(value)), 'Use a real calendar date and time (for example, February has no 30th).');
/** Milliseconds `zone` is ahead of UTC at `at`; NaN for an unknown zone. */
function zoneOffset(zone: string, at: number): number {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(new Date(at)).map(part => [part.type, Number(part.value)]));
    const wall = new Date(0);
    wall.setUTCFullYear(parts.year!, parts.month! - 1, parts.day!);
    wall.setUTCHours(parts.hour!, parts.minute!, parts.second!, 0);
    return wall.getTime() - Math.floor(at / 1000) * 1000;
  } catch { return Number.NaN; }
}
/**
 * Seconds since the epoch, or NaN for a date that is not on the calendar (2026-02-30, 24:00). A value with Z or an
 * offset is that instant; a day alone is midnight, and a time without an offset is wall-clock time, in `zone` (a date
 * field's time zone) or, without one, the process's local zone, as the grid's date editor and the core's date filters use.
 */
export function hyperBotsDbSeconds(value: string, zone?: string): number {
  const match = DATE.exec(value);
  if (!match) return Number.NaN;
  const [year, month, day, hour = 0, minute = 0, second = 0] = match.slice(1, 7).map(part => part === undefined ? undefined : Number(part)) as number[];
  const daysIn = new Date(Date.UTC(year!, month!, 0)).getUTCDate();
  if (year! < 1000 || month! < 1 || month! > 12 || day! < 1 || day! > daysIn || hour > 23 || minute > 59 || second > 59) return Number.NaN;
  const wall = new Date(0);
  wall.setUTCFullYear(year!, month! - 1, day!);
  wall.setUTCHours(hour, minute, second, 0);
  const utc = wall.getTime();
  const offset = match[7];
  if (offset) {
    if (offset === 'Z') return utc / 1000;
    const [, sign, hh, mm] = /^([+-])(\d{2}):(\d{2})$/.exec(offset)!;
    if (Number(hh) > 23 || Number(mm) > 59) return Number.NaN;
    return (utc - (sign === '-' ? -1 : 1) * (Number(hh) * 60 + Number(mm)) * 60_000) / 1000;
  }
  if (zone && Number.isFinite(zoneOffset(zone, utc))) {
    // The zone's offset at that wall-clock time (twice: the first guess can be on the other side of a DST change).
    let at = utc - zoneOffset(zone, utc);
    at = utc - zoneOffset(zone, at);
    return Math.floor(at / 1000);
  }
  const local = new Date(0);
  local.setFullYear(year!, month! - 1, day!);
  local.setHours(hour, minute, second, 0);
  return Math.floor(local.getTime() / 1000);
}
const person = z.strictObject({ name: z.string().trim().min(1).max(100), email: z.email().max(254) });
const itemId = z.string().min(1).max(128).regex(/^[\w-]+$/, 'Use a checklist item ID from hypertask_db_get_row.');
const itemName = z.string().trim().min(1).max(500);
export const HyperBotsDbDateValue = z.strictObject({
  start: hyperBotsDbDate, end: hyperBotsDbDate.optional().describe('Last day or end time (inclusive) for a range.'),
  includeTime: z.boolean().optional().describe('Default: true when start has a time.'),
});
export const HyperBotsDbChecklistValue = z.strictObject({
  add: z.array(z.union([itemName, z.strictObject({ name: itemName, done: z.boolean().optional() })])).max(50).optional(),
  check: z.array(itemId).max(50).optional(), uncheck: z.array(itemId).max(50).optional(), remove: z.array(itemId).max(50).optional(),
  rename: z.array(z.strictObject({ id: itemId, name: itemName })).max(50).optional(),
}).refine(value => Object.values(value).some(list => list?.length), 'Give at least one checklist change.');
/** The value written to one cell; how it is read depends on the field's type (see the tool description). */
export const HyperBotsDbCellValue = z.union([
  z.null(), z.boolean(), z.number().finite(), z.string().max(10_000),
  z.array(z.string().trim().min(1).max(200)).max(50),
  z.array(person).max(20),
  HyperBotsDbDateValue, HyperBotsDbChecklistValue,
]);
export type HyperBotsDbCellInput = z.output<typeof HyperBotsDbCellValue>;
export const HYPER_BOTS_DB_VALUE_HELP = 'Value by field type: text/url/summary: string; number: number; checkbox: boolean; single_select: option name or ID; ' +
  'multi_select: array of option names or IDs (replaces the selection; unknown names become new options); date: {start, end?, includeTime?} with YYYY-MM-DD or ISO date-times; ' +
  'time: seconds or "HH:MM"; people: [{name, email}]; relation: array of related row IDs (replaces); checklist: {add?, check?, uncheck?, remove?, rename?} with item IDs from hypertask_db_get_row. null clears.';

/** What a write does to one cell, resolved against the field (before anything is written). */
export type HyperBotsDbCellPlan =
  | { kind: 'text'; text: string; display: string }
  | { kind: 'select'; names: string[]; display: string }
  | { kind: 'date'; clear: true; display: string } | { kind: 'date'; clear?: false; start: number; end?: number; includeTime: boolean; display: string }
  | { kind: 'checklist'; value: z.output<typeof HyperBotsDbChecklistValue>; display: string }
  | { kind: 'relation'; rowIds: string[]; display: string };

const bad = (field: FieldPB, message: string) => new HyperBotsToolError('args', `Field “${field.name || field.id}”: ${message}`);
const isList = (value: HyperBotsDbCellInput): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');
const isPeople = (value: HyperBotsDbCellInput): value is HyperMention[] => Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'object');
const isObject = (value: HyperBotsDbCellInput): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Checks a value against the field's type and turns it into the core change. Select names are matched later. */
export function hyperBotsDbPlanCell(field: FieldPB, value: HyperBotsDbCellInput): HyperBotsDbCellPlan {
  const kind = hyperBotsDbKind(field);
  const text = (out: string, display = out) => ({ kind: 'text' as const, text: out, display: display || 'Clear' });
  switch (kind) {
    case 'text': case 'summary': case 'translate':
      if (value === null) return text('');
      if (typeof value === 'string') return text(value, hyperBotsDbClip(value, 200));
      if (typeof value === 'number') return text(String(value));
      throw bad(field, 'use a string.');
    case 'people': {
      if (value === null || (Array.isArray(value) && !value.length)) return text('');
      if (typeof value === 'string') return text(value, hyperBotsDbClip(value, 200));
      if (!isPeople(value)) throw bad(field, 'use [{name, email}].');
      const unique = [...new Map(value.map(item => [item.email.toLowerCase(), item])).values()];
      return text(unique.map(hyperSerializeMention).join(' '), unique.map(item => `${item.name} (${item.email})`).join(', '));
    }
    case 'number':
      if (value === null || value === '') return text('');
      if (typeof value === 'number') return text(String(value));
      if (typeof value === 'string' && /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim())) return text(value.trim());
      throw bad(field, 'use a number.');
    case 'url':
      if (value === null) return text('');
      if (typeof value === 'string' && value.length <= 2048 && !/[\r\n]/.test(value)) return text(value.trim(), hyperBotsDbClip(value, 200));
      throw bad(field, 'use a URL string up to 2048 characters.');
    case 'checkbox':
      if (value === null) return text('No', 'Unchecked');
      if (typeof value === 'boolean') return text(value ? 'Yes' : 'No', value ? 'Checked' : 'Unchecked');
      throw bad(field, 'use true or false.');
    case 'time': {
      if (value === null) return text('');
      if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 100 * 3600) return text(String(value), hhmm(BigInt(value)));
      const match = typeof value === 'string' ? /^(\d{1,2}):([0-5]\d)$/.exec(value.trim()) : null;
      if (match) { const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60; return text(String(seconds), hhmm(BigInt(seconds))); }
      throw bad(field, 'use seconds or "HH:MM".');
    }
    case 'single_select': case 'multi_select': {
      const names = value === null ? [] : typeof value === 'string' ? [value.trim()] : isList(value) ? value : null;
      if (!names) throw bad(field, kind === 'single_select' ? 'use one option name.' : 'use an array of option names.');
      if (kind === 'single_select' && names.length > 1) throw bad(field, 'a single-select cell takes one option.');
      if (names.some(name => !name || name.length > 200)) throw bad(field, 'option names are 1–200 characters.');
      const unique = [...new Map(names.map(name => [hyperBotsDbFold(name), name])).values()];
      return { kind: 'select', names: unique, display: unique.join(', ') || 'Clear' };
    }
    case 'date': {
      if (value === null) return { kind: 'date', clear: true, display: 'Clear' };
      const parsed = typeof value === 'string' ? HyperBotsDbDateValue.safeParse({ start: value }) : isObject(value) ? HyperBotsDbDateValue.safeParse(value) : null;
      if (!parsed?.success) throw bad(field, 'use {start, end?, includeTime?} with YYYY-MM-DD or ISO date-times.');
      const { start, end, includeTime = start.length > 10 } = parsed.data;
      // Days and times without an offset are read in the field's time zone, the zone its values are shown in.
      const zone = timeZone(field);
      const from = hyperBotsDbSeconds(start, zone), to = end === undefined ? undefined : hyperBotsDbSeconds(end, zone);
      if (to !== undefined && to < from) throw bad(field, 'the end must be at or after the start.');
      return { kind: 'date', start: from, ...(to !== undefined && { end: to }), includeTime, display: [start, end].filter(Boolean).join(' – ') + (includeTime ? '' : ' (all day)') };
    }
    case 'checklist': {
      const parsed = isObject(value) ? HyperBotsDbChecklistValue.safeParse(value) : null;
      if (!parsed?.success) throw bad(field, 'use {add?, check?, uncheck?, remove?, rename?}.');
      const change = parsed.data;
      // Each existing item takes at most one state change (check, uncheck or remove) and one rename, and a removed item
      // is not renamed: a repeated ID would make the result depend on the order of the core's events.
      const states = [...change.check ?? [], ...change.uncheck ?? [], ...change.remove ?? []], renamed = (change.rename ?? []).map(item => item.id);
      const repeated = [states, renamed].flatMap(list => list.filter((id, index) => list.indexOf(id) !== index))[0] ?? renamed.find(id => change.remove?.includes(id));
      if (repeated) throw bad(field, `checklist item ${repeated} is listed more than once; give each item one change (a rename may go with check or uncheck).`);
      const display = [change.add?.length && `add ${change.add.map(item => typeof item === 'string' ? item : item.name).join(', ')}`,
        change.check?.length && `check ${change.check.length}`, change.uncheck?.length && `uncheck ${change.uncheck.length}`,
        change.remove?.length && `remove ${change.remove.length}`, change.rename?.length && `rename ${change.rename.length}`].filter(Boolean).join('; ');
      return { kind: 'checklist', value: change, display: hyperBotsDbClip(display, 300) };
    }
    case 'relation': {
      const ids = value === null ? [] : isList(value) ? value : null;
      if (!ids || ids.some(id => !/^[\w-]{1,128}$/.test(id))) throw bad(field, 'use an array of related row IDs.');
      return { kind: 'relation', rowIds: [...new Set(ids)], display: ids.length ? `${ids.length} related row${ids.length === 1 ? '' : 's'}` : 'Clear' };
    }
    case 'created_time': case 'last_edited_time': throw bad(field, 'this time is set by HyperTask and cannot be edited.');
    case 'media': throw bad(field, 'files cannot be added by a bot.');
  }
}

// ---- filters -------------------------------------------------------------------------------------------------------

const TEXT = { is: TextFilterConditionPB.TextIs, is_not: TextFilterConditionPB.TextIsNot, contains: TextFilterConditionPB.TextContains,
  does_not_contain: TextFilterConditionPB.TextDoesNotContain, starts_with: TextFilterConditionPB.TextStartsWith, ends_with: TextFilterConditionPB.TextEndsWith,
  is_empty: TextFilterConditionPB.TextIsEmpty, is_not_empty: TextFilterConditionPB.TextIsNotEmpty } as const;
const NUMBER = { equals: NumberFilterConditionPB.Equal, not_equals: NumberFilterConditionPB.NotEqual, greater_than: NumberFilterConditionPB.GreaterThan,
  less_than: NumberFilterConditionPB.LessThan, greater_or_equal: NumberFilterConditionPB.GreaterThanOrEqualTo, less_or_equal: NumberFilterConditionPB.LessThanOrEqualTo,
  is_empty: NumberFilterConditionPB.NumberIsEmpty, is_not_empty: NumberFilterConditionPB.NumberIsNotEmpty } as const;
const SELECT = { is: SelectOptionFilterConditionPB.OptionIs, is_not: SelectOptionFilterConditionPB.OptionIsNot, contains: SelectOptionFilterConditionPB.OptionContains,
  does_not_contain: SelectOptionFilterConditionPB.OptionDoesNotContain, is_empty: SelectOptionFilterConditionPB.OptionIsEmpty, is_not_empty: SelectOptionFilterConditionPB.OptionIsNotEmpty } as const;
const CHECKBOX = { is_checked: CheckboxFilterConditionPB.IsChecked, is_unchecked: CheckboxFilterConditionPB.IsUnChecked } as const;
const CHECKLIST = { is_complete: ChecklistFilterConditionPB.IsComplete, is_incomplete: ChecklistFilterConditionPB.IsIncomplete } as const;
const MEDIA = { is_empty: MediaFilterConditionPB.MediaIsEmpty, is_not_empty: MediaFilterConditionPB.MediaIsNotEmpty } as const;
const DATES = { starts_on: DateFilterConditionPB.DateStartsOn, starts_before: DateFilterConditionPB.DateStartsBefore, starts_after: DateFilterConditionPB.DateStartsAfter,
  starts_on_or_before: DateFilterConditionPB.DateStartsOnOrBefore, starts_on_or_after: DateFilterConditionPB.DateStartsOnOrAfter, starts_between: DateFilterConditionPB.DateStartsBetween,
  start_is_empty: DateFilterConditionPB.DateStartIsEmpty, start_is_not_empty: DateFilterConditionPB.DateStartIsNotEmpty,
  ends_on: DateFilterConditionPB.DateEndsOn, ends_before: DateFilterConditionPB.DateEndsBefore, ends_after: DateFilterConditionPB.DateEndsAfter,
  ends_on_or_before: DateFilterConditionPB.DateEndsOnOrBefore, ends_on_or_after: DateFilterConditionPB.DateEndsOnOrAfter, ends_between: DateFilterConditionPB.DateEndsBetween,
  end_is_empty: DateFilterConditionPB.DateEndIsEmpty, end_is_not_empty: DateFilterConditionPB.DateEndIsNotEmpty } as const;
export const HyperBotsDbFilterValue = z.union([z.string().max(1000), z.number().finite(), z.array(z.string().trim().min(1).max(200)).max(50),
  z.strictObject({ start: hyperBotsDbDate, end: hyperBotsDbDate })]).optional()
  .describe('text/number: the value; select: option names or IDs; date: a day, or {start, end} for *_between; omit for is_empty and checkbox/checklist conditions.');
export type HyperBotsDbFilterInput = { condition: string; value?: z.output<typeof HyperBotsDbFilterValue> };

const name = <T extends Record<string, number>>(table: T, value: number) => Object.keys(table).find(key => table[key] === value);
const DATE_KINDS = new Set<HyperBotsDbKind>(['date', 'created_time', 'last_edited_time']);

/** A criterion for one field as the core stores it, and how it reads on an approval card. */
export function hyperBotsDbFilterData(field: FieldPB, input: HyperBotsDbFilterInput): { data: { fieldId: string; fieldType: FieldType; data: Uint8Array }; display: string } {
  const kind = hyperBotsDbKind(field), { condition, value } = input;
  const out = (data: Uint8Array, shown = '') => ({ data: { fieldId: field.id, fieldType: field.fieldType, data }, display: `${field.name || field.id} ${condition.replaceAll('_', ' ')}${shown && ` ${shown}`}` });
  const pick = <T extends Record<string, number>>(table: T): T[keyof T] => {
    if (!Object.hasOwn(table, condition)) throw bad(field, `use one of these conditions: ${Object.keys(table).join(', ')}.`);
    return table[condition as keyof T];
  };
  const needsValue = !/empty|checked|complete/.test(condition);
  const scalar = () => {
    if (!needsValue) return '';
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    throw bad(field, 'this condition needs a value.');
  };
  if (['text', 'people', 'url', 'summary', 'translate'].includes(kind)) {
    const content = scalar();
    return out(toBinary(TextFilterPBSchema, create(TextFilterPBSchema, { condition: pick(TEXT), content })), content && `“${content}”`);
  }
  if (kind === 'number' || kind === 'time') {
    let content = scalar();
    if (content && !Number.isFinite(Number(content)) && !(kind === 'time' && /^\d{1,2}:[0-5]\d$/.test(content.trim()))) throw bad(field, 'use a number.');
    if (content && kind === 'time') {
      // Time cells hold whole seconds and the core reads the filter value as an integer: 1.5 would match 0.
      const clock = /^(\d{1,2}):([0-5]\d)$/.exec(content.trim());
      const seconds = clock ? Number(clock[1]) * 3600 + Number(clock[2]) * 60 : Number(content);
      if (!Number.isSafeInteger(seconds) || seconds < 0) throw bad(field, 'use whole seconds or "HH:MM".');
      content = String(seconds);
    }
    const schema = kind === 'number' ? NumberFilterPBSchema : TimeFilterPBSchema;
    return out(toBinary(schema, create(schema, { condition: pick(NUMBER), content })), content);
  }
  if (kind === 'single_select' || kind === 'multi_select') {
    const conditionValue = pick(SELECT);
    const names = !needsValue ? [] : typeof value === 'string' ? [value] : Array.isArray(value) ? value : null;
    if (!names || (needsValue && !names.length)) throw bad(field, 'use option names or IDs.');
    const options = hyperBotsDbOptions(field);
    const ids = names.map(entry => {
      const option = options.find(item => item.id === entry) ?? options.find(item => hyperBotsDbFold(item.name) === hyperBotsDbFold(entry));
      if (!option) throw bad(field, `no option “${entry}”. Options: ${options.map(item => item.name).join(', ') || 'none'}.`);
      return option;
    });
    return out(toBinary(SelectOptionFilterPBSchema, create(SelectOptionFilterPBSchema, { condition: conditionValue, optionIds: ids.map(option => option.id) })), ids.map(option => option.name).join(', '));
  }
  if (kind === 'checkbox') return out(toBinary(CheckboxFilterPBSchema, create(CheckboxFilterPBSchema, { condition: pick(CHECKBOX) })));
  if (kind === 'checklist') return out(toBinary(ChecklistFilterPBSchema, create(ChecklistFilterPBSchema, { condition: pick(CHECKLIST) })));
  if (kind === 'media') return out(toBinary(MediaFilterPBSchema, create(MediaFilterPBSchema, { condition: pick(MEDIA), content: '' })));
  if (DATE_KINDS.has(kind)) {
    const conditionValue = pick(DATES);
    if (kind !== 'date' && condition.startsWith('end')) throw bad(field, 'created and last-edited times have only start conditions.');
    if (!needsValue) return out(toBinary(DateFilterPBSchema, create(DateFilterPBSchema, { condition: conditionValue })));
    if (condition.endsWith('between')) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad(field, 'use {start, end} for a between condition.');
      const start = hyperBotsDbSeconds(value.start), end = hyperBotsDbSeconds(value.end);
      if (end < start) throw bad(field, 'the end must be at or after the start.');
      return out(toBinary(DateFilterPBSchema, create(DateFilterPBSchema, { condition: conditionValue, oneOfStart: { case: 'start', value: BigInt(start) }, oneOfEnd: { case: 'end', value: BigInt(end) } })), `${value.start} – ${value.end}`);
    }
    const day = typeof value === 'string' ? hyperBotsDbDate.safeParse(value) : null;
    if (!day?.success) throw bad(field, 'use a day (YYYY-MM-DD).');
    return out(toBinary(DateFilterPBSchema, create(DateFilterPBSchema, { condition: conditionValue, oneOfTimestamp: { case: 'timestamp', value: BigInt(hyperBotsDbSeconds(day.data)) } })), day.data);
  }
  throw bad(field, 'relation fields cannot be filtered by a bot.');
}

/** A filter tree in readable form. */
export function hyperBotsDbFilterTree(filters: readonly FilterPB[], fields: readonly FieldPB[], depth = 0): unknown[] {
  return filters.slice(0, 50).map(filter => {
    if (filter.filterType !== FilterType.Data) {
      return { id: filter.id, type: filter.filterType === FilterType.Or ? 'or' : 'and', ...(depth < 4 && { children: hyperBotsDbFilterTree(filter.children, fields, depth + 1) }) };
    }
    const data = filter.oneOfData.value;
    return { id: filter.id, ...(data ? describeData(data, fields) : {}) };
  });
}
function describeData(data: FilterDataPB, fields: readonly FieldPB[]) {
  const field = fields.find(item => item.id === data.fieldId);
  const base = { fieldId: data.fieldId, field: field?.name ?? null };
  try {
    switch (data.fieldType) {
      case FieldType.RichText: case FieldType.URL: case FieldType.Summary: case FieldType.Translate: {
        const value = fromBinary(TextFilterPBSchema, data.data);
        return { ...base, condition: name(TEXT, value.condition), ...(value.content && { value: value.content }) };
      }
      case FieldType.Number: case FieldType.Time: {
        const value = data.fieldType === FieldType.Number ? fromBinary(NumberFilterPBSchema, data.data) : fromBinary(TimeFilterPBSchema, data.data);
        return { ...base, condition: name(NUMBER, value.condition), ...(value.content && { value: value.content }) };
      }
      case FieldType.SingleSelect: case FieldType.MultiSelect: {
        const value = fromBinary(SelectOptionFilterPBSchema, data.data);
        const options = field ? hyperBotsDbOptions(field) : [];
        return { ...base, condition: name(SELECT, value.condition), value: value.optionIds.map(id => options.find(option => option.id === id)?.name ?? id) };
      }
      case FieldType.Checkbox: return { ...base, condition: name(CHECKBOX, fromBinary(CheckboxFilterPBSchema, data.data).condition) };
      case FieldType.Checklist: return { ...base, condition: name(CHECKLIST, fromBinary(ChecklistFilterPBSchema, data.data).condition) };
      case FieldType.Media: return { ...base, condition: name(MEDIA, fromBinary(MediaFilterPBSchema, data.data).condition) };
      case FieldType.DateTime: case FieldType.CreatedTime: case FieldType.LastEditedTime: {
        const value = fromBinary(DateFilterPBSchema, data.data);
        const day = (seconds: bigint) => dateText(seconds, false);
        return { ...base, condition: name(DATES, value.condition),
          ...(value.oneOfTimestamp.case === 'timestamp' && { value: day(value.oneOfTimestamp.value) }),
          ...(value.oneOfStart.case === 'start' && value.oneOfEnd.case === 'end' && { value: { start: day(value.oneOfStart.value), end: day(value.oneOfEnd.value) } }) };
      }
      default: return { ...base, condition: 'other' };
    }
  } catch { return { ...base, condition: 'unreadable' }; }
}
