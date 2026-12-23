import { expect, it } from 'vitest';
import { HyperBotsOpenAIEngine, hyperSplitThink } from './HyperBotsEngine';
import { normalizeForPrompt } from './HyperAgentContext';
import type { HyperAgentMessage } from './HyperAgentTypes';
import type { HyperAgentSampleInput } from './HyperAgentModel';

const input: HyperAgentSampleInput = { model: 'gpt-6.1-sol', messages: [{ role: 'user', content: 'Task' }], tools: [], toolChoice: 'none', maxOutputTokens: 4000, reasoning: true, stream: false };
const signal = new AbortController().signal;
it('replays matching Responses reasoning with store:false, and never leaks harness metadata into chat', async () => {
  const seen: Record<string, any>[] = [];
  const envelope = { type: 'reasoning', id: 'reason-1', encrypted_content: 'opaque-provider-state', summary: [] };
  const engine = new HyperBotsOpenAIEngine({ endpoint: async () => ({ baseUrl: 'https://openai.test/v1', defaultModel: input.model, apiKey: '' }), fetch: async (url, init) => {
    const body = JSON.parse(String(init?.body)); seen.push(body);
    if (!String(url).endsWith('/responses')) return new Response('', { status: 404 });
    return Response.json({ status: 'completed', output: [envelope, { type: 'message', content: [{ type: 'output_text', text: 'Done' }] }] });
  } });
  const first = await engine.sample(input, signal);
  expect(first.reasoning).toMatchObject({ model: input.model, kind: 'responses', items: [envelope] });
  const messages: HyperAgentMessage[] = [...input.messages, { ...first.message, reasoning: first.reasoning, ref: 'private', incomplete: [] }];
  await engine.sample({ ...input, messages: normalizeForPrompt(messages, input.model) }, signal);
  expect(seen.at(-1)).toMatchObject({ store: false, include: ['reasoning.encrypted_content'] });
  expect(seen.at(-1)!.input).toContainEqual(envelope);
  expect(JSON.stringify(seen.at(-1))).not.toContain('private');

  let chatBody: Record<string, unknown> = {};
  const chat = new HyperBotsOpenAIEngine({ endpoint: async () => ({ baseUrl: 'https://chat.test/v1', defaultModel: input.model, apiKey: '' }), fetch: async (_url, init) => {
    chatBody = JSON.parse(String(init?.body)); return Response.json({ choices: [{ message: { role: 'assistant', content: 'Done' } }] });
  } });
  await chat.sample({ ...input, messages }, signal);
  expect(JSON.stringify(chatBody)).not.toContain('encrypted_content'); expect(JSON.stringify(chatBody)).not.toContain('private');
});
it('drops reasoning from a different model while preserving tool-call pairing', () => {
  const view: HyperAgentMessage[] = [{ role: 'assistant', content: 'Earlier', reasoning: { kind: 'responses', model: 'gpt-other', items: [{ type: 'reasoning', encrypted_content: 'old-state' }] } }];
  expect(normalizeForPrompt(view, input.model)).toEqual([{ role: 'assistant', content: 'Earlier' }]);
});

it('extracts visible reasoning summary from Responses API without leaking encrypted_content', async () => {
  const envelope = {
    type: 'reasoning',
    id: 'reason-2',
    encrypted_content: 'opaque-secret-blob',
    summary: [{ type: 'summary_text', text: 'Inspecting files before drafting the plan.' }],
  };
  const engine = new HyperBotsOpenAIEngine({
    endpoint: async () => ({ baseUrl: 'https://openai.test/v1', defaultModel: input.model, apiKey: '' }),
    fetch: async url => String(url).endsWith('/responses')
      ? Response.json({ status: 'completed', output: [envelope, { type: 'message', content: [{ type: 'output_text', text: 'Ready' }] }] })
      : new Response('', { status: 404 }),
  });
  const sample = await engine.sample(input, signal);
  expect(sample.thought).toBe('Inspecting files before drafting the plan.');
  expect(sample.thought).not.toContain('opaque-secret-blob');
  expect(sample.reasoning).toMatchObject({ kind: 'responses', items: [envelope] });
});

