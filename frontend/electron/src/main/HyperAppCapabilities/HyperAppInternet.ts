import { hyperAppInternet } from '@shared/HyperAppCapabilities/HyperAppInternetContract';
import { hyperAppMain } from './HyperAppMain';

/** Main-process side of the internet capability (docs/HYPER_CAPABILITIES.md). Not built yet. */
export const hyperAppInternetMain = hyperAppMain(hyperAppInternet, () => ({ handlers: {} }));
