import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { HYPER_APP_COLORS, HYPER_APP_ICONS_APP, hyperAppKitManifest } from './HyperAppKitManifest';
import { HYPER_APP_LEGACY_METHODS, HyperAppCodePath, HyperAppFilePath, hyperAppBridgeRead, hyperIsTheatreSource, hyperParseAppCode } from './HyperAppCode';
import { HYPER_THEATRE_PLACEHOLDER } from './HyperTheatre/HyperTheatreContract';

// The version 1/2 parser exactly as it was before version 3 existed, kept here as the reference.
const legacy = z.strictObject({
  format: z.literal('hyper-app-code'), version: z.union([z.literal(1), z.literal(2)]),
  name: z.string().trim().min(1).max(36), subtitle: z.string().max(140),
  icon: z.enum(HYPER_APP_ICONS_APP).default('grid'),
  color: z.enum(HYPER_APP_COLORS).default('ocean'),
  files: z.record(HyperAppCodePath, z.string()).refine(files => Object.hasOwn(files, 'index.html') && Object.keys(files).length <= 32),
});
function legacyParse(source: string) {
  const result = legacy.parse(JSON.parse(source));
  hyperAppKitManifest(result.files['app.json'], result.version === 2);
  return result;
}
const outcome = (parse: (source: string) => unknown, source: string) => { try { return { ok: true, value: parse(source) }; } catch { return { ok: false }; } };

const kit = JSON.stringify({ kit: 2, storage: { version: 1, keys: { rows: { kind: 'collection', fields: { title: { type: 'text', label: 'Title' } } } } } });
const v1 = { format: 'hyper-app-code', version: 1, name: 'Notes', subtitle: '', files: { 'index.html': '<main>Notes</main>', 'app.js': '', 'parts/a.css': '' } };
const v2 = { ...v1, version: 2, files: { ...v1.files, 'app.json': kit } };
const v3 = { format: 'hyper-app-code', version: 3, name: 'Habits', subtitle: 'Grow', files: { 'App.tsx': HYPER_THEATRE_PLACEHOLDER, 'parts/List.tsx': '', 'lib/util.ts': '', 'theme.css': '', 'data.json': '{}', 'notes.txt': '' } };
const many = (extension: string, count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`f${index}.${extension}`, '']));

describe('hyper-app-code versions 1 and 2', () => {
  const cases: unknown[] = [
    v1, v2, { ...v1, icon: 'leaf', color: 'mint' }, { ...v1, name: '  Padded  ' },
    { ...v1, version: 2 }, { ...v2, files: { ...v2.files, 'app.json': '{' } }, { ...v1, files: { ...v1.files, 'app.json': JSON.stringify({ kit: 2 }) } },
    { ...v1, files: { 'app.js': '' } }, { ...v1, files: { 'index.html': '', ...many('js', 31) } }, { ...v1, files: { 'index.html': '', ...many('js', 32) } },
    { ...v1, files: { ...v1.files, 'App.tsx': '' } }, { ...v1, files: { ...v1.files, 'lib/a.ts': '' } }, { ...v1, files: { ...v1.files, '../x.js': '' } },
    { ...v1, files: { ...v1.files, 'a.svg': '' } }, { ...v1, files: { ...v1.files, ['a'.repeat(118) + '.js']: '' } },
    { ...v1, world: 'paper' }, { ...v1, hue: 10 }, { ...v1, schema: {} }, { ...v2, world: 'ink' }, { ...v1, extra: 1 },
    { ...v1, name: '' }, { ...v1, name: 'x'.repeat(37) }, { ...v1, subtitle: 'x'.repeat(141) }, { ...v1, icon: 'nope' }, { ...v1, color: 'nope' },
    { ...v1, version: 4 }, { ...v1, version: '1' }, { ...v1, format: 'other' }, { ...v1, files: [] }, [], null, 1,
  ];
  it('accept and reject exactly what the version 1/2 parser did, with the same result', () => {
    for (const value of cases) {
      const source = JSON.stringify(value);
      const before = outcome(legacyParse, source), after = outcome(hyperParseAppCode, source);
      expect({ source, ok: after.ok }).toEqual({ source, ok: before.ok });
      if (before.ok) expect(after.value).toEqual(before.value);
    }
  });
  it('keep the classic path regex for the classic builder tools', () => {
    expect(HyperAppCodePath.safeParse('App.tsx').success).toBe(false);
    expect(HyperAppCodePath.safeParse('a/b.js').success).toBe(true);
    expect(HyperAppFilePath.safeParse('parts/List.tsx').success).toBe(true);
    expect(HyperAppFilePath.safeParse('lib/util.ts').success).toBe(true);
    expect(HyperAppFilePath.safeParse('../App.tsx').success).toBe(false);
  });
});

