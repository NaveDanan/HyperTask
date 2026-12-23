import { hyperAppContract } from './HyperAppCapability';

/** The internet capability (docs/HYPER_CAPABILITIES.md). Not built yet: no methods, nothing in the manifest. */
export const hyperAppInternet = hyperAppContract({ id: 'internet', methods: {}, manifest: [], prompt: '', mock: {} });
