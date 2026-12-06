import { hyperMentionPeople } from '@/features/hyper-people/hyperMentions';
import { Users } from 'lucide-react';
import { format } from 'date-fns';

import {
  Calendar,
  CircleChevronDown,
  Clock,
  Hash,
  Link,
  List,
  SquareCheck,
  Type,
  FileText,
  Paperclip,
  Network,
  Timer,
} from 'lucide-react';
import { HyperListChecksIcon, hyperMirrorIcon } from '@/components/HyperDirectionalIcon';

import { FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldVisibility } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import type { HyperCell, HyperCellMutation, HyperDatabaseState, HyperField } from '../../HyperDatabaseTypes';

export const HyperGridFieldTypes = [{
  type: FieldType.RichText,
  label: 'Text', labelKey: 'hyperDatabase.text',
  icon: Type,
}, {
  type: FieldType.RichText, label: 'People', labelKey: 'hyperDatabase.people', icon: Users, people: true,
}, {
  type: FieldType.Number,
  label: 'Number', labelKey: 'hyperDatabase.number',
  icon: Hash,
}, {
  type: FieldType.SingleSelect,
  label: 'Single select', labelKey: 'hyperDatabase.singleSelect',
  icon: CircleChevronDown,
}, {
  type: FieldType.MultiSelect,
  label: 'Multi select', labelKey: 'hyperDatabase.multiSelect',
  icon: hyperMirrorIcon(List),
}, {
  type: FieldType.DateTime,
  label: 'Date', labelKey: 'hyperDatabase.date',
  icon: Calendar,
}, {
  type: FieldType.Checkbox,
  label: 'Checkbox', labelKey: 'hyperDatabase.checkbox',
  icon: SquareCheck,
}, {
  type: FieldType.URL,
  label: 'URL', labelKey: 'hyperDatabase.url',
  icon: Link,
}, {
  type: FieldType.Checklist,
  label: 'Checklist', labelKey: 'hyperDatabase.checklist',
  icon: HyperListChecksIcon,
}, {
  type: FieldType.CreatedTime,
  label: 'Created time', labelKey: 'hyperDatabase.createdTime',
  icon: Clock,
}, {
  type: FieldType.LastEditedTime,
  label: 'Last edited time', labelKey: 'hyperDatabase.lastEditedTime',
  icon: Clock,
}, {
  type: FieldType.Relation,
  label: 'Relation', labelKey: 'hyperDatabase.relation',
  icon: Network,
}, {
  type: FieldType.Media,
  label: 'Media', labelKey: 'hyperDatabase.media',
  icon: Paperclip,
}, {
  type: FieldType.Time,
  label: 'Time', labelKey: 'hyperDatabase.time',
  icon: Timer,
}, {
  type: FieldType.Summary,
  label: 'Summary', labelKey: 'hyperDatabase.summary',
  icon: FileText,
}, {
  type: FieldType.Translate,
  label: 'Translate', labelKey: 'hyperDatabase.translate',
  icon: FileText,
}];

export function HyperGridFieldIcon(
  {
    type,
    className = 'size-3.5', people = false,
  }: {
    type: FieldType; people?: boolean;
    className?: string;
  },
) {
  const Icon = people ? Users : HyperGridFieldTypes.find(item => item.type === type)?.icon ?? Type;
  return <Icon className={className} aria-hidden='true' />;
}

export function HyperGridVisibleFields(fields: HyperField[]) {
  return fields.filter(field => field.isPrimary || field.settings.visibility !== FieldVisibility.AlwaysHidden);
}

