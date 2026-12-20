import { expect, it, vi } from 'vitest';
import { HYPER_APP_LIMIT, hyperCalculate, parseHyperApp } from '@shared/HyperAppProgram';
import { buildHyperApp } from './HyperAppBuilder';
import { streamHyperAppOpenCode } from './HyperAppOpenCode';

vi.mock('./HyperAppOpenCode', () => ({ streamHyperAppOpenCode: vi.fn() }));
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

it('requests one repair for a missing project widget and streams the replacement', async () => {
  const fixed = source.replace(timer, 'work = HyperProject("This week","upcoming")');
  const stream = vi.mocked(streamHyperAppOpenCode);
  stream.mockImplementationOnce(async (_, emit) => emit(source))
    .mockImplementationOnce(async (_, emit) => { emit(header + '\n'); emit(fixed.slice(header.length + 1)); });
  const updates = vi.fn();
  expect(await buildHyperApp({ id: 'new', request: 'Add my project', linked: true, previous: source }, updates, new AbortController().signal)).toEqual(fixed);
  expect(stream.mock.calls[1]![0]).toContain('Include a HyperProject');
  expect(updates).toHaveBeenLastCalledWith(fixed, true);
});

it('repairs a program that only exceeds the size limit after serialization', async () => {
  const ids = ['l0', 'l1', 'l2', 'l3', 'l4', 'l5'];
  const items = JSON.stringify(Array(30).fill('x'.repeat(62)));
  const compact = [
    'root=HyperApp("Test","clock","mint","",[' + ids.join(',') + ',count])',
    ...ids.map(id => id + '=HyperList("List",' + items + ',false)'),
    'count=HyperCounter("Count",1e-6,1e-6,"",true)',
  ].join('\n');
  expect(compact.length).toBeLessThan(HYPER_APP_LIMIT);
  vi.mocked(streamHyperAppOpenCode).mockImplementationOnce(async (_, emit) => emit(compact))
    .mockImplementationOnce(async (_, emit) => emit(source));
  const app = await buildHyperApp({ id: 'test', request: 'Focus', linked: false }, vi.fn(), new AbortController().signal);
  expect(parseHyperApp(app).source).toBe(source);
});
