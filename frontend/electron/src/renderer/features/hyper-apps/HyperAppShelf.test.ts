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