describe('hyper-app-code version 3', () => {
  it('accepts tsx, ts, css, json and txt files with App.tsx and the theatre fields', () => {
    const app = hyperParseAppCode(JSON.stringify({ ...v3, world: 'garden', hue: 359, schema: { habits: { title: 'text', days: 'list', count: 'number', done: 'boolean', at: 'date' } } }));
    expect(app).toMatchObject({ version: 3, world: 'garden', hue: 359, icon: 'grid', color: 'ocean' });
    expect(app.schema?.habits.days).toBe('list');
    expect(hyperParseAppCode(JSON.stringify(v3)).world).toBeUndefined();
  });
  it('rejects classic files, a missing App.tsx, too many files and invalid theatre fields', () => {
    for (const value of [
      { ...v3, files: { ...v3.files, 'index.html': '' } }, { ...v3, files: { ...v3.files, 'app.js': '' } }, { ...v3, files: { 'parts/App.tsx': '' } },
      { ...v3, files: { 'App.tsx': '', ...many('ts', 32) } }, { ...v3, world: 'moon' }, { ...v3, hue: 360 }, { ...v3, hue: -1 }, { ...v3, hue: 1.5 },
      { ...v3, schema: { habits: { title: 'string' } } }, { ...v3, schema: { __proto__x: {}, ['constructor']: { a: 'text' } } }, { ...v3, extra: true },
    ]) expect(() => hyperParseAppCode(JSON.stringify(value)), JSON.stringify(value)).toThrow();
    expect(() => hyperParseAppCode(JSON.stringify({ ...v3, files: { 'App.tsx': '', ...many('ts', 31) } }))).not.toThrow();
  });
  it('does not read app.json as a kit manifest', () => {
    expect(hyperParseAppCode(JSON.stringify({ ...v3, files: { ...v3.files, 'app.json': '{"kit":2}' } })).files['app.json']).toBe('{"kit":2}');
  });
  it('keeps the 1 MB limit', () => {
    expect(() => hyperParseAppCode(JSON.stringify({ ...v3, files: { 'App.tsx': 'x'.repeat(1024 * 1024) } }))).toThrow('1 MB');
  });
});

it('recognises theatre sources without throwing', () => {
  expect(hyperIsTheatreSource(JSON.stringify(v3))).toBe(true);
  for (const source of [JSON.stringify(v1), JSON.stringify(v2), JSON.stringify({ version: 3 }), '{', '', 'root = HyperApp()', 'null', '[3]', '3'])
    expect(hyperIsTheatreSource(source)).toBe(false);
});

