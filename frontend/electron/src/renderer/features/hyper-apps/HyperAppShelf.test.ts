import { expect, it } from 'vitest';
import { parseHyperApp } from '@shared/HyperAppProgram';
import { hyperReviseAppData } from './HyperAppShelf';

const source = [
  'root = HyperApp("Trip","plane","ocean","Pack and track expenses",[costs,pack])',
  'costs = HyperLog("Costs",["Amount:number","Category:category"],"Add","€")',
  'pack = HyperList("Pack",["Keys","Camera","Book"],false)',
].join('\n');

const current = parseHyperApp(source);
const data = {
  'log:costs': [{ id: 'lunch', values: ['20', 'Food'] }],
  'list:pack': [{ text: 'Keys', checked: '2026-12-19' }, { text: 'Camera', checked: '' }, { text: 'Charger', checked: '' }],
};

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
    { text: 'Passport', checked: '' }, { text: 'Keys', checked: '2026-12-19' }, { text: 'Charger', checked: '' },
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
    data['list:pack'][0], { text: 'Phone', checked: '' }, data['list:pack'][2], extra,
  ]);
});
