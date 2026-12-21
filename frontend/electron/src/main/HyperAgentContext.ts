import { randomUUID } from 'node:crypto';
import type { HyperBotsAssistantMessage } from './HyperBotsEngine';
import type { HyperBotsChatMessage } from './HyperBotsStore';
import type { HyperAgentMessage, HyperAgentModelView } from './HyperAgentTypes';
import { hyperDecode } from '@shared/HyperModels';

export interface HyperAgentRouteCaps { mergeUserMessages?: boolean }
export const hyperAgentHarnessItem = (text: string) => /^(?:<system-update>|<conversation-checkpoint>|\[Owner note on the declined call)/.test(text);
export const neutralizeHyperAgentTags = (text: string) => text.replace(/<(\/?)(system-update|conversation-checkpoint)\b/gi, '&lt;$1$2');

/** Rewrite before checkpointing. Approval identity always belongs to exactly one call. */
export function rewriteHyperAgentCallIds(message: HyperBotsAssistantMessage, history: readonly HyperBotsChatMessage[]): HyperBotsAssistantMessage {
  const used = new Set(history.flatMap(item => item.role === 'assistant' ? item.tool_calls?.map(call => call.id) ?? [] : item.role === 'tool' ? [item.tool_call_id] : []));
  return { ...message, ...(message.tool_calls && { tool_calls: message.tool_calls.map(call => {
    let id = typeof call.id === 'string' ? call.id.slice(0, 200) : '';
    if (!id || used.has(id)) do { id = `call_${randomUUID()}`; } while (used.has(id));
    used.add(id); return { ...call, id, function: { ...call.function } };
  }) }) };
}

/** Repair the wire projection only. Never rewrite durable history or feed a projection into safety gates. */
export function normalizeForPrompt(view: readonly HyperAgentMessage[], model: string, caps: HyperAgentRouteCaps = {}): HyperAgentModelView {
  const result: HyperBotsChatMessage[] = [];
  for (let i = 0; i < view.length; i++) {
    const { ref: _ref, incomplete: _incomplete, reasoning, ...item } = view[i]!;
    if (item.role === 'tool') continue;
    result.push(item.role === 'assistant' && reasoning?.model === hyperDecode(model).id ? { ...item, reasoning } as HyperAgentMessage : item);
    if (item.role !== 'assistant' || !item.tool_calls?.length) continue;
    const outputs = new Map<string, Extract<HyperBotsChatMessage, { role: 'tool' }>>();
    for (let j = i + 1; j < view.length && view[j]!.role === 'tool'; j++) {
      const output = view[j]!;
      if (output.role === 'tool' && !outputs.has(output.tool_call_id)) outputs.set(output.tool_call_id, { role: 'tool', tool_call_id: output.tool_call_id, content: output.content });
    }
    for (const call of item.tool_calls) result.push(outputs.get(call.id) ?? { role: 'tool', tool_call_id: call.id, content: '{"error":"aborted"}' });
  }
  if (!caps.mergeUserMessages) return result as HyperAgentModelView;
  const merged: HyperBotsChatMessage[] = [];
  for (const item of result) {
    const last = merged.at(-1);
    if (item.role === 'user' && last?.role === 'user') {
      last.content += `\n\n[${hyperAgentHarnessItem(item.content) ? 'HyperTask' : 'Owner'}]\n${item.content}`;
      if (item.images) last.images = [...last.images ?? [], ...item.images];
    } else merged.push(item.role === 'user' ? { ...item, content: `[${hyperAgentHarnessItem(item.content) ? 'HyperTask' : 'Owner'}]\n${item.content}` } : item);
  }
  return merged as HyperAgentModelView;
}
