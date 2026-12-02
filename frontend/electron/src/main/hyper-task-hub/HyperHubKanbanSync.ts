import { HYPER_HUB_ORIGIN_FIELD_NAME, HYPER_HUB_PROJECT_ASSIGNMENT_FIELD_NAME, HYPER_HUB_SOURCE_LINK_FIELD_NAME, hyperMatchesHubSyncField } from '@shared/HyperHubSyncFields';
import { hyperClipProjectName, hyperProjectColor } from '@shared/HyperGeneralAggregation';
import { hyperProjectForView } from '@shared/HyperGeneralProject';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { TZDate } from '@date-fns/tz';
import type { HyperHubDate, HyperHubOpenTarget, HyperHubTaskView } from '@shared/HyperTaskHub';
import { hyperIsGeneralKanban } from '@shared/HyperTaskView';
import { CellChangesetPBSchema, CellIdPBSchema, CellPBSchema, CreateSelectOptionPayloadPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { DatabasePBSchema, DatabaseViewIdPBSchema } from '@shared/protobuf/hyper-database2/database_entities_pb';
import { DateCellChangesetPBSchema, DateCellDataPBSchema } from '@shared/protobuf/hyper-database2/date_entities_pb';
import { CreateFieldPayloadPBSchema, FieldPBSchema, FieldType, GetFieldPayloadPBSchema, RepeatedFieldPBSchema, TypeOptionChangesetPBSchema, type FieldPB } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldSettingsChangesetPBSchema, FieldVisibility } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import { GroupByFieldPayloadPBSchema, RepeatedGroupPBSchema } from '@shared/protobuf/hyper-database2/group_pb';
import { OrderObjectPositionTypePB } from '@shared/protobuf/hyper-database2/position_entities_pb';
import { CreateRowPayloadPBSchema, RepeatedRowIdPBSchema, RowMetaPBSchema } from '@shared/protobuf/hyper-database2/row_entities_pb';
import {
  MultiSelectTypeOptionPBSchema, SelectOptionCellChangesetPBSchema,
  SelectOptionCellDataPBSchema, SelectOptionColorPB, SelectOptionPBSchema, SingleSelectTypeOptionPBSchema,
  type SelectOptionPB,
} from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import { DatabaseViewSettingPBSchema } from '@shared/protobuf/hyper-database2/setting_entities_pb';
import { ViewIdPBSchema, ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import type { HyperHubMirror } from './HyperHubMirror';
import type { HyperHubRecord } from './HyperTaskHubStore';

export type HyperHubActiveState = 'ready' | 'doing' | 'waiting' | 'done';

export { HYPER_HUB_ORIGIN_FIELD_NAME, HYPER_HUB_SOURCE_LINK_FIELD_NAME } from '@shared/HyperHubSyncFields';
export const HYPER_HUB_PROJECT_FIELD_NAME = 'Project';
export const HYPER_HUB_DUE_FIELD_NAME = 'Due';

const decoder = new TextDecoder();
const ORIGIN_HEX_RE = /^[a-f0-9]{64}$/;

const statusKey = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, '');

const STATUS_SPECS: Record<HyperHubActiveState, { name: string; color: SelectOptionColorPB; aliases: readonly string[] }> = {
  ready: {
    name: 'To Do',
    color: SelectOptionColorPB.Purple,
    aliases: ['todo', 'ready', 'new', 'backlog', 'open', 'notstarted', 'planned'],
  },
  doing: {
    name: 'Doing',
    color: SelectOptionColorPB.Orange,
    aliases: ['doing', 'inprogress', 'started', 'active', 'working', 'wip'],
  },
  waiting: {
    name: 'Waiting',
    color: SelectOptionColorPB.Yellow,
    aliases: ['waiting', 'blocked', 'onhold', 'hold', 'pending', 'waitingon'],
  },
  done: {
    name: 'Done',
    color: SelectOptionColorPB.Green,
    aliases: ['done', 'complete', 'completed', 'closed', 'resolved', 'finished'],
  },
};


/** Map a Hyper-Kanban Status option name to a Task Hub active state (undefined if unrecognized/empty). */
export function hyperKanbanStatusToHubState(status?: string | null): HyperHubActiveState | undefined {
  if (!status) return undefined;
  const key = statusKey(status);
  if (!key) return undefined;
  for (const state of ['done', 'doing', 'waiting', 'ready'] as const) {
    if (STATUS_SPECS[state].aliases.includes(key)) return state;
  }
  return undefined;
}

export function hyperHubStateStatusSpec(state: HyperHubActiveState) {
  return STATUS_SPECS[state];
}

