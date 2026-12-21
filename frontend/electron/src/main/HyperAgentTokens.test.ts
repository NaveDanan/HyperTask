import { expect, it } from 'vitest';
import { HyperAgentTokenMeter, resolveHyperAgentWindow } from './HyperAgentTokens';

it('counts the system, schemas and images across the whole request', () => {
  const meter = new HyperAgentTokenMeter(undefined, resolveHyperAgentWindow('gpt-6.1-sol'));
  const plain = meter.estimateRequest('system', [], [{ role: 'user', content: 'owner words' }]);
  const richer = meter.estimateRequest('system'.repeat(1000), [{ type: 'function', function: { name: 'read', description: 'd'.repeat(8000), parameters: {} } }], [{ role: 'user', content: 'owner words', images: ['data:image/png;base64,small'] }]);
  expect(richer - plain).toBeGreaterThan(1844 + 2000);
  expect(meter.current(1000)).toBe(1200);
});
it('learns from measured deltas, ignores small changes and resets stale anchors after compaction', () => {
  const meter = new HyperAgentTokenMeter(undefined, resolveHyperAgentWindow('unknown'));
  meter.record(2000, 1000); meter.record(8000, 4000);
  expect(meter.snapshot().calibration).toBe(2);
  meter.record(8100, 4100);
  expect(meter.snapshot().calibration).toBe(2); expect(meter.current(5100)).toBe(10100);
  meter.reset(); expect(meter.current(1000)).toBe(2000); expect(meter.snapshot().lastTotal).toBeUndefined();
});
it('bounds calibration and resolves exact model limits or deliberate overrides', () => {
  const meter = new HyperAgentTokenMeter(undefined, resolveHyperAgentWindow('unknown'));
  meter.record(1000, 1000); meter.record(100000, 4000);
  expect(meter.snapshot().calibration).toBe(2.5);
  expect(resolveHyperAgentWindow('gpt-6.1-sol').contextWindow).toBe(500000);
  expect(resolveHyperAgentWindow('gpt-6.1-sol-custom').contextWindow).toBe(200000);
  const small = resolveHyperAgentWindow('gpt-6.1-sol', { contextWindow: 32000, maxOutputTokens: 4000 }, 150000);
  expect(small).toEqual({ contextWindow: 32000, maxOutputTokens: 4000, profileCap: 150000 });
  expect(new HyperAgentTokenMeter(undefined, small).status(30000)).toMatchObject({ due: true, over: true });
});