export function HyperGridFilterRows(state: HyperDatabaseState, query: string, fieldId?: string, optionId?: string, person?: { fieldId: string; email: string }) {
  const search = query.trim().toLocaleLowerCase();

  return state.rowIds.filter(id => {
    const cells = state.cells[id];

    if (search && !state.fields.some(field => cells?.[field.id]?.display.toLocaleLowerCase().includes(search)))
      return false;

    const peopleCell = person ? cells?.[person.fieldId] : undefined;
    if (person && (peopleCell?.kind !== 'text' || !hyperMentionPeople(peopleCell.text).some(item => item.email === person.email.toLowerCase()))) return false;
    const cell = fieldId ? cells?.[fieldId] : undefined;
    return !optionId || (cell?.kind === 'singleSelect' && cell.selected.some(option => option.id === optionId));
  });
}

export function HyperGridTextMutation(cell: HyperCell, raw: string): HyperCellMutation | undefined {
  if (cell.kind === 'text') return {
    kind: 'text',
    text: raw,
  };

  if (cell.kind === 'url') return {
    kind: 'url',
    url: raw,
  };

  if (cell.kind === 'number') {
    if (!raw.trim()) return {
      kind: 'number',
      value: null,
    };

    const value = Number(raw);

    return Number.isFinite(value) ? {
      kind: 'number',
      value,
    } : undefined;
  }

  return undefined;
}

export function HyperGridClearMutation(cell: HyperCell): HyperCellMutation | undefined {
  switch (cell.kind) {
  case 'text':
    return {
      kind: 'text',
      text: '',
    };
  case 'number':
    return {
      kind: 'number',
      value: null,
    };
  case 'url':
    return {
      kind: 'url',
      url: '',
    };
  case 'checkbox':
    return {
      kind: 'checkbox',
      checked: false,
    };
  case 'date':
    return {
      kind: 'date',
      clear: true,
    };
  case 'singleSelect':
  case 'multiSelect':
    return {
      kind: cell.kind,
      deleteOptionIds: cell.selected.map(option => option.id),
    };
  default:
    return undefined;
  }
}

export function HyperGridFormatDate(timestamp: bigint | null, includeTime = false, locale = "en-US") {
  if (timestamp === null)
    return '';

  const date = new Date(Number(timestamp) * 1000);
  if (Number.isNaN(date.getTime())) return '';
  if (locale === 'en-US') return format(date, includeTime ? 'MMM d, yyyy HH:mm' : 'MMM d, yyyy');
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric', month: 'short', year: 'numeric',
    ...(includeTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}),
  }).format(date);
}

export function HyperGridDateInput(timestamp: bigint | null, includeTime: boolean) {
  if (timestamp === null)
    return '';

  const date = new Date(Number(timestamp) * 1000);
  return Number.isNaN(date.getTime()) ? '' : format(date, includeTime ? 'yyyy-MM-dd\'T\'HH:mm' : 'yyyy-MM-dd');
}

export function HyperGridDateSeconds(raw: string): bigint | undefined {
  if (!raw)
    return undefined;

  // Local dates are local midnight, just as datetime-local uses local wall time.
  const millis = new Date(raw.length === 10 ? `${raw}T00:00:00` : raw).getTime();

  return Number.isFinite(millis) ? BigInt(Math.floor(millis / 1000)) : undefined;
}

export function HyperGridError(error: unknown) {
  if (error instanceof Error)
    return error.message;

  if (error && typeof error === 'object' && 'msg' in error)
    return String(error.msg);

  return String(error);
}

/** GetDatabase exposes global field order; retain this Grid view's order in core-backed extra data. */
export function HyperGridOrderFields(fields: HyperField[], saved: unknown): HyperField[] {
  if (!Array.isArray(saved)) return fields;
  const order = new Map(saved.filter((id): id is string => typeof id === 'string').map((id, index) => [id, index]));
  return [...fields].sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return (order.get(a.id) ?? saved.length) - (order.get(b.id) ?? saved.length);
  });
}
export function HyperGridMoveField(order: string[], from: string, to: string): string[] {
  const fromIndex = order.indexOf(from); const toIndex = order.indexOf(to);
  if (fromIndex < 0 || toIndex < 0 || from === to) return order;
  const next = [...order]; next.splice(fromIndex, 1); next.splice(toIndex, 0, from); return next;
}