export function hyperMatchStatusOption(state: HyperHubActiveState, options: readonly SelectOptionPB[]): SelectOptionPB | undefined {
  const aliases = STATUS_SPECS[state].aliases;
  return options.find(option => aliases.includes(statusKey(option.name)));
}

export const hyperProjectOptionColor = hyperProjectColor;

/** Resolve a clean, human-readable Project label for a Task Hub task synced onto Home's Hyper-Kanban. */
export function hyperResolveTaskProjectName(input: {
  task: Pick<HyperHubTaskView, 'projectId' | 'sources'>;
  primary?: HyperHubRecord;
  allViews: readonly ViewPB[];
  boardViewId: string;
  boardDatabaseId: string;
  prepMeetingId?: string;
}): string | undefined {
  const { task, primary, allViews, boardViewId, boardDatabaseId, prepMeetingId } = input;
  if (primary?.key.kind === 'hypertask') {
    const isGeneralKanban = primary.role !== 'mirror' && (
      ('databaseId' in primary.key && primary.key.databaseId === boardDatabaseId) ||
      (primary.openTarget?.kind === 'hypertask' && primary.openTarget.viewId === boardViewId)
    );
    // Preserve any Project tag the owner chose directly on native Home Kanban cards.
    if (isGeneralKanban) return undefined;
    const byId = new Map(allViews.map(v => [v.id, v]));
    const viewId = primary.openTarget?.kind === 'hypertask' ? primary.openTarget.viewId : undefined;
    const view = viewId ? byId.get(viewId) : undefined;
    if (view) {
      return hyperClipProjectName(hyperProjectForView(view, allViews)?.name ?? '');
    }
    return hyperClipProjectName(primary.label || 'HyperTask');
  }

  if (primary?.key.kind === 'jira') {
    const projectKey = primary.projectId?.trim() || primary.label.split('-')[0]?.trim();
    return hyperClipProjectName(projectKey || 'Jira');
  }

  if (primary?.key.kind === 'newsletter-task') {
    return hyperClipProjectName(primary.label || primary.projectId || 'Newsletter');
  }

  if (primary?.key.kind === 'outlook-mail') {
    return 'Outlook mail';
  }

  if (!primary) {
    return prepMeetingId ? 'Meeting prep' : 'Task Hub';
  }

  return hyperClipProjectName(task.projectId || primary.label || '');
}

/** Convert a Task Hub deadline into Unix seconds for a HyperTask DateTime cell. */
export function hyperDueToKanbanTimestamp(due: HyperHubDate | undefined, defaultZone: string): { timestamp: bigint | null; includeTime: boolean } {
  if (!due) return { timestamp: null, includeTime: false };
  if (due.kind === 'instant') {
    const ms = Date.parse(due.iso);
    return Number.isFinite(ms) ? { timestamp: BigInt(Math.floor(ms / 1000)), includeTime: true } : { timestamp: null, includeTime: false };
  }
  const parts = due.date.split('-').map(Number);
  if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return { timestamp: null, includeTime: false };
  const [year, month, day] = parts;
  try {
    const ms = +new TZDate(year, month - 1, day, due.zone || defaultZone);
    return Number.isFinite(ms) ? { timestamp: BigInt(Math.floor(ms / 1000)), includeTime: false } : { timestamp: null, includeTime: false };
  } catch {
    const ms = Date.UTC(year, month - 1, day);
    return Number.isFinite(ms) ? { timestamp: BigInt(Math.floor(ms / 1000)), includeTime: false } : { timestamp: null, includeTime: false };
  }
}

export interface HyperHubKanbanTaskInput {
  task: HyperHubTaskView;
  primary?: HyperHubRecord;
  originKey: string;
  isNativeGeneralKanban: boolean;
  isNativeProjectDerived: boolean;
  nativeRowId?: string;
  knownMirrorRowIds: readonly string[];
  sourceLink?: string;
  prepMeetingId?: string;
  hasExplicitDecisionState: boolean;
}

export interface HyperHubKanbanHubUpdate {
  taskId: string;
  state?: HyperHubActiveState;
  title?: string;
}

export type HyperHubMirrorRowTarget = Extract<HyperHubOpenTarget, { kind: 'hypertask'; rowId: string }>;

export interface HyperHubKanbanSyncResult {
  synced: boolean;
  boardViewId?: string;
  boardDatabaseId?: string;
  created: number;
  updated: number;
  deleted: number;
  wroteToBoard: boolean;
  hubUpdates: HyperHubKanbanHubUpdate[];
  createdMirrorRows: Record<string, HyperHubMirrorRowTarget>;
  removedMirrorKeys: string[];
}

