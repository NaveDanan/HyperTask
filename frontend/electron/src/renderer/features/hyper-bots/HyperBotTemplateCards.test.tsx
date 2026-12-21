// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HyperBotTemplatePickerCard, HyperBotTemplateSaveCard } from './HyperBotTemplateCards';

const templateId = 'artifact-template-sales';
const option = { templateId, name: 'Sales', description: 'Sales slides', extension: 'pptx' as const, size: 160 };
const file = { botId: 'scout', name: 'מכירות.pptx', type: 'pptx' as const, size: 160, digest: 'f'.repeat(64) };
const ok = async () => ({ ok: true, value: undefined });
afterEach(() => vi.unstubAllGlobals());

it('renders Hebrew template controls with a labelled form and keeps preview, selection, skip and save distinct', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const api = { chooseTemplate: vi.fn(ok), answerTemplate: vi.fn(ok), openTemplate: vi.fn(ok) };
  vi.stubGlobal('hypertask', { hyperBots: api });
  await withHyperTestLocale('he', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const click = (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
    try {
      await act(async () => root.render(<>
        <HyperBotTemplateSaveCard messageId="reply" offer={{ id: 'offer', file }} />
        <HyperBotTemplatePickerCard runId="run" botId="scout" botName="Scout"
          picker={{ id: 'picker', format: 'pptx', name: 'new.pptx', options: [option] }} />
      </>));
      expect(host.textContent).toContain('לשמור את הקובץ כתבנית?');
      expect(host.textContent).toContain('המשך ללא תבנית');
      expect(host.querySelector('form')?.getAttribute('aria-labelledby')).toBeTruthy();
      expect(host.querySelector('label input')?.getAttribute('dir')).toBe('auto');
      await click('section button[aria-label]');
      expect(api.openTemplate).toHaveBeenCalledWith({ botId: 'scout', templateId });
      expect(api.chooseTemplate).not.toHaveBeenCalled();
      await click('section > button');
      expect(api.chooseTemplate).toHaveBeenCalledWith({ runId: 'run', pickerId: 'picker', templateId: null });
      await click('li button:first-child');
      expect(api.chooseTemplate).toHaveBeenLastCalledWith({ runId: 'run', pickerId: 'picker', templateId });
      await click('form button[type="button"]');
      expect(api.answerTemplate).toHaveBeenCalledWith({ messageId: 'reply', offerId: 'offer', templateName: null });
      await click('form button[type="submit"]');
      expect(api.answerTemplate).toHaveBeenLastCalledWith({ messageId: 'reply', offerId: 'offer', templateName: 'מכירות' });
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
