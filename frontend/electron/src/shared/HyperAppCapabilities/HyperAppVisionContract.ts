import { hyperAppContract } from './HyperAppCapability';

/**
 * The vision capability (docs/HYPER_CAPABILITIES.md). Not built yet. `removeBackground` is already exported by
 * the runtime and rejects until `vision.cutout` exists, so it stays hidden from the model until then.
 */
export const hyperAppVision = hyperAppContract({
  id: 'vision', methods: {}, prompt: '', mock: {},
  manifest: [{ name: 'removeBackground', hidden: true, signature: 'removeBackground(source:Blob|HTMLCanvasElement|string data: or blob: URL): Promise<Blob> (PNG with transparent background, same size, on this device; rejects when unavailable, so catch it)' }],
});