interface SyncedCardSnapshot {
  rowId: string;
  taskId: string;
  title: string;
  state: HyperHubActiveState;
  project?: string;
  dueTimestamp: bigint | null;
  dueIncludeTime: boolean;
  link?: string;
}

interface BoardRowSnapshot {
  rowId: string;
  title: string;
  statusOptionIds: string[];
  statusName?: string;
  projectOptionIds: string[];
  projectName?: string;
  dueTimestamp: bigint | null;
  dueIncludeTime: boolean;
  originKey?: string;
  assignedProjectId?: string;
  link?: string;
}

function selectOptions(field: FieldPB): SelectOptionPB[] {
  try {
    if (field.fieldType === FieldType.SingleSelect) return [...fromBinary(SingleSelectTypeOptionPBSchema, field.typeOptionData).options];
    if (field.fieldType === FieldType.MultiSelect) return [...fromBinary(MultiSelectTypeOptionPBSchema, field.typeOptionData).options];
  } catch { /* Empty/uninitialized type options fall back to empty list. */ }
  return [];
}

function decodeSelectCell(bytes: Uint8Array): SelectOptionPB[] {
  if (!bytes.length) return [];
  try { return fromBinary(SelectOptionCellDataPBSchema, bytes).selectOptions; }
  catch { return []; }
}

function decodeDateCell(bytes: Uint8Array): { timestamp: bigint | null; includeTime: boolean } {
  if (!bytes.length) return { timestamp: null, includeTime: false };
  try {
    const data = fromBinary(DateCellDataPBSchema, bytes);
    return { timestamp: data.oneOfTimestamp.value ?? null, includeTime: data.includeTime };
  } catch { return { timestamp: null, includeTime: false }; }
}

/**
 * Bidirectional, idempotent sync engine between Task Hub and Home's Hyper-Kanban.
 * Uses a 3-way snapshot per task/row so Task Hub <-> Home Kanban updates converge with zero duplicates and zero loops.
 */
export class HyperHubKanbanSync {
  private readonly lastSynced = new Map<string, SyncedCardSnapshot>();
  private readonly hubUpdateSnapshots = new WeakMap<HyperHubKanbanHubUpdate, SyncedCardSnapshot>();
  private activeWrites = 0;
  private lastWriteFinishedAt = 0;
  private syncedOnce = false;

  constructor(private readonly mirror: HyperHubMirror, private readonly workspaceId: string, private readonly now = Date.now) {}

  get hasSyncedOnce() { return this.syncedOnce; }
  get isWriting() { return this.activeWrites > 0; }
  wasRecentlyWritten(windowMs = 600) { return this.activeWrites > 0 || (this.now() - this.lastWriteFinishedAt) < windowMs; }

  acknowledgeHubUpdate(update: HyperHubKanbanHubUpdate) {
    const snapshot = this.hubUpdateSnapshots.get(update);
    if (!snapshot) return;
    if (update.state !== undefined) snapshot.state = update.state;
    if (update.title !== undefined) snapshot.title = update.title;
  }

