import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { HyperAppsChannel as channels } from '@shared/HyperApps';
import { HyperBotsOpenAIEngine } from './HyperBotsEngine';
import { registerHyperAppsIpc } from './HyperAppsIpc';

const handlers = vi.hoisted(() => new Map<string, (event: unknown, args: unknown) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: {
  handle: (name: string, handler: (event: unknown, args: unknown) => Promise<unknown>) => handlers.set(name, handler),
} }));
vi.mock('./HyperAppCheck', async original => ({ ...await original<typeof import('./HyperAppCheck')>(),
  hyperAppChecker: () => async () => ({ errors: [], summary: { text: 'Budget' } }),
}));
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
