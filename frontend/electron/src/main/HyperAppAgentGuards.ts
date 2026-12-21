import type { HyperAgentMessage } from './HyperAgentTypes';
import type { HyperBotsToolCall } from './HyperBotsStore';

/** App findings can stay identical across edits; detect that stall in addition to the generic unchanged-state guard. */
export function hyperAppAgentStall(calls: HyperBotsToolCall[], view: readonly HyperAgentMessage[]): string | undefined {
  const names = new Map(view.flatMap(m => m.role === 'assistant' ? m.tool_calls?.map(c => [c.id, c.function.name] as const) ?? [] : []));
  const records = view.flatMap(m => {
    if (m.role !== 'tool') return [];
    try { return [{ name: names.get(m.tool_call_id), value: JSON.parse(m.content) }]; } catch { return []; }
  });
  if (calls.some(c => c.function.name === 'app_check')) {
    const checks = records.filter(r => r.name === 'app_check' && Array.isArray(r.value.errors)).slice(-2);
    if (checks.length === 2 && checks.every(r => r.value.errors.length) && JSON.stringify(checks[0]!.value.errors) === JSON.stringify(checks[1]!.value.errors))
      return 'Two consecutive checks reported the same blocking findings. Keep the draft and explain what remains; repeating the same repairs has stalled.';
  }
  if (calls.some(c => ['app_write', 'app_append', 'app_edit'].includes(c.function.name))) {
    const writes = records.filter(r => ['app_write', 'app_append', 'app_edit'].includes(r.name ?? '') && r.value.hash).slice(-3);
    if (writes.length === 3 && writes.every(r => r.value.path === writes[0]!.value.path && r.value.hash === writes[0]!.value.hash))
      return 'The same file content was written three times without progress. Keep the draft and report what is blocking completion.';
  }
}
