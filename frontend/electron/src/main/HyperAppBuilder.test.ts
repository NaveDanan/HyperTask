import { expect, it } from 'vitest';
import { hyperCalculate, parseHyperApp } from '@shared/HyperAppProgram';

const header = 'root = HyperApp("Focus","clock","mint","One thing at a time",[work,list])';
const timer = 'work = HyperTimer("Focus",25)';
const list = 'list = HyperList("Today",["Plan","Review"],true)';
const source = [header, timer, list].join('\n');

it('previews complete widgets without accepting incomplete apps', () => {
  const partial = source.slice(0, -5);
  expect(parseHyperApp(partial, true).widgets).toEqual([{ id: 'work', name: 'HyperTimer', title: 'Focus' }]);
  expect(() => parseHyperApp(partial)).toThrow();
  expect(parseHyperApp(source).source).toBe(source);
});

it.each(['list = HyperTimer("Invalid",0)', 'list = HyperNote("Title",@OpenUrl("https://example.com"))',
  'list = HyperCalc("Calc",["X"],"a.constructor","")', 'list = HyperApp("Cycle","box","iris","",[list])',
  'list = HyperNote("Title","Text")\nwork = HyperTimer("Override",20)'])('rejects %s', line => {
  expect(() => parseHyperApp([header, timer, line].join('\n'))).toThrow();
});

it('uses OpenUI arithmetic with numeric inputs', () => {
  expect(hyperCalculate('a * (1 + b / 100)', [80, 25])).toBe(100);
  expect(hyperCalculate('a / b', [500, 0])).toBeUndefined();
  expect(hyperCalculate('a / (b - 2) + 3', [500, 2])).toBeUndefined();
});
