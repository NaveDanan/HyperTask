import { expect, it, vi } from 'vitest';
import { parseHyperApp } from '@shared/HyperAppProgram';
import { hyperLogSummary, hyperReadShelf, hyperReviseAppData } from './HyperAppShelf';

const source = [
  'root = HyperApp("Trip","plane","ocean","Pack and track expenses",[costs,pack])',
  'costs = HyperLog("Costs",["Amount:number","Category:category"],"Add","€")',
  'pack = HyperList("Pack",["Keys","Camera","Book"],false)',
].join('\n');

const current = parseHyperApp(source);
const data = {
  'log:costs': [{ id: 'lunch', values: ['20', 'Food'] }],
  'list:pack': [{ text: 'Keys', checked: '2026-12-19', manual: false }, { text: 'Camera', checked: '', manual: false }, { text: 'Charger', checked: '', manual: true }],
};

it('keeps calculator inputs with their labels when a chat edit reorders or replaces them', () => {
  const calc = (labels: string[], formula: string) => parseHyperApp([
    'root = HyperApp("Tip","wallet","mint","",[total])',
    'total = HyperCalc("Total",' + JSON.stringify(labels) + ',"' + formula + '","$")',
  ].join('\n'));
  const original = calc(['Price', 'Tip %'], 'a*(1+b/100)');
  const saved = { 'calc:total': ['100', '10'] };
  expect(hyperReviseAppData(saved, original, original)).toEqual(saved);
  expect(hyperReviseAppData(saved, original, calc(['Tip %', 'Price'], 'b*(1+a/100)'))?.['calc:total']).toEqual(['10', '100']);
  expect(hyperReviseAppData(saved, original, calc(['Price', 'Tax'], 'a+b'))?.['calc:total']).toEqual(['100', '']);
  expect(hyperReviseAppData(saved, original, calc(['Price', 'Price'], 'a+b'))).not.toHaveProperty('calc:total');
  expect(hyperReviseAppData(saved, original, current)).not.toHaveProperty('calc:total');
});

it('maps entries by field name and type when a log is extended or reordered', () => {
  const revised = parseHyperApp(source.replace('"Amount:number","Category:category"', '"Category:category","Date:date","Amount:number"'));
  expect(hyperReviseAppData(data, current, revised)?.['log:costs']).toEqual([{ id: 'lunch', values: ['Food', '', '20'] }]);
  expect(data['log:costs'][0]!.values).toEqual(['20', 'Food']);
  const incompatible = parseHyperApp(source.replace('Amount:number', 'Amount:text'));
  expect(hyperReviseAppData(data, current, incompatible)).toBeUndefined();
  expect(hyperReviseAppData({}, current, incompatible)).toEqual({});
});

it('applies checklist revisions while retaining manual additions, removals and checks', () => {
  const revised = parseHyperApp(source.replace('"Keys","Camera"', '"Passport","Keys"'));
  expect(hyperReviseAppData(data, current, revised)?.['list:pack']).toEqual([
    { text: 'Passport', checked: '', manual: false }, data['list:pack'][0], data['list:pack'][2],
  ]);
});

it('retains the original total and grouping across multiple reorders of a populated log', () => {
  const original = parseHyperApp(source.replace('"Category:category"', '"Category:category","Budget:number","Place:category"'));
  const swapped = parseHyperApp(source.replace('"Amount:number"', '"Budget:number","Place:category","Amount:number"'));
  const log = { 'log:costs': [{ id: 'lunch', values: ['20', 'Food', '100', 'Rome'] }] };
  const updated = hyperReviseAppData(log, original, swapped)!;
  const summary = { amount: 'Amount:number', category: 'Category:category' };
  expect(updated['summary:costs']).toEqual(summary);
  expect(hyperReviseAppData(updated, swapped, original)?.['summary:costs']).toEqual(summary);
});

