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
