import { expect, it } from 'vitest';
import { HyperBotsOpenAIEngine } from './HyperBotsEngine';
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
