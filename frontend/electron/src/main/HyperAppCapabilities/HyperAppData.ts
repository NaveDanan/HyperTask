import { hyperAppData } from '@shared/HyperAppCapabilities/HyperAppDataContract';
import { hyperAppMain } from './HyperAppMain';

/** Main-process side of the data capability (docs/HYPER_CAPABILITIES.md). Not built yet. */
export const hyperAppDataMain = hyperAppMain(hyperAppData, () => ({ handlers: {} }));
