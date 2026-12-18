import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape, type MessageShape } from '@bufbuild/protobuf';
import { z } from 'zod';
import { HyperBotFileName } from '@shared/HyperBotFiles';
import type { HyperBotsCardRow } from '@shared/HyperBots';
import { HyperPeopleFieldIcon, hyperIsPeopleField } from '@shared/HyperPeopleProperty';
import { RemoveCalculationChangesetPBSchema, UpdateCalculationChangesetPBSchema } from '@shared/protobuf/hyper-database2/calculation_changeset_pb';
import { CalculationType, RepeatedCalculationsPBSchema } from '@shared/protobuf/hyper-database2/calculation_entities_pb';
import { CalendarLayoutPB, CalendarLayoutSettingPBSchema } from '@shared/protobuf/hyper-database2/calendar_entities_pb';
import { BoardLayoutSettingPBSchema } from '@shared/protobuf/hyper-database2/board_entities_pb';
import { CellChangesetPBSchema, CellIdPBSchema, CellPBSchema, CreateSelectOptionPayloadPBSchema, type CellPB } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { ChecklistCellDataChangesetPBSchema, ChecklistCellDataPBSchema } from '@shared/protobuf/hyper-database2/checklist_entities_pb';
import { DatabaseIdPBSchema, DatabasePBSchema, DatabaseViewIdPBSchema, MoveFieldPayloadPBSchema, MoveGroupRowPayloadPBSchema, MoveRowPayloadPBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { DateCellChangesetPBSchema, DateTypeOptionPBSchema, TimeFormatPB } from '@shared/protobuf/hyper-database2/date_entities_pb';
import {
  CreateFieldPayloadPBSchema, DeleteFieldPayloadPBSchema, DuplicateFieldPayloadPBSchema, FieldChangesetPBSchema, FieldPBSchema, FieldType, GetFieldPayloadPBSchema,
  RepeatedFieldPBSchema, TypeOptionChangesetPBSchema, UpdateFieldTypePayloadPBSchema, type FieldPB,
} from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldSettingsChangesetPBSchema, FieldVisibility } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import { GroupByFieldPayloadPBSchema, RepeatedGroupPBSchema, type GroupPB } from '@shared/protobuf/hyper-database2/group_pb';
import { NumberFormatPB, NumberTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/number_entities_pb';
import { OrderObjectPositionTypePB } from '@shared/protobuf/hyper-database2/position_entities_pb';
import { GetRelatedRowDataPBSchema, RelationCellChangesetPBSchema, RelationCellDataPBSchema, RelationTypeOptionPBSchema, RepeatedRelatedRowDataPBSchema } from '@shared/protobuf/hyper-database2/relation_entities_pb';
import { CreateRowPayloadPBSchema, DatabaseViewRowIdPBSchema, RepeatedRowIdPBSchema, RowMetaPBSchema, type RowMetaPB } from '@shared/protobuf/hyper-database2/row_entities_pb';
import { SelectOptionCellChangesetPBSchema, SelectOptionCellDataPBSchema, SelectOptionPBSchema, type SelectOptionPB } from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import { DatabaseLayoutPB, DatabaseSettingChangesetPBSchema, DatabaseViewSettingPBSchema, LayoutSettingChangesetPBSchema, type DatabaseViewSettingPB } from '@shared/protobuf/hyper-database2/setting_entities_pb';
import { SortConditionPB } from '@shared/protobuf/hyper-database2/sort_entities_pb';
import { TimestampTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/timestamp_entities_pb';
import { FilterType, type FilterPB } from '@shared/protobuf/hyper-database2/util_pb';
import { RepeatedViewPBSchema, ViewIdPBSchema, ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspacePBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { hyperTaskViewExtra } from '@shared/HyperTaskView';
import {
  HYPER_BOTS_DB_COLORS, HYPER_BOTS_DB_CREATABLE, HYPER_BOTS_DB_DATE_FORMATS, HYPER_BOTS_DB_FIELD_TYPE, HYPER_BOTS_DB_NUMBER_FORMATS,
  HYPER_BOTS_DB_VALUE_HELP, HyperBotsDbCellValue, HyperBotsDbFilterValue, hyperBotsDbCellCsv, hyperBotsDbCellValue, hyperBotsDbClip, hyperBotsDbColor,
  hyperBotsDbColorValue, hyperBotsDbDateFormat, hyperBotsDbFilterData, hyperBotsDbFilterTree, hyperBotsDbFold, hyperBotsDbFormat, hyperBotsDbIsSelect,
  hyperBotsDbKind, hyperBotsDbOptions, hyperBotsDbOptionsData, hyperBotsDbPlainText, hyperBotsDbPlanCell,
  type HyperBotsDbCellInput, type HyperBotsDbCellPlan, type HyperBotsDbCreatable, type HyperBotsDbFilterInput,
} from './HyperBotsCoreDatabaseCells';
import {
  hyperBotsCoreEvents, hyperBotsCoreFingerprint, hyperBotsCoreId, hyperBotsCoreIsolate, hyperBotsCoreLine, hyperBotsCoreNamed, hyperBotsCoreSlice, hyperBotsCoreTool,
  hyperBotsCoreVerify, hyperBotsCoreVisible, hyperBotsCoreWorkspaceBinding, type HyperBotsCoreContext, type HyperBotsCoreFactory,
} from './HyperBotsCoreKit';
import { hyperBotsCoreLayout } from './HyperBotsCoreWorkspace';
import { HyperBotDestinationFields, hyperBotCheckDestination, hyperBotConfirmScope, hyperBotResolveFileScope } from './HyperBotFileTools';
import type { HyperBotsProjectCore } from './HyperBotsProjectCore';
import { HYPER_BOTS_MAX_RESULT, HyperBotsToolError, type HyperBotsBinding } from './HyperBotsRuntime';
import { hyperBotSafeCsv } from './HyperBotSpreadsheetSafety';

// Core domain "databases" (catalog: src/shared/HyperBotsCoreDatabase.ts): the data inside grid, board, calendar and
// Gantt views, through the same database events as the renderer's HyperDatabaseController, pinned to the runtime's
// account and the workspace each call started in. Cell values are decoded and checked in HyperBotsCoreDatabaseCells.ts.
// Every write resolves one operation (what it acts on, resolved to IDs, and its approval card); bind and run both use it,
// and the fingerprint hashes the operation and the card together, so anything the card shows or the write would do
// differently asks again. Run verifies the approved fingerprint before changing anything, re-checks the page lock
// right before every core event that changes data, and reports what it confirmed when it stops part-way.

type Layout = 'grid' | 'board' | 'calendar' | 'gantt';
const LAYOUT_LABEL: Record<Layout, string> = { grid: 'Grid', board: 'Kanban board', calendar: 'Calendar', gantt: 'Gantt' };
const ROWS_PER_PAGE = 50;
/** A result's size budget, leaving room for the runtime's wrapper. */
const BUDGET = HYPER_BOTS_MAX_RESULT - 4_000;
/** The longest text of one card row: a batch whose card would be longer is refused, so a card always shows every target. */
const CARD_TEXT = 12_000;
/** A CSV export reads every cell of the view; larger views are narrowed with filters first. */
const EXPORT_ROWS = 5_000;
const EXPORT_CELLS = 100_000;

const viewId = hyperBotsCoreId('Grid, board, calendar or Gantt page ID.');
const rowId = hyperBotsCoreId('Row ID from hypertask_db_list_rows.');
const fieldId = hyperBotsCoreId('Field ID from hypertask_db_get_schema.');
const fieldName = hyperBotsCoreLine(200);
const optionName = hyperBotsCoreLine(200);
const color = z.enum(HYPER_BOTS_DB_COLORS);
const kind = z.enum(HYPER_BOTS_DB_CREATABLE);
const formats = {
  numberFormat: z.enum(HYPER_BOTS_DB_NUMBER_FORMATS as [string, ...string[]]).optional().describe('Number fields: Num, USD, EUR, Percent, Shekel, …'),
  dateFormat: z.enum(HYPER_BOTS_DB_DATE_FORMATS).optional().describe('Date and created/last-edited time fields.'),
  timeFormat: z.enum(['12h', '24h']).optional(),
  includeTime: z.boolean().optional().describe('Created/last-edited time fields: show the time.'),
};
const update = z.strictObject({ rowId, fieldId, value: HyperBotsDbCellValue });
const values = z.record(fieldId, HyperBotsDbCellValue).refine(record => Object.keys(record).length <= 30, 'Up to 30 fields per row.');
const unique = (list: readonly string[]) => new Set(list).size === list.length;

const schemaArgs = z.strictObject({ viewId });
const listArgs = z.strictObject({
  viewId, fieldIds: z.array(fieldId).min(1).max(30).optional().describe('Only these fields (default: the first 30).'),
  query: hyperBotsCoreLine(100).optional().describe('Only rows whose title contains this text.'),
  offset: z.int().min(0).max(100_000).optional(), limit: z.int().min(1).max(ROWS_PER_PAGE).optional().describe('Default 20, at most 50.'),
});
const rowArgs = z.strictObject({ viewId, rowId });
const getRowArgs = z.strictObject({
  viewId, rowId, fieldIds: z.array(fieldId).min(1).max(100).optional().describe('Only these fields (default: all).'),
  offset: z.int().min(0).max(1_000).optional().describe('Skip this many fields (paging; pass nextOffset).'), limit: z.int().min(1).max(100).optional(),
});
const createArgs = z.strictObject({
  viewId,
  rows: z.array(z.strictObject({
    title: z.string().trim().max(1000).optional().describe('The primary (title) field.'),
    values: values.optional().describe('Field ID → value. ' + HYPER_BOTS_DB_VALUE_HELP),
    groupId: hyperBotsCoreId('Board column (group) ID from hypertask_db_get_schema.').optional(),
  })).min(1).max(20),
  position: z.enum(['start', 'end']).optional().describe('Default end.'),
  afterRowId: rowId.optional().describe('Insert after this row instead.'),
}).refine(args => !(args.position && args.afterRowId), 'Use position or afterRowId, not both.')
  .refine(args => args.rows.reduce((total, row) => total + Object.keys(row.values ?? {}).length, 0) <= 50, 'Up to 50 cell values per call.');
const cellsArgs = z.strictObject({ viewId, updates: z.array(update).min(1).max(50).describe(HYPER_BOTS_DB_VALUE_HELP) });
const moveRowArgs = z.strictObject({
  viewId, rowId, toRowId: rowId.optional().describe('Take this row’s position.'),
  toGroupId: hyperBotsCoreId('Board column (group) ID to move the card to.').optional(),
}).refine(args => args.toRowId !== undefined || args.toGroupId !== undefined, 'Give toRowId or toGroupId.');
const deleteRowsArgs = z.strictObject({ viewId, rowIds: z.array(rowId).min(1).max(50).refine(unique, 'List each row once.') });
const createFieldArgs = z.strictObject({
  viewId, name: fieldName, type: kind,
  options: z.array(z.strictObject({ name: optionName, color: color.optional() })).max(50).optional().describe('single_select / multi_select options.'),
  relatedViewId: viewId.optional().describe('relation: a grid, board, calendar or Gantt page of the database to link to.'),
  afterFieldId: fieldId.optional(), ...formats,
});
const updateFieldArgs = z.strictObject({ viewId, fieldId, name: fieldName.optional(), ...formats })
  .refine(args => Object.keys(args).length > 2, 'Give a new name or format.');
const changeTypeArgs = z.strictObject({ viewId, fieldId, type: kind });
const fieldArgs = z.strictObject({ viewId, fieldId });
const moveFieldArgs = z.strictObject({ viewId, fieldId, toFieldId: fieldId.describe('Take this field’s position.') });
const fieldSettingsArgs = z.strictObject({
  viewId,
  fields: z.array(z.strictObject({
    fieldId, visibility: z.enum(['shown', 'hide_when_empty', 'hidden']).optional(), width: z.int().min(50).max(1000).optional(), wrap: z.boolean().optional(),
  }).refine(entry => entry.visibility !== undefined || entry.width !== undefined || entry.wrap !== undefined, 'Give visibility, width or wrap.')).min(1).max(50),
});
const optionId = hyperBotsCoreId('Select option ID from hypertask_db_get_schema.');
const optionsArgs = z.strictObject({
  viewId, fieldId,
  add: z.array(z.strictObject({ name: optionName, color: color.optional() })).max(50).optional(),
  update: z.array(z.strictObject({ id: optionId, name: optionName.optional(), color: color.optional() })).max(50)
    .refine(list => unique(list.map(entry => entry.id)), 'List each option ID once.').optional(),
}).refine(args => args.add?.length || args.update?.length, 'Give options to add or update.');
const deleteOptionsArgs = z.strictObject({ viewId, fieldId, optionIds: z.array(optionId).min(1).max(50).refine(unique, 'List each option once.') });
const filterId = hyperBotsCoreId('Filter ID from hypertask_db_get_schema.');
const condition = z.string().regex(/^[a-z_]{2,40}$/, 'Use a condition named in the tool description.');
const filtersArgs = z.strictObject({
  viewId,
  changes: z.array(z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('add'), fieldId, condition, value: HyperBotsDbFilterValue, parentFilterId: filterId.optional().describe('Add inside this and/or group.') }),
    z.strictObject({ action: z.literal('update'), filterId, condition, value: HyperBotsDbFilterValue }),
    z.strictObject({ action: z.literal('remove'), filterId }),
    z.strictObject({ action: z.literal('set_group_type'), filterId, type: z.enum(['and', 'or']) }),
  ])).min(1).max(10),
});
const sortsArgs = z.strictObject({
  viewId,
  changes: z.array(z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('set'), fieldId, direction: z.enum(['asc', 'desc']) }),
    z.strictObject({ action: z.literal('remove'), sortId: hyperBotsCoreId('Sort ID from hypertask_db_get_schema.') }),
    z.strictObject({ action: z.literal('reorder'), sortId: hyperBotsCoreId('Sort ID.'), toSortId: hyperBotsCoreId('Take this sort’s position.') }),
    z.strictObject({ action: z.literal('clear') }),
  ])).min(1).max(10),
});
const CALCULATIONS = ['average', 'max', 'median', 'min', 'sum', 'count', 'count_empty', 'count_non_empty'] as const;
const CALCULATION_TYPE: Record<typeof CALCULATIONS[number], CalculationType> = {
  average: CalculationType.Average, max: CalculationType.Max, median: CalculationType.Median, min: CalculationType.Min, sum: CalculationType.Sum,
  count: CalculationType.Count, count_empty: CalculationType.CountEmpty, count_non_empty: CalculationType.CountNonEmpty,
};
const calculationArgs = z.strictObject({ viewId, fieldId, type: z.enum(CALCULATIONS).nullable().describe('null removes the calculation.') });
const layoutArgs = z.strictObject({
  viewId,
  board: z.strictObject({ hideUngroupedColumn: z.boolean().optional(), collapseHiddenGroups: z.boolean().optional() }).optional(),
  calendar: z.strictObject({
    dateFieldId: fieldId.optional().describe('The date field the calendar uses.'), layout: z.enum(['month', 'week', 'day']).optional(),
    firstDayOfWeek: z.int().min(0).max(6).optional().describe('0 = Sunday.'), showWeekends: z.boolean().optional(), showWeekNumbers: z.boolean().optional(),
  }).optional(),
}).refine(args => !!args.board !== !!args.calendar, 'Give board or calendar settings.');
const csvName = HyperBotFileName.refine(name => name.toLowerCase().endsWith('.csv'), 'Use a .csv file name.');
const exportArgs = z.strictObject({ viewId, ...HyperBotDestinationFields, fileName: csvName.optional().describe('Default: the page name.') })
  .superRefine(hyperBotCheckDestination);

