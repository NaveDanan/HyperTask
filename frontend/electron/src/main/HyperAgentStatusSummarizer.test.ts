import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HyperAgentEventPayload } from '@shared/HyperAgent';
import type { HyperAgentSample, HyperAgentSampleInput } from './HyperAgentModel';
import { HyperAgentStatusSummarizer, sanitizeHyperAgentStatus } from './HyperAgentStatusSummarizer';

const sampleReply = (content: string | null): HyperAgentSample => ({
  message: { role: 'assistant', content },
  finish: content ? 'stop' : 'empty',
  incomplete: [],
});

afterEach(() => {
  vi.useRealTimers();
});

describe('sanitizeHyperAgentStatus', () => {
  it('strips quotes, markdown, bullets, trailing periods, newlines, and <think> tags', () => {
    expect(sanitizeHyperAgentStatus('"Inspecting Q4 budget sheet."')).toBe('Inspecting Q4 budget sheet');
    expect(sanitizeHyperAgentStatus('**Reviewing `report.md` changes...**\nSecond line ignored')).toBe(
      'Reviewing report.md changes',
    );
    expect(sanitizeHyperAgentStatus('- Checking calendar conflicts:')).toBe('Checking calendar conflicts');
    expect(sanitizeHyperAgentStatus('<think>internal plan</think>\nUpdating staffing table.')).toBe(
      'Updating staffing table',
    );
    expect(sanitizeHyperAgentStatus('   ')).toBeNull();
    expect(sanitizeHyperAgentStatus('""')).toBeNull();
    expect(sanitizeHyperAgentStatus(null)).toBeNull();
  });

  it('truncates lines longer than 72 characters cleanly', () => {
    const long =
      'Analyzing every single quarterly spreadsheet tab and comparing year over year department variance metrics';
    const sanitized = sanitizeHyperAgentStatus(long);
    expect(sanitized).not.toBeNull();
    expect(sanitized!.length).toBeLessThanOrEqual(72);
    expect(sanitized!.endsWith('…')).toBe(true);
  });
});

