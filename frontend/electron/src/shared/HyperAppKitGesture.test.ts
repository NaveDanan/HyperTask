// @vitest-environment happy-dom
// The gesture port as a browser frame has it: one MessagePort class whose prototype app code can patch.
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { hyperAppClient } from './HyperAppKit';

class FakePort { sent: unknown[] = []; postMessage(message: unknown) { this.sent.push(message); } close() {} }
class FakeChannel { port1 = new FakePort(); port2 = new FakePort(); }
let channel: FakeChannel;

beforeAll(() => {
  vi.useFakeTimers();
  vi.stubGlobal('parent', { postMessage: vi.fn() });
  vi.stubGlobal('MessageChannel', class extends FakeChannel { constructor() { super(); channel = this; } });
  Object.defineProperty(document, 'images', { configurable: true, value: [] });
  hyperAppClient(crypto.randomUUID(), 'null', undefined, false, ['files.save']);
});
afterAll(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const trusted = (event: Event) => { Object.defineProperty(event, 'isTrusted', { value: true }); dispatchEvent(event); vi.advanceTimersByTime(100); };

it('reports trusted presses and Enter or Space only', () => {
  trusted(new Event('pointerdown'));
  trusted(new KeyboardEvent('keydown', { key: 'a' }));
  trusted(new KeyboardEvent('keydown', { key: 'Enter' }));
  dispatchEvent(new Event('pointerdown'));
  expect(channel.port1.sent).toEqual(['pointerdown', 'keydown']);
});

it('keeps the port out of reach of app code that patches prototypes after the client ran', () => {
  channel.port1.sent = [];
  const captured: unknown[] = [];
  const original = FakePort.prototype.postMessage, RealKeyboardEvent = KeyboardEvent;
  // An app keeps the port it sees as `this`, and replaces KeyboardEvent so that every key would count.
  FakePort.prototype.postMessage = function (this: FakePort, message: unknown) { captured.push(this); original.call(this, message); };
  vi.stubGlobal('KeyboardEvent', class {});
  try {
    trusted(new Event('pointerdown'));
    trusted(new RealKeyboardEvent('keydown', { key: 'a' }));
    trusted(new RealKeyboardEvent('keydown', { key: ' ' }));
    expect(captured).toEqual([]);
    expect(channel.port1.sent).toEqual(['pointerdown', 'keydown']);
  } finally { FakePort.prototype.postMessage = original; vi.stubGlobal('KeyboardEvent', RealKeyboardEvent); }
});

it('counts a trusted file drop as a press', () => {
  channel.port1.sent = [];
  trusted(new Event('drop'));
  dispatchEvent(new Event('drop'));
  expect(channel.port1.sent).toEqual(['drop']);
});
