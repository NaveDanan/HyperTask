import { expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ BrowserWindow: vi.fn(), session: {} }));
import { HyperAppDraft, hyperAppToolSpecs } from './HyperAppTools';
import type { HyperAppCheckResult } from './HyperAppCheck';
const signal = new AbortController().signal;
const call = (name: string, args: unknown) => ({ id: crypto.randomUUID(), type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
const finish = { name: 'Expenses', subtitle: '', requirements: [{ requirement: 'Record expenses', status: 'met', where: 'index.html:main' }] };
async function checked(result: HyperAppCheckResult) {
  const draft = new HyperAppDraft({ id: crypto.randomUUID(), request: 'Expenses', linked: false, transport: { kind: 'endpoint', model: 'gpt-6.1-sol' } }, async () => result, vi.fn());
  await draft.run(call('app_write', { path: 'index.html', expectedHash: null, content: '<main>Expenses</main>' }), signal);
  await draft.run(call('app_check', {}), signal);
  return draft;
}
it('requires an interaction check and an honest requirement map to real files', async () => {
  const load = await checked({ mode: 'load', errors: [], summary: {} });
  await expect(load.run(call('app_finish', finish), signal)).rejects.toThrow('mode:interact');
  const draft = await checked({ mode: 'interact', errors: [], summary: {} });
  await expect(draft.run(call('app_finish', { name: 'Expenses', subtitle: '' }), signal)).rejects.toThrow();
  await expect(draft.run(call('app_finish', { ...finish, requirements: [{ ...finish.requirements[0], where: 'absent.js:save' }] }), signal)).rejects.toThrow('existing app file');
  await draft.run(call('app_finish', finish), signal);
  expect(draft.requirements).toEqual(finish.requirements);
});
it('only acknowledges named interaction errors; startup errors and data loss still block', async () => {
  const issue = { error: 'runtime Save: Intentional test', phase: 'interact' as const, control: 'Save' };
  const draft = await checked({ mode: 'interact', errors: [issue.error], blocking: [issue], summary: {} });
  await expect(draft.run(call('app_finish', finish), signal)).rejects.toThrow('blocking errors');
  await draft.run(call('app_finish', { ...finish, acknowledged: [{ control: 'Save', reason: 'Intentional diagnostic button' }] }), signal);
  expect(draft.final).toBeTruthy();
  for (const result of [{ mode: 'interact' as const, errors: ['Saved data was cleared'], summary: {} }, { mode: 'interact' as const, errors: [issue.error], blocking: [{ ...issue, phase: 'load' as const }], summary: {} }]) {
    const blocked = await checked(result);
    await expect(blocked.run(call('app_finish', { ...finish, acknowledged: [{ control: 'Save', reason: 'Ignore' }] }), signal)).rejects.toThrow('blocking errors');
  }
});
it('keeps reload failures blocking beyond the model diagnostic limit', async () => {
  const issues = Array.from({ length: 20 }, (_, i) => ({ phase: 'interact' as const, control: 'Test', error: 'Test ' + i }));
  const draft = await checked({ mode: 'interact', summary: {}, errors: issues.map(item => item.error),
    blocking: [...issues, { phase: 'reload', error: 'Saved entries disappeared' }] });
  await expect(draft.run(call('app_finish', { ...finish, acknowledged: [{ control: 'Test', reason: 'Diagnostics' }] }), signal)).rejects.toThrow('blocking errors');
  expect(draft.final).toBeUndefined();
});
it('makes the twelve-step bound visible to the model', () => {
  expect(hyperAppToolSpecs.find(tool => tool.function.name === 'app_check')!.function.description).toContain('at most 12');
});