describe('bridge messages from the app frame', () => {
  const frame = {} as MessageEventSource, channel = crypto.randomUUID();
  const message = (data: Record<string, unknown>) => ({ version: 1, channel, id: crypto.randomUUID(), ...data });
  const read = (data: unknown, options: { origin?: string; source?: MessageEventSource | null; expected?: MessageEventSource | null } = {}) =>
    hyperAppBridgeRead({ data, origin: options.origin ?? 'null', source: options.source === undefined ? frame : options.source }, options.expected === undefined ? frame : options.expected, channel);
  /** A Blob that reports any size without holding the bytes. */
  const sized = (size: number) => new (class extends Blob { override get size() { return size; } })(['x']);

  it('names exactly the ten methods of the original bridge as legacy', () => {
    expect([...HYPER_APP_LEGACY_METHODS].sort()).toEqual(['context', 'files.list', 'files.pick', 'files.read', 'project.files', 'project.read', 'project.tasks', 'storage.delete', 'storage.get', 'storage.set']);
  });
  it('parses a legacy request with its exact schema', () => {
    const data = message({ method: 'storage.get', args: { key: 'rows' } });
    expect(read(data)).toEqual({ kind: 'legacy', request: data });
  });
  it('answers a legacy request that fails its schema or its size guard instead of dropping it', () => {
    const bad = message({ method: 'storage.get', args: { key: '' } });
    expect(read(bad)).toEqual({ kind: 'refuse', id: bad.id, error: 'badRequest' });
    const extra = message({ method: 'context', args: {}, extra: 1 });
    expect(read(extra)).toEqual({ kind: 'refuse', id: extra.id, error: 'badRequest' });
    const large = message({ method: 'storage.set', args: { key: 'rows', value: 'x'.repeat(512 * 1024 + 2048) } });
    expect(read(large)).toEqual({ kind: 'refuse', id: large.id, error: 'tooLarge' });
  });
  it('passes any other area.verb method through generically, with its args', () => {
    const data = message({ method: 'files.save', args: { name: 'a.csv', nested: [1, { b: true }] } });
    expect(read(data)).toEqual({ kind: 'generic', request: { id: data.id, method: 'files.save', args: { name: 'a.csv', nested: [1, { b: true }] } } });
    const bare = message({ method: 'host.cancel' });
    expect(read(bare)).toEqual({ kind: 'generic', request: { id: bare.id, method: 'host.cancel', args: {} } });
  });
  it('measures Blobs by their size, not their JSON', () => {
    const blob = new Blob([new Uint8Array(20 * 1024 * 1024)]);
    const data = message({ method: 'files.save', args: { name: 'a.bin', data: blob } });
    expect(read(data)).toMatchObject({ kind: 'generic', request: { args: { data: blob } } });
    const atLimit = message({ method: 'files.save', args: { parts: [sized(512 * 1024 * 1024), sized(512 * 1024 * 1024)] } });
    expect(read(atLimit)?.kind).toBe('generic');
    const overBlobs = message({ method: 'files.save', args: { parts: [sized(512 * 1024 * 1024), sized(512 * 1024 * 1024 + 1)] } });
    expect(read(overBlobs)).toEqual({ kind: 'refuse', id: overBlobs.id, error: 'tooLarge' });
    const overJson = message({ method: 'files.save', args: { text: 'x'.repeat(16 * 1024 * 1024) } });
    expect(read(overJson)).toEqual({ kind: 'refuse', id: overJson.id, error: 'tooLarge' });
  });
  it('refuses a bad method name, an extra top-level key or args that cannot be serialised', () => {
    for (const method of ['files', 'Files.save', 'files.save.now', 'files.sa-ve', 'files.', '.save', 'files_x.save', '1.save', 42, undefined]) {
      const data = message({ method, args: {} });
      expect(read(data), String(method)).toEqual({ kind: 'refuse', id: data.id, error: 'badRequest' });
    }
    const extra = message({ method: 'files.save', args: {}, session: 'other' });
    expect(read(extra)).toEqual({ kind: 'refuse', id: extra.id, error: 'badRequest' });
    const big = message({ method: 'files.save', args: { n: 1n } });
    expect(read(big)).toEqual({ kind: 'refuse', id: big.id, error: 'badRequest' });
    const legacyBig = message({ method: 'storage.set', args: { key: 'a', value: 1n } });
    expect(read(legacyBig)).toEqual({ kind: 'refuse', id: legacyBig.id, error: 'badRequest' });
  });
  it('ignores messages from another channel, origin or source, or without a valid id', () => {
    const data = message({ method: 'files.save', args: {} });
    expect(read({ ...data, channel: crypto.randomUUID() })).toBeUndefined();
    expect(read(data, { origin: 'hyper-app://sandbox' })).toBeUndefined();
    expect(read(data, { source: {} as MessageEventSource })).toBeUndefined();
    expect(read(data, { source: null, expected: null })).toBeUndefined();
    expect(read({ ...data, id: 'not-a-uuid' })).toBeUndefined();
    expect(read({ ...data, id: 7 })).toBeUndefined();
    expect(read({ ...data, version: 2 })).toBeUndefined();
    for (const value of [null, undefined, 'text', 1, []]) expect(read(value)).toBeUndefined();
  });
});
