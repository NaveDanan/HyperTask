import { expect, it } from 'vitest';
import { hyperAppAgentStall } from './HyperAppAgentGuards';
import type { HyperAgentMessage } from './HyperAgentTypes';
const call = (id: string, name = 'app_check') => ({ id, type: 'function' as const, function: { name, arguments: '{}' } });
it('stops repeated blocking findings even after file revisions, while allowing different findings', () => {
  const view: HyperAgentMessage[] = [
    { role: 'assistant', content: null, tool_calls: [call('a'), call('b')] },
    { role: 'tool', tool_call_id: 'a', content: JSON.stringify({ revision: 1, errors: ['missing handler'] }) },
    { role: 'tool', tool_call_id: 'b', content: JSON.stringify({ revision: 2, errors: ['missing handler'] }) },
  ];
  expect(hyperAppAgentStall([call('b')], view)).toContain('same blocking findings');
  view[2] = { role: 'tool', tool_call_id: 'b', content: JSON.stringify({ revision: 2, errors: ['different issue'] }) };
  expect(hyperAppAgentStall([call('b')], view)).toBeUndefined();
});
it('stops three writes of identical file bytes and preserves the draft for wrap-up', () => {
  const calls = ['a', 'b', 'c'].map(id => call(id, 'app_write'));
  const view: HyperAgentMessage[] = [{ role: 'assistant', content: null, tool_calls: calls }, ...calls.map(c => ({ role: 'tool' as const, tool_call_id: c.id, content: JSON.stringify({ path: 'app.js', hash: 'same' }) }))];
  expect(hyperAppAgentStall([calls[2]!], view)).toContain('same file content');
});
