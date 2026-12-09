import { expect, it } from 'vitest';
import { HyperOutlookActivity, HyperOutlookTypingMs, hyperOutlookBackground, hyperOutlookForeground, hyperOutlookIsBackground, hyperOutlookUserApi, type HyperOutlookUserApi } from './HyperOutlookBackground';

it('marks work started inside hyperOutlookBackground as background across awaits and timers, and nothing else', async () => {
  expect(hyperOutlookIsBackground()).toBe(false);
  const seen = await hyperOutlookBackground(async () => {
    await Promise.resolve();
    const later = await new Promise<boolean>(resolve => setTimeout(() => resolve(hyperOutlookIsBackground()), 0));
    return [hyperOutlookIsBackground(), later];
  });
  expect(seen).toEqual([true, true]);
  expect(hyperOutlookIsBackground()).toBe(false);
  // The bridge's own host and timers run outside a background caller's context.
  expect(hyperOutlookBackground(() => hyperOutlookForeground(() => hyperOutlookIsBackground()))).toBe(false);
});

function api(state: { foreground: number; pid: number; owner?: number; ownerEnabled?: boolean; idleMs: number }): HyperOutlookUserApi {
  return {
    foreground: () => state.foreground,
    processOf: window => window === state.foreground ? state.pid : 0,
    ownerOf: () => state.owner ?? 0,
    enabled: () => state.ownerEnabled ?? true,
    idleMs: () => state.idleMs,
  };
}
it('calls the owner busy only while an Outlook window is in front with recent input, or Outlook shows a dialog', () => {
  const outlook = new Set([4242]);
  const busy = (state: Parameters<typeof api>[0]) => new HyperOutlookActivity(() => outlook, api(state)).busy();
  expect(busy({ foreground: 1, pid: 4242, idleMs: 200 })).toBe(true);
  expect(busy({ foreground: 1, pid: 4242, idleMs: HyperOutlookTypingMs })).toBe(false);
  // Typing in another program (HyperTask itself, or anything else) never holds Outlook work.
  expect(busy({ foreground: 1, pid: 77, idleMs: 0 })).toBe(false);
  expect(busy({ foreground: 0, pid: 4242, idleMs: 0 })).toBe(false);
  // A modal dialog disables its owner window: Outlook is busy even when the owner is not typing.
  expect(busy({ foreground: 1, pid: 4242, owner: 2, ownerEnabled: false, idleMs: 60_000 })).toBe(true);
  expect(busy({ foreground: 1, pid: 4242, owner: 2, ownerEnabled: true, idleMs: 60_000 })).toBe(false);
});
it('never holds work when the Windows calls are unavailable or fail', () => {
  expect(new HyperOutlookActivity(() => new Set([1]), null).busy()).toBe(false);
  const failing = { ...api({ foreground: 1, pid: 1, idleMs: 0 }), processOf: () => { throw new Error('gone'); } };
  expect(new HyperOutlookActivity(() => new Set([1]), failing).busy()).toBe(false);
});
it.skipIf(process.platform !== 'win32')('reads the foreground window and the time since the last input on Windows', () => {
  const user = hyperOutlookUserApi();
  expect(user).not.toBeNull();
  expect(Number.isFinite(user!.idleMs())).toBe(true);
  const window = user!.foreground();
  if (window) expect(user!.processOf(window)).toBeGreaterThan(0);
});
