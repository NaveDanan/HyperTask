import { expect, it, vi } from 'vitest';
import { HyperAgentGuards } from './HyperAgentGuards';
import { hyperAgentInitialState } from './HyperAgentCheckpoint';

it('does not mistake repeated checks after actual file changes for a stall', () => {
  const queue = vi.fn(), wrap = vi.fn(), guard = new HyperAgentGuards(hyperAgentInitialState().guards, queue, wrap);
  for (let revision = 0; revision < 6; revision++) {
    guard.afterTools([{ id: 'edit', type: 'function', function: { name: 'app_edit', arguments: '{}' } }], [{ role: 'tool', tool_call_id: 'edit', content: '{"ok":true}' }], String(revision));
    guard.afterTools([{ id: 'c', type: 'function', function: { name: 'app_check', arguments: '{}' } }], [{ role: 'tool', tool_call_id: 'c', content: '{"clean":false}' }], String(revision));
  }
  expect(queue).not.toHaveBeenCalled(); expect(wrap).not.toHaveBeenCalled();
});
it('canonicalizes arguments, warns at three unchanged failures and wraps at five', () => {
  const queue = vi.fn(), wrap = vi.fn(), guard = new HyperAgentGuards(hyperAgentInitialState().guards, queue, wrap);
  for (let n = 0; n < 5; n++) guard.afterTools([{ id: 'c', type: 'function', function: { name: 'app_edit', arguments: n % 2 ? '{"a":1,"b":2}' : '{"b":2,"a":1}' } }], [{ role: 'tool', tool_call_id: 'c', content: '{"error":"not unique"}' }], 'r1');
  expect(queue.mock.calls.filter(([n]) => n.key.startsWith('repeat:'))).toHaveLength(1); expect(wrap).toHaveBeenCalledWith('guard');
});
it('excludes plan-only steps from the failing streak', () => {
  const state = hyperAgentInitialState().guards;
  const guard = new HyperAgentGuards(state, vi.fn(), vi.fn());
  for (let n = 0; n < 7; n++) guard.afterTools([{ id: 'p', type: 'function', function: { name: 'update_plan', arguments: '{}' } }], [{ role: 'tool', tool_call_id: 'p', content: '{"error":"bad plan"}' }], 'r1');
  expect(state.fail).toBe(0);
});