it('extracts reasoning_content and reasoning from Chat Completions responses', async () => {
  const engineA = new HyperBotsOpenAIEngine({
    endpoint: async () => ({ baseUrl: 'https://chat.test/v1', defaultModel: 'deepseek-r1', apiKey: '' }),
    fetch: async () => Response.json({
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Answer', reasoning_content: 'Checking formula cells first.' } }],
    }),
  });
  const a = await engineA.sample({ ...input, model: 'deepseek-r1' }, signal);
  expect(a.thought).toBe('Checking formula cells first.');

  const engineB = new HyperBotsOpenAIEngine({
    endpoint: async () => ({ baseUrl: 'https://chat.test/v1', defaultModel: 'claude-sonnet', apiKey: '' }),
    fetch: async () => Response.json({
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Answer', reasoning: 'Comparing budget variance.' } }],
    }),
  });
  const b = await engineB.sample({ ...input, model: 'claude-sonnet' }, signal);
  expect(b.thought).toBe('Comparing budget variance.');
});

it('streams reasoning deltas and output deltas over Responses and Chat SSE', async () => {
  const sseResponse = (events: string[]) => new Response(
    new ReadableStream({
      start(controller) {
        const enc = new TextEncoder();
        for (const chunk of events) controller.enqueue(enc.encode(chunk));
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

  const respDeltas: string[] = [], respText: string[] = [];
  const respEngine = new HyperBotsOpenAIEngine({
    endpoint: async () => ({ baseUrl: 'https://openai.test/v1', defaultModel: 'gpt-6.1-sol', apiKey: '' }),
    fetch: async url => String(url).endsWith('/responses')
      ? sseResponse([
        'data: {"type":"response.reasoning_summary_text.delta","delta":"Step 1: "}\n\n',
        'data: {"type":"response.reasoning_summary_text.delta","delta":"read files."}\n\n',
        'data: {"type":"response.output_text.delta","delta":"All "}\n\n',
        'data: {"type":"response.output_text.delta","delta":"done."}\n\n',
        'data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"reasoning","summary":[{"type":"summary_text","text":"Step 1: read files."}]},{"type":"message","content":[{"type":"output_text","text":"All done."}]}]}}\n\n',
      ])
      : new Response('', { status: 404 }),
  });
  const streamedResp = await respEngine.sample({
    ...input,
    stream: true,
    onThoughtDelta: chunk => respDeltas.push(chunk),
    onDelta: chunk => respText.push(chunk),
  }, signal);
  expect(respDeltas).toEqual(['Step 1: ', 'read files.']);
  expect(respText).toEqual(['All ', 'done.']);
  expect(streamedResp.thought).toBe('Step 1: read files.');
  expect(streamedResp.message.content).toBe('All done.');

  const chatDeltas: string[] = [], chatText: string[] = [];
  const chatEngine = new HyperBotsOpenAIEngine({
    endpoint: async () => ({ baseUrl: 'https://chat.test/v1', defaultModel: 'claude-sonnet', apiKey: '' }),
    fetch: async () => sseResponse([
      'data: {"choices":[{"delta":{"reasoning_content":"Thinking "}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning_content":"deeply."}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Inspecting now.","tool_calls":[{"index":0,"id":"call_1","function":{"name":"bot_read_file","arguments":"{\\"name\\":\\""}}]}}]}\n\n',
      'data: {"choices":[{"finish_reason":"tool_calls","delta":{"tool_calls":[{"index":0,"function":{"arguments":"a.md\\"}"}}]}}]}\n\n',
      'data: [DONE]\n\n',
    ]),
  });
  const streamedChat = await chatEngine.sample({
    ...input,
    model: 'claude-sonnet',
    stream: true,
    onThoughtDelta: chunk => chatDeltas.push(chunk),
    onDelta: chunk => chatText.push(chunk),
  }, signal);
  expect(chatDeltas).toEqual(['Thinking ', 'deeply.']);
  expect(chatText).toEqual(['Inspecting now.']);
  expect(streamedChat.thought).toBe('Thinking deeply.');
  expect(streamedChat.finish).toBe('tool_calls');
  expect(streamedChat.message.tool_calls).toEqual([
    { id: 'call_1', type: 'function', function: { name: 'bot_read_file', arguments: '{"name":"a.md"}' } },
  ]);
});

it('requests reasoning.summary="auto" on /responses and downgrades only summary when rejected', async () => {
  const bodies: Record<string, any>[] = [];
  const engine = new HyperBotsOpenAIEngine({
    endpoint: async () => ({
      baseUrl: 'https://openai.test/v1',
      defaultModel: 'gpt-6.1-sol',
      apiKey: '',
      selection: { id: 'gpt-6.1-sol', effort: 'high', fast: false },
    }),
    fetch: async (url, init) => {
      if (!String(url).endsWith('/responses')) return new Response('', { status: 404 });
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if (body.reasoning?.summary) {
        return new Response("Unknown parameter: 'reasoning.summary' is not supported for this organization", { status: 400 });
      }
      return Response.json({
        status: 'completed',
        output: [
          { type: 'reasoning', id: 'r1', encrypted_content: 'enc-state', content: [{ type: 'reasoning_text', text: 'Raw reasoning fallback.' }] },
          { type: 'message', content: [{ type: 'output_text', text: 'Done' }] },
        ],
      });
    },
  });

  const sample = await engine.sample(input, signal);
  expect(bodies).toHaveLength(2);
  expect(bodies[0]!.reasoning).toEqual({ effort: 'high', summary: 'auto' });
  expect(bodies[0]!.include).toEqual(['reasoning.encrypted_content']);
  expect(bodies[1]!.reasoning).toEqual({ effort: 'high' });
  expect(bodies[1]!.include).toEqual(['reasoning.encrypted_content']);
  expect(sample.thought).toBe('Raw reasoning fallback.');
  expect(sample.reasoning).toMatchObject({ kind: 'responses' });
});

it('falls back cleanly to JSON when stream:true receives application/json', async () => {
  const deltas: string[] = [];
  const engine = new HyperBotsOpenAIEngine({
    endpoint: async () => ({ baseUrl: 'https://chat.test/v1', defaultModel: 'deepseek-r1', apiKey: '' }),
    fetch: async () => Response.json({
      choices: [{
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: 'Final result',
          reasoning_details: [
            { type: 'reasoning.summary', summary: 'Checked budget totals.' },
            { type: 'reasoning.encrypted', data: 'opaque-blob', text: 'opaque-blob' },
          ],
        },
      }],
    }),
  });
  const sample = await engine.sample({
    ...input,
    model: 'deepseek-r1',
    stream: true,
    onThoughtDelta: chunk => deltas.push(chunk),
  }, signal);
  expect(sample.message.content).toBe('Final result');
  expect(sample.thought).toBe('Checked budget totals.');
  expect(sample.thought).not.toContain('opaque-blob');
  expect(deltas).toEqual([]);
});

it.each([false, true])('rejects a disconnected stream even with complete-looking tool arguments (responses=%s)', async responses => {
  const call = { name: 'bot_apply_patch', arguments: '{}' };
  const event = responses
    ? { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c1', ...call } }
    : { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: call }] } }] };
  const engine = new HyperBotsOpenAIEngine({
    endpoint: async () => ({ baseUrl: 'https://chat.test/v1', defaultModel: 'm', apiKey: '' }),
    fetch: async url => responses && !String(url).endsWith('/responses') ? new Response('', { status: 404 })
      : new Response('data: ' + JSON.stringify(event) + '\n\n', { headers: { 'content-type': 'text/event-stream' } }),
  });
  await expect(engine.sample({ ...input, model: 'm', stream: true, onThoughtDelta() {} }, signal))
    .rejects.toMatchObject({ kind: 'stream-cut' });
});