describe('HyperAgentStatusSummarizer', () => {
  it('calls the exact selected model with non-reasoning, tool-free, non-streaming options', async () => {
    vi.useFakeTimers();
    const calls: HyperAgentSampleInput[] = [];
    const emitted: Array<Extract<HyperAgentEventPayload, { kind: 'status.updated' }>> = [];
    const engine = {
      sample: vi.fn(async (input: HyperAgentSampleInput) => {
        calls.push(input);
        return sampleReply('"Reviewing Q4 variance sheet."');
      }),
    };
    const abort = new AbortController();
    const summarizer = new HyperAgentStatusSummarizer({
      engine,
      modelId: 'selected-model-42',
      userPrompt: 'Compare Q4 budget variance',
      emit: ev => emitted.push(ev),
      signal: abort.signal,
      debounceMs: 120,
    });

    summarizer.onEvent({ kind: 'run.started', maxSteps: 10, resumed: false });
    expect(calls).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(120);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      model: 'selected-model-42',
      tools: [],
      toolChoice: 'none',
      reasoning: false,
      stream: false,
      maxOutputTokens: 48,
      timeoutMs: 8000,
    });
    expect(emitted).toEqual([
      { kind: 'status.updated', text: 'Reviewing Q4 variance sheet', step: 1, source: 'model' },
    ]);
    summarizer.dispose();
  });

  it('debounces and coalesces parallel tool.started bursts into one request', async () => {
    vi.useFakeTimers();
    const calls: HyperAgentSampleInput[] = [];
    const emitted: string[] = [];
    const engine = {
      sample: vi.fn(async (input: HyperAgentSampleInput) => {
        calls.push(input);
        return sampleReply('Reading budget and notes files');
      }),
    };
    const summarizer = new HyperAgentStatusSummarizer({
      engine,
      modelId: 'gpt-5',
      userPrompt: 'Summarize files',
      emit: ev => emitted.push(ev.text),
      signal: new AbortController().signal,
      debounceMs: 120,
    });

    summarizer.onEvent({ kind: 'tool.started', callId: 'c1', tool: 'bot_read_file', title: 'Read budget.xlsx', target: 'budget.xlsx', step: 1 });
    await vi.advanceTimersByTimeAsync(40);
    summarizer.onEvent({ kind: 'tool.started', callId: 'c2', tool: 'bot_read_file', title: 'Read notes.md', target: 'notes.md', step: 1 });
    await vi.advanceTimersByTimeAsync(40);
    summarizer.onEvent({ kind: 'tool.started', callId: 'c3', tool: 'bot_search_files', title: 'Search variance', target: 'variance', step: 1 });

    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(120);
    expect(calls).toHaveLength(1);
    const prompt = calls[0]!.messages[1]!.content ?? '';
    expect(prompt).toContain('budget.xlsx');
    expect(prompt).toContain('notes.md');
    expect(prompt).toContain('variance');
    expect(emitted).toEqual(['Reading budget and notes files']);
    summarizer.dispose();
  });

  it('triggers at the thought delta threshold and switches to the current plan step', async () => {
    vi.useFakeTimers();
    const emitted: string[] = [];
    let count = 0;
    const replies = ['Inspecting budget assumptions', 'Updating summary spreadsheet'];
    const engine = {
      sample: vi.fn(async () => sampleReply(replies[count++] ?? 'Working on task')),
    };
    const summarizer = new HyperAgentStatusSummarizer({
      engine,
      modelId: 'claude-sonnet',
      userPrompt: 'Audit the spreadsheet',
      emit: ev => emitted.push(ev.text),
      signal: new AbortController().signal,
      debounceMs: 100,
      thoughtThresholdChars: 160,
    });

    summarizer.onEvent({ kind: 'thought.started', step: 1, thoughtId: 't1' });
    summarizer.onEvent({ kind: 'thought.delta', step: 1, thoughtId: 't1', text: 'Checking budget rows'.padEnd(159, '.') });
    await vi.advanceTimersByTimeAsync(200);
    expect(engine.sample).toHaveBeenCalledTimes(0);

    summarizer.onEvent({
      kind: 'thought.delta',
      step: 1,
      thoughtId: 't1',
      text: '1',
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(engine.sample).toHaveBeenCalledTimes(1);
    expect(emitted).toEqual(['Inspecting budget assumptions']);

    summarizer.onEvent({
      kind: 'plan.updated',
      plan: {
        updatedAt: '2026-12-23T15:00:00Z',
        plan: [
          { step: 'Read data', status: 'completed' },
          { step: 'Update summary spreadsheet', status: 'in_progress' },
        ],
      },
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(engine.sample).toHaveBeenCalledTimes(2);
    expect(emitted).toEqual(['Inspecting budget assumptions', 'Updating summary spreadsheet']);
    summarizer.dispose();
  });

  it('keeps summarizing long thoughts at a bounded rate and coalesces the completed text', async () => {
    vi.useFakeTimers();
    const sample = vi.fn(async (_input: HyperAgentSampleInput) => sampleReply('Checking the workbook'));
    const summarizer = new HyperAgentStatusSummarizer({
      engine: { sample }, modelId: 'm', userPrompt: 'Check workbook', emit: vi.fn(),
      signal: new AbortController().signal,
    });
    const thought = { step: 1, thoughtId: 't1' };
    summarizer.onEvent({ kind: 'thought.delta', ...thought, text: 'a'.repeat(2100) });
    await vi.advanceTimersByTimeAsync(120);
    expect(sample).toHaveBeenCalledTimes(1);
    for (let i = 1; i <= 20; i++) {
      summarizer.onEvent({ kind: 'thought.delta', ...thought, text: 'b'.repeat(160) + i });
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(sample).toHaveBeenCalledTimes(1);
    summarizer.onEvent({ kind: 'thought.completed', ...thought, text: 'Comparing the final totals', durationMs: 2400 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(sample).toHaveBeenCalledTimes(2);
    expect(sample.mock.calls[1]![0].messages[1]!.content).toContain('Comparing the final totals');
    summarizer.dispose();
  });

  it('enforces max 1 request in flight, aborts stale phase requests, and queues only the latest snapshot', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const resolvers: Array<(value: HyperAgentSample) => void> = [];
    const emitted: string[] = [];
    const engine = {
      sample: vi.fn((_input: HyperAgentSampleInput, signal: AbortSignal) => {
        signals.push(signal);
        return new Promise<HyperAgentSample>((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
          resolvers.push(resolve);
        });
      }),
    };
    const summarizer = new HyperAgentStatusSummarizer({
      engine,
      modelId: 'gpt-5',
      userPrompt: 'Fix spreadsheet',
      emit: ev => emitted.push(ev.text),
      signal: new AbortController().signal,
      debounceMs: 100,
    });

    // Phase 1: run.started
    summarizer.onEvent({ kind: 'run.started', maxSteps: 5, resumed: false });
    await vi.advanceTimersByTimeAsync(100);
    expect(engine.sample).toHaveBeenCalledTimes(1);
    expect(signals[0]!.aborted).toBe(false);

    // Phase changes to tools while first call is still in flight -> aborts stale 'start' request
    summarizer.onEvent({ kind: 'tool.started', callId: 'c1', tool: 'bot_apply_patch', title: 'Edit report.md', target: 'report.md', step: 1 });
    expect(signals[0]!.aborted).toBe(true);

    // Second tool arrives before debounce elapses -> coalesced into one 'tools' call
    summarizer.onEvent({ kind: 'tool.started', callId: 'c2', tool: 'bot_read_file', title: 'Read data.csv', target: 'data.csv', step: 1 });
    await vi.advanceTimersByTimeAsync(100);
    expect(engine.sample).toHaveBeenCalledTimes(2);

    resolvers[1]!(sampleReply('Editing report and reading data'));
    await Promise.resolve();
    await Promise.resolve();
    expect(emitted).toEqual(['Editing report and reading data']);
    summarizer.dispose();
  });

  it('drops late summaries after an abort, even if the endpoint ignores cancellation', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const emit = vi.fn();
    let resolve!: (sample: HyperAgentSample) => void;
    const sample = vi.fn((_input: HyperAgentSampleInput, _signal: AbortSignal) => new Promise<HyperAgentSample>(done => { resolve = done; }));
    const status = new HyperAgentStatusSummarizer({
      engine: { sample }, modelId: 'm', userPrompt: 'Check the workbook', emit, signal: controller.signal,
    });
    status.onEvent({ kind: 'run.started', maxSteps: 3, resumed: false });
    await vi.advanceTimersByTimeAsync(120);
    controller.abort();
    expect(sample.mock.calls[0]![1].aborted).toBe(true);
    resolve(sampleReply('Checking the workbook'));
    await vi.runAllTimersAsync();
    expect(emit).not.toHaveBeenCalled();
  });

  it('swallows engine errors silently and cancels pending work on run.finished', async () => {
    vi.useFakeTimers();
    const emitted: string[] = [];
    let fail = true;
    const engine = {
      sample: vi.fn(async () => {
        if (fail) throw new Error('429 rate limit');
        return sampleReply('Checking project tasks');
      }),
    };
    const abort = new AbortController();
    const summarizer = new HyperAgentStatusSummarizer({
      engine,
      modelId: 'gpt-5',
      userPrompt: 'Check tasks',
      emit: ev => emitted.push(ev.text),
      signal: abort.signal,
      debounceMs: 50,
    });

    // Error is swallowed silently and does not prevent future summaries
    summarizer.onEvent({ kind: 'run.started', maxSteps: 5, resumed: false });
    await vi.advanceTimersByTimeAsync(50);
    expect(emitted).toEqual([]);

    fail = false;
    summarizer.onEvent({ kind: 'tool.started', callId: 'c1', tool: 'hypertask_list_tasks', title: 'List tasks', step: 1 });
    await vi.advanceTimersByTimeAsync(50);
    expect(emitted).toEqual(['Checking project tasks']);

    // run.finished cancels pending work and prevents any further emissions
    summarizer.onEvent({ kind: 'tool.started', callId: 'c2', tool: 'bot_read_file', title: 'Read a.md', target: 'a.md', step: 2 });
    summarizer.onEvent({ kind: 'run.finished', outcome: 'final' });
    await vi.advanceTimersByTimeAsync(100);
    expect(engine.sample).toHaveBeenCalledTimes(2);
    expect(emitted).toEqual(['Checking project tasks']);
  });
});
