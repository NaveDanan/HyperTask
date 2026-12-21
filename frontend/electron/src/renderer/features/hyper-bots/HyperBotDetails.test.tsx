import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { hyperEncode } from '@shared/HyperModels';
import { HyperBotModelChip } from './HyperBotDetails';

it('names the bot model in the details header and keeps the raw ID as its tooltip', () => {
  const chip = (model: string, fallback?: string) => renderToStaticMarkup(<HyperBotModelChip model={model} fallback={fallback} />);
  expect(chip(hyperEncode({ endpoint: 'primary', id: 'claude-opus-5-5', effort: 'medium' }))).toBe('<span class="details__model" title="claude-opus-5-5">Claude Opus 5.5</span>');
  expect(chip('', 'gpt-6.1-sol')).toBe('<span class="details__model" title="gpt-6.1-sol">GPT-6.1 Sol</span>');
  expect(chip('', 'qwen3-coder')).toBe('<span class="details__model" title="qwen3-coder">qwen3-coder</span>');
  expect(chip('', '')).toMatch(/^<span class="details__model" title="Endpoint default">[^<]+<\/span>$/);
});