it('remembers a stream refusal and still extracts reasoning from the JSON reply', async () => {
  const streams: boolean[] = [];
  const engine = new HyperBotsOpenAIEngine({
    endpoint: async () => ({ baseUrl: 'https://chat.test/v1', defaultModel: 'm', apiKey: '' }),
    fetch: async (_url, init) => {
      const { stream } = JSON.parse(String(init?.body));
      streams.push(stream);
      if (stream) return new Response('Streaming is not supported', { status: 400 });
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'Done', thinking: 'Checked the totals.' } }] });
    },
  });
  for (let i = 0; i < 2; i++) {
    const result = await engine.sample({ ...input, model: 'm', stream: true, onThoughtDelta() {} }, signal);
    expect(result.thought).toBe('Checked the totals.');
    expect(result.message.content).toBe('Done');
  }
  expect(streams).toEqual([true, false, false]);
});

it('removes empty thinking blocks without stripping literal examples from the reply', () => {
  const reply = 'Use <think>example</think> to illustrate the syntax.';
  expect(hyperSplitThink('<think> </think>\n' + reply)).toEqual({ content: reply, thought: '' });
  expect(hyperSplitThink('<think>First.</think>\n<think>Second.</think>\nDone')).toEqual({ content: 'Done', thought: 'First.\n\nSecond.' });
});

