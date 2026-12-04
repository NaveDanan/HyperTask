import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeyValueStorage, KVKeys, loadKeyValueStorage } from './kv';

afterEach(() => vi.unstubAllGlobals());

describe('existing preferences', () => {
  it('reads and updates legacy cloud and custom data path settings', async () => {
    const set = vi.fn(async () => {});
    vi.stubGlobal('window', { hypertask: { prefs: { getAll: async () => ({ kAppFlowyCloudBaseURL: 'https://example.test', 'io.appflowy.appflowy_flutter.path_location': 'old-data' }), set } } });
    await loadKeyValueStorage();
    expect(KeyValueStorage.get(KVKeys.hypertaskCloudBaseURL)).toBe('https://example.test');
    expect(KeyValueStorage.get(KVKeys.pathLocation)).toBe('old-data');
    await KeyValueStorage.set(KVKeys.hypertaskCloudBaseURL, 'https://new.test');
    expect(set).toHaveBeenCalledWith('kAppFlowyCloudBaseURL', 'https://new.test');
  });
  it('updates several keys at once through prefs.update, or one after another without it', async () => {
    const update = vi.fn(async () => {});
    vi.stubGlobal('window', { hypertask: { prefs: { getAll: async () => ({ a: '1', kAppFlowyCloudBaseURL: 'legacy' }), update } } });
    await loadKeyValueStorage();
    await KeyValueStorage.update({ a: null, b: '2', [KVKeys.hypertaskCloudBaseURL]: null });
    expect(update).toHaveBeenCalledWith({ a: null, b: '2', [KVKeys.hypertaskCloudBaseURL]: null, kAppFlowyCloudBaseURL: null });
    expect([KeyValueStorage.get('a'), KeyValueStorage.get('b'), KeyValueStorage.get(KVKeys.hypertaskCloudBaseURL)]).toEqual([null, '2', null]);
    const calls: string[] = [];
    vi.stubGlobal('window', { hypertask: { prefs: { getAll: async () => ({ a: '1' }), set: async (key: string) => { calls.push('set ' + key); }, remove: async (key: string) => { calls.push('remove ' + key); } } } });
    await loadKeyValueStorage();
    await KeyValueStorage.update({ a: null, b: '2' });
    expect(calls).toEqual(['remove a', 'set b']);
  });
  it('prefers an existing HyperTask value when both versions exist', async () => {
    vi.stubGlobal('window', { hypertask: { prefs: { getAll: async () => ({ kAppFlowyCloudBaseURL: 'legacy', kHypertaskCloudBaseURL: 'current' }) } } });
    await loadKeyValueStorage();
    expect(KeyValueStorage.get(KVKeys.hypertaskCloudBaseURL)).toBe('current');
  });
});
