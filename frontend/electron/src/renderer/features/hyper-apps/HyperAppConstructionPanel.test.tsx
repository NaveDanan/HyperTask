// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import type { HyperAgentEvent } from '@shared/HyperAgent';
import { HyperAppConstructionPanel } from './HyperAppConstructionPanel';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
afterEach(() => { vi.useRealTimers(); });

/** The panel's status lines after `seconds` of building, with a retry `retryIn` seconds away. */
async function statusAfter(locale: string, seconds: number, retryIn: number) {
  return withHyperTestLocale(locale, async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const now = Date.now();
    // After the first tick (one second from now) the build has run `seconds` and the retry is `retryIn` away.
    const started = now + 1000 - seconds * 1000 - 500;
    const events: HyperAgentEvent[] = [{ seq: 1, at: now, scope: { kind: 'app-build', id: 'build' }, kind: 'retry.scheduled', attempt: 1, max: 3, retryAt: now + 1000 + retryIn * 1000 - 100, reason: 'rate' }];
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => root.render(<HyperAppConstructionPanel activity={[]} files={[]} started={started} events={events} />));
    await act(async () => { vi.advanceTimersByTime(1000); });
    const lines = [...host.querySelectorAll('[role="status"]')].map(line => line.textContent);
    await act(async () => root.unmount());
    return lines;
  });
}

it('says one second in Hebrew words and counts the rest', async () => {
  expect(await statusAfter('he', 1, 1)).toEqual(['הבנייה נמשכת שנייה אחת', 'ניסיון נוסף בעוד שנייה']);
  expect(await statusAfter('he', 2, 2)).toEqual(['הבנייה נמשכת 2 שניות', 'ניסיון נוסף בעוד 2 שניות']);
  expect(await statusAfter('he', 7, 5)).toEqual(['הבנייה נמשכת 7 שניות', 'ניסיון נוסף בעוד 5 שניות']);
});

it('keeps the short English form', async () => {
  expect(await statusAfter('en-US', 1, 1)).toEqual(['Building for 1s', 'Trying again in 1s']);
});
