import { hyperAppDatabase } from '@shared/HyperAppCapabilities/HyperAppDatabaseContract';
import { hyperAppMain } from './HyperAppMain';

/** Main-process side of the database capability (docs/HYPER_CAPABILITIES.md). Not built yet. */
export const hyperAppDatabaseMain = hyperAppMain(hyperAppDatabase, () => ({ handlers: {} }));
