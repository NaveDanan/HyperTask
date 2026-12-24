import { hyperAppVision } from '@shared/HyperAppCapabilities/HyperAppVisionContract';
import { hyperAppMain } from './HyperAppMain';

/** Main-process side of the vision capability (docs/HYPER_CAPABILITIES.md). Not built yet. */
export const hyperAppVisionMain = hyperAppMain(hyperAppVision, () => ({ handlers: {} }));
