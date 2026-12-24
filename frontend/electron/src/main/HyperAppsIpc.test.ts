import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HyperAppsChannel as channels } from '@shared/HyperApps';
import { HyperBotsOpenAIEngine } from './HyperBotsEngine';
import { registerHyperAppsIpc } from './HyperAppsIpc';
import { HYPER_THEATRE_PLACEHOLDER, type HyperTheatreCompiled } from '@shared/HyperTheatre/HyperTheatreContract';

const handlers = vi.hoisted(() => new Map<string, (event: unknown, args: unknown) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: {
  handle: (name: string, handler: (event: unknown, args: unknown) => Promise<unknown>) => handlers.set(name, handler),
} }));
vi.mock('./HyperAppCheck', async original => ({ ...await original<typeof import('./HyperAppCheck')>(),
  hyperAppChecker: () => async () => ({ errors: [], summary: { text: 'Budget' } }),
}));
// The theatre's compiler and rehearsal belong to other packages; these fakes keep routing tests about routing.
vi.mock('./HyperTheatreCompile', () => ({ hyperTheatreCompile: async (app: { files: Record<string, string> }): Promise<HyperTheatreCompiled> => ({
  ok: true, modules: Object.entries(app.files).map(([path, code]) => ({ path, code })), css: '', icons: {}, keys: [], diagnostics: [] }) }));
