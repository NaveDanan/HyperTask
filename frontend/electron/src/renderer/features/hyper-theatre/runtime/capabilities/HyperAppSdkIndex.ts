import { sdk as ai } from './HyperAppSdkAi';
import { sdk as data } from './HyperAppSdkData';
import { sdk as database } from './HyperAppSdkDatabase';
import { sdk as documents } from './HyperAppSdkDocuments';
import { sdk as files } from './HyperAppSdkFiles';
import { sdk as internet } from './HyperAppSdkInternet';
import { sdk as reminders } from './HyperAppSdkReminders';
import { sdk as vision } from './HyperAppSdkVision';

/** Every capability's SDK exports, merged into the `hyper` module (HYPER_APP_CONTRACTS order). */
export const hyperCapabilitySdk: Record<string, unknown> = { ...files, ...database, ...documents, ...vision, ...ai, ...reminders, ...data, ...internet };
