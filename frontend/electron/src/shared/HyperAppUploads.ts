import { z } from 'zod';
import { HYPER_BOT_FILE_BYTES, HYPER_BOT_UPLOAD_BYTES, HyperBotFileName } from './HyperBotFiles';
export const HYPER_APP_UPLOAD_COUNT = 24;
export const HyperAppUploads = z.array(z.strictObject({ name: HyperBotFileName,
  data: z.instanceof(Uint8Array).refine(data => data.byteLength > 0 && data.byteLength <= HYPER_BOT_FILE_BYTES),
})).max(HYPER_APP_UPLOAD_COUNT).refine(files => files.reduce((sum, file) => sum + file.data.byteLength, 0) <= HYPER_BOT_UPLOAD_BYTES);
export const HyperAppAsset = z.strictObject({ id: z.uuid(), name: HyperBotFileName, type: z.string().max(100), size: z.number().int().min(1).max(HYPER_BOT_FILE_BYTES) });
export type HyperAppAsset = z.infer<typeof HyperAppAsset>;
