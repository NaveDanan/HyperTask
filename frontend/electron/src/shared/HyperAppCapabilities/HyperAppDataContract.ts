import { hyperAppContract } from './HyperAppCapability';

/** The data capability (docs/HYPER_CAPABILITIES.md). Not built yet: no methods, nothing in the manifest. */
export const hyperAppData = hyperAppContract({ id: 'data', methods: {}, manifest: [], prompt: '', mock: {} });
