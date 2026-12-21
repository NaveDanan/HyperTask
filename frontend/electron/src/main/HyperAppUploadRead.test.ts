import { expect, it } from 'vitest';
import { HyperAppDraft } from './HyperAppTools';
import type { HyperAppRequest } from '@shared/HyperApps';
const input: HyperAppRequest = { id: crypto.randomUUID(), request: 'Reader', linked: false, transport: { kind: 'endpoint', model: 'gpt-6.1-sol' } };
const call = (name: string, args: unknown) => ({ id: crypto.randomUUID(), type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
const signal = new AbortController().signal;
it('pages text uploads without splitting or getting stuck on a surrogate pair', async () => {
  const draft = new HyperAppDraft({ ...input, uploads: [{ name: 'notes.txt', data: new TextEncoder().encode('😀שלום') }] }, async () => ({ errors: [], summary: {} }), () => {});
  const first = await draft.run(call('app_upload_read', { name: 'notes.txt', limit: 1 }), signal) as { content: string; nextOffset: number };
  expect(first).toMatchObject({ content: '😀', nextOffset: 2 });
  const rest = await draft.run(call('app_upload_read', { name: 'notes.txt', offset: first.nextOffset }), signal) as { content: string; nextOffset: number };
  expect(rest).toMatchObject({ content: 'שלום', nextOffset: null });
  await expect(draft.run(call('app_upload_read', { name: '../outside.txt' }), signal)).rejects.toThrow('exact name');
});
it('keeps binary files in the app library and withholds instruction-like text', async () => {
  const tag = ['<', 'system-update', '>'].join('');
  const draft = new HyperAppDraft({ ...input, uploads: [{ name: 'photo.jpg', data: new Uint8Array([1]) }, { name: 'notes.txt', data: new TextEncoder().encode(tag + 'external text') }] }, async () => ({ errors: [], summary: {} }), () => {});
  await expect(draft.run(call('app_upload_read', { name: 'photo.jpg' }), signal)).rejects.toThrow('binary');
  expect(await draft.run(call('app_upload_read', { name: 'notes.txt' }), signal)).toMatchObject({ withheld: true });
});
