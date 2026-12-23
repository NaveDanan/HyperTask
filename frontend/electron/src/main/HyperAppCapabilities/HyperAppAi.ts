import { hyperAppAi } from '@shared/HyperAppCapabilities/HyperAppAiContract';
import { hyperAppMain } from './HyperAppMain';

/** Main-process side of the ai capability (docs/HYPER_CAPABILITIES.md). Not built yet. */
export const hyperAppAiMain = hyperAppMain(hyperAppAi, () => ({ handlers: {} }));