  async sync(options: {
    trigger: 'hub' | 'kanban';
    zone: string;
    signal: AbortSignal;
    createBoard?: boolean;
    reconcileNative?: boolean;
    buildTasks: (boardDatabaseId: string, boardViewId: string) => HyperHubKanbanTaskInput[];
  }): Promise<HyperHubKanbanSyncResult> {
    const empty: HyperHubKanbanSyncResult = {
      synced: false, created: 0, updated: 0, deleted: 0, wroteToBoard: false,
      hubUpdates: [], createdMirrorRows: {}, removedMirrorKeys: [],
    };
    return this.mirror.withBoard(options.signal, Boolean(options.createBoard), async ({ core, view, views, sharedWorkspace, verifyWritable }) => {
      if (!view) return empty;
      const viewId = view.id;
      const db = await core.read('GetDatabase', DatabasePBSchema, DatabaseViewIdPBSchema, { value: viewId });
      const { items: rawFields } = await core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, { viewId });
      const fields = [...rawFields];
      const titleField = fields.find(f => f.isPrimary && f.fieldType === FieldType.RichText);
      if (!titleField) return empty;

      const [settings, groups] = await Promise.all([
        core.read('GetDatabaseSetting', DatabaseViewSettingPBSchema, DatabaseViewIdPBSchema, { value: viewId }).catch(() => undefined),
        core.read('GetGroups', RepeatedGroupPBSchema, DatabaseViewIdPBSchema, { value: viewId }).catch(() => undefined),
      ]);

      let groupFieldId = settings?.groupSettings?.items[0]?.fieldId ?? groups?.items[0]?.fieldId;
      const groupField = fields.find(f => f.id === groupFieldId);
      let statusField = (groupField?.fieldType === FieldType.SingleSelect ? groupField : undefined)
        ?? fields.find(f => f.fieldType === FieldType.SingleSelect && statusKey(f.name) === 'status')
        ?? fields.find(f => f.fieldType === FieldType.SingleSelect && selectOptions(f).some(o => hyperKanbanStatusToHubState(o.name) !== undefined));
      let projectField = fields.find(f => (f.fieldType === FieldType.SingleSelect || f.fieldType === FieldType.MultiSelect) && /^projects?$/i.test(f.name.trim()));
      let dueField = fields.find(f => f.fieldType === FieldType.DateTime && /^(due(\s*date)?|deadline|date)$/i.test(f.name.trim()))
        ?? fields.find(f => f.fieldType === FieldType.DateTime);
      let originField = fields.find(f => hyperMatchesHubSyncField(f, HYPER_HUB_ORIGIN_FIELD_NAME));
      let linkField = fields.find(f => hyperMatchesHubSyncField(f, HYPER_HUB_SOURCE_LINK_FIELD_NAME));

      const assignmentField = fields.find(f => f.fieldType === FieldType.RichText && f.name === HYPER_HUB_PROJECT_ASSIGNMENT_FIELD_NAME);
      const statusOptions = statusField ? selectOptions(statusField) : [];
      const projectOptions = projectField ? selectOptions(projectField) : [];

      const readCell = (rowId: string, fieldId: string) =>
        core.read('GetCell', CellPBSchema, CellIdPBSchema, { viewId, rowId, fieldId });

      const rowsById = new Map<string, BoardRowSnapshot>();
      const rowsByOrigin = new Map<string, BoardRowSnapshot>();
      const rowIds = db.rows.map(r => r.id);
      for (let i = 0; i < rowIds.length; i += 16) {
        const chunk = rowIds.slice(i, i + 16);
        const snapshots = await Promise.all(chunk.map(async (rowId): Promise<BoardRowSnapshot> => {
          const [titleCell, statusCell, projectCell, dueCell, originCell, linkCell, assignmentCell] = await Promise.all([
            readCell(rowId, titleField.id),
            statusField ? readCell(rowId, statusField.id) : undefined,
            projectField ? readCell(rowId, projectField.id) : undefined,
            dueField ? readCell(rowId, dueField.id) : undefined,
            originField ? readCell(rowId, originField.id) : undefined,
            linkField ? readCell(rowId, linkField.id) : undefined,
            assignmentField ? readCell(rowId, assignmentField.id) : undefined,
          ]);
          const statusSelected = statusCell ? decodeSelectCell(statusCell.data) : [];
          const projectSelected = projectCell ? decodeSelectCell(projectCell.data) : [];
          const dueDecoded = dueCell ? decodeDateCell(dueCell.data) : { timestamp: null, includeTime: false };
          const rawOrigin = originCell ? decoder.decode(originCell.data).trim() : '';
          const originKey = ORIGIN_HEX_RE.test(rawOrigin) ? rawOrigin : undefined;
          const link = linkCell ? decoder.decode(linkCell.data) : undefined;
          return {
            rowId,
            title: decoder.decode(titleCell.data),
            statusOptionIds: statusSelected.map(o => o.id),
            statusName: statusSelected[0]?.name,
            projectOptionIds: projectSelected.map(o => o.id),
            projectName: projectSelected[0]?.name,
            dueTimestamp: dueDecoded.timestamp,
            dueIncludeTime: dueDecoded.includeTime,
            originKey,
            assignedProjectId: assignmentCell ? decoder.decode(assignmentCell.data).trim() : undefined,
            link,
          };
        }));
        for (const row of snapshots) {
          rowsById.set(row.rowId, row);
          if (row.originKey && !rowsByOrigin.has(row.originKey)) {
            rowsByOrigin.set(row.originKey, row);
          }
        }
      }

      const tasks = options.buildTasks(db.id, viewId);
      const result: HyperHubKanbanSyncResult = {
        synced: true,
        boardViewId: viewId,
        boardDatabaseId: db.id,
        created: 0,
        updated: 0,
        deleted: 0,
        wroteToBoard: false,
        hubUpdates: [],
        createdMirrorRows: {},
        removedMirrorKeys: [],
      };

      let boardWriteVerified = false;
      const beginWrite = async () => {
        if (!boardWriteVerified) {
          const fresh = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: viewId });
          if (fresh.id !== viewId || fresh.oneOfIsLocked.value || !hyperIsGeneralKanban(fresh)) {
            throw new Error('Board changed.');
          }
          await verifyWritable(fresh);
          boardWriteVerified = true;
        }
        result.wroteToBoard = true;
      };

