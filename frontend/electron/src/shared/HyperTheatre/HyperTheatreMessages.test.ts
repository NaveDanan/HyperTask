import { expect, it } from 'vitest';
import { HyperTheatreHostMessage, hyperTheatreMessage } from './HyperTheatreMessages';

const channel = crypto.randomUUID();
const frame = {} as MessageEventSource;
const from = (data: unknown, change: Partial<{ source: MessageEventSource | null; origin: string }> = {}) => ({ source: frame, origin: 'null', data, ...change });

it('accepts ready, picked and error messages from that frame and channel', () => {
  for (const data of [
    { type: 'hyper-theatre-ready', channel },
    { type: 'hyper-theatre-picked', channel, at: 'App.tsx:31', tag: 'button', text: 'Add' },
    { type: 'hyper-theatre-error', channel, message: 'x is not defined' },
    { type: 'hyper-theatre-error', channel, message: 'x is not defined', at: 'parts/List.tsx:4' },
  ]) expect(hyperTheatreMessage(from(data), frame, channel)).toEqual(data);
});

it('rejects other windows, origins, channels, shapes and oversized fields', () => {
  const ready = { type: 'hyper-theatre-ready', channel };
  expect(hyperTheatreMessage(from(ready, { source: {} as MessageEventSource }), frame, channel)).toBeUndefined();
  expect(hyperTheatreMessage(from(ready, { source: null }), frame, channel)).toBeUndefined();
  expect(hyperTheatreMessage(from(ready), null, channel)).toBeUndefined();
  expect(hyperTheatreMessage(from(ready, { origin: 'file://' }), frame, channel)).toBeUndefined();
  for (const data of [
    { ...ready, channel: crypto.randomUUID() }, { ...ready, extra: 1 }, { type: 'hyper-theatre-pick', channel, on: true },
    { type: 'hyper-theatre-picked', channel, at: 'x'.repeat(161), tag: 'b', text: '' },
    { type: 'hyper-theatre-picked', channel, at: 'App.tsx:1', tag: 'x'.repeat(41), text: '' },
    { type: 'hyper-theatre-picked', channel, at: 'App.tsx:1', tag: 'b', text: 'x'.repeat(121) },
    { type: 'hyper-theatre-error', channel, message: 'x'.repeat(501) },
    { type: 'hyper-theatre-error', channel, message: 'm', at: 'x'.repeat(161) },
    null, 'ready', [ready],
  ]) expect(hyperTheatreMessage(from(data), frame, channel), JSON.stringify(data)).toBeUndefined();
});

it('validates the host pick message', () => {
  expect(HyperTheatreHostMessage.safeParse({ type: 'hyper-theatre-pick', channel, on: true }).success).toBe(true);
  expect(HyperTheatreHostMessage.safeParse({ type: 'hyper-theatre-pick', channel, on: 'yes' }).success).toBe(false);
});
