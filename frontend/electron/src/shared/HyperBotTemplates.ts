import { z } from 'zod';
import { HyperBotAttachment, HyperBotFileBotId, HyperBotFileName } from './HyperBotFiles';

export const HyperBotArtifactTemplateId = z.string().max(64).regex(/^artifact-template-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, 'Use a templateId returned by bot_artifact_template_list.');
export const HyperBotTemplateFormat = z.enum(['docx', 'pptx', 'xlsx', 'pdf']);
export type HyperBotTemplateFormat = z.infer<typeof HyperBotTemplateFormat>;
export const HyperBotTemplateItem = z.strictObject({
  templateId: HyperBotArtifactTemplateId, name: z.string().max(200), description: z.string().max(200),
  extension: HyperBotTemplateFormat, size: z.int().positive(), created: z.string().max(40).optional(),
});
export type HyperBotTemplateItem = z.infer<typeof HyperBotTemplateItem>;
export const HyperBotTemplateTarget = z.strictObject({ botId: HyperBotFileBotId, templateId: HyperBotArtifactTemplateId });
export type HyperBotTemplateTarget = z.infer<typeof HyperBotTemplateTarget>;

/** Only main can issue an offer, and only for an output pinned to the original generation. */
export const HyperBotTemplateOffer = z.strictObject({
  id: z.uuid(), file: HyperBotAttachment, dismissed: z.literal(true).optional(), saveRunId: z.uuid().optional(),
});
export type HyperBotTemplateOffer = z.infer<typeof HyperBotTemplateOffer>;
export const HyperBotTemplateAnswer = z.strictObject({
  messageId: z.uuid(), offerId: z.uuid(),
  templateName: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]+$/u).nullable(),
});
export type HyperBotTemplateAnswer = z.infer<typeof HyperBotTemplateAnswer>;

export const HyperBotTemplatePicker = z.strictObject({
  id: z.uuid(), name: HyperBotFileName, format: HyperBotTemplateFormat, options: z.array(HyperBotTemplateItem).min(1).max(40),
});
export type HyperBotTemplatePicker = z.infer<typeof HyperBotTemplatePicker>;
export const HyperBotTemplateChoice = z.strictObject({ runId: z.uuid(), pickerId: z.uuid(), templateId: HyperBotArtifactTemplateId.nullable() });
export type HyperBotTemplateChoice = z.infer<typeof HyperBotTemplateChoice>;
export const HyperBotTemplateDecision = z.strictObject({ format: HyperBotTemplateFormat, templateId: HyperBotArtifactTemplateId.nullable() });
export type HyperBotTemplateDecision = z.infer<typeof HyperBotTemplateDecision>;

export function hyperBotTemplateFileName(item: Pick<HyperBotTemplateItem, 'name' | 'extension' | 'templateId'>) {
  const stem = item.name.replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}]/gu, '-').trim();
  return HyperBotFileName.safeParse(stem + '.' + item.extension).data ?? item.templateId + '.' + item.extension;
}