it('keeps a second occurrence added by hand even if its matching starter is removed', () => {
  const extra = { text: 'Camera', checked: '2026-12-20' };
  const duplicate = { 'list:pack': [...data['list:pack'], extra] };
  expect(hyperReviseAppData(duplicate, current, current)).toEqual(duplicate);
  const revised = parseHyperApp(source.replace('"Camera"', '"Phone"'));
  expect(hyperReviseAppData(duplicate, current, revised)?.['list:pack']).toEqual([
    data['list:pack'][0], { text: 'Phone', checked: '', manual: false }, data['list:pack'][2], extra,
  ]);
});

it('preserves checked rows of unknown origin when removing a starter with the same text', () => {
  const row = { text: 'Camera', checked: '2026-12-20' };
  const removed = parseHyperApp(source.replace('"Camera",', ''));
  expect(hyperReviseAppData({ 'list:pack': [row] }, current, removed)?.['list:pack']).toEqual([row]);
});

it('keeps an unmarked starter in place and prefers an explicit match when available', () => {
  const passport = { text: 'Passport', checked: '2026-12-20' };
  const [keys, camera] = data['list:pack'];
  const known = { ...passport, checked: '', manual: false };
  const old = parseHyperApp(source.replace('"Camera"', '"Passport","Camera"'));
  const next = parseHyperApp(old.source.replace('"Book"', '"Book","Phone"'));
  const revise = (rows: unknown[]) => hyperReviseAppData({ 'list:pack': rows }, old, next)?.['list:pack'];
  const phone = { text: 'Phone', checked: '', manual: false };
  expect(revise([keys, passport, camera])).toEqual([keys, passport, camera, phone]);
  expect(revise([keys, passport, camera, known])).toEqual([keys, known, camera, phone, passport]);
});

it('resets stale summaries when an empty log is redesigned or removed', () => {
  const cleared = { 'log:costs': [], 'summary:costs': { amount: 'Amount:number', category: 'Category:category' } };
  const budget = parseHyperApp(source.replace('Amount:number', 'Budget:number'));
  const both = parseHyperApp(source.replace('"Amount:number"', '"Budget:number","Amount:number"'));
  const updated = hyperReviseAppData(cleared, current, budget)!;
  const restored = hyperReviseAppData(updated, budget, both)!;
  expect(hyperLogSummary(both.widgets[0]!.fields!, restored['summary:costs']).amount).toBe('Budget:number');
  const listOnly = parseHyperApp(source.replace('costs,pack', 'pack').replace(/costs = .+\n/, ''));
  expect(hyperReviseAppData(cleared, current, listOnly)).not.toHaveProperty('summary:costs');
});

it('lists version 3 (HyperTheatre) apps on the shelf next to classic apps', () => {
  const theatre = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Habits', subtitle: '', files: { 'App.tsx': 'export default function App() { return <main />; }\n' } });
  const classic = JSON.stringify({ format: 'hyper-app-code', version: 1, name: 'Notes', subtitle: '', files: { 'index.html': '<main>Notes</main>' } });
  expect(parseHyperApp(theatre)).toMatchObject({ version: 3, name: 'Habits', widgets: [] });
  expect(parseHyperApp(classic).name).toBe('Notes');
  const prefix = 'hypertask.hyperApps.app.';
  const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
  const storage: Record<string, unknown> = {
    [prefix + ids[0]]: JSON.stringify({ id: ids[0], createdAt: 1, source: classic, history: [], data: {} }),
    [prefix + ids[1]]: JSON.stringify({ id: ids[1], createdAt: 2, source: theatre, history: [], data: {} }),
  };
  vi.stubGlobal('localStorage', Object.assign(Object.create({ getItem: (key: string) => storage[key] ?? null }), storage));
  try {
    const shelf = hyperReadShelf(prefix);
    expect(shelf.apps.map(app => app.id).sort()).toEqual(ids);
    expect(shelf.failed).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});