const clip = (text: string, max = 200) => hyperBotsDbClip(text, max);
/** An app name on a card, shortened and isolated (invisible characters escaped). */
const label = (text: string) => hyperBotsCoreIsolate(clip(text, 120));
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
/** Every item of a card row, one per line; a batch too long to show in full is refused instead of cut. */
const lines = (items: readonly string[], what: string) => {
  const text = items.join('\n');
  if (text.length > CARD_TEXT) throw new HyperBotsToolError('args', `Too many ${what} to show on one approval card. Split them into smaller calls.`);
  return text;
};
const row = (title: string, value: string, extra?: Partial<HyperBotsCardRow>): HyperBotsCardRow => ({ label: title, value, ...extra });
const refused = (message: string) => new HyperBotsToolError('refused', message);
const kindLabel = (value: HyperBotsDbCreatable) => value.replaceAll('_', ' ');
/** Maps in batches, so a page of cells never floods the core with hundreds of parallel calls. */
async function batched<T, R>(items: readonly T[], size: number, map: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let at = 0; at < items.length; at += size) out.push(...await Promise.all(items.slice(at, at + size).map(map)));
  return out;
}
/** Bigints (timestamps) as strings and bytes as base64, so results and fingerprints serialize. */
const json = (value: unknown) => JSON.parse(JSON.stringify(value, (_, item) => typeof item === 'bigint' ? String(item)
  : item instanceof Uint8Array ? Buffer.from(item).toString('base64') : item) ?? 'null') as unknown;
const size = (value: unknown) => JSON.stringify(value)?.length ?? 4;

function layoutOf(view: ViewPB): Layout | null {
  const layout = hyperBotsCoreLayout(view);
  return layout === 'grid' || layout === 'board' || layout === 'calendar' || layout === 'gantt' ? layout : null;
}
const dbLayout = (layout: Layout) => layout === 'board' ? DatabaseLayoutPB.Board : layout === 'calendar' ? DatabaseLayoutPB.Calendar : DatabaseLayoutPB.Grid;

/** One open database view: its page, rows (in the view's order, after its filters and sorts) and fields. */
interface Db {
  core: HyperBotsProjectCore; workspaceId: string; workspace: string; view: ViewPB; layout: Layout; databaseId: string;
  rows: RowMetaPB[]; fields: FieldPB[]; primary: FieldPB | undefined; label: string; path: string;
}

/** A field on a card: name, ID and type. */
const fieldLabel = (field: FieldPB) => `${hyperBotsCoreNamed(clip(field.name || 'Untitled field', 120), field.id)} (${hyperBotsDbKind(field).replaceAll('_', ' ')})`;
/** A row on a card: its title and ID (rows often share a title). */
const rowLabel = (names: ReadonlyMap<string, string>, id: string) => hyperBotsCoreNamed(clip(names.get(id) || 'Untitled', 120), id);

/** What a multi-step write confirmed before it stopped: returned to the model with the error (and by the runtime). */
interface Progress { createdRows: { rowId: string; title: string }[]; confirmedCells: { rowId: string; fieldId: string }[]; createdOptions: { fieldId: string; optionId: string; name: string }[]; confirmedSteps: string[] }
const newProgress = (): Progress => ({ createdRows: [], confirmedCells: [], createdOptions: [], confirmedSteps: [] });
const progressDone = (progress: Progress) => Object.values(progress).some(list => list.length > 0);
/**
 * Ends a write that failed at `step`. Nothing confirmed and a definite refusal: the refusal as is. Otherwise the error
 * names what was confirmed and where it stopped: a refusal means the rest did not happen; anything else leaves `step`
 * uncertain (outcome unknown, never retried by the runtime).
 */
function stopped(error: unknown, progress: Progress, step: Record<string, unknown>): never {
  const sure = error instanceof HyperBotsToolError && error.kind !== 'transport';
  if (sure && !progressDone(progress)) throw error;
  const reason = error instanceof Error ? error.message : 'Unknown error.';
  const done = Object.fromEntries(Object.entries(progress).filter(([, list]) => list.length));
  const detail = { ...done, [sure ? 'stoppedAt' : 'uncertainStep']: step };
  const text = clip(JSON.stringify(detail), 4_000);
  throw new HyperBotsToolError(sure ? 'refused' : 'transport', sure
    ? `Stopped part-way: ${reason} Confirmed before that: ${text}. Nothing after that step was changed.`
    : `HyperTask could not confirm one step (${reason}) Confirmed so far, and the uncertain step: ${text}. Read the rows with hypertask_db_get_row before retrying.`, detail);
}

