import { hyperAppReminders } from '@shared/HyperAppCapabilities/HyperAppRemindersContract';
import { hyperAppMain } from './HyperAppMain';

/** Main-process side of the reminders capability (docs/HYPER_CAPABILITIES.md). Not built yet. */
export const hyperAppRemindersMain = hyperAppMain(hyperAppReminders, () => ({ handlers: {} }));
