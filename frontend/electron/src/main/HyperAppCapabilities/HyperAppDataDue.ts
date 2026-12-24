import { fromBinary } from '@bufbuild/protobuf';
import { format } from 'date-fns';
import { CellIdPBSchema, CellPBSchema } from '@shared/protobuf/hyper-database2/cell_entities_pb';
import { DateCellDataPBSchema } from '@shared/protobuf/hyper-database2/date_entities_pb';
import { FieldType, GetFieldPayloadPBSchema, RepeatedFieldPBSchema } from '@shared/protobuf/hyper-database2/field_entities_pb';
import type { HyperBotsProjectCore } from '../HyperBotsProjectCore';

/** A board's due date column: a date property whose name starts with or contains "due" or "deadline". */
const DUE_FIRST = /^\s*(due|deadline)\b/i, DUE_ANY = /\b(due|deadline)\b/i;

/**
 * Due dates of board tasks as local `yyyy-MM-dd` (Gantt tasks carry their own end date). Rows without a date, or a
 * board without a due column, are left out. A range uses its end.
 */
export async function hyperAppDataDue(core: Pick<HyperBotsProjectCore, 'read'>, viewId: string, rowIds: readonly string[]): Promise<Map<string, string>> {
  const due = new Map<string, string>();
  if (!rowIds.length) return due;
  const { items } = await core.read('GetFields', RepeatedFieldPBSchema, GetFieldPayloadPBSchema, { viewId });
  const dates = items.filter(field => field.fieldType === FieldType.DateTime);
  const field = dates.find(item => DUE_FIRST.test(item.name)) ?? dates.find(item => DUE_ANY.test(item.name));
  if (!field) return due;
  await Promise.all(rowIds.map(async rowId => {
    const cell = await core.read('GetCell', CellPBSchema, CellIdPBSchema, { viewId, rowId, fieldId: field.id });
    if (!cell.data.length) return;
    const date = fromBinary(DateCellDataPBSchema, cell.data);
    const seconds = (date.isRange ? date.oneOfEndTimestamp.value : undefined) ?? date.oneOfTimestamp.value;
    if (seconds !== undefined) due.set(rowId, format(new Date(Number(seconds) * 1000), 'yyyy-MM-dd'));
  }));
  return due;
}