vi.mock('./HyperTheatreCheck', () => ({ hyperTheatreChecker: () => async () => ({ blocking: [], warnings: [], schema: {}, shots: [] }) }));
// Existing tests exercise the classic builder; routing tests below opt back in.
beforeEach(() => vi.stubEnv('HYPER_APP_THEATRE', '0'));
afterEach(() => vi.unstubAllEnvs());
const input = { id: randomUUID(), request: 'Build a budget', linked: false, transport: { kind: 'endpoint', model: 'local-app' } };
function setup(fetch: typeof globalThis.fetch) {
  const sender = Object.assign(new EventEmitter(), { send: vi.fn() });
  const event = { sender };
  const engine = new HyperBotsOpenAIEngine({ endpoint: async () => ({ baseUrl: 'http://127.0.0.1:9999/v1', defaultModel: 'local-app', apiKey: '' }), fetch });
  registerHyperAppsIpc({ isTrustedSender: value => Object.is(value, event), broadcast: vi.fn(), webContents: () => [] }, engine);
  return { sender, build: (args: unknown = input) => handlers.get(channels.build)!(event, args) };
}
it.each(['chat', 'responses'])('uses the shared engine for a %s tool exchange and validates uploads', async route => {
  let turn = 0;
  const h = setup(async (url, init) => {
    const responses = String(url).endsWith('/responses');
    if (route === 'responses' && !responses) return new Response('', { status: 404 });
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({ model: 'local-app', stream: false, tool_choice: 'required' });
    expect(body.tools).toHaveLength(9);
    const calls = [
      { name: 'update_plan', args: { plan: [{ step: 'Build budget app', status: 'in_progress' }] } },
      { name: 'app_write', args: { path: 'index.html', expectedHash: null, content: '<main>Budget</main>' } },
      { name: 'app_check', args: {} },
      { name: 'update_plan', args: { plan: [{ step: 'Build budget app', status: 'completed' }] } },
      { name: 'app_finish', args: { name: 'Budget', subtitle: '', requirements: [{ requirement: 'Budget workflow', status: 'met', where: 'index.html:main' }] } },
    ];
    const fn = calls[turn++], id = 'call-' + turn;
    return Response.json(responses
      ? { output: [{ type: 'function_call', call_id: id, name: fn.name, arguments: JSON.stringify(fn.args) }] }
      : { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: fn.name, arguments: JSON.stringify(fn.args) } }] } }] });
  });
  expect(await handlers.get(channels.build)!({}, input)).toMatchObject({ ok: false });
  expect(await h.build({ ...input, uploads: [{ name: '../outside.png', data: new Uint8Array([1]) }] })).toMatchObject({ ok: false });
  expect(await h.build()).toMatchObject({ ok: true, value: expect.stringContaining('hyper-app-code') });
  expect(turn).toBe(5); expect(h.sender.listenerCount('destroyed')).toBe(0);
});
it('drops late results after navigation and releases the build slot', async () => {
  const h = setup(async () => { h.sender.emit('did-start-navigation', { isMainFrame: true, isInPlace: false }); return Response.json({ choices: [{ message: { role: 'assistant', content: 'late' } }] }); });
  expect(await h.build()).toMatchObject({ ok: false });
  expect(await h.build()).toMatchObject({ ok: false });
  expect(h.sender.send.mock.calls.every(([, update]) => !update.source)).toBe(true);
  expect(h.sender.listenerCount('did-start-navigation')).toBe(0);
});
it('keeps building when a preview subframe loads', async () => {
  let turn=0;
  const calls=[{name:'update_plan',args:{plan:[{step:'Build app',status:'in_progress'}]}}, {name:'app_write',args:{path:'index.html',expectedHash:null,content:'<main>Budget</main>'}}, {name:'app_check',args:{}}, {name:'update_plan',args:{plan:[{step:'Build app',status:'completed'}]}}, {name:'app_finish',args:{name:'Budget',subtitle:'',requirements:[{requirement:'Budget workflow',status:'met',where:'index.html:main'}]}}];
  const h=setup(async()=>{
    h.sender.emit('did-start-loading');
    h.sender.emit('did-start-navigation',{isMainFrame:false,isInPlace:false});
    const fn=calls[turn++];
    return Response.json({choices:[{message:{role:'assistant',content:null,tool_calls:[{id:'call-'+turn,type:'function',function:{name:fn.name,arguments:JSON.stringify(fn.args)}}]}}]});
  });
  expect(await h.build()).toMatchObject({ok:true});
  expect(turn).toBe(5);expect(h.sender.listenerCount('did-start-navigation')).toBe(0);
});
it('accepts the Point and Fix it fields within their limits and nothing else', async () => {
  let turn = 0;
  const calls = [{ name: 'update_plan', args: { plan: [{ step: 'Build app', status: 'in_progress' }] } }, { name: 'app_write', args: { path: 'index.html', expectedHash: null, content: '<main>Budget</main>' } }, { name: 'app_check', args: {} }, { name: 'update_plan', args: { plan: [{ step: 'Build app', status: 'completed' }] } }, { name: 'app_finish', args: { name: 'Budget', subtitle: '', requirements: [{ requirement: 'Budget workflow', status: 'met', where: 'index.html:main' }] } }];
  const h = setup(async () => {
    const fn = calls[turn++];
    return Response.json({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call-' + turn, type: 'function', function: { name: fn.name, arguments: JSON.stringify(fn.args) } }] } }] });
  });
  const focus = { at: 'App.tsx:31', tag: 'button', text: 'Add' };
  expect(await h.build({ ...input, id: randomUUID(), focus: { ...focus, at: 'x'.repeat(161) } })).toMatchObject({ ok: false });
  expect(await h.build({ ...input, id: randomUUID(), focus: { ...focus, data: {} } })).toMatchObject({ ok: false });
  expect(await h.build({ ...input, id: randomUUID(), errors: Array.from({ length: 6 }, () => 'Boom') })).toMatchObject({ ok: false });
  expect(await h.build({ ...input, id: randomUUID(), errors: ['x'.repeat(501)] })).toMatchObject({ ok: false });
  expect(turn).toBe(0);
  expect(await h.build({ ...input, id: randomUUID(), focus, errors: ['x is not defined (App.tsx:3)'] })).toMatchObject({ ok: true });
  expect(turn).toBe(5);
});

const theatreReply = '<app name="Budget" icon="wallet" color="mint" world="ink">\n<file path="App.tsx">\nimport { Stage } from \'hyper\';\nexport default function App() { return <Stage>Budget</Stage>; }\n</file>\n</app>';
function routed() {
  const bodies: Record<string, unknown>[] = [];
  const h = setup(async (_url, init) => {
    const body = JSON.parse(String(init!.body));
    bodies.push(body);
    if (body.tools?.length) return Response.json({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'app_list', arguments: '{}' } }] } }] });
    if (!body.stream) return Response.json({ choices: [{ message: { role: 'assistant', content: theatreReply }, finish_reason: 'stop' }] });
    // A streaming endpoint: the reply arrives in small deltas.
    const chunks = theatreReply.match(/[\s\S]{1,24}/g)!.map(content => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`);
    chunks.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    return new Response(chunks.join(''), { headers: { 'content-type': 'text/event-stream' } });
  });
  return { ...h, bodies };
}
it('routes new apps to HyperTheatre unless HYPER_APP_THEATRE=0', async () => {
  vi.stubEnv('HYPER_APP_THEATRE', '');
  const h = routed();
  const result = await h.build();
  expect(result).toMatchObject({ ok: true });
  const app = JSON.parse((result as { value: string }).value);
  expect(app).toMatchObject({ version: 3, name: 'Budget', world: 'ink' });
  expect(h.bodies[0]).not.toHaveProperty('tools');
  expect(h.sender.send.mock.calls.some(([, update]) => update.source && JSON.parse(update.source).files['App.tsx'] === HYPER_THEATRE_PLACEHOLDER)).toBe(true);
});
it('routes a version 3 revision to HyperTheatre even when new apps use the classic builder', async () => {
  const previous = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Budget', subtitle: '', icon: 'wallet', color: 'mint', files: { 'App.tsx': 'export default function App() { return null; }\n' } });
  const h = routed();
  const result = await handlers.get(channels.buildRun)!({ sender: h.sender }, { ...input, previous, request: 'Rename it' });
  expect(result).toMatchObject({ ok: false }); // untrusted event object: the sender check still applies
  const trusted = await h.build({ ...input, previous, request: 'Rename it' });
  expect(trusted).toMatchObject({ ok: true });
  expect(h.bodies).toHaveLength(1);
  expect(h.bodies[0]).not.toHaveProperty('tools');
});
it('passes Point and Fix it to the director with a version 3 revision', async () => {
  const previous = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Budget', subtitle: '', icon: 'wallet', color: 'mint', files: { 'App.tsx': 'export default function App() { return null; }\n' } });
  const h = routed();
  expect(await h.build({ ...input, previous, request: 'Fix this error', focus: { at: 'App.tsx:31', tag: 'button', text: 'Add' }, errors: ['x is not defined (App.tsx:3)'] })).toMatchObject({ ok: true });
  const prompt = JSON.stringify(h.bodies[0]!.messages);
  expect(prompt).toContain('The person pointed at <button>');
  expect(prompt).toContain('x is not defined (App.tsx:3)');
});
it('keeps classic sources on the classic builder', async () => {
  vi.stubEnv('HYPER_APP_THEATRE', '');
  const h = routed();
  await h.build({ ...input, previous: JSON.stringify({ format: 'hyper-app-code', version: 1, name: 'Old', subtitle: '', files: { 'index.html': '<main>Old</main>' } }) });
  expect((h.bodies[0]!.tools as unknown[]).length).toBeGreaterThan(0);
});