export const hyperBotsCoreDatabaseTools: HyperBotsCoreFactory = (context: HyperBotsCoreContext) => {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };

  const open = async (signal: AbortSignal, id: string, write: boolean): Promise<Db> => {
    const core = hyperBotsCoreEvents(context, signal);
    const workspaceId = await core.pin();
    const views = (await core.read('GetAllViews', RepeatedViewPBSchema)).items;
    const byId = new Map(views.map(view => [view.id, view]));
    const view = id === workspaceId ? undefined : byId.get(id);
    if (!view) throw refused('No page with that ID in the current workspace. Use a page ID from hypertask_list_pages.');
    const layout = layoutOf(view);
    if (!layout) throw refused('That page is not a database view. Use a grid, board, calendar or Gantt page.');
    if (write && view.oneOfIsLocked.value === true) throw refused('The page is locked. Unlock it (hypertask_set_page_lock) before changing its data.');
    const database = await core.read('GetDatabase', DatabasePBSchema, DatabaseViewIdPBSchema, { value: view.id });
    const fields = (await core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, { viewId: view.id })).items;
    let workspace = '';
    if (write) {
      try { const current = await core.read('ReadCurrentWorkspace', WorkspacePBSchema); if (current.id === workspaceId) workspace = current.name; } catch { /* shown by ID */ }
    }
    const chain: ViewPB[] = [view];
    for (let next = byId.get(view.parentViewId); next && next.id !== workspaceId && !chain.includes(next); next = byId.get(next.parentViewId)) chain.unshift(next);
    const path = chain.map(item => clip(item.name || 'Untitled', 120)).join(' / ');
    return {
      core, workspaceId, view, layout, databaseId: database.id, rows: database.rows, fields, primary: fields.find(field => field.isPrimary),
      workspace: workspace ? hyperBotsCoreNamed(clip(workspace, 120), workspaceId) : `ID ${hyperBotsCoreVisible(workspaceId)}`,
      path, label: '‎' + chain.map(item => label(item.name)).join(' / ') + ` · ${LAYOUT_LABEL[layout]}`,
    };
  };
  /**
   * The approval of one resolved write: `resolved` is what the call will do (IDs and values, as run will send them) and
   * the card is how it is shown; the fingerprint covers both, the page path and the workspace.
   */
  const approval = (db: Db, op: string, resolved: unknown, rows: HyperBotsCardRow[], destination = db.label) => {
    const card = [row('Database', db.label), row('Workspace', db.workspace), ...rows];
    const fingerprint = hyperBotsCoreFingerprint([context.userKey, db.workspaceId, op, db.view.id, db.databaseId, json(resolved), destination, card]);
    return { fingerprint, binding: { destination, fingerprint, card } };
  };
  const field = (db: Db, id: string) => {
    const found = db.fields.find(item => item.id === id);
    if (!found) throw refused('No field with that ID in this database. Use a field ID from hypertask_db_get_schema.');
    return found;
  };
  /** Rows of the view, including rows its filters hide (GetRowMeta answers for any row of the view's database). */
  const members = new WeakMap<Db, Set<string>>();
  const hasRow = async (db: Db, id: string) => {
    if (db.rows.some(item => item.id === id)) return true;
    const known = members.get(db) ?? new Set<string>();
    members.set(db, known);
    if (known.has(id)) return true;
    try { await db.core.read('GetRowMeta', RowMetaPBSchema, DatabaseViewRowIdPBSchema, { viewId: db.view.id, rowId: id }); }
    catch { return false; }
    known.add(id);
    return true;
  };
  const needRow = async (db: Db, id: string) => {
    if (!await hasRow(db, id)) throw refused(`No row ${id} in this database. Use a row ID from hypertask_db_list_rows.`);
  };
  const cell = (db: Db, rowId: string, fieldId: string) => db.core.read('GetCell', CellPBSchema, CellIdPBSchema, { viewId: db.view.id, rowId, fieldId });
  /** A row's full title (plain text); shortened only where it is shown. */
  const title = async (db: Db, id: string) => {
    if (!db.primary) return '';
    try { return hyperBotsDbPlainText(new TextDecoder().decode((await cell(db, id, db.primary.id)).data)); } catch { return ''; }
  };
  const titles = async (db: Db, ids: readonly string[]) => new Map(await batched([...new Set(ids)], 25, async id => [id, await title(db, id)] as const));
  const settings = (db: Db) => db.core.read('GetDatabaseSetting', DatabaseViewSettingPBSchema, DatabaseViewIdPBSchema, { value: db.view.id });
  const groups = (db: Db) => db.core.read('GetGroups', RepeatedGroupPBSchema, DatabaseViewIdPBSchema, { value: db.view.id });
  const groupName = (db: Db, group: GroupPB) => {
    const groupField = db.fields.find(item => item.id === group.fieldId);
    if (group.isDefault) return `No ${groupField?.name || 'value'}`;
    return hyperBotsDbOptions(groupField ?? create(FieldPBSchema)).find(option => option.id === group.groupId)?.name ?? group.groupId;
  };
  /** The view's filters as card lines (they also decide which values the core gives a new row). */
  const filterLines = (db: Db, filters: readonly FilterPB[]): string[] => {
    const describe = (items: readonly unknown[], depth: number): string[] => items.flatMap(item => {
      const entry = item as { type?: string; children?: unknown[]; field?: string | null; fieldId?: string; condition?: string; value?: unknown };
      const pad = '  '.repeat(depth);
      if (entry.type) return [`${pad}${entry.type === 'or' ? 'Any of:' : 'All of:'}`, ...describe(entry.children ?? [], depth + 1)];
      const shown = Array.isArray(entry.value) ? entry.value.join(', ') : entry.value && typeof entry.value === 'object'
        ? Object.values(entry.value).join(' – ') : entry.value;
      const value = shown === undefined || shown === '' ? '' : ` ${String(shown)}`;
      return [`${pad}${hyperBotsCoreVisible(clip(entry.field ?? entry.fieldId ?? '?', 120))} ${(entry.condition ?? '').replaceAll('_', ' ')}${hyperBotsCoreVisible(clip(value, 200))}`];
    });
    return describe(hyperBotsDbFilterTree(filters, db.fields), 0);
  };

  // ---- reads ---------------------------------------------------------------------------------------------------------

  /** Reads are bound to the account and workspace (shown by name, as every core domain does): one approval per workspace. */
  const readFingerprint = (db: Db) => hyperBotsCoreFingerprint([context.userKey, db.workspaceId]);
  const verifiedRead = async (signal: AbortSignal, id: string, approved?: string | null) => {
    const db = await open(signal, id, false);
    hyperBotsCoreVerify(approved, readFingerprint(db));
    return db;
  };
  const bindRead = (_: unknown, signal: AbortSignal): Promise<HyperBotsBinding> => hyperBotsCoreWorkspaceBinding(context, signal);

  // ---- changes -------------------------------------------------------------------------------------------------------

  /**
   * The page must still be unlocked right before each change: the lock is read last, and the change is sent without
   * awaiting anything after that read (writeVoidNow/writeNow). The core itself does not refuse database events on a
   * locked page, so a lock set between this read and the event reaching the core is not caught.
   */
  const unlocked = async (db: Db) => {
    await db.core.pin();
    const view = await db.core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: db.view.id });
    if (view.oneOfIsLocked.value === true) throw refused('The page was locked while this ran. Unlock it (hypertask_set_page_lock) and look the data up again.');
  };
  const send = async <I extends DescMessage>(db: Db, event: string, input: I, payload: MessageInitShape<I>): Promise<void> => {
    await unlocked(db);
    await db.core.writeVoidNow(event, input, payload);
  };
  const sendFor = async <D extends DescMessage, I extends DescMessage>(db: Db, event: string, output: D, input: I, payload: MessageInitShape<I>): Promise<MessageShape<D>> => {
    await unlocked(db);
    return db.core.writeNow(event, output, input, payload);
  };
  /** Writes a select field's options (schema only, as the renderer's option editor does); the field object follows. */
  const writeOptions = async (db: Db, target: FieldPB, options: SelectOptionPB[]) => {
    const typeOptionData = hyperBotsDbOptionsData(target, options);
    await send(db, 'UpdateFieldTypeOption', TypeOptionChangesetPBSchema, { viewId: db.view.id, fieldId: target.id, typeOptionData });
    target.typeOptionData = typeOptionData;
  };
  /** A new option with a fresh ID (CreateSelectOption only makes one; nothing is stored until writeOptions). */
  const newOption = async (db: Db, target: FieldPB, name: string, optionColor?: typeof HYPER_BOTS_DB_COLORS[number]) => {
    const option = await db.core.read('CreateSelectOption', SelectOptionPBSchema, CreateSelectOptionPayloadPBSchema, { viewId: db.view.id, fieldId: target.id, optionName: name });
    if (optionColor) option.color = hyperBotsDbColorValue(optionColor);
    return option;
  };

  // ---- cells ------------------------------------------------------------------------------------------------------

  /** A select value resolved against the field: an existing option (by ID or name) or a name that becomes a new option. */
  type Selection = { name: string; id?: string };
  type Planned = { rowId: string; field: FieldPB; plan: HyperBotsDbCellPlan; selections?: Selection[] };
  /** Checks every value against its field and the database; select names are resolved to option IDs here. */
  const planCells = async (db: Db, entries: { rowId: string; fieldId: string; value: HyperBotsDbCellInput }[], checkRows = true) => {
    const seen = new Set<string>();
    const planned: Planned[] = [];
    const related = new Map<string, Map<string, string>>();
    for (const entry of entries) {
      const target = field(db, entry.fieldId);
      const key = `${entry.rowId}:${target.id}`;
      if (seen.has(key)) throw new HyperBotsToolError('args', 'Each cell can be changed once per call.');
      seen.add(key);
      if (checkRows) await needRow(db, entry.rowId);
      const plan = hyperBotsDbPlanCell(target, entry.value);
      let selections: Selection[] | undefined;
      if (plan.kind === 'select') {
        const options = hyperBotsDbOptions(target);
        const resolved = plan.names.map(name => {
          const option = options.find(item => item.id === name) ?? options.find(item => hyperBotsDbFold(item.name) === hyperBotsDbFold(name));
          return option ? { name: option.name, id: option.id } : { name };
        });
        selections = [...new Map(resolved.map(item => [item.id ?? `new:${hyperBotsDbFold(item.name)}`, item])).values()];
        plan.display = clip(selections.map(item => item.id ? hyperBotsCoreVisible(item.name) : `${hyperBotsCoreVisible(item.name)} (new option)`).join(', '), 300) || 'Clear';
      }
      if (plan.kind === 'relation' && plan.rowIds.length) {
        const databaseId = fromBinary(RelationTypeOptionPBSchema, target.typeOptionData).databaseId;
        if (!databaseId) throw refused(`The relation field “${target.name}” is not linked to a database.`);
        let names = related.get(databaseId);
        if (!names) {
          const found = await db.core.read('GetRelatedDatabaseRows', RepeatedRelatedRowDataPBSchema, DatabaseIdPBSchema, { value: databaseId });
          names = new Map(found.rows.map(item => [item.rowId, item.name]));
          related.set(databaseId, names);
        }
        const missing = plan.rowIds.filter(id => !names!.has(id));
        if (missing.length) throw refused(`The related database has no row ${missing[0]}. Use row IDs from hypertask_db_list_rows on a view of that database.`);
        plan.display = clip(plan.rowIds.map(id => hyperBotsCoreNamed(clip(names!.get(id) || 'Untitled', 80), id)).join(', '), 600);
      }
      if (plan.kind === 'checklist') {
        if (!checkRows) {
          const value = plan.value;
          if (value.check?.length || value.uncheck?.length || value.remove?.length || value.rename?.length) {
            throw new HyperBotsToolError('args', `Field “${target.name}”: a new row's checklist takes add only.`);
          }
        } else {
          const current = fromBinary(ChecklistCellDataPBSchema, (await cell(db, entry.rowId, target.id)).data).options;
          const ids = [...plan.value.check ?? [], ...plan.value.uncheck ?? [], ...plan.value.remove ?? [], ...(plan.value.rename ?? []).map(item => item.id)];
          const unknown = ids.find(id => !current.some(option => option.id === id));
          if (unknown) throw refused(`No checklist item ${unknown} in that cell. Use item IDs from hypertask_db_get_row.`);
          const name = (id: string) => clip(current.find(option => option.id === id)?.name ?? id, 80);
          const value = plan.value;
          plan.display = clip([value.add?.length && `add ${value.add.map(item => typeof item === 'string' ? item : `${item.name}${item.done ? ' (done)' : ''}`).join(', ')}`,
            value.check?.length && `check ${value.check.map(name).join(', ')}`, value.uncheck?.length && `uncheck ${value.uncheck.map(name).join(', ')}`,
            value.remove?.length && `remove ${value.remove.map(name).join(', ')}`, value.rename?.length && `rename ${value.rename.map(item => `${name(item.id)} → ${item.name}`).join(', ')}`]
            .filter(Boolean).join('; '), 600);
        }
      }
      planned.push({ rowId: entry.rowId, field: target, plan, ...(selections && { selections }) });
    }
    return { planned };
  };
  /** What a set of cells resolves to, for the fingerprint: field state, plans and option IDs. */
  const resolvedCells = (planned: readonly Planned[]) => planned.map(item => [item.rowId, item.field.id, item.field.fieldType, item.field.icon, item.field.name,
    item.plan.kind === 'select' ? item.selections : item.plan]);
  const addedRow = (planned: readonly Planned[]) => {
    const added = new Map<string, { target: FieldPB; names: Map<string, string> }>();
    for (const item of planned) for (const selection of item.selections ?? []) {
      if (selection.id) continue;
      const entry = added.get(item.field.id) ?? { target: item.field, names: new Map() };
      entry.names.set(hyperBotsDbFold(selection.name), selection.name);
      added.set(item.field.id, entry);
    }
    return added.size ? [row('New select options', lines([...added.values()].map(({ target, names }) => `${label(target.name)}: ${[...names.values()].map(label).join(', ')}`), 'new options'), { long: true })] : [];
  };

  /** Option IDs created by this call, per field and folded name: a new name used in several cells becomes one option. */
  type Created = Map<string, Map<string, string>>;
  /** Writes one planned cell; every change re-checks the page lock first. */
  const applyCell = async (db: Db, rowId: string, item: Planned, progress: Progress, created: Created) => {
    const { field: target, plan } = item;
    const cellId = { viewId: db.view.id, rowId, fieldId: target.id };
    switch (plan.kind) {
      case 'text': await send(db, 'UpdateCell', CellChangesetPBSchema, { ...cellId, cellChangeset: plan.text }); break;
      case 'select': {
        const known = created.get(target.id) ?? new Map<string, string>();
        created.set(target.id, known);
        const ids: string[] = [];
        const fresh: SelectOptionPB[] = [];
        for (const selection of item.selections ?? []) {
          const id = selection.id ?? known.get(hyperBotsDbFold(selection.name));
          if (id) { ids.push(id); continue; }
          const option = await newOption(db, target, selection.name);
          fresh.push(option); ids.push(option.id);
        }
        if (fresh.length) {
          await writeOptions(db, target, [...hyperBotsDbOptions(target), ...fresh]);
          for (const option of fresh) { known.set(hyperBotsDbFold(option.name), option.id); progress.createdOptions.push({ fieldId: target.id, optionId: option.id, name: option.name }); }
        }
        const current = fromBinary(SelectOptionCellDataPBSchema, (await cell(db, rowId, target.id)).data).selectOptions.map(option => option.id);
        await send(db, 'UpdateSelectOptionCell', SelectOptionCellChangesetPBSchema, {
          cellIdentifier: cellId, insertOptionIds: ids, deleteOptionIds: current.filter(id => !ids.includes(id)),
        });
        break;
      }
      case 'date':
        await send(db, 'UpdateDateCell', DateCellChangesetPBSchema, plan.clear ? { cellId, oneOfClearFlag: { case: 'clearFlag', value: true } } : {
          cellId, oneOfTimestamp: { case: 'timestamp', value: BigInt(plan.start) }, oneOfIncludeTime: { case: 'includeTime', value: plan.includeTime },
          oneOfIsRange: { case: 'isRange', value: plan.end !== undefined },
          ...(plan.end !== undefined && { oneOfEndTimestamp: { case: 'endTimestamp' as const, value: BigInt(plan.end) } }),
        });
        break;
      case 'checklist': {
        const change = plan.value;
        const before = fromBinary(ChecklistCellDataPBSchema, (await cell(db, rowId, target.id)).data);
        const adds = (change.add ?? []).map(entry => typeof entry === 'string' ? { name: entry, done: false } : { name: entry.name, done: entry.done ?? false });
        const renames = (change.rename ?? []).map(entry => {
          const option = before.options.find(existing => existing.id === entry.id);
          if (!option) throw refused(`Checklist item ${entry.id} is no longer in that cell; nothing was changed in it.`);
          return { ...option, name: entry.name };
        });
        if (adds.length || change.remove?.length || renames.length) {
          await send(db, 'UpdateChecklistCell', ChecklistCellDataChangesetPBSchema, {
            cellId, insertTask: adds.map(entry => ({ name: entry.name })), deleteTasks: change.remove ?? [], updateTasks: renames, completedTasks: [], reorder: '',
          });
        }
        // completedTasks toggles: send only items whose state differs from the request. New items are matched to the
        // request by position (the core appends them in order), never by name: two new items may share a name.
        const after = adds.some(entry => entry.done) ? fromBinary(ChecklistCellDataPBSchema, (await cell(db, rowId, target.id)).data) : before;
        const want = new Map<string, boolean>([...(change.check ?? []).map(id => [id, true] as const), ...(change.uncheck ?? []).map(id => [id, false] as const)]);
        if (adds.some(entry => entry.done)) {
          const known = new Set(before.options.map(option => option.id));
          const fresh = after.options.filter(option => !known.has(option.id));
          if (fresh.length !== adds.length || fresh.some((option, index) => option.name !== adds[index]!.name)) {
            throw new HyperBotsToolError('transport', 'The new checklist items were added, but HyperTask did not return them in order, so none was marked done.');
          }
          adds.forEach((entry, index) => { if (entry.done) want.set(fresh[index]!.id, true); });
        }
        const done = new Set(after.selectedOptions.map(option => option.id));
        const toggles = [...want].filter(([id, value]) => !(change.remove ?? []).includes(id) && done.has(id) !== value).map(([id]) => id);
        if (toggles.length) await send(db, 'UpdateChecklistCell', ChecklistCellDataChangesetPBSchema, { cellId, insertTask: [], deleteTasks: [], updateTasks: [], completedTasks: toggles, reorder: '' });
        break;
      }
      case 'relation': {
        const current = fromBinary(RelationCellDataPBSchema, (await cell(db, rowId, target.id)).data).rowIds;
        await send(db, 'UpdateRelationCell', RelationCellChangesetPBSchema, {
          viewId: db.view.id, cellId, insertedRowIds: plan.rowIds.filter(id => !current.includes(id)), removedRowIds: current.filter(id => !plan.rowIds.includes(id)),
        });
        break;
      }
    }
    progress.confirmedCells.push({ rowId, fieldId: target.id });
  };
  /** Runs `steps` in order; on failure reports which were confirmed (stopped). */
  const steps = async (progress: Progress, list: readonly [string, () => Promise<unknown>][]) => {
    for (const [name, work] of list) {
      try { await work(); } catch (error) { stopped(error, progress, { step: name }); }
      progress.confirmedSteps.push(name);
    }
  };

  // ---- scopes -------------------------------------------------------------------------------------------------------

  const cellsScope = async (args: z.output<typeof cellsArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    const { planned } = await planCells(db, args.updates);
    const names = await titles(db, args.updates.map(item => item.rowId));
    const card = [row('Changes', lines(planned.map(item => `${rowLabel(names, item.rowId)} · ${label(item.field.name)}: ${item.plan.display}`), 'changes'), { long: true }), ...addedRow(planned)];
    return { db, planned, ...approval(db, 'cells', resolvedCells(planned), card) };
  };
  const createScope = async (args: z.output<typeof createArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    if (args.afterRowId) await needRow(db, args.afterRowId);
    if (args.rows.some(item => item.groupId) && db.layout !== 'board') throw refused('groupId applies to board views only.');
    const view = await settings(db);
    const columns = db.layout === 'board' ? (await groups(db)).items : [];
    const groupingId = view.groupSettings?.items[0]?.fieldId ?? columns[0]?.fieldId;
    const grouping = db.layout === 'board' && groupingId ? db.fields.find(item => item.id === groupingId) : undefined;
    const fallback = columns.find(group => group.isDefault) ?? (grouping?.fieldType === FieldType.Checkbox ? columns.find(group => group.groupId === 'No') : undefined);
    const rows = [];
    for (const item of args.rows) {
      if (item.title !== undefined && !db.primary) throw refused('This database has no title field.');
      if (db.primary && item.values && Object.hasOwn(item.values, db.primary.id)) throw new HyperBotsToolError('args', 'Set the title with title, not values.');
      const { planned } = await planCells(db, Object.entries(item.values ?? {}).map(([id, value]) => ({ rowId: '', fieldId: id, value })), false);
      // The board column the row lands in: its groupId, else the value it sets for the grouping field, else the default column.
      let column: { id: string; name: string } | undefined;
      if (item.groupId) {
        const group = columns.find(entry => entry.groupId === item.groupId);
        if (!group) throw refused('No board column with that groupId. Use a group ID from hypertask_db_get_schema.');
        column = { id: group.groupId, name: groupName(db, group) };
      }
      const groupValue = grouping && planned.find(entry => entry.field.id === grouping.id);
      if (groupValue) {
        const selection = groupValue.selections?.[0];
        const valueColumn = groupValue.plan.kind === 'select'
          ? selection ? selection.id ? { id: selection.id, name: selection.name } : { id: `new:${hyperBotsDbFold(selection.name)}`, name: `${selection.name} (new option)` }
            : fallback && { id: fallback.groupId, name: groupName(db, fallback) }
          : groupValue.plan.kind === 'text' ? { id: groupValue.plan.text === 'Yes' ? 'Yes' : 'No', name: groupValue.plan.text === 'Yes' ? 'Yes' : 'No' } : undefined;
        if (column && valueColumn && valueColumn.id !== column.id) {
          throw new HyperBotsToolError('args', `The row sets ${grouping.name} to ${valueColumn.name} but groupId is the ${column.name} column. Give one of them.`);
        }
        column ??= valueColumn;
      }
      if (db.layout === 'board') column ??= fallback ? { id: fallback.groupId, name: groupName(db, fallback) } : undefined;
      rows.push({ ...item, planned, column });
    }
    const names = args.afterRowId ? await titles(db, [args.afterRowId]) : new Map<string, string>();
    const position = args.afterRowId ? `After ${rowLabel(names, args.afterRowId)}` : args.position === 'start' ? 'At the start' : 'At the end';
    const filters = filterLines(db, view.filters?.items ?? []);
    const card = [
      row(args.rows.length === 1 ? 'New row' : `New rows (${args.rows.length})`, lines(rows.map(item =>
        [label(item.title || 'Untitled'), ...item.column ? [`column ${label(item.column.name)}`] : [], ...item.planned.map(entry => `${label(entry.field.name)}: ${entry.plan.display}`)].join(' · ')), 'rows'), { long: true }),
      row('Position', position),
      ...addedRow(rows.flatMap(item => item.planned)),
      ...(filters.length ? [row('Filled in by the view’s filters', lines(filters, 'filters') + '\nFields these filters use, and that a row does not set, get values that match them.', { long: true })] : []),
    ];
    const resolved = [args.position ?? 'end', args.afterRowId, rows.map(item => [item.title ?? '', item.groupId, item.column?.id, resolvedCells(item.planned)]), json(view.filters?.items ?? []), groupingId];
    return { db, rows, ...approval(db, 'create', resolved, card) };
  };
  const rowScope = (op: 'duplicate' | 'move') => async (args: { viewId: string; rowId: string; toRowId?: string; toGroupId?: string }, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    await needRow(db, args.rowId);
    let fromGroupId: string | undefined, toGroupName: string | undefined;
    if (op === 'move') {
      if (args.toRowId !== undefined) {
        await needRow(db, args.toRowId);
        if (args.toRowId === args.rowId) throw new HyperBotsToolError('args', 'toRowId must be another row.');
      }
      if (args.toGroupId !== undefined) {
        if (db.layout !== 'board') throw refused('toGroupId applies to board views only.');
        const { items } = await groups(db);
        const to = items.find(group => group.groupId === args.toGroupId);
        if (!to) throw refused('No board column with that groupId. Use a group ID from hypertask_db_get_schema.');
        fromGroupId = items.find(group => group.rows.some(item => item.id === args.rowId))?.groupId;
        if (fromGroupId === undefined) throw refused('That card is not in a board column (it may be hidden by a filter).');
        toGroupName = groupName(db, to);
      } else if ((await settings(db)).sorts?.items.length) {
        throw refused('The view orders rows by its sorts, so rows cannot be moved by hand. Remove the sorts first (hypertask_db_update_sorts).');
      }
    }
    const names = await titles(db, [args.rowId, ...args.toRowId ? [args.toRowId] : []]);
    const card = [row('Row', rowLabel(names, args.rowId)),
      ...(args.toRowId ? [row('To the position of', rowLabel(names, args.toRowId))] : []), ...(toGroupName ? [row('To column', label(toGroupName))] : [])];
    return { db, fromGroupId, ...approval(db, op, [args.rowId, args.toRowId, args.toGroupId, fromGroupId], card) };
  };
  const duplicateRowScope = rowScope('duplicate'), moveRowScope = rowScope('move');
  const deleteRowsScope = async (args: z.output<typeof deleteRowsArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    for (const id of args.rowIds) await needRow(db, id);
    const names = await titles(db, args.rowIds);
    const card = [row(`Delete ${plural(args.rowIds.length, 'row')}`, lines(args.rowIds.map(id => rowLabel(names, id)), 'rows'), { long: true, tone: 'warning' }),
      row('Permanent', 'The rows and their content are deleted from every view of this database.', { tone: 'warning' })];
    return { db, ids: args.rowIds, ...approval(db, 'delete-rows', args.rowIds, card) };
  };
  const formatChange = (target: FieldPB | null, type: HyperBotsDbCreatable, args: z.output<typeof updateFieldArgs> | z.output<typeof createFieldArgs>) => {
    const kindOf = target ? hyperBotsDbKind(target) : type;
    if (args.numberFormat !== undefined && kindOf !== 'number') throw new HyperBotsToolError('args', 'numberFormat applies to number fields.');
    if ((args.dateFormat !== undefined || args.timeFormat !== undefined) && !['date', 'created_time', 'last_edited_time'].includes(kindOf)) throw new HyperBotsToolError('args', 'dateFormat and timeFormat apply to date and time fields.');
    if (args.includeTime !== undefined && !['created_time', 'last_edited_time'].includes(kindOf)) throw new HyperBotsToolError('args', 'includeTime applies to created and last-edited time fields.');
    return [args.numberFormat && `Number format: ${args.numberFormat}`, args.dateFormat && `Date format: ${args.dateFormat}`, args.timeFormat && `Time format: ${args.timeFormat}`,
      args.includeTime !== undefined && `Show time: ${args.includeTime ? 'yes' : 'no'}`].filter((item): item is string => !!item);
  };
  /** The field's type option with the requested formats, or null when no format changes. */
  const patchFormats = (target: FieldPB, args: { numberFormat?: string; dateFormat?: typeof HYPER_BOTS_DB_DATE_FORMATS[number]; timeFormat?: '12h' | '24h'; includeTime?: boolean }) => {
    const time = args.timeFormat && (args.timeFormat === '12h' ? TimeFormatPB.TwelveHour : TimeFormatPB.TwentyFourHour);
    if (target.fieldType === FieldType.Number && args.numberFormat) {
      const option = fromBinary(NumberTypeOptionPBSchema, target.typeOptionData);
      option.format = NumberFormatPB[args.numberFormat as keyof typeof NumberFormatPB];
      return toBinary(NumberTypeOptionPBSchema, option);
    }
    if (target.fieldType === FieldType.DateTime && (args.dateFormat || time !== undefined)) {
      const option = fromBinary(DateTypeOptionPBSchema, target.typeOptionData);
      if (args.dateFormat) option.dateFormat = hyperBotsDbDateFormat(args.dateFormat);
      if (time !== undefined) option.timeFormat = time;
      return toBinary(DateTypeOptionPBSchema, option);
    }
    if ((target.fieldType === FieldType.CreatedTime || target.fieldType === FieldType.LastEditedTime) && (args.dateFormat || time !== undefined || args.includeTime !== undefined)) {
      const option = fromBinary(TimestampTypeOptionPBSchema, target.typeOptionData);
      if (args.dateFormat) option.dateFormat = hyperBotsDbDateFormat(args.dateFormat);
      if (time !== undefined) option.timeFormat = time;
      if (args.includeTime !== undefined) option.includeTime = args.includeTime;
      return toBinary(TimestampTypeOptionPBSchema, option);
    }
    return null;
  };
  const createFieldScope = async (args: z.output<typeof createFieldArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    const formatLines = formatChange(null, args.type, args);
    if (args.options?.length && args.type !== 'single_select' && args.type !== 'multi_select') throw new HyperBotsToolError('args', 'options apply to single_select and multi_select fields.');
    if (args.options && new Set(args.options.map(option => hyperBotsDbFold(option.name))).size !== args.options.length) throw new HyperBotsToolError('args', 'Option names must be different.');
    if ((args.type === 'relation') !== (args.relatedViewId !== undefined)) throw new HyperBotsToolError('args', 'A relation field needs relatedViewId, and only a relation field takes it.');
    const after = args.afterFieldId ? field(db, args.afterFieldId) : undefined;
    let related: Db | undefined;
    if (args.relatedViewId) related = args.relatedViewId === db.view.id ? db : await open(signal, args.relatedViewId, false);
    const card = [row('New field', `${label(args.name)} (${kindLabel(args.type)})`),
      ...(args.options?.length ? [row('Options', args.options.map(option => label(option.name) + (option.color ? ` (${option.color})` : '')).join(', '), { long: true })] : []),
      ...(related ? [row('Linked to', `${related.label} · database ID ${hyperBotsCoreVisible(related.databaseId)}`)] : []), ...(formatLines.length ? [row('Format', formatLines.join('\n'))] : []),
      ...(after ? [row('After', fieldLabel(after))] : [])];
    return { db, related, ...approval(db, 'create-field', [args, related?.databaseId], card) };
  };
  const updateFieldScope = async (args: z.output<typeof updateFieldArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    const target = field(db, args.fieldId);
    const formatLines = formatChange(target, 'text', args);
    const card = [row('Field', fieldLabel(target)), ...(args.name !== undefined ? [row('New name', label(args.name))] : []),
      ...(formatLines.length ? [row('Format', formatLines.join('\n'))] : [])];
    return { db, target, ...approval(db, 'update-field', [target.id, target.name, target.fieldType, target.typeOptionData, args], card) };
  };
  const changeTypeScope = async (args: z.output<typeof changeTypeArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    const target = field(db, args.fieldId);
    if (target.isPrimary) throw refused('The title field’s type cannot be changed.');
    if (hyperBotsDbKind(target) === args.type) throw new HyperBotsToolError('args', `The field is already a ${kindLabel(args.type)} field.`);
    if (args.type === 'relation') throw refused('Create a new relation field with hypertask_db_create_field instead; it needs the database to link to.');
    const card = [row('Field', fieldLabel(target)), row('New type', kindLabel(args.type)),
      row('Data', 'Values that do not fit the new type are lost in every view of this database.', { tone: 'warning' })];
    return { db, target, ...approval(db, 'change-type', [target.id, target.name, target.fieldType, target.icon, args.type], card) };
  };
  const fieldScope = (op: 'duplicate' | 'delete') => async (args: z.output<typeof fieldArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    const target = field(db, args.fieldId);
    if (op === 'delete' && target.isPrimary) throw refused('The title field cannot be deleted.');
    const card = [row('Field', fieldLabel(target)),
      ...(op === 'delete' ? [row('Permanent', 'The field and its values are deleted from every view of this database.', { tone: 'warning' })] : [])];
    return { db, target, ...approval(db, `${op}-field`, [target.id, target.name, target.fieldType], card) };
  };
  const duplicateFieldScope = fieldScope('duplicate'), deleteFieldScope = fieldScope('delete');
  const moveFieldScope = async (args: z.output<typeof moveFieldArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    const target = field(db, args.fieldId), to = field(db, args.toFieldId);
    if (target.id === to.id) throw new HyperBotsToolError('args', 'toFieldId must be another field.');
    const card = [row('Field', fieldLabel(target)), row('To the position of', fieldLabel(to))];
    return { db, target, to, ...approval(db, 'move-field', [target.id, to.id, db.fields.map(item => [item.id, item.name])], card) };
  };
  const VISIBILITY = { shown: FieldVisibility.AlwaysShown, hide_when_empty: FieldVisibility.HideWhenEmpty, hidden: FieldVisibility.AlwaysHidden } as const;
  const fieldSettingsScope = async (args: z.output<typeof fieldSettingsArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    if (new Set(args.fields.map(entry => entry.fieldId)).size !== args.fields.length) throw new HyperBotsToolError('args', 'List each field once.');
    const entries = args.fields.map(entry => {
      const target = field(db, entry.fieldId);
      if (target.isPrimary && entry.visibility && entry.visibility !== 'shown') throw refused('The title field cannot be hidden.');
      return { ...entry, target };
    });
    const card = [row('Fields', lines(entries.map(entry => `${label(entry.target.name)}: ${[entry.visibility?.replaceAll('_', ' '),
      entry.width !== undefined && `width ${entry.width}`, entry.wrap !== undefined && (entry.wrap ? 'wrap text' : 'no wrap')].filter(Boolean).join(', ')}`), 'fields'), { long: true })];
    return { db, entries, ...approval(db, 'field-settings', entries.map(entry => [entry.target.id, entry.visibility, entry.width, entry.wrap]), card) };
  };
  const selectField = (db: Db, id: string) => {
    const target = field(db, id);
    if (!hyperBotsDbIsSelect(target)) throw refused('That field is not a single_select or multi_select field.');
    return target;
  };
  const optionsScope = async (args: z.output<typeof optionsArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    const target = selectField(db, args.fieldId);
    const options = hyperBotsDbOptions(target);
    const taken = new Set(options.map(option => hyperBotsDbFold(option.name)));
    for (const entry of args.update ?? []) {
      const option = options.find(item => item.id === entry.id);
      if (!option) throw refused(`No option ${entry.id} in that field. Use option IDs from hypertask_db_get_schema.`);
      if (entry.name !== undefined && hyperBotsDbFold(entry.name) !== hyperBotsDbFold(option.name)) {
        if (taken.has(hyperBotsDbFold(entry.name))) throw new HyperBotsToolError('args', `An option named “${entry.name}” already exists.`);
        taken.delete(hyperBotsDbFold(option.name)); taken.add(hyperBotsDbFold(entry.name));
      }
    }
    for (const entry of args.add ?? []) {
      if (taken.has(hyperBotsDbFold(entry.name))) throw new HyperBotsToolError('args', `An option named “${entry.name}” already exists.`);
      taken.add(hyperBotsDbFold(entry.name));
    }
    const card = [row('Field', fieldLabel(target)),
      ...(args.add?.length ? [row('Add', lines(args.add.map(entry => label(entry.name) + (entry.color ? ` (${entry.color})` : '')), 'options'), { long: true })] : []),
      ...(args.update?.length ? [row('Change', lines(args.update.map(entry => {
        const option = options.find(item => item.id === entry.id)!;
        return `${hyperBotsCoreNamed(clip(option.name, 120), option.id)} → ${[entry.name !== undefined && label(entry.name), entry.color].filter(Boolean).join(', ')}`;
      }), 'options'), { long: true })] : [])];
    return { db, target, ...approval(db, 'options', [target.id, options.map(option => [option.id, option.name, option.color]), args.add, args.update], card) };
  };
  const deleteOptionsScope = async (args: z.output<typeof deleteOptionsArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    const target = selectField(db, args.fieldId);
    const options = hyperBotsDbOptions(target);
    const doomed = args.optionIds.map(id => {
      const option = options.find(item => item.id === id);
      if (!option) throw refused(`No option ${id} in that field. Use option IDs from hypertask_db_get_schema.`);
      return option;
    });
    const card = [row('Field', fieldLabel(target)), row('Delete options', lines(doomed.map(option => label(option.name)), 'options'), { long: true, tone: 'warning' }),
      row('Data', 'Cells that use these options lose them in every view of this database.', { tone: 'warning' })];
    return { db, target, doomed, ...approval(db, 'delete-options', [target.id, options.map(option => [option.id, option.name, option.color]), args.optionIds], card) };
  };
  const findFilter = (filters: readonly FilterPB[], id: string): FilterPB | undefined => {
    for (const filter of filters) { if (filter.id === id) return filter; const nested = findFilter(filter.children, id); if (nested) return nested; }
    return undefined;
  };
  const filtersScope = async (args: z.output<typeof filtersArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    const current = (await settings(db)).filters?.items ?? [];
    const steps = args.changes.map(change => {
      if (change.action === 'add') {
        if (change.parentFilterId) {
          const parent = findFilter(current, change.parentFilterId);
          if (!parent || parent.filterType === FilterType.Data) throw refused('parentFilterId must be an and/or filter group from hypertask_db_get_schema.');
        }
        const criterion = hyperBotsDbFilterData(field(db, change.fieldId), change as HyperBotsDbFilterInput);
        return { change, criterion, line: `Add: ${criterion.display}` };
      }
      const filter = findFilter(current, change.filterId);
      if (!filter) throw refused(`No filter ${change.filterId} in this view. Use filter IDs from hypertask_db_get_schema.`);
      if (change.action === 'update') {
        const data = filter.oneOfData.value;
        if (filter.filterType !== FilterType.Data || !data) throw refused('Only a single filter (not a group) can be updated.');
        const criterion = hyperBotsDbFilterData(field(db, data.fieldId), change as HyperBotsDbFilterInput);
        return { change, criterion, line: `Change: ${criterion.display}` };
      }
      if (change.action === 'set_group_type') {
        if (filter.filterType === FilterType.Data) throw refused('set_group_type applies to and/or filter groups.');
        return { change, line: `Group ${change.filterId}: match ${change.type === 'and' ? 'all' : 'any'}` };
      }
      return { change, line: `Remove: ${filterLines(db, [filter]).map(text => text.trim()).join(' ')}` };
    });
    const card = [row('Filters', lines(steps.map(step => hyperBotsCoreVisible(clip(step.line, 300))), 'filter changes'), { long: true })];
    // The criteria as sent (select option IDs included), so a renamed option asks again even when the card reads the same.
    return { db, steps, ...approval(db, 'filters', [json(current), args.changes, steps.map(step => step.criterion?.data)], card) };
  };
  const sortsScope = async (args: z.output<typeof sortsArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    const current = (await settings(db)).sorts?.items ?? [];
    const steps = args.changes.map(change => {
      switch (change.action) {
        case 'set': return { change, target: field(db, change.fieldId), line: `Sort by ${field(db, change.fieldId).name} ${change.direction === 'asc' ? 'ascending' : 'descending'}` };
        case 'clear': return { change, line: 'Remove all sorts' };
        default: {
          const ids = change.action === 'reorder' ? [change.sortId, change.toSortId] : [change.sortId];
          for (const id of ids) if (!current.some(sort => sort.id === id)) throw refused(`No sort ${id} in this view. Use sort IDs from hypertask_db_get_schema.`);
          const name = (id: string) => db.fields.find(item => item.id === current.find(sort => sort.id === id)?.fieldId)?.name ?? id;
          return { change, line: change.action === 'remove' ? `Remove sort by ${name(change.sortId)}` : `Move sort by ${name(change.sortId)} to the position of ${name(change.toSortId)}` };
        }
      }
    });
    const card = [row('Sorts', lines(steps.map(step => label(step.line)), 'sort changes'), { long: true })];
    return { db, current, steps, ...approval(db, 'sorts', [json(current), args.changes], card) };
  };
  const groupScope = async (args: z.output<typeof fieldArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    if (db.layout !== 'board') throw refused('Grouping is set on board views.');
    const target = field(db, args.fieldId);
    if (target.fieldType !== FieldType.SingleSelect && target.fieldType !== FieldType.Checkbox) throw refused('A board groups by a single_select or checkbox field.');
    const card = [row('Group cards by', fieldLabel(target))];
    return { db, target, ...approval(db, 'group', [target.id, target.fieldType], card) };
  };
  const calculationScope = async (args: z.output<typeof calculationArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    const target = field(db, args.fieldId);
    if (args.type && ['average', 'max', 'median', 'min', 'sum'].includes(args.type) && target.fieldType !== FieldType.Number) {
      throw refused('average, max, median, min and sum apply to number fields; use count, count_empty or count_non_empty.');
    }
    const existing = (await db.core.read('GetAllCalculations', RepeatedCalculationsPBSchema, DatabaseViewIdPBSchema, { value: db.view.id })).items.find(item => item.fieldId === target.id);
    if (!args.type && !existing) throw refused('That field has no calculation to remove.');
    const card = [row('Field', fieldLabel(target)), row('Calculation', args.type ? args.type.replaceAll('_', ' ') : 'Remove')];
    return { db, target, existing, ...approval(db, 'calculation', [target.id, existing?.id, args.type], card) };
  };
  const layoutScope = async (args: z.output<typeof layoutArgs>, signal: AbortSignal) => {
    const db = await open(signal, args.viewId, true);
    if (args.board && db.layout !== 'board') throw refused('board settings apply to board views.');
    if (args.calendar && db.layout !== 'calendar') throw refused('calendar settings apply to calendar views.');
    if (args.calendar?.dateFieldId && field(db, args.calendar.dateFieldId).fieldType !== FieldType.DateTime) throw refused('dateFieldId must be a date field.');
    const current = (await settings(db)).layoutSetting;
    const change = args.board ?? args.calendar!;
    const card = [row('Settings', Object.entries(change).map(([key, value]) =>
      `${key}: ${key === 'dateFieldId' ? fieldLabel(field(db, String(value))) : String(value)}`).join('\n'), { long: true })];
    return { db, current, ...approval(db, 'layout', [json(current), args.board, args.calendar], card) };
  };
  const csvFileName = (db: Db, name?: string) => {
    if (name) return name;
    const stem = (db.view.name || 'database').replace(/[\x00-\x1f\x7f<>:"/\\|?*‪-‮⁦-⁩]/gu, '-').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 120);
    const candidate = `${stem || 'database'}.csv`;
    return HyperBotFileName.safeParse(candidate).success ? candidate : 'database.csv';
  };
  const exportScope = async (args: z.output<typeof exportArgs>, signal: AbortSignal, botId?: string) => {
    if (!context.files) throw refused('Bot and project files folders are unavailable in this session.');
    if (!botId) throw refused('This export is not bound to a bot folder. Request the export again.');
    const db = await open(signal, args.viewId, false);
    let workspace = '';
    try { const current = await db.core.read('ReadCurrentWorkspace', WorkspacePBSchema); if (current.id === db.workspaceId) workspace = current.name; } catch { /* shown by ID */ }
    db.workspace = workspace ? hyperBotsCoreNamed(clip(workspace, 120), db.workspaceId) : `ID ${hyperBotsCoreVisible(db.workspaceId)}`;
    if (db.rows.length > EXPORT_ROWS || db.rows.length * db.fields.length > EXPORT_CELLS) {
      throw refused(`This view shows ${db.rows.length} rows × ${db.fields.length} fields; a bot exports up to ${EXPORT_ROWS} rows and ${EXPORT_CELLS} cells. Add a filter to the view first.`);
    }
    let resolved: Awaited<ReturnType<typeof hyperBotResolveFileScope>>;
    try { resolved = await hyperBotResolveFileScope(botId, { projectId: args.projectId, destination: args.destination }, undefined, context.files.resolveProject); }
    catch (error) { throw refused(error instanceof Error ? error.message : 'The files folder is unavailable.'); }
    const name = csvFileName(db, args.fileName);
    const view = await settings(db);
    const filters = filterLines(db, view.filters?.items ?? []);
    const sorts = (view.sorts?.items ?? []).map(sort => `${hyperBotsCoreVisible(clip(db.fields.find(item => item.id === sort.fieldId)?.name ?? sort.fieldId, 120))} ${sort.condition === SortConditionPB.Descending ? 'descending' : 'ascending'}`);
    const card = [row('Save as', `files/${hyperBotsCoreVisible(name)}`), row('Folder', resolved.destination),
      row('Rows', filters.length ? `The rows this view shows: only those matching its filters.\n${lines(filters, 'filters')}` : 'Every row (this view has no filters).', { long: true }),
      row('Order', sorts.length ? `Sorted by ${sorts.join(', then ')}` : 'The view’s row order'),
      row('Columns', `All ${plural(db.fields.length, 'field')} of the database, hidden ones included`)];
    return { db, botId, resolved, name, ...approval(db, 'export-csv', [botId, resolved.scope, name, json(view.filters?.items ?? []), json(view.sorts?.items ?? [])], card, resolved.destination) };
  };
  /** The view's rows (filtered and sorted as shown) as CSV text: a header of field names, then one line per row. */
  const csvOf = async (db: Db) => {
    const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
    const out = [db.fields.map(item => quote(item.name)).join(',')];
    const cells = await batched(db.rows, 4, async item => (await Promise.all(db.fields.map(target => cell(db, item.id, target.id)
      .catch(() => { throw new HyperBotsToolError('refused', 'HyperTask could not read every cell of the view, so nothing was saved.'); })))));
    // Related rows are written by name, read once per related database.
    const names = new Map<string, Map<string, string>>();
    for (const [index, target] of db.fields.entries()) {
      if (target.fieldType !== FieldType.Relation) continue;
      const databaseId = fromBinary(RelationTypeOptionPBSchema, target.typeOptionData).databaseId;
      const ids = [...new Set(cells.flatMap(rowCells => fromBinary(RelationCellDataPBSchema, rowCells[index]!.data).rowIds))];
      const known = names.get(target.id) ?? new Map<string, string>();
      for (let at = 0; databaseId && at < ids.length; at += 200) {
        const found = await db.core.read('GetRelatedRowDatas', RepeatedRelatedRowDataPBSchema, GetRelatedRowDataPBSchema, { databaseId, rowIds: ids.slice(at, at + 200) }).catch(() => null);
        for (const entry of found?.rows ?? []) known.set(entry.rowId, entry.name);
      }
      names.set(target.id, known);
    }
    for (const rowCells of cells) out.push(db.fields.map((target, index) => quote(hyperBotsDbCellCsv(target, rowCells[index] ?? null, names.get(target.id)))).join(','));
    return { csv: out.join('\r\n') + '\r\n', rows: cells.length };
  };

  // ---- reads -------------------------------------------------------------------------------------------------------

  const schema = async (db: Db) => {
    const [view, calculations, board] = await Promise.all([
      settings(db),
      db.core.read('GetAllCalculations', RepeatedCalculationsPBSchema, DatabaseViewIdPBSchema, { value: db.view.id }).then(result => result.items, () => []),
      db.layout === 'board' ? groups(db).then(result => result.items) : Promise.resolve([] as GroupPB[]),
    ]);
    const fieldSettings = new Map((view.fieldSettings?.items ?? []).map(item => [item.fieldId, item]));
    const name = (id: string) => db.fields.find(item => item.id === id)?.name ?? null;
    return {
      viewId: db.view.id, name: clip(db.view.name), layout: db.layout, path: db.path, databaseId: db.databaseId, rowCount: db.rows.length,
      ...(db.view.oneOfIsLocked.value === true && { locked: true }),
      fields: db.fields.slice(0, 100).map(item => {
        const shown = fieldSettings.get(item.id);
        return {
          id: item.id, name: clip(item.name), type: hyperBotsDbKind(item), ...(item.isPrimary && { primary: true }), ...hyperBotsDbFormat(item),
          ...(shown && { visibility: shown.visibility === FieldVisibility.AlwaysHidden ? 'hidden' : shown.visibility === FieldVisibility.HideWhenEmpty ? 'hide_when_empty' : 'shown', width: shown.width, ...(shown.wrapCellContent && { wrap: true }) }),
        };
      }),
      filters: hyperBotsDbFilterTree(view.filters?.items ?? [], db.fields),
      sorts: (view.sorts?.items ?? []).map(sort => ({ id: sort.id, fieldId: sort.fieldId, field: name(sort.fieldId), direction: sort.condition === SortConditionPB.Descending ? 'desc' : 'asc' })),
      ...(view.groupSettings?.items[0] && { groupBy: { fieldId: view.groupSettings.items[0].fieldId, field: name(view.groupSettings.items[0].fieldId) } }),
      ...(board.length && { groups: board.slice(0, 100).map(group => ({ id: group.groupId, name: clip(groupName(db, group), 100), rows: group.rows.length, ...(!group.isVisible && { hidden: true }), ...(group.isDefault && { default: true }) })) }),
      calculations: calculations.map(item => ({ id: item.id, fieldId: item.fieldId, field: name(item.fieldId), type: CALCULATIONS.find(key => CALCULATION_TYPE[key] === item.calculationType), value: item.value })),
      ...(layoutSettings(view) && { layoutSettings: layoutSettings(view) }),
      ...(db.layout === 'gantt' && { gantt: hyperTaskViewExtra(db.view)?.hyper_gantt ?? null }),
    };
  };
  const layoutSettings = (view: DatabaseViewSettingPB) => {
    const value = view.layoutSetting;
    if (value?.oneOfBoard.case === 'board') return { board: { hideUngroupedColumn: value.oneOfBoard.value.hideUngroupedColumn, collapseHiddenGroups: value.oneOfBoard.value.collapseHiddenGroups } };
    if (value?.oneOfCalendar.case === 'calendar') {
      const calendar = value.oneOfCalendar.value;
      return { calendar: { dateFieldId: calendar.fieldId, layout: ['month', 'week', 'day'][calendar.layoutTy] ?? 'month', firstDayOfWeek: calendar.firstDayOfWeek, showWeekends: calendar.showWeekends, showWeekNumbers: calendar.showWeekNumbers } };
    }
    return undefined;
  };
  const readCells = async (db: Db, id: string, fields: readonly FieldPB[]) => {
    const cells = await Promise.all(fields.map(item => cell(db, id, item.id).catch(() => null)));
    return cells.map((value, index) => ({ field: fields[index]!, cell: value as CellPB | null }));
  };
  /**
   * A value shortened to `budget` serialized characters: lists keep their first entries, text its start; `shown` and
   * `total` say what was left out. Values that fit come back unchanged.
   */
  const fitValue = (value: unknown, budget: number): { value: unknown; truncated?: { shown: number; total: number } } => {
    if (size(value) <= budget) return { value };
    if (Array.isArray(value)) {
      let count = value.length;
      while (count > 0 && size(value.slice(0, count)) > budget) count = Math.floor(count * 0.75);
      return { value: value.slice(0, count), truncated: { shown: count, total: value.length } };
    }
    if (typeof value === 'string') return { value: value.slice(0, Math.max(0, Math.floor(budget / 2))), truncated: { shown: Math.floor(budget / 2), total: value.length } };
    return { value: null, truncated: { shown: 0, total: 1 } };
  };

  // ---- tools -------------------------------------------------------------------------------------------------------

  const verify = <S extends { fingerprint: string }>(found: S, approved?: string | null) => { hyperBotsCoreVerify(approved, found.fingerprint); return found; };
  const bindWith = <A>(scope: (args: A, signal: AbortSignal) => Promise<{ binding: HyperBotsBinding }>) => ({ bind: async (args: A, signal: AbortSignal) => (await scope(args, signal)).binding });

  return [
    hyperBotsCoreTool('hypertask_db_get_schema', schemaArgs,
      'Read a database view’s structure: fields (IDs, types, select options, formats, visibility, width), filters, sorts, grouping and board columns, calculations, board/calendar settings and row count.',
      () => 'Read database structure',
      async (args, signal, approved) => schema(await verifiedRead(signal, args.viewId, approved)),
      { bind: bindRead }),
    hyperBotsCoreTool('hypertask_db_list_rows', listArgs,
      'List a database view’s rows in the view’s order (after its filters), with readable cell values keyed by field ID (empty cells omitted). Paged: pass nextOffset as offset.',
      args => args.query ? `Find database rows matching “${args.query}”` : 'List database rows',
      async (args, signal, approved) => {
        const db = await verifiedRead(signal, args.viewId, approved);
        const fields = args.fieldIds ? args.fieldIds.map(id => field(db, id)) : db.fields.slice(0, 30);
        let rows = db.rows;
        if (args.query) {
          // The whole title is searched; only what is shown is shortened.
          const query = hyperBotsDbFold(args.query);
          const scanned = rows.slice(0, 2000);
          const names = await titles(db, scanned.map(item => item.id));
          rows = scanned.filter(item => hyperBotsDbFold(names.get(item.id) ?? '').includes(query));
        }
        const offset = args.offset ?? 0;
        const page = rows.slice(offset, offset + (args.limit ?? 20));
        const read = await batched(page, 2, async item => {
          const cells = await readCells(db, item.id, fields);
          const values = Object.fromEntries(cells.flatMap(({ field: target, cell: value }) => {
            const out = value ? hyperBotsDbCellValue(target, value) : null;
            return out === null || out === false ? [] : [[target.id, json(out)]];
          }));
          return { id: item.id, ...(item.oneOfIcon.value && { icon: item.oneOfIcon.value }), cells: values as Record<string, unknown> };
        });
        const header = { total: rows.length, offset, fields: fields.map(item => ({ id: item.id, name: clip(item.name, 100), type: hyperBotsDbKind(item) })),
          ...(args.query && db.rows.length > 2000 && { note: 'Only the first 2000 rows were searched.' }) };
        // Rows are added while they fit; a row too wide on its own keeps its first cells and names the rest.
        let left = BUDGET - size(header) - 600;
        const out: { id: string; icon?: string; cells: Record<string, unknown>; omittedFieldIds?: string[] }[] = [];
        for (const item of read) {
          const cost = size(item) + 1;
          if (cost <= left) { out.push(item); left -= cost; continue; }
          if (out.length) break;
          const kept: Record<string, unknown> = {};
          const omitted: string[] = [];
          let room = left - size({ id: item.id, icon: item.icon, cells: {}, omittedFieldIds: Object.keys(item.cells) });
          for (const [id, value] of Object.entries(item.cells)) {
            const cost = id.length + size(value) + 4;
            if (cost <= room) { kept[id] = value; room -= cost; } else omitted.push(id);
          }
          out.push({ ...item, cells: kept, omittedFieldIds: omitted });
          break;
        }
        const wide = out.find(item => item.omittedFieldIds?.length);
        return {
          ...header, rows: out, ...(offset + out.length < rows.length && { nextOffset: offset + out.length }),
          ...((out.length < page.length || wide) && { truncated: [
            out.length < page.length && `Only ${out.length} of ${page.length} rows fit in one result; continue with nextOffset.`,
            wide && `Row ${wide.id} is too wide for one result: the cells of omittedFieldIds were left out. Read them with hypertask_db_get_row (fieldIds).`,
          ].filter(Boolean).join(' ') }),
        };
      }, { bind: bindRead }),
    hyperBotsCoreTool('hypertask_db_get_row', getRowArgs,
      'Read one row: cells with full values (select option IDs, checklist item IDs and states, date ranges, related row names) and its icon. Wide rows are paged: pass nextOffset as offset, or pick fieldIds.',
      () => 'Read a database row',
      async (args, signal, approved) => {
        const db = await verifiedRead(signal, args.viewId, approved);
        await needRow(db, args.rowId);
        const fields = args.fieldIds ? args.fieldIds.map(id => field(db, id)) : db.fields;
        const meta = await db.core.read('GetRowMeta', RowMetaPBSchema, DatabaseViewRowIdPBSchema, { viewId: db.view.id, rowId: args.rowId }).catch(() => null);
        const offset = args.offset ?? 0, limit = args.limit ?? 100;
        const fullTitle = await title(db, args.rowId);
        const head = { id: args.rowId, title: clip(fullTitle, 1_000), ...(meta?.oneOfIcon.value && { icon: meta.oneOfIcon.value }),
          ...(meta?.oneOfIsDocumentEmpty.case === 'isDocumentEmpty' && { hasNotes: !meta.oneOfIsDocumentEmpty.value }) };
        const budget = BUDGET - size(head) - 600;
        const read = await readCells(db, args.rowId, fields.slice(offset, offset + limit));
        const cells = await batched(read, 10, async ({ field: target, cell: value }) => {
          let out = value ? hyperBotsDbCellValue(target, value, true) : null;
          if (target.fieldType === FieldType.Relation && Array.isArray(out) && out.length) {
            const databaseId = fromBinary(RelationTypeOptionPBSchema, target.typeOptionData).databaseId;
            const related = await db.core.read('GetRelatedRowDatas', RepeatedRelatedRowDataPBSchema, GetRelatedRowDataPBSchema, { databaseId, rowIds: out as string[] }).catch(() => null);
            out = (out as string[]).map(id => ({ id, name: clip(related?.rows.find(item => item.rowId === id)?.name ?? '', 100) }));
          }
          // One cell never fills the result on its own: a longer value keeps its start and says what was left out.
          const fitted = fitValue(json(out), Math.floor(budget * 0.8));
          return { fieldId: target.id, name: clip(target.name, 100), type: hyperBotsDbKind(target), value: fitted.value, ...(fitted.truncated && { truncated: fitted.truncated }) };
        });
        // Paged like hyperBotsCoreSlice: offset counts fields, and nextOffset is offset + the cells returned.
        const { items } = hyperBotsCoreSlice(cells, 0, limit, budget);
        const next = offset + items.length < fields.length ? offset + items.length : undefined;
        return { ...head, totalFields: fields.length, offset, cells: items, ...(next !== undefined && { nextOffset: next }),
          ...(items.length < cells.length && { note: `Only ${items.length} of ${cells.length} fields fit in one result; continue with nextOffset.` }) };
      }, { bind: bindRead }),
    hyperBotsCoreTool('hypertask_db_create_rows', createArgs,
      'Create up to 20 rows with a title and optional cell values (unknown select names become options). Board: groupId picks the column.',
      args => args.rows.length === 1 ? `Create a database row${args.rows[0]!.title ? ` “⁨${clip(args.rows[0]!.title, 80)}⁩”` : ''}` : `Create ${args.rows.length} database rows`,
      (args, signal, approved) => serial(async () => {
        const { db, rows } = verify(await createScope(args, signal), approved);
        const progress = newProgress();
        const created: Created = new Map();
        let previous = args.afterRowId;
        for (const [index, item] of rows.entries()) {
          const position = previous ? { position: OrderObjectPositionTypePB.After, oneOfObjectId: { case: 'objectId' as const, value: previous } }
            : { position: args.position === 'start' ? OrderObjectPositionTypePB.Start : OrderObjectPositionTypePB.End };
          let meta: RowMetaPB;
          try {
            meta = await sendFor(db, 'CreateRow', RowMetaPBSchema, CreateRowPayloadPBSchema, {
              viewId: db.view.id, rowPosition: position, data: item.title && db.primary ? { [db.primary.id]: item.title } : {},
              ...(item.groupId && { oneOfGroupId: { case: 'groupId' as const, value: item.groupId } }),
            });
          } catch (error) { stopped(error, progress, { step: 'create row', row: index + 1, title: clip(item.title ?? '', 100) }); }
          if (!meta.id) stopped(new HyperBotsToolError('transport', 'HyperTask created a row without returning its ID.'), progress, { step: 'create row', row: index + 1 });
          progress.createdRows.push({ rowId: meta.id, title: clip(item.title ?? '', 100) });
          for (const entry of item.planned) {
            try { await applyCell(db, meta.id, entry, progress, created); }
            catch (error) { stopped(error, progress, { step: 'set cell', rowId: meta.id, fieldId: entry.field.id }); }
          }
          if (args.position === 'start' || args.afterRowId) previous = meta.id;
        }
        return { viewId: db.view.id, created: progress.createdRows, ...(progress.createdOptions.length && { createdOptions: progress.createdOptions }) };
      }), bindWith(createScope)),
    hyperBotsCoreTool('hypertask_db_update_cells', cellsArgs,
      'Change up to 50 cells (any field type) in one call. Unknown select option names become new options.',
      args => `Edit ${plural(args.updates.length, 'database cell')}`,
      (args, signal, approved) => serial(async () => {
        const { db, planned } = verify(await cellsScope(args, signal), approved);
        const progress = newProgress();
        const created: Created = new Map();
        for (const item of planned) {
          try { await applyCell(db, item.rowId, item, progress, created); }
          catch (error) { stopped(error, progress, { step: 'set cell', rowId: item.rowId, fieldId: item.field.id }); }
        }
        return { viewId: db.view.id, updated: progress.confirmedCells.length, ...(progress.createdOptions.length && { createdOptions: progress.createdOptions }) };
      }), bindWith(cellsScope)),
    hyperBotsCoreTool('hypertask_db_duplicate_row', rowArgs,
      'Duplicate a row with its cell values.',
      () => 'Duplicate a database row',
      (args, signal, approved) => serial(async () => {
        const { db } = verify(await duplicateRowScope(args, signal), approved);
        // The core answers with the copy's row meta. An older core answers with nothing (an empty RowMetaPB): then the
        // copy is the row of the view that was not there before, next to the original.
        const meta = await sendFor(db, 'DuplicateRow', RowMetaPBSchema, DatabaseViewRowIdPBSchema, { viewId: db.view.id, rowId: args.rowId });
        if (meta.id && meta.id !== args.rowId) return { viewId: db.view.id, duplicated: args.rowId, rowId: meta.id };
        const before = new Set(db.rows.map(item => item.id));
        const after = (await db.core.read('GetDatabase', DatabasePBSchema, DatabaseViewIdPBSchema, { value: db.view.id }).catch(() => null))?.rows ?? [];
        const fresh = after.filter(item => !before.has(item.id));
        const at = after.findIndex(item => item.id === args.rowId);
        const copy = fresh.length === 1 ? fresh[0] : fresh.find(item => after[at + 1]?.id === item.id);
        return { viewId: db.view.id, duplicated: args.rowId, rowId: copy?.id ?? null,
          ...(!copy && { note: 'The row was duplicated, but the copy is not among the rows this view shows (its filters may hide it). List the rows in a view without filters to find it.' }) };
      }), bindWith(duplicateRowScope)),
    hyperBotsCoreTool('hypertask_db_move_row', moveRowArgs,
      'Move a row to another row’s position (not while the view has sorts), or a board card to another column (toGroupId, optionally at toRowId).',
      args => args.toGroupId ? 'Move a card to another board column' : 'Move a database row',
      (args, signal, approved) => serial(async () => {
        const { db, fromGroupId } = verify(await moveRowScope(args, signal), approved);
        if (args.toGroupId !== undefined) {
          await send(db, 'MoveGroupRow', MoveGroupRowPayloadPBSchema, { viewId: db.view.id, fromRowId: args.rowId, fromGroupId: fromGroupId!, toGroupId: args.toGroupId,
            ...(args.toRowId && { oneOfToRowId: { case: 'toRowId' as const, value: args.toRowId } }) });
        } else {
          await send(db, 'MoveRow', MoveRowPayloadPBSchema, { viewId: db.view.id, fromRowId: args.rowId, toRowId: args.toRowId! });
        }
        return { viewId: db.view.id, moved: args.rowId, ...(args.toGroupId && { groupId: args.toGroupId }), ...(args.toRowId && { toRowId: args.toRowId }) };
      }), bindWith(moveRowScope)),
    hyperBotsCoreTool('hypertask_db_delete_rows', deleteRowsArgs,
      'Permanently delete up to 50 rows from the database (every view). Only when the owner asks to delete them.',
      args => `Delete ${plural(args.rowIds.length, 'database row')}`,
      (args, signal, approved) => serial(async () => {
        const { db, ids } = verify(await deleteRowsScope(args, signal), approved);
        await send(db, 'DeleteRows', RepeatedRowIdPBSchema, { viewId: db.view.id, rowIds: ids });
        return { viewId: db.view.id, deleted: ids };
      }), bindWith(deleteRowsScope)),
    hyperBotsCoreTool('hypertask_db_create_field', createFieldArgs,
      `Add a field. Types: ${HYPER_BOTS_DB_CREATABLE.join(', ')} (people holds @mentions). Optional select options, formats, relatedViewId for relation, afterFieldId for position.`,
      args => `Create ${kindLabel(args.type)} field “⁨${clip(args.name, 80)}⁩”`,
      (args, signal, approved) => serial(async () => {
        const { db, related } = verify(await createFieldScope(args, signal), approved);
        const fieldType = HYPER_BOTS_DB_FIELD_TYPE[args.type];
        const created = await sendFor(db, 'CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, {
          viewId: db.view.id, fieldType, oneOfFieldName: { case: 'fieldName', value: args.name },
          ...(related && { oneOfTypeOptionData: { case: 'typeOptionData' as const, value: toBinary(RelationTypeOptionPBSchema, create(RelationTypeOptionPBSchema, { databaseId: related.databaseId })) } }),
          ...(args.afterFieldId && { fieldPosition: { position: OrderObjectPositionTypePB.After, oneOfObjectId: { case: 'objectId' as const, value: args.afterFieldId } } }),
        });
        if (!created.id) throw new HyperBotsToolError('transport', 'HyperTask created a field without returning its ID. Read the schema before retrying.');
        const progress = newProgress();
        progress.confirmedSteps.push(`created field ${created.id}`);
        const typeOption = patchFormats(created, args);
        await steps(progress, [
          // The core drops CreateField's icon; UpdateField stores it (as the renderer's People field does).
          ...(args.type === 'people' ? [['people icon', () => send(db, 'UpdateField', FieldChangesetPBSchema, { viewId: db.view.id, fieldId: created.id, oneOfIcon: { case: 'icon', value: HyperPeopleFieldIcon } })] as [string, () => Promise<unknown>]] : []),
          ...(typeOption ? [['format', () => send(db, 'UpdateFieldTypeOption', TypeOptionChangesetPBSchema, { viewId: db.view.id, fieldId: created.id, typeOptionData: typeOption })] as [string, () => Promise<unknown>]] : []),
          ...(args.options?.length ? [['options', async () => {
            const options: SelectOptionPB[] = [];
            for (const option of args.options!) options.push(await newOption(db, created, option.name, option.color));
            await writeOptions(db, created, options);
          }] as [string, () => Promise<unknown>]] : []),
        ]);
        return { viewId: db.view.id, fieldId: created.id, name: args.name, type: args.type };
      }), bindWith(createFieldScope)),
    hyperBotsCoreTool('hypertask_db_update_field', updateFieldArgs,
      'Rename a field or change its number, date or time format.',
      args => args.name !== undefined ? `Rename a field to “⁨${clip(args.name, 80)}⁩”` : 'Change a field’s format',
      (args, signal, approved) => serial(async () => {
        const { db, target } = verify(await updateFieldScope(args, signal), approved);
        const typeOption = patchFormats(target, args);
        const progress = newProgress();
        await steps(progress, [
          ...(args.name !== undefined ? [['rename', () => send(db, 'UpdateField', FieldChangesetPBSchema, { viewId: db.view.id, fieldId: target.id, oneOfName: { case: 'name', value: args.name! } })] as [string, () => Promise<unknown>]] : []),
          ...(typeOption ? [['format', () => send(db, 'UpdateFieldTypeOption', TypeOptionChangesetPBSchema, { viewId: db.view.id, fieldId: target.id, typeOptionData: typeOption })] as [string, () => Promise<unknown>]] : []),
        ]);
        return { viewId: db.view.id, fieldId: target.id, name: args.name ?? target.name, ...hyperBotsDbFormat({ ...target, ...(typeOption && { typeOptionData: typeOption }) }) };
      }), bindWith(updateFieldScope)),
    hyperBotsCoreTool('hypertask_db_change_field_type', changeTypeArgs,
      'Convert a field to another type. Values that do not fit the new type are lost. Not for the title field.',
      args => `Change a field’s type to ${kindLabel(args.type)}`,
      (args, signal, approved) => serial(async () => {
        const { db, target } = verify(await changeTypeScope(args, signal), approved);
        const fieldType = HYPER_BOTS_DB_FIELD_TYPE[args.type];
        const people = args.type === 'people';
        await steps(newProgress(), [
          ...(fieldType !== target.fieldType ? [['type', () => send(db, 'UpdateFieldType', UpdateFieldTypePayloadPBSchema, { viewId: db.view.id, fieldId: target.id, fieldType })] as [string, () => Promise<unknown>]] : []),
          ...(people || hyperIsPeopleField(target) ? [['people icon', () => send(db, 'UpdateField', FieldChangesetPBSchema, { viewId: db.view.id, fieldId: target.id, oneOfIcon: { case: 'icon', value: people ? HyperPeopleFieldIcon : '' } })] as [string, () => Promise<unknown>]] : []),
        ]);
        return { viewId: db.view.id, fieldId: target.id, type: args.type };
      }), bindWith(changeTypeScope)),
    hyperBotsCoreTool('hypertask_db_duplicate_field', fieldArgs,
      'Duplicate a field with its values.',
      () => 'Duplicate a database field',
      (args, signal, approved) => serial(async () => {
        const { db, target } = verify(await duplicateFieldScope(args, signal), approved);
        await send(db, 'DuplicateField', DuplicateFieldPayloadPBSchema, { viewId: db.view.id, fieldId: target.id });
        const after = await db.core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, { viewId: db.view.id }).catch(() => null);
        const copy = after?.items.find(item => !db.fields.some(known => known.id === item.id));
        return { viewId: db.view.id, duplicated: target.id, fieldId: copy?.id ?? null, ...(copy && { name: copy.name }) };
      }), bindWith(duplicateFieldScope)),
    hyperBotsCoreTool('hypertask_db_move_field', moveFieldArgs,
      'Reorder a field: it takes the position of toFieldId.',
      () => 'Reorder a database field',
      (args, signal, approved) => serial(async () => {
        const { db, target, to } = verify(await moveFieldScope(args, signal), approved);
        await send(db, 'MoveField', MoveFieldPayloadPBSchema, { viewId: db.view.id, fromFieldId: target.id, toFieldId: to.id });
        return { viewId: db.view.id, moved: target.id, toFieldId: to.id };
      }), bindWith(moveFieldScope)),
    hyperBotsCoreTool('hypertask_db_delete_field', fieldArgs,
      'Permanently delete a field and its values from every view. Not the title field. Only when the owner asks.',
      () => 'Delete a database field',
      (args, signal, approved) => serial(async () => {
        const { db, target } = verify(await deleteFieldScope(args, signal), approved);
        await send(db, 'DeleteField', DeleteFieldPayloadPBSchema, { viewId: db.view.id, fieldId: target.id });
        return { viewId: db.view.id, deleted: target.id, name: target.name };
      }), bindWith(deleteFieldScope)),
    hyperBotsCoreTool('hypertask_db_set_field_settings', fieldSettingsArgs,
      'Show or hide fields in this view (shown, hide_when_empty, hidden), and set column width (50–1000) or text wrap.',
      args => `Change ${plural(args.fields.length, 'field')} in a view`,
      (args, signal, approved) => serial(async () => {
        const { db, entries } = verify(await fieldSettingsScope(args, signal), approved);
        await steps(newProgress(), entries.map(entry => [`field ${entry.target.id}`, () => send(db, 'UpdateFieldSettings', FieldSettingsChangesetPBSchema, { viewId: db.view.id, fieldId: entry.target.id,
          ...(entry.visibility && { oneOfVisibility: { case: 'visibility' as const, value: VISIBILITY[entry.visibility] } }),
          ...(entry.width !== undefined && { oneOfWidth: { case: 'width' as const, value: entry.width } }),
          ...(entry.wrap !== undefined && { oneOfWrapCellContent: { case: 'wrapCellContent' as const, value: entry.wrap } }) })]));
        return { viewId: db.view.id, updated: entries.map(entry => entry.target.id) };
      }), bindWith(fieldSettingsScope)),
    hyperBotsCoreTool('hypertask_db_update_select_options', optionsArgs,
      `Add select options, or rename or recolor existing ones (colors: ${HYPER_BOTS_DB_COLORS.join(', ')}).`,
      () => 'Change select options',
      (args, signal, approved) => serial(async () => {
        const { db, target } = verify(await optionsScope(args, signal), approved);
        const options = hyperBotsDbOptions(target).map(option => {
          const change = args.update?.find(entry => entry.id === option.id);
          return change ? { ...option, ...(change.name !== undefined && { name: change.name }), ...(change.color && { color: hyperBotsDbColorValue(change.color) }) } : option;
        });
        for (const entry of args.add ?? []) options.push(await newOption(db, target, entry.name, entry.color));
        await writeOptions(db, target, options);
        return { viewId: db.view.id, fieldId: target.id, options: options.map(option => ({ id: option.id, name: option.name, color: hyperBotsDbColor(option.color) })) };
      }), bindWith(optionsScope)),
    hyperBotsCoreTool('hypertask_db_delete_select_options', deleteOptionsArgs,
      'Delete select options; cells using them lose them. Only when the owner asks.',
      args => `Delete ${plural(args.optionIds.length, 'select option')}`,
      (args, signal, approved) => serial(async () => {
        const { db, target, doomed } = verify(await deleteOptionsScope(args, signal), approved);
        // Schema only: cells keep option IDs the field no longer has, which every view reads as not selected. (The core's
        // DeleteSelectOption also edits one row's cell and fails without one, after the options are already gone.)
        await writeOptions(db, target, hyperBotsDbOptions(target).filter(option => !doomed.some(item => item.id === option.id)));
        return { viewId: db.view.id, fieldId: target.id, deleted: doomed.map(option => ({ id: option.id, name: option.name })) };
      }), bindWith(deleteOptionsScope)),
    hyperBotsCoreTool('hypertask_db_update_filters', filtersArgs,
      'Add, change or remove this view’s filters, or make an and/or group match all or any. Conditions — text: is, is_not, contains, does_not_contain, starts_with, ends_with; ' +
      'number/time: equals, not_equals, greater_than, less_than, greater_or_equal, less_or_equal; select: is, is_not, contains, does_not_contain; checkbox: is_checked, is_unchecked; ' +
      'checklist: is_complete, is_incomplete; date: starts_on/before/after/on_or_before/on_or_after/between, ends_… (same), start_is_empty, end_is_empty; most types: is_empty, is_not_empty.',
      args => `Change ${plural(args.changes.length, 'view filter')}`,
      (args, signal, approved) => serial(async () => {
        const { db, steps: changes } = verify(await filtersScope(args, signal), approved);
        await steps(newProgress(), changes.map((step, index) => {
          const { change } = step;
          const payload = change.action === 'add' ? { oneOfInsertFilter: { case: 'insertFilter' as const, value: { data: step.criterion!.data, ...(change.parentFilterId && { oneOfParentFilterId: { case: 'parentFilterId' as const, value: change.parentFilterId } }) } } }
            : change.action === 'update' ? { oneOfUpdateFilterData: { case: 'updateFilterData' as const, value: { filterId: change.filterId, data: step.criterion!.data } } }
              : change.action === 'set_group_type' ? { oneOfUpdateFilterType: { case: 'updateFilterType' as const, value: { filterId: change.filterId, filterType: change.type === 'or' ? FilterType.Or : FilterType.And } } }
                : { oneOfDeleteFilter: { case: 'deleteFilter' as const, value: { filterId: change.filterId } } };
          return [`change ${index + 1} (${change.action})`, () => send(db, 'UpdateDatabaseSetting', DatabaseSettingChangesetPBSchema, { viewId: db.view.id, ...payload })] as [string, () => Promise<unknown>];
        }));
        const after = await settings(db).catch(() => null);
        return { viewId: db.view.id, changed: changes.length, ...(after && { filters: hyperBotsDbFilterTree(after.filters?.items ?? [], db.fields) }) };
      }), bindWith(filtersScope)),
    hyperBotsCoreTool('hypertask_db_update_sorts', sortsArgs,
      'Sort this view by fields (set adds or changes a field’s sort), remove or reorder sorts, or clear them all.',
      args => `Change ${plural(args.changes.length, 'view sort')}`,
      (args, signal, approved) => serial(async () => {
        const { db, steps: changes } = verify(await sortsScope(args, signal), approved);
        await steps(newProgress(), changes.map(({ change }, index) => [`change ${index + 1} (${change.action})`, async () => {
          if (change.action === 'clear') return send(db, 'DeleteAllSorts', DatabaseViewIdPBSchema, { value: db.view.id });
          if (change.action === 'set') {
            const existing = (await settings(db)).sorts?.items.find(sort => sort.fieldId === change.fieldId);
            return send(db, 'UpdateDatabaseSetting', DatabaseSettingChangesetPBSchema, { viewId: db.view.id, oneOfUpdateSort: { case: 'updateSort', value: {
              viewId: db.view.id, fieldId: change.fieldId, condition: change.direction === 'desc' ? SortConditionPB.Descending : SortConditionPB.Ascending,
              ...(existing && { oneOfSortId: { case: 'sortId' as const, value: existing.id } }) } } });
          }
          return send(db, 'UpdateDatabaseSetting', DatabaseSettingChangesetPBSchema, change.action === 'remove'
            ? { viewId: db.view.id, oneOfDeleteSort: { case: 'deleteSort', value: { viewId: db.view.id, sortId: change.sortId } } }
            : { viewId: db.view.id, oneOfReorderSort: { case: 'reorderSort', value: { viewId: db.view.id, fromSortId: change.sortId, toSortId: change.toSortId } } });
        }] as [string, () => Promise<unknown>]));
        const sorts = (await settings(db).catch(() => null))?.sorts?.items ?? [];
        return { viewId: db.view.id, sorts: sorts.map(sort => ({ id: sort.id, fieldId: sort.fieldId, direction: sort.condition === SortConditionPB.Descending ? 'desc' : 'asc' })) };
      }), bindWith(sortsScope)),
    hyperBotsCoreTool('hypertask_db_set_group_by', fieldArgs,
      'Group a board’s cards into columns by a single_select or checkbox field. Boards always have a grouping; it cannot be removed.',
      () => 'Change how a board is grouped',
      (args, signal, approved) => serial(async () => {
        const { db, target } = verify(await groupScope(args, signal), approved);
        await send(db, 'SetGroupByField', GroupByFieldPayloadPBSchema, { viewId: db.view.id, fieldId: target.id, settingContent: new Uint8Array() });
        return { viewId: db.view.id, groupBy: target.id };
      }), bindWith(groupScope)),
    hyperBotsCoreTool('hypertask_db_set_calculation', calculationArgs,
      'Set the calculation shown under a field (count, count_empty, count_non_empty; for numbers also sum, average, median, min, max), or remove it with null.',
      args => args.type ? 'Set a field calculation' : 'Remove a field calculation',
      (args, signal, approved) => serial(async () => {
        const { db, target, existing } = verify(await calculationScope(args, signal), approved);
        if (!args.type) await send(db, 'RemoveCalculation', RemoveCalculationChangesetPBSchema, { viewId: db.view.id, fieldId: target.id, calculationId: existing!.id });
        else await send(db, 'UpdateCalculation', UpdateCalculationChangesetPBSchema, { viewId: db.view.id, fieldId: target.id, calculationType: CALCULATION_TYPE[args.type],
          ...(existing && { oneOfCalculationId: { case: 'calculationId' as const, value: existing.id } }) });
        return { viewId: db.view.id, fieldId: target.id, calculation: args.type };
      }), bindWith(calculationScope)),
    hyperBotsCoreTool('hypertask_db_set_layout', layoutArgs,
      'Change board settings (hide the ungrouped column, collapse hidden columns) or calendar settings (date field, month/week/day, first day of week, weekends, week numbers).',
      args => args.board ? 'Change board settings' : 'Change calendar settings',
      (args, signal, approved) => serial(async () => {
        const { db, current } = verify(await layoutScope(args, signal), approved);
        if (args.board) {
          const base = current?.oneOfBoard.case === 'board' ? current.oneOfBoard.value : create(BoardLayoutSettingPBSchema);
          const value = create(BoardLayoutSettingPBSchema, { hideUngroupedColumn: args.board.hideUngroupedColumn ?? base.hideUngroupedColumn, collapseHiddenGroups: args.board.collapseHiddenGroups ?? base.collapseHiddenGroups });
          await send(db, 'SetLayoutSetting', LayoutSettingChangesetPBSchema, { viewId: db.view.id, layoutType: dbLayout(db.layout), oneOfBoard: { case: 'board', value } });
          return { viewId: db.view.id, board: { hideUngroupedColumn: value.hideUngroupedColumn, collapseHiddenGroups: value.collapseHiddenGroups } };
        }
        const base = current?.oneOfCalendar.case === 'calendar' ? current.oneOfCalendar.value : create(CalendarLayoutSettingPBSchema, { showWeekends: true });
        const change = args.calendar!;
        const value = create(CalendarLayoutSettingPBSchema, {
          fieldId: change.dateFieldId ?? base.fieldId, layoutTy: change.layout ? { month: CalendarLayoutPB.MonthLayout, week: CalendarLayoutPB.WeekLayout, day: CalendarLayoutPB.DayLayout }[change.layout] : base.layoutTy,
          firstDayOfWeek: change.firstDayOfWeek ?? base.firstDayOfWeek, showWeekends: change.showWeekends ?? base.showWeekends, showWeekNumbers: change.showWeekNumbers ?? base.showWeekNumbers,
        });
        await send(db, 'SetLayoutSetting', LayoutSettingChangesetPBSchema, { viewId: db.view.id, layoutType: DatabaseLayoutPB.Calendar, oneOfCalendar: { case: 'calendar', value } });
        return { viewId: db.view.id, calendar: { dateFieldId: value.fieldId, layout: ['month', 'week', 'day'][value.layoutTy], firstDayOfWeek: value.firstDayOfWeek, showWeekends: value.showWeekends, showWeekNumbers: value.showWeekNumbers } };
      }), bindWith(layoutScope)),
    hyperBotsCoreTool('hypertask_db_export_csv', exportArgs,
      'Export the rows a database view shows (after its filters, in its order) as a CSV file into your bot folder, or a project’s files folder (destination "project" with projectId from hypertask_list_projects).',
      args => `Export a database to ${args.fileName ?? 'CSV'}`,
      (args, signal, approved, options) => serial(async () => {
        // The runtime passes the bot whose folder the owner approved; its ID is part of the fingerprint.
        const { db, botId, resolved, name } = verify(await exportScope(args, signal, options?.botId), approved);
        const files = context.files!;
        const { csv, rows } = await csvOf(db);
        let safe: string;
        try { safe = hyperBotSafeCsv(csv); } catch { throw refused('The CSV could not be checked, so nothing was saved.'); }
        await hyperBotConfirmScope(resolved, files.resolveProject);
        // Account and workspace last: nothing is awaited between this check and the save.
        await db.core.pin();
        signal.throwIfAborted();
        options?.beforeFileWrite?.();
        let saved;
        try { saved = files.workspace.createInScope(resolved.scope, name, Buffer.from(safe, 'utf8'), 'text', { botId, projectName: resolved.project?.name }); }
        catch (error) { throw refused(`The CSV could not be saved: ${error instanceof Error ? error.message : 'unknown error'}`); }
        return { viewId: db.view.id, file: { name: saved.name, size: saved.size, folder: resolved.destination, ...(saved.projectId && { projectId: saved.projectId }) },
          rows, fields: db.fields.length, scope: 'The rows this view shows, after its filters, in its order; every field.' };
      }), { bind: async (args, signal, botId) => {
        const { binding, resolved } = await exportScope(args, signal, botId);
        return resolved.scope.kind === 'project' ? { ...binding, projectWrite: true } : binding;
      } }),
  ];
};
