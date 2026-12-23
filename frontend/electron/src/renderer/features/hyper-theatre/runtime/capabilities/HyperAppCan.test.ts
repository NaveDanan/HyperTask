// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { hyperAppClient } from '@shared/HyperAppKit';

const parentWindow = globalThis.parent;
afterEach(() => { vi.unstubAllGlobals(); vi.doUnmock('@shared/HyperAppCapabilities/HyperAppVisionContract'); vi.resetModules(); });

/** What `can` reports in a version 3 app whose client was built with `served`, the way the app document builds it. */
async function canWith(served: readonly string[]) {
  const { hyperCan } = await import('../HyperTheatreFiles');
  const frame = {} as Record<string, unknown>;
  vi.stubGlobal('window', frame); vi.stubGlobal('parent', { postMessage: vi.fn() });
  try {
    hyperAppClient(crypto.randomUUID(), 'null', undefined, false, served);
    return { ...hyperCan };
  } finally { vi.stubGlobal('window', globalThis); vi.stubGlobal('parent', parentWindow); }
}

it('reports only what the host serves', async () => {
  const { hyperAppServedMethods } = await import('@shared/HyperAppCapabilities/HyperAppCapabilityIndex');
  const served = hyperAppServedMethods();
  expect(await canWith(served)).toEqual({ saveFile: served.includes('files.save'), removeBackground: served.includes('vision.cutout') });
});

it('switches background removal on once the vision contract declares vision.cutout, with no core edit', async () => {
  vi.doMock('@shared/HyperAppCapabilities/HyperAppVisionContract', async original => {
    const { hyperAppVision } = await original<typeof import('@shared/HyperAppCapabilities/HyperAppVisionContract')>();
    return { hyperAppVision: { ...hyperAppVision, methods: { 'vision.cutout': { args: {} } } } };
  });
  const { hyperAppServedMethods } = await import('@shared/HyperAppCapabilities/HyperAppCapabilityIndex');
  expect(hyperAppServedMethods()).toContain('vision.cutout');
  expect(await canWith(hyperAppServedMethods())).toEqual({ saveFile: true, removeBackground: true });
});

it('reports nothing for an app given no capability methods', async () => {
  expect(await canWith([])).toEqual({ saveFile: false, removeBackground: false });
});
