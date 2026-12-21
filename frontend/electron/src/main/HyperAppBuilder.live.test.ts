import { expect, it } from 'vitest';
import { parseHyperApp } from '@shared/HyperAppProgram';
import { buildHyperApp } from './HyperAppBuilder';
import { streamHyperAppOpenCode } from './HyperAppOpenCode';

const cases = [
  { request: 'Make a water bottle tracker for 2.5L a day in 250 ml steps and a quick stretch break timer.', linked: false, want: ['HyperCounter', 'HyperTimer'] },
  { request: 'Build a release cockpit showing overdue tasks with a launch checklist and notes for blockers.', linked: true, want: ['HyperProject', 'HyperList', 'HyperNote'] },
  { request: 'I want to track a trip budget in euros. Record each purchase by category and date, show spending by category and calculate my daily budget.', linked: false, want: ['HyperLog', 'HyperCalc'] },
];

const model = process.env.HYPER_APPS_LIVE_MODEL;
it.skipIf(!process.env.HYPER_APPS_LIVE || !model).each(cases)('OpenCode test model builds $request', async ({ request, linked, want }) => {
  const previews = new Set<string>();
  const source = await buildHyperApp({ id: crypto.randomUUID(), request, linked, transport: { kind: 'endpoint', model: model! } }, raw => {
    try { previews.add(parseHyperApp(raw, true).source); } catch { /* incomplete header */ }
  }, AbortSignal.timeout(150_000), { stream: (...args) => streamHyperAppOpenCode(...args, 'xhigh') });
  console.log(source);
  expect(previews.size).toBeGreaterThan(1);
  expect(parseHyperApp(source).widgets.map(w => w.name)).toEqual(expect.arrayContaining(want));
  if (want.includes('HyperCounter')) expect(source).toMatch(/,2500,250,"ml",true/i);
  if (linked) {
    expect(source).toContain('"overdue"');
    expect(source).not.toContain('[],false');
  }
}, 160_000);