      const hideFieldOnCards = async (fieldId: string) => {
        await core.writeVoid('UpdateFieldSettings', FieldSettingsChangesetPBSchema, {
          viewId,
          fieldId,
          oneOfVisibility: { case: 'visibility', value: FieldVisibility.AlwaysHidden },
        }).catch(() => {});
      };

      const ensureOriginField = async (): Promise<FieldPB> => {
        if (originField) return originField;
        await beginWrite();
        originField = await core.write('CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, {
          viewId, fieldType: FieldType.RichText, oneOfFieldName: { case: 'fieldName', value: HYPER_HUB_ORIGIN_FIELD_NAME },
        });
        await hideFieldOnCards(originField.id);
        return originField;
      };

      const ensureLinkField = async (): Promise<FieldPB> => {
        if (linkField) return linkField;
        await beginWrite();
        linkField = await core.write('CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, {
          viewId, fieldType: FieldType.RichText, oneOfFieldName: { case: 'fieldName', value: HYPER_HUB_SOURCE_LINK_FIELD_NAME },
        });
        await hideFieldOnCards(linkField.id);
        return linkField;
      };

      const ensureStatusField = async (): Promise<FieldPB> => {
        if (statusField) return statusField;
        await beginWrite();
        const defaults = (['ready', 'doing', 'done'] as const).map(state => {
          const spec = STATUS_SPECS[state];
          return { id: statusKey(spec.name), name: spec.name, color: spec.color };
        });
        statusField = await core.write('CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, {
          viewId,
          fieldType: FieldType.SingleSelect,
          oneOfFieldName: { case: 'fieldName', value: 'Status' },
          oneOfTypeOptionData: {
            case: 'typeOptionData',
            value: toBinary(SingleSelectTypeOptionPBSchema, create(SingleSelectTypeOptionPBSchema, { options: defaults })),
          },
        });
        statusOptions.push(...selectOptions(statusField));
        if (!groupFieldId) {
          await core.writeVoid('SetGroupByField', GroupByFieldPayloadPBSchema, {
            viewId, fieldId: statusField.id, settingContent: new Uint8Array(),
          }).catch(() => {});
          groupFieldId = statusField.id;
        }
        return statusField;
      };

      const addSelectOption = async (field: FieldPB, cached: SelectOptionPB[], name: string, color: SelectOptionColorPB,
        match: (options: SelectOptionPB[]) => SelectOptionPB | undefined) => {
        await beginWrite();
        const created = await core.read('CreateSelectOption', SelectOptionPBSchema, CreateSelectOptionPayloadPBSchema, {
          viewId, fieldId: field.id, optionName: name,
        });
        // The select-option upsert also edits a row cell. Re-read the field for this schema-only change.
        const { items } = await core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, {
          viewId, oneOfFieldIds: { case: 'fieldIds', value: { items: [{ fieldId: field.id }] } },
        });
        const current = items.find(candidate => candidate.id === field.id);
        if (current?.fieldType !== field.fieldType) throw new Error('Select field changed.');
        const schema = current.fieldType === FieldType.MultiSelect ? MultiSelectTypeOptionPBSchema : SingleSelectTypeOptionPBSchema;
        const data = fromBinary(schema, current.typeOptionData);
        const existing = match(data.options);
        const option = existing ?? create(SelectOptionPBSchema, { ...created, color });
        if (!existing) {
          data.options.push(option);
          await core.writeVoid('UpdateFieldTypeOption', TypeOptionChangesetPBSchema, {
            viewId, fieldId: field.id, typeOptionData: toBinary(schema, data),
          });
        }
        cached.splice(0, cached.length, ...data.options);
        return option;
      };

      const ensureStatusOption = async (state: HyperHubActiveState): Promise<{ field: FieldPB; option: SelectOptionPB }> => {
        const field = await ensureStatusField();
        const spec = STATUS_SPECS[state];
        const match = (options: SelectOptionPB[]) => hyperMatchStatusOption(state, options);
        const option = match(statusOptions) ?? await addSelectOption(field, statusOptions, spec.name, spec.color, match);
        return { field, option };
      };

      const ensureProjectField = async (): Promise<FieldPB> => {
        if (projectField) return projectField;
        await beginWrite();
        projectField = await core.write('CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, {
          viewId, fieldType: FieldType.SingleSelect, oneOfFieldName: { case: 'fieldName', value: HYPER_HUB_PROJECT_FIELD_NAME },
        });
        projectOptions.push(...selectOptions(projectField));
        return projectField;
      };

      const ensureProjectOption = async (projectName: string): Promise<{ field: FieldPB; option: SelectOptionPB }> => {
        const field = await ensureProjectField();
        const name = projectName.trim();
        const needle = name.toLowerCase();
        const match = (options: SelectOptionPB[]) => options.find(o => o.name.trim().toLowerCase() === needle);
        const option = match(projectOptions) ?? await addSelectOption(field, projectOptions, name, hyperProjectOptionColor(projectName), match);
        return { field, option };
      };

      const ensureDueField = async (): Promise<FieldPB> => {
        if (dueField) return dueField;
        await beginWrite();
        dueField = await core.write('CreateField', FieldPBSchema, CreateFieldPayloadPBSchema, {
          viewId, fieldType: FieldType.DateTime, oneOfFieldName: { case: 'fieldName', value: HYPER_HUB_DUE_FIELD_NAME },
        });
        return dueField;
      };

      this.activeWrites++;
      try {
        const seenSyncKeys = new Set<string>();
        const mirrorTarget = (rowId: string): HyperHubMirrorRowTarget => ({
          kind: 'hypertask', rowId, viewId, databaseId: db.id, workspaceId: this.workspaceId,
        });

        for (const item of tasks) {
          if (sharedWorkspace && item.isNativeProjectDerived) continue;
          const syncKey = item.isNativeGeneralKanban && item.nativeRowId ? `native:${item.nativeRowId}` : item.originKey;
          if (seenSyncKeys.has(syncKey)) continue;
          seenSyncKeys.add(syncKey);

          const existingRow = item.isNativeGeneralKanban
            ? (item.nativeRowId ? rowsById.get(item.nativeRowId) : undefined)
            : (rowsByOrigin.get(item.originKey) ?? item.knownMirrorRowIds.map(id => rowsById.get(id)).find(Boolean));

          // Triage ('review') and dismissed tasks stay off Home's Hyper-Kanban.
          // If a mirrored card was previously synced and later dismissed/reverted to triage, remove only that mirror row.
          if (item.task.state === 'review' || item.task.state === 'dismissed') {
            if (!item.isNativeGeneralKanban && existingRow && existingRow.originKey === item.originKey) {
              await beginWrite();
              await core.writeVoid('DeleteRows', RepeatedRowIdPBSchema, { viewId, rowIds: [existingRow.rowId] });
              rowsById.delete(existingRow.rowId);
              rowsByOrigin.delete(item.originKey);
              result.deleted++;
              result.removedMirrorKeys.push(item.originKey);
            }
            this.lastSynced.delete(syncKey);
            continue;
          }

          let desiredState: HyperHubActiveState = item.task.state;
          let desiredTitle = item.task.title.slice(0, 500);
          const assignedProject = existingRow?.assignedProjectId ? views.find(view => view.id === existingRow.assignedProjectId && hyperProjectForView(view, views)?.id === view.id) : undefined;
          const desiredProject = assignedProject ? assignedProject.name : item.isNativeGeneralKanban
            ? undefined
            : hyperResolveTaskProjectName({
                task: item.task,
                primary: item.primary,
                allViews: views,
                boardViewId: viewId,
                boardDatabaseId: db.id,
                prepMeetingId: item.prepMeetingId,
              });
          const desiredDue = hyperDueToKanbanTimestamp(item.task.due, options.zone);

          if (!existingRow) {
            if (item.isNativeGeneralKanban) {
              this.lastSynced.delete(syncKey);
              continue;
            }
            await beginWrite();
            const origin = await ensureOriginField();
            const status = await ensureStatusOption(desiredState);
            const project = desiredProject ? await ensureProjectOption(desiredProject) : undefined;
            const link = item.sourceLink ? await ensureLinkField() : undefined;
            const due = desiredDue.timestamp !== null ? await ensureDueField() : undefined;

            const data: Record<string, string> = {
              [titleField.id]: desiredTitle,
              [origin.id]: item.originKey,
              [status.field.id]: status.option.id,
            };
            if (project) data[project.field.id] = project.option.id;
            if (link && item.sourceLink) data[link.id] = item.sourceLink;

            const created = await core.write('CreateRow', RowMetaPBSchema, CreateRowPayloadPBSchema, {
              viewId,
              rowPosition: { position: OrderObjectPositionTypePB.End },
              data,
              ...(groupFieldId === status.field.id ? { oneOfGroupId: { case: 'groupId', value: status.option.id } } : {}),
            });
            if (!created.id) continue;

            if (due && desiredDue.timestamp !== null) {
              await core.writeVoid('UpdateDateCell', DateCellChangesetPBSchema, {
                cellId: { viewId, rowId: created.id, fieldId: due.id },
                oneOfTimestamp: { case: 'timestamp', value: desiredDue.timestamp },
                oneOfIncludeTime: { case: 'includeTime', value: desiredDue.includeTime },
                oneOfIsRange: { case: 'isRange', value: false },
              });
            }

            const newRow: BoardRowSnapshot = {
              rowId: created.id,
              title: desiredTitle,
              statusOptionIds: [status.option.id],
              statusName: status.option.name,
              projectOptionIds: project ? [project.option.id] : [],
              projectName: project?.option.name,
              dueTimestamp: desiredDue.timestamp,
              dueIncludeTime: desiredDue.includeTime,
              originKey: item.originKey,
              link: item.sourceLink,
            };
            rowsById.set(created.id, newRow);
            rowsByOrigin.set(item.originKey, newRow);
            result.created++;
            result.createdMirrorRows[item.originKey] = mirrorTarget(created.id);
            this.lastSynced.set(syncKey, {
              rowId: created.id,
              taskId: item.task.id,
              title: desiredTitle,
              state: desiredState,
              project: desiredProject,
              dueTimestamp: desiredDue.timestamp,
              dueIncludeTime: desiredDue.includeTime,
              link: item.sourceLink,
            });
            continue;
          }

          // Existing row found: run 3-way reconciliation between previous synced snapshot, Task Hub, and Home Kanban.
          const prev = this.lastSynced.get(syncKey);
          const boardState = hyperKanbanStatusToHubState(existingRow.statusName);
          const boardTitle = existingRow.title;

          const kanbanStateChanged = prev !== undefined && boardState !== undefined && boardState !== prev.state;
          const kanbanTitleChanged = prev !== undefined && boardTitle.trim().length > 0 && boardTitle !== prev.title;
          const hubStateChanged = prev === undefined || desiredState !== prev.state;
          const hubTitleChanged = prev === undefined || desiredTitle !== prev.title;
          const update: HyperHubKanbanHubUpdate = { taskId: item.task.id };

          // Native Home Kanban row on cold start with no explicit Hub state override: adopt the board column without overwriting it.
          if (prev === undefined && item.isNativeGeneralKanban && !item.hasExplicitDecisionState && boardState !== undefined) {
            desiredState = boardState;
          } else {
            if (kanbanStateChanged && (options.trigger === 'kanban' || !hubStateChanged)) {
              update.state = boardState;
              desiredState = boardState;
            }
            if (kanbanTitleChanged && (options.trigger === 'kanban' || !hubTitleChanged)) {
              update.title = boardTitle;
              desiredTitle = boardTitle;
            }
          }

          // Preserve empty ("No status") or custom unmapped Kanban columns whenever Task Hub has not explicitly changed state.
          const preserveUnmappedBoardStatus =
            boardState === undefined && (
              (prev === undefined && item.isNativeGeneralKanban && !item.hasExplicitDecisionState) ||
              (prev !== undefined && !hubStateChanged)
            );

          let rowChanged = false;

          if (existingRow.title !== desiredTitle) {
            await beginWrite();
            await core.writeVoid('UpdateCell', CellChangesetPBSchema, {
              viewId, rowId: existingRow.rowId, fieldId: titleField.id, cellChangeset: desiredTitle,
            });
            existingRow.title = desiredTitle;
            rowChanged = true;
          }

          if (!preserveUnmappedBoardStatus && boardState !== desiredState) {
            const status = await ensureStatusOption(desiredState);
            await beginWrite();
            await core.writeVoid('UpdateSelectOptionCell', SelectOptionCellChangesetPBSchema, {
              cellIdentifier: { viewId, rowId: existingRow.rowId, fieldId: status.field.id },
              insertOptionIds: [status.option.id],
              deleteOptionIds: existingRow.statusOptionIds.filter(id => id !== status.option.id),
            });
            existingRow.statusOptionIds = [status.option.id];
            existingRow.statusName = status.option.name;
            rowChanged = true;
          }

          if (!item.isNativeGeneralKanban && desiredProject && existingRow.projectName?.trim().toLowerCase() !== desiredProject.trim().toLowerCase()) {
            const project = await ensureProjectOption(desiredProject);
            await beginWrite();
            await core.writeVoid('UpdateSelectOptionCell', SelectOptionCellChangesetPBSchema, {
              cellIdentifier: { viewId, rowId: existingRow.rowId, fieldId: project.field.id },
              insertOptionIds: [project.option.id],
              deleteOptionIds: existingRow.projectOptionIds.filter(id => id !== project.option.id),
            });
            existingRow.projectOptionIds = [project.option.id];
            existingRow.projectName = project.option.name;
            rowChanged = true;
          }

          if (!item.isNativeGeneralKanban) {
            if (desiredDue.timestamp !== null && (existingRow.dueTimestamp !== desiredDue.timestamp || existingRow.dueIncludeTime !== desiredDue.includeTime)) {
              const due = await ensureDueField();
              await beginWrite();
              await core.writeVoid('UpdateDateCell', DateCellChangesetPBSchema, {
                cellId: { viewId, rowId: existingRow.rowId, fieldId: due.id },
                oneOfTimestamp: { case: 'timestamp', value: desiredDue.timestamp },
                oneOfIncludeTime: { case: 'includeTime', value: desiredDue.includeTime },
                oneOfIsRange: { case: 'isRange', value: false },
              });
              existingRow.dueTimestamp = desiredDue.timestamp;
              existingRow.dueIncludeTime = desiredDue.includeTime;
              rowChanged = true;
            } else if (desiredDue.timestamp === null && prev?.dueTimestamp !== null && existingRow.dueTimestamp !== null && dueField) {
              await beginWrite();
              await core.writeVoid('UpdateDateCell', DateCellChangesetPBSchema, {
                cellId: { viewId, rowId: existingRow.rowId, fieldId: dueField.id },
                oneOfClearFlag: { case: 'clearFlag', value: true },
              });
              existingRow.dueTimestamp = null;
              existingRow.dueIncludeTime = false;
              rowChanged = true;
            }

            if (existingRow.originKey !== item.originKey) {
              const origin = await ensureOriginField();
              await beginWrite();
              await core.writeVoid('UpdateCell', CellChangesetPBSchema, {
                viewId, rowId: existingRow.rowId, fieldId: origin.id, cellChangeset: item.originKey,
              });
              existingRow.originKey = item.originKey;
              rowsByOrigin.set(item.originKey, existingRow);
              rowChanged = true;
            }

            if (item.sourceLink && existingRow.link !== item.sourceLink) {
              const link = await ensureLinkField();
              await beginWrite();
              await core.writeVoid('UpdateCell', CellChangesetPBSchema, {
                viewId, rowId: existingRow.rowId, fieldId: link.id, cellChangeset: item.sourceLink,
              });
              existingRow.link = item.sourceLink;
              rowChanged = true;
            }

            if (!item.knownMirrorRowIds.includes(existingRow.rowId)) {
              result.createdMirrorRows[item.originKey] = mirrorTarget(existingRow.rowId);
            }
          }

          if (rowChanged) result.updated++;
          // Keep the previous values until Task Hub commits the board edits.
          const next: SyncedCardSnapshot = {
            rowId: existingRow.rowId,
            taskId: item.task.id,
            title: update.title !== undefined && prev ? prev.title : desiredTitle,
            state: update.state !== undefined && prev ? prev.state : desiredState,
            project: desiredProject ?? existingRow.projectName,
            dueTimestamp: existingRow.dueTimestamp,
            dueIncludeTime: existingRow.dueIncludeTime,
            link: existingRow.link,
          };
          this.lastSynced.set(syncKey, next);
          if (update.state !== undefined || update.title !== undefined) {
            this.hubUpdateSnapshots.set(update, next);
            result.hubUpdates.push(update);
          }
        }

        // Native project rows are live sources. Remove only their managed aggregate card
        // when the source disappears, is locked, trashed, or loses access.
        if (options.reconcileNative && !sharedWorkspace) {
          const live = new Set(tasks.map(task => task.originKey));
          for (const row of rowsById.values()) if (row.originKey && row.link?.startsWith('hypertask:') && !live.has(row.originKey)) {
            await beginWrite();
            await core.writeVoid('DeleteRows', RepeatedRowIdPBSchema, { viewId, rowIds: [row.rowId] });
            result.deleted++; result.removedMirrorKeys.push(row.originKey);
            this.lastSynced.delete(row.originKey);
          }
        }
        this.syncedOnce = true;
        return result;
      } finally {
        this.activeWrites--;
        if (result.wroteToBoard) this.lastWriteFinishedAt = this.now();
      }
    });
  }
}
