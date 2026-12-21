import { expect, it } from 'vitest';
import { hyperAppInputMessage, hyperAppSystemPromptV1, hyperAppWriteBytes } from './HyperAppPrompts';
it('keeps request-derived content out of the static prompt and preserves revision requests in bounded data', () => {
  const request = { id: crypto.randomUUID(), request: 'A < B', linked:false, locale:'en-US' as const, transport:{kind:'endpoint' as const, model:'test'}, history:['Keep search'] };
  expect(hyperAppSystemPromptV1('en-US')).not.toContain(request.request);
  expect(hyperAppSystemPromptV1('he')).toContain('dir=rtl');
  expect(hyperAppInputMessage(request)).toContain('A \\u003c B');
  expect(hyperAppInputMessage(request)).toContain('Keep search');
  expect(hyperAppWriteBytes(1000)).toBe(8192); expect(hyperAppWriteBytes(100000)).toBe(24576);
});
