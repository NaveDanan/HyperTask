import { hyperAppContract } from './HyperAppCapability';

/** The ai capability (docs/HYPER_CAPABILITIES.md). Not built yet: no methods, nothing in the manifest. */
export const hyperAppAi = hyperAppContract({ id: 'ai', methods: {}, manifest: [], prompt: '', mock: {} });
