import { expect, it } from 'vitest';
import { hyperAppInputMessage, hyperAppSystemPromptV1, hyperAppSystemPromptV2, hyperAppSystemPrompt, hyperAppWriteBytes } from './HyperAppPrompts';
import {hyperAppKitReference} from '@shared/HyperAppKitManifest';
it('keeps request-derived content out of the static prompt and preserves revision requests in bounded data', () => {
  const request = { id: crypto.randomUUID(), request: 'A < B', linked:false, locale:'en-US' as const, transport:{kind:'endpoint' as const, model:'test'}, history:['Keep search'] };
  expect(hyperAppSystemPromptV1('en-US')).not.toContain(request.request);
  expect(hyperAppSystemPromptV1('he')).toContain('dir=rtl');
  expect(hyperAppInputMessage(request)).toContain('A \\u003c B');
  expect(hyperAppInputMessage(request)).toContain('Keep search');
  expect(hyperAppWriteBytes(1000)).toBe(8192); expect(hyperAppWriteBytes(100000)).toBe(24576);
});
it('uses the manifest and golden example for new kit2 apps while saved v1 revisions keep their rules',()=>{
  const base={request:'A useful tool',locale:'en-US' as const};
  expect(hyperAppSystemPrompt(base)).toContain(hyperAppKitReference('en-US'));
  expect(hyperAppSystemPromptV2('he')).toContain('מדף הקריאה');
  const previous=JSON.stringify({format:'hyper-app-code',version:1,name:'Legacy',subtitle:'',files:{'index.html':'<main>Legacy</main>'}});
  expect(hyperAppSystemPrompt({...base,previous})).toBe(hyperAppSystemPromptV1('en-US'));
  expect(hyperAppSystemPrompt(base)).not.toContain(base.request);
});
