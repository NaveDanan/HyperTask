import { describe, expect, it, vi } from 'vitest';
import { HYPER_APP_CAPABILITY_IDS, HYPER_APP_METHOD } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { hyperAppDatabase } from '@shared/HyperAppCapabilities/HyperAppDatabaseContract';
import { HYPER_APP_CONTRACTS, hyperAppCapabilityOf, hyperAppMockScript, hyperAppServedMethods } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import { HYPER_APP_LEGACY_METHODS } from '@shared/HyperAppCode';
import { HYPER_THEATRE_MANIFEST } from '@shared/HyperTheatre/HyperTheatreManifest';
import type { HyperAppServices } from './HyperAppMain';

const handlers = new Map<string, unknown>();
vi.mock('electron', () => ({
  app: { getPath: () => '' },
  dialog: { showSaveDialog: vi.fn() },
  ipcMain: { handle: (channel: string, handler: unknown) => handlers.set(channel, handler) },
}));

describe('capability contracts', () => {
  it('lists every capability once, in the fixed order', () => {
    expect(HYPER_APP_CONTRACTS.map(contract => contract.id)).toEqual([...HYPER_APP_CAPABILITY_IDS]);
  });

  it('names methods uniquely, in their own area, and never like a legacy bridge method', () => {
    const methods = hyperAppServedMethods();
    expect(new Set(methods).size).toBe(methods.length);
    for (const method of methods) {
      expect(method).toMatch(HYPER_APP_METHOD);
      expect(HYPER_APP_LEGACY_METHODS).not.toContain(method);
      expect(['host', 'storage', 'context']).not.toContain(method.split('.')[0]);
    }
    expect(hyperAppCapabilityOf('files.save')).toBe('files');
    expect(hyperAppCapabilityOf('storage.get')).toBeUndefined();
  });

  it('serves what the contracts declare, and hides removeBackground until vision.cutout is served', () => {
    const served = hyperAppServedMethods();
    expect(served).toContain('files.save');
    expect(HYPER_THEATRE_MANIFEST.find(entry => entry.name === 'removeBackground')?.hidden).toBe(!served.includes('vision.cutout'));
  });

  it('gives each SDK export one manifest entry', () => {
    const names = HYPER_THEATRE_MANIFEST.map(entry => entry.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('builds a mock script that runs and keeps state per capability', () => {
    const mock = new Function(`${hyperAppMockScript()}return hyperMock;`)() as (method: string, args: unknown) => unknown;
    expect(mock('files.save', { name: 'a.csv' })).toEqual({ saved: true, name: 'a.csv' });
    expect(mock('storage.get', {})).toBeUndefined();
    expect(mock('nothing.here', {})).toBeUndefined();
  });

  it('tells a mock shared by several methods which one was called', () => {
    const mocks = hyperAppDatabase.mock as Record<string, (args: unknown, state: Record<string, unknown>, method: string) => unknown>;
    const shared = (_args: unknown, _state: Record<string, unknown>, method: string) => method;
    mocks['db.one'] = shared; mocks['db.two'] = shared;
    try {
      const mock = new Function(`${hyperAppMockScript()}return hyperMock;`)() as (method: string, args: unknown) => unknown;
      expect([mock('db.one', {}), mock('db.two', {})]).toEqual(['db.one', 'db.two']);
    } finally { delete mocks['db.one']; delete mocks['db.two']; }
  });
});

describe('main modules', () => {
  it('follow the contract order and give every method a handler', async () => {
    const { HYPER_APP_MODULES, registerHyperAppCapabilities } = await import('./HyperAppMainIndex');
    expect(HYPER_APP_MODULES.map(module => module.contract)).toEqual(HYPER_APP_CONTRACTS);
    const services = { supportDirectory: '' } as HyperAppServices;
    for (const module of HYPER_APP_MODULES) {
      expect(Object.keys(module.create(services).handlers).sort()).toEqual(Object.keys(module.contract.methods).sort());
    }
    // The host refuses to start when a declared method has no handler.
    expect(() => registerHyperAppCapabilities(services, { isTrustedSender: () => true } as never)).not.toThrow();
    expect(handlers.has('hyper-apps:capability')).toBe(true);
  });
});
