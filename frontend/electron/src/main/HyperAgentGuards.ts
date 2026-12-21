import { createHash } from 'node:crypto';
import type { HyperBotsToolCall } from './HyperBotsStore';
import type { HyperAgentInjection, HyperAgentMessage, HyperAgentRunState } from './HyperAgentTypes';

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)])) : value;
export function hyperAgentFailedOutput(text: string) {
  try { const value = JSON.parse(text); return !!(value?.error || value?.clean === false); } catch { return false; }
}
export class HyperAgentGuards {
  constructor(private state: HyperAgentRunState['guards'], private queue: (notice: HyperAgentInjection) => void, private wrapUp: (reason: 'guard') => void) {}
  afterTools(calls: HyperBotsToolCall[], outputs: HyperAgentMessage[], stateToken: string) {
    const work = calls.filter(call => !['update_plan', 'hyper_read_output'].includes(call.function.name));
    if (!work.length) return;
    const results = new Map(outputs.filter((item): item is Extract<HyperAgentMessage, { role: 'tool' }> => item.role === 'tool').map(item => [item.tool_call_id, item.content]));
    for (const call of work) {
      let args: unknown; try { args = canonical(JSON.parse(call.function.arguments)); } catch { args = call.function.arguments; }
      const key = createHash('sha256').update(call.function.name + JSON.stringify(args)).digest('hex');
      const output = results.get(call.id) ?? '', out = createHash('sha256').update(output).digest('hex'), prev = this.state.repeats[key];
      const n = prev?.out === out && prev.token === stateToken ? prev.n + 1 : 1;
      this.state.repeats[key] = { n, out, token: stateToken };
      if (n === 3) this.queue({ kind: 'notice', key: 'repeat:' + key, text: `You called ${call.function.name} with the same arguments 3 times${hyperAgentFailedOutput(output) ? ' and got the same error' : ''} while nothing changed. Change your approach, inspect the state, or report the blocker.` });
      if (n >= 5) this.wrapUp('guard');
    }
    // Bound guard bookkeeping even when the model varies every argument.
    for (const key of Object.keys(this.state.repeats).slice(0, -128)) delete this.state.repeats[key];
    this.state.fail = work.every(call => hyperAgentFailedOutput(results.get(call.id) ?? '')) ? this.state.fail + 1 : 0;
    if (this.state.fail === 3) this.queue({ kind: 'notice', key: 'failing', text: 'Your last 3 steps all failed. Stop and diagnose: read the errors, check assumptions with a read tool, or report the blocker.' });
    if (this.state.fail >= 6) this.wrapUp('guard');
  }
}
