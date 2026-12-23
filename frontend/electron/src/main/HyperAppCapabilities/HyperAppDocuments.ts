import { hyperAppDocuments } from '@shared/HyperAppCapabilities/HyperAppDocumentsContract';
import { hyperAppMain } from './HyperAppMain';

/** Main-process side of the documents capability (docs/HYPER_CAPABILITIES.md). Not built yet. */
export const hyperAppDocumentsMain = hyperAppMain(hyperAppDocuments, () => ({ handlers: {} }));
