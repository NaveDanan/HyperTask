import { FieldType, type FieldPB } from './protobuf/hyper-database2/field_entities_pb';

export const HYPER_HUB_ORIGIN_FIELD_NAME = 'HyperTask Hub origin';
export const HYPER_HUB_SOURCE_LINK_FIELD_NAME = 'Source link';
export const HYPER_HUB_PROJECT_ASSIGNMENT_FIELD_NAME = 'HyperTask project assignment';

export function hyperMatchesHubSyncField(field: Pick<FieldPB, 'isPrimary' | 'fieldType' | 'name'>, name: string): boolean {
  return !field.isPrimary && field.fieldType === FieldType.RichText && field.name.toLowerCase() === name.toLowerCase();
}

/** Stored Hub schemas predate internal-field metadata. The origin identifies a mirror's Source link. */
export function hyperHubInternalFieldIds(fields: readonly FieldPB[]): Set<string> {
  const hasOrigin = fields.some(field => hyperMatchesHubSyncField(field, HYPER_HUB_ORIGIN_FIELD_NAME));
  return new Set(fields.filter(field =>
    hyperMatchesHubSyncField(field, HYPER_HUB_ORIGIN_FIELD_NAME)
    || hyperMatchesHubSyncField(field, HYPER_HUB_PROJECT_ASSIGNMENT_FIELD_NAME)
    || (hasOrigin && hyperMatchesHubSyncField(field, HYPER_HUB_SOURCE_LINK_FIELD_NAME))
  ).map(field => field.id));
}
