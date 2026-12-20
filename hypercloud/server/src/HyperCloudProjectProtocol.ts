import { z } from 'zod';
import { postgresText } from './HyperCloudReminderProtocol.js';

const projectIdSchema = z.uuid().transform(value => value.toLowerCase());
const projectTimestamp = z.iso.datetime({ offset: true });
const projectRequestId = z.string().min(1).max(128).refine(postgresText);
const projectDisplayName = z.string().trim().min(1).max(120).refine(postgresText);
const projectEmailSchema = z.email();
const safeAvatarDataUri = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const hasControlChars = (value: string) => /[\u0000-\u001F\u007F]/.test(value);

const isSafeLinkUrl = (value: string) => {
  if (!postgresText(value) || hasControlChars(value) || /\s/.test(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
};

const contactShortText = (max: number) => z.string().trim().max(max).refine(postgresText);
const contactEmail = z.string().trim().max(320).refine(postgresText)
  .refine(value => value === '' || projectEmailSchema.safeParse(value).success, 'Invalid email');
const projectAccessEmail = contactEmail.refine(value => value !== '', 'Access requires an email address');

export const HyperCloudProjectRole = z.enum(['owner', 'lead', 'member', 'viewer']);
export const HyperCloudContactSource = z.enum(['outlook', 'ad', 'workspace', 'manual']);
export const HyperCloudMessageKind = z.enum(['chat', 'system', 'kanban']);
export const HyperCloudKanbanSyncKind = z.enum(['assigned', 'status_changed', 'created', 'updated']);
export const HyperCloudProjectMembershipAction = z.enum(['added', 'updated', 'removed']);

export const HyperCloudSafeAvatar = z.string().trim().max(48_000).refine(postgresText).refine(value => {
  if (value === '') return true;
  if (value.startsWith('data:')) {
    return value.length <= 48_000 && safeAvatarDataUri.test(value);
  }
  if (value.length > 512 || hasControlChars(value) || /\s/.test(value)) return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}, 'Invalid avatar URL');

export const HyperCloudContactLink = z.strictObject({
  label: z.string().trim().min(1).max(40).refine(postgresText),
  url: z.string().trim().min(1).max(512).refine(isSafeLinkUrl, 'Invalid link URL'),
});

export const HyperCloudEmoji = z.string().trim().min(1).max(16).refine(postgresText);

export const HyperCloudMessageReaction = z.object({
  emoji: HyperCloudEmoji,
  userIds: z.array(projectIdSchema),
});

export const HyperCloudReactionToggleInput = z.strictObject({
  emoji: HyperCloudEmoji,
});

const contactTagList = z.array(z.string().trim().min(1).max(40).refine(postgresText)).max(32)
  .transform(items => [...new Set(items)]);
const responsibilityList = z.array(z.string().trim().min(1).max(120).refine(postgresText)).max(32)
  .transform(items => [...new Set(items)]);

export const HyperCloudContact = z.object({
  id: projectIdSchema,
  workspaceId: projectIdSchema,
  userId: projectIdSchema.nullable(),
  displayName: projectDisplayName,
  email: z.string().max(320),
  personalEmail: z.string().max(320),
  workPhone: z.string().max(64),
  personalPhone: z.string().max(64),
  company: z.string().max(120),
  jobTitle: z.string().max(120),
  department: z.string().max(120),
  office: z.string().max(120),
  birthday: z.string().max(32),
  links: z.array(HyperCloudContactLink),
  tags: z.array(z.string().max(40)),
  avatarUrl: HyperCloudSafeAvatar,
  source: HyperCloudContactSource,
  favorite: z.boolean(),
  notes: z.string().max(4000),
  createdBy: projectIdSchema,
  createdAt: projectTimestamp,
  updatedAt: projectTimestamp,
  projectIds: z.array(projectIdSchema).optional(),
});

const contactEditableFields = {
  displayName: projectDisplayName,
  email: contactEmail,
  personalEmail: contactEmail,
  workPhone: contactShortText(64),
  personalPhone: contactShortText(64),
  company: contactShortText(120),
  jobTitle: contactShortText(120),
  department: contactShortText(120),
  office: contactShortText(120),
  birthday: contactShortText(32),
  links: z.array(HyperCloudContactLink).max(16),
  tags: contactTagList,
  avatarUrl: HyperCloudSafeAvatar,
  source: HyperCloudContactSource,
  favorite: z.boolean(),
  notes: contactShortText(4000),
};

export const HyperCloudContactInput = z.strictObject({
  displayName: contactEditableFields.displayName,
  email: contactEditableFields.email.default(''),
  personalEmail: contactEditableFields.personalEmail.default(''),
  workPhone: contactEditableFields.workPhone.default(''),
  personalPhone: contactEditableFields.personalPhone.default(''),
  company: contactEditableFields.company.default(''),
  jobTitle: contactEditableFields.jobTitle.default(''),
  department: contactEditableFields.department.default(''),
  office: contactEditableFields.office.default(''),
  birthday: contactEditableFields.birthday.default(''),
  links: contactEditableFields.links.default([]),
  tags: contactEditableFields.tags.default([]),
  avatarUrl: contactEditableFields.avatarUrl.default(''),
  source: contactEditableFields.source.default('manual'),
  favorite: contactEditableFields.favorite.default(false),
  notes: contactEditableFields.notes.default(''),
});

export const HyperCloudContactPatch = z.strictObject(contactEditableFields).partial()
  .refine(value => Object.keys(value).length > 0, 'At least one field is required');

export const HyperCloudProjectContact = z.object({
  workspaceId: projectIdSchema,
  projectId: projectIdSchema,
  contactId: projectIdSchema,
  role: HyperCloudProjectRole,
  roleLabel: z.string().max(120),
  inChargeOf: z.string().max(240),
  responsibilities: z.array(z.string().max(120)),
  favorite: z.boolean(),
  addedBy: projectIdSchema,
  addedAt: projectTimestamp,
  updatedAt: projectTimestamp,
  contact: HyperCloudContact,
  userId: projectIdSchema.nullable(),
  online: z.boolean(),
  workspaceMember: z.boolean(),
});

export const HyperCloudProjectContactInput = z.strictObject({
  accessEmail: projectAccessEmail.optional(),
  contactId: projectIdSchema.optional(),
  contact: HyperCloudContactInput.optional(),
  role: HyperCloudProjectRole.optional(),
  roleLabel: contactShortText(120).optional(),
  inChargeOf: contactShortText(240).optional(),
  responsibilities: responsibilityList.optional(),
  favorite: z.boolean().optional(),
}).refine(
  value => (value.contactId !== undefined) !== (value.contact !== undefined),
  'Provide exactly one of contactId or contact',
);

export const HyperCloudProjectContactPatch = z.strictObject({
  accessEmail: projectAccessEmail.optional(),
  role: HyperCloudProjectRole.optional(),
  roleLabel: contactShortText(120).optional(),
  inChargeOf: contactShortText(240).optional(),
  responsibilities: responsibilityList.optional(),
  favorite: z.boolean().optional(),
  contact: HyperCloudContactPatch.optional(),
}).refine(value => Object.keys(value).length > 0, 'At least one field is required');

export const HyperCloudProjectChannel = z.object({
  workspaceId: projectIdSchema,
  projectId: projectIdSchema,
  roomId: projectIdSchema,
  projectName: projectDisplayName,
  mainBotEnabled: z.boolean(),
  kanbanSyncEnabled: z.boolean(),
  createdBy: projectIdSchema,
  createdAt: projectTimestamp,
  updatedAt: projectTimestamp,
  contactCount: z.number().int().nonnegative().optional(),
});

export const HyperCloudProjectChannelPatch = z.strictObject({
  projectName: projectDisplayName.optional(),
  mainBotEnabled: z.boolean().optional(),
  kanbanSyncEnabled: z.boolean().optional(),
}).refine(value => Object.keys(value).length > 0, 'At least one field is required');

export const HyperCloudProjectEnsureInput = z.strictObject({
  projectName: projectDisplayName,
});

export const HyperCloudKanbanAssignee = z.strictObject({
  name: z.string().trim().min(1).max(120).refine(postgresText),
  email: contactEmail,
});

export const HyperCloudKanbanSyncInput = z.strictObject({
  clientRequestId: projectRequestId,
  viewId: z.string().trim().min(1).max(128).refine(postgresText),
  rowId: z.string().trim().min(1).max(128).refine(postgresText),
  taskTitle: z.string().trim().min(1).max(240).refine(postgresText),
  kind: HyperCloudKanbanSyncKind,
  status: z.string().trim().max(80).refine(postgresText).optional(),
  assignees: z.array(HyperCloudKanbanAssignee).max(32),
  postToChat: z.boolean().optional(),
});

export type HyperCloudProjectRole = z.infer<typeof HyperCloudProjectRole>;
export type HyperCloudContactSource = z.infer<typeof HyperCloudContactSource>;
export type HyperCloudMessageKind = z.infer<typeof HyperCloudMessageKind>;
export type HyperCloudKanbanSyncKind = z.infer<typeof HyperCloudKanbanSyncKind>;
export type HyperCloudContactLink = z.infer<typeof HyperCloudContactLink>;
export type HyperCloudMessageReaction = z.infer<typeof HyperCloudMessageReaction>;
export type HyperCloudReactionToggleInput = z.infer<typeof HyperCloudReactionToggleInput>;
export type HyperCloudContact = z.infer<typeof HyperCloudContact>;
export type HyperCloudContactInput = z.infer<typeof HyperCloudContactInput>;
export type HyperCloudContactPatch = z.infer<typeof HyperCloudContactPatch>;
export type HyperCloudProjectContact = z.infer<typeof HyperCloudProjectContact>;
export type HyperCloudProjectContactInput = z.infer<typeof HyperCloudProjectContactInput>;
export type HyperCloudProjectContactPatch = z.infer<typeof HyperCloudProjectContactPatch>;
export type HyperCloudProjectChannel = z.infer<typeof HyperCloudProjectChannel>;
export type HyperCloudProjectChannelPatch = z.infer<typeof HyperCloudProjectChannelPatch>;
export type HyperCloudProjectEnsureInput = z.infer<typeof HyperCloudProjectEnsureInput>;
export type HyperCloudKanbanAssignee = z.infer<typeof HyperCloudKanbanAssignee>;
export type HyperCloudKanbanSyncInput = z.infer<typeof HyperCloudKanbanSyncInput>;
