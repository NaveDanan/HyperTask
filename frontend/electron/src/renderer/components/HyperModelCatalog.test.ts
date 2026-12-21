import { expect, it } from 'vitest';
import { hyperEncode, type HyperModelGroup } from '@shared/HyperModels';
import { hyperFavoriteKey, hyperModelName, hyperModelVendor, hyperPickerEntries, hyperPickerSections, hyperSearchEntries } from './HyperModelCatalog';

// The primary endpoint's real listing, in endpoint order.
const ids = ['gpt-6.1-sol', 'claude-opus-5.5', 'claude-sonnet-5.5', 'gpt-4', 'gpt-4-o-preview', 'gpt-5.4-nano', 'gpt-5.6-sol',
  'gpt-6.2-sol', 'mai-code-2-flash', 'claude-haiku-4.5', 'gpt-4-0613', 'gpt-5.3-codex', 'gpt-6-sol', 'gpt-4-0125-preview',
  'gpt-3.5-turbo', 'claude-sonnet-5-5', 'gpt-5.6-luna', 'gpt-4o-mini', 'gpt-4o', 'claude-haiku-4-5', 'gpt-6.1-terra',
  'gpt-4o-mini-2024-07-18', 'gpt-4.1', 'claude-haiku-5-5', 'gpt-6-luna', 'mai-code-2', 'gpt-3.5-turbo-0613', 'gpt-4o-2024-05-13',
  'claude-haiku-5.5', 'gpt-4o-2024-08-06', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5', 'gpt-4o-2024-11-20', 'gpt-4.1-2025-04-14'];
const groups: HyperModelGroup[] = [{ id: 'primary', name: '', defaultModel: 'gpt-6.1-sol', models: ids.map(id => ({ id })) }];
const names = (list: { name: string }[]) => list.map(entry => entry.name);

it('derives human names and keeps unknown IDs', () => {
  expect(Object.fromEntries(['gpt-6.1-sol', 'gpt-5.3-codex', 'gpt-5.4-nano', 'gpt-4o-mini', 'gpt-3.5-turbo', 'claude-opus-5-5', 'claude-haiku-4.5',
    'mai-code-2-flash', 'gpt-4o-2024-08-06', 'gpt-4-0613', 'gpt-4-0125-preview', 'gpt-4-o-preview', 'o4-mini', 'claude-3-5-sonnet-20241022',
    'anthropic/claude-sonnet-5', 'gemini-2.5-flash-lite', 'llama-3.1-70b-4096', 'my-model'].map(id => [id, hyperModelName(id)]))).toEqual({
    'gpt-6.1-sol': 'GPT-6.1 Sol', 'gpt-5.3-codex': 'GPT-5.3 Codex', 'gpt-5.4-nano': 'GPT-5.4 nano', 'gpt-4o-mini': 'GPT-4o mini',
    'gpt-3.5-turbo': 'GPT-3.5 Turbo', 'claude-opus-5-5': 'Claude Opus 5.5', 'claude-haiku-4.5': 'Claude Haiku 4.5',
    'mai-code-2-flash': 'MAI Code 2 Flash', 'gpt-4o-2024-08-06': 'GPT-4o (2024-08-06)', 'gpt-4-0613': 'GPT-4 (0613)',
    'gpt-4-0125-preview': 'GPT-4 (preview, 0125)', 'gpt-4-o-preview': 'GPT-4o (preview)', 'o4-mini': 'o4-mini',
    'claude-3-5-sonnet-20241022': 'Claude 3.5 Sonnet (2024-10-22)', 'anthropic/claude-sonnet-5': 'Claude Sonnet 5',
    'gemini-2.5-flash-lite': 'Gemini 2.5 Flash Lite', 'llama-3.1-70b-4096': 'llama-3.1-70b-4096', 'my-model': 'my-model',
  });
  expect(['gpt-4o', 'claude-opus-5', 'mai-code-2', 'gemini-2.5-pro', 'qwen3'].map(hyperModelVendor)).toEqual(['openai', 'anthropic', 'microsoft', 'google', 'other']);
});

it('collapses dot/dash aliases to the dotted ID unless the dashed one is selected, and keeps hidden selections', () => {
  const entries = hyperPickerEntries(groups);
  expect(entries).toHaveLength(ids.length - 4);
  const opus = entries.find(entry => entry.name === 'Claude Opus 5.5')!;
  expect(opus).toMatchObject({ id: 'claude-opus-5.5', aliases: ['claude-opus-5-5'], key: 'claude-opus-5.5' });
  // claude-haiku-5-5 is listed first, but the dotted spelling wins.
  expect(entries.find(entry => entry.name === 'Claude Haiku 5.5')).toMatchObject({ id: 'claude-haiku-5.5', aliases: ['claude-haiku-5-5'] });
  const picked = hyperPickerEntries(groups, 'claude-opus-5-5');
  expect(picked.find(entry => entry.name === 'Claude Opus 5.5')).toMatchObject({ id: 'claude-opus-5-5', key: 'claude-opus-5-5', aliases: ['claude-opus-5.5'] });
  const hidden: HyperModelGroup[] = [{ id: 'primary', name: '', defaultModel: '', models: [{ id: 'a' }, { id: 'secret', hidden: true }] }];
  expect(hyperPickerEntries(hidden).map(entry => entry.id)).toEqual(['a']);
  expect(hyperPickerEntries(hidden, 'secret').map(entry => entry.id)).toEqual(['a', 'secret']);
  // Aliases on different endpoints are different models.
  const two: HyperModelGroup[] = [groups[0], { id: '00000000-0000-4000-8000-000000000000', name: 'Lab', defaultModel: '', models: [{ id: 'claude-opus-5-5' }] }];
  expect(hyperPickerEntries(two).filter(entry => entry.name === 'Claude Opus 5.5').map(entry => entry.endpointName)).toEqual(['Primary', 'Lab']);
});

it('orders current models newest first per provider and folds snapshots, previews and old generations', () => {
  const sections = hyperPickerSections(hyperPickerEntries(groups));
  expect(sections.map(section => [section.label, names(section.current)])).toEqual([
    ['OpenAI', ['GPT-6.2 Sol', 'GPT-6.1 Sol', 'GPT-6.1 Terra', 'GPT-6 Luna', 'GPT-6 Sol', 'GPT-5.6 Luna', 'GPT-5.6 Sol', 'GPT-5.4 nano', 'GPT-5.3 Codex']],
    ['Anthropic', ['Claude Opus 5.5', 'Claude Sonnet 5.5', 'Claude Haiku 5.5', 'Claude Opus 5', 'Claude Sonnet 5', 'Claude Haiku 4.5']],
    ['Microsoft', ['MAI Code 2', 'MAI Code 2 Flash']],
  ]);
  expect(names(sections[0].older)).toEqual(['GPT-4.1', 'GPT-4.1 (2025-04-14)', 'GPT-4o', 'GPT-4o (2024-11-20)', 'GPT-4o (2024-08-06)',
    'GPT-4o (2024-05-13)', 'GPT-4o (preview)', 'GPT-4o mini', 'GPT-4o mini (2024-07-18)', 'GPT-4', 'GPT-4 (0613)', 'GPT-4 (preview, 0125)',
    'GPT-3.5 Turbo', 'GPT-3.5 Turbo (0613)']);
  expect(sections[1].older).toEqual([]);
  // A lone older generation stays current when nothing newer is listed; custom models are never folded.
  const lan: HyperModelGroup[] = [{ id: 'primary', name: '', defaultModel: '', models: [{ id: 'gpt-4o' }, { id: 'gpt-4o-2024-08-06' }, { id: 'gpt-3.5-turbo-0613', custom: true }] }];
  const [only] = hyperPickerSections(hyperPickerEntries(lan));
  expect([names(only.current), names(only.older)]).toEqual([['GPT-4o', 'GPT-3.5 Turbo (0613)'], ['GPT-4o (2024-08-06)']]);
});

it('labels other endpoints and searches older models, IDs and aliases', () => {
  const lab = '00000000-0000-4000-8000-000000000000';
  const sections = hyperPickerSections(hyperPickerEntries([groups[0], { id: lab, name: 'Lab', defaultModel: '', models: [{ id: 'qwen3-coder' }, { id: 'gpt-6.1-sol' }] }]));
  expect(sections.map(section => [section.tab, section.label, section.hint ?? ''])).toEqual([
    ['openai', 'OpenAI', 'Primary'], ['openai', 'OpenAI', 'Lab'], ['anthropic', 'Anthropic', 'Primary'], ['microsoft', 'Microsoft', 'Primary'], ['endpoint:' + lab, 'Lab', ''],
  ]);
  const entries = hyperPickerEntries(groups);
  expect(names(hyperSearchEntries(entries, 'claude')).slice(0, 3)).toEqual(['Claude Opus 5.5', 'Claude Sonnet 5.5', 'Claude Haiku 5.5']);
  expect(names(hyperSearchEntries(entries, '0613'))).toEqual(['GPT-4 (0613)', 'GPT-3.5 Turbo (0613)']);
  expect(names(hyperSearchEntries(entries, 'haiku-4-5'))).toEqual(['Claude Haiku 4.5']);
  const favorites = new Set([hyperEncode({ endpoint: 'primary', id: 'claude-haiku-4.5' })]);
  expect(names(hyperSearchEntries(entries, 'haiku', favorites))[0]).toBe('Claude Haiku 4.5');
  expect(hyperSearchEntries(entries, 'zzz')).toEqual([]);
});

it('keeps namespaces apart and merges only dot/dash spellings of recognised model versions', () => {
  const mixed: HyperModelGroup[] = [{ id: 'primary', name: '', defaultModel: '', models: [
    { id: 'vendor-a/my-model' }, { id: 'vendor-b/my-model' }, { id: 'my.model' }, { id: 'my-model' },
    { id: 'vendor-a/claude-opus-5.5' }, { id: 'vendor-a/claude-opus-5-5' }, { id: 'vendor-b/claude-opus-5-5' },
  ] }];
  expect(hyperPickerEntries(mixed).map(entry => [entry.id, entry.aliases])).toEqual([
    ['vendor-a/my-model', []], ['vendor-b/my-model', []], ['my.model', []], ['my-model', []],
    ['vendor-a/claude-opus-5.5', ['vendor-a/claude-opus-5-5']], ['vendor-b/claude-opus-5-5', []],
  ]);
});

it('keeps custom version suffixes and numeric namespaces intact when folding aliases', () => {
  const distinct = ['gpt-4o-lab-1.2', 'gpt-4o-lab-1-2', 'mai-experimental-1.2', 'mai-experimental-1-2',
    'claude-opus-5.5-lab/custom', 'claude-opus-5-5-lab/custom', 'lab-1.2/claude-sonnet-5.5', 'lab-1-2/claude-sonnet-5.5'];
  const models = [...distinct, 'lab-1.2/claude-sonnet-5-5'].map(id => ({ id }));
  const entries = hyperPickerEntries([{ ...groups[0], models }]);
  expect(entries.map(entry => entry.id)).toEqual(distinct);
  expect(new Set(entries.map(entry => entry.favorite)).size).toBe(distinct.length);
});

it('gives every spelling of one model a single favorite identity', () => {
  expect(hyperFavoriteKey('claude-opus-5.5')).toBe(hyperFavoriteKey('claude-opus-5-5'));
  expect(hyperFavoriteKey(hyperEncode({ endpoint: 'primary', id: 'claude-opus-5-5', effort: 'high', fast: true }))).toBe(hyperFavoriteKey('claude-opus-5.5'));
  expect(hyperFavoriteKey('vendor-a/my-model')).not.toBe(hyperFavoriteKey('vendor-b/my-model'));
  expect(hyperFavoriteKey('my.model')).not.toBe(hyperFavoriteKey('my-model'));
  const lab = '00000000-0000-4000-8000-000000000000';
  expect(hyperFavoriteKey(hyperEncode({ endpoint: lab, id: 'claude-opus-5.5' }))).not.toBe(hyperFavoriteKey('claude-opus-5.5'));
  const entry = hyperPickerEntries(groups, 'claude-opus-5-5').find(item => item.name === 'Claude Opus 5.5')!;
  expect(entry.favorite).toBe(hyperPickerEntries(groups).find(item => item.name === 'Claude Opus 5.5')!.favorite);
});

it('treats Object.prototype names as unknown model IDs', () => {
  for (const id of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    expect(hyperModelName(id)).toBe(id);
    expect(hyperModelVendor(id)).toBe('other');
  }
});
