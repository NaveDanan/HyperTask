// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { hyperEncode, type HyperModelGroup } from '@shared/HyperModels';
import { HyperModelPicker } from './HyperModelPicker';
import { HyperBotsOutbox } from '@/features/hyper-bots/HyperBotsController';

const groups: HyperModelGroup[] = [{ id: 'primary', name: 'Studio', defaultModel: 'basic',
  models: [{ id: 'basic' }, { id: 'pro', efforts: ['low', 'high'], defaultEffort: 'high', fast: true }] }];
const render = (model: string) => renderToStaticMarkup(<HyperModelPicker model={model} groups={groups} onModel={vi.fn()} />);

it('shows thinking and Fast only for supported models and reflects the stored choice', () => {
  expect(render('basic')).not.toMatch(/Thinking|Fast mode/);
  expect(render('legacy')).toContain('legacy');
  expect(render('pro')).toContain('High');
  const picked = render(hyperEncode({ endpoint: 'primary', id: 'pro', effort: 'low', fast: true }));
  expect(picked).toContain('aria-label="Thinking"');
  expect(picked).toContain('Low');
  expect(picked).toMatch(/aria-label="Fast mode"[^>]*aria-pressed="true"/);
});

it('restores the bot composer choice per user and forgets it when returning to bot defaults', () => {
  const picked = hyperEncode({ endpoint: 'primary', id: 'pro', effort: 'low', fast: true });
  new HyperBotsOutbox('user1').setModel(picked);
  expect(new HyperBotsOutbox('user1').getModel()).toBe(picked);
  expect(new HyperBotsOutbox('user2').getModel()).toBe('');
  new HyperBotsOutbox('user1').setModel('');
  expect(new HyperBotsOutbox('user1').getModel()).toBe('');
});