it('strips <think>...</think> blocks into thought in both non-streaming and chunked SSE responses', async () => {
  const nonStreamEngine = new HyperBotsOpenAIEngine({
    endpoint: async () => ({ baseUrl: 'https://ollama.test/v1', defaultModel: 'qwen3', apiKey: '' }),
    fetch: async () => Response.json({
      choices: [{
        finish_reason: 'stop',
        message: { role: 'assistant', content: '<think>First check Q4.\n\nThen reply.</think>\n\nRevenue grew 12%.' },
      }],
    }),
  });
  const nonStream = await nonStreamEngine.sample({ ...input, model: 'qwen3', stream: false }, signal);
  expect(nonStream.thought).toBe('First check Q4.\n\nThen reply.');
  expect(nonStream.message.content).toBe('Revenue grew 12%.');
  expect(nonStream.message.content).not.toContain('<think>');

  const sseResponse = (events: string[]) => new Response(
    new ReadableStream({
      start(controller) {
        const enc = new TextEncoder();
        for (const chunk of events) controller.enqueue(enc.encode(chunk));
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
  const thoughtChunks: string[] = [];
  const textChunks: string[] = [];
  const streamEngine = new HyperBotsOpenAIEngine({
    endpoint: async () => ({ baseUrl: 'https://openrouter.test/v1', defaultModel: 'qwen3', apiKey: '' }),
    fetch: async () => sseResponse([
      'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.summary","summary":"Plan: "}]}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"<thi"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"nk>inspecting rows</thi"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"nk>\\n\\nAll clear."}}]}\n\n',
      'data: {"choices":[{"finish_reason":"stop","delta":{}}]}\n\n',
      'data: [DONE]\n\n',
    ]),
  });
  const streamed = await streamEngine.sample({
    ...input,
    model: 'qwen3',
    stream: true,
    onThoughtDelta: chunk => thoughtChunks.push(chunk),
    onDelta: chunk => textChunks.push(chunk),
  }, signal);
  expect(thoughtChunks.join('')).toBe('Plan: inspecting rows');
  expect(textChunks.join('')).toBe('All clear.');
  expect(streamed.message.content).toBe('All clear.');
  expect(streamed.thought).toBe('Plan:\n\ninspecting rows');
});
