import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { appsButton, probeSavedApp } from './HyperAppsProbe.mjs';

const url = 'hyper-app://sandbox/saved';
const name = 'רגעים';
const saved = { frame: { url, id: 'saved' } };
const draft = { frame: { url: 'hyper-app://sandbox/draft', id: 'draft' } };
const main = { frame: { url: 'file:///index.html', id: 'main' }, childFrames: [draft] };
const visible = { getClientRects: () => [{}] };

function page(frameTree) {
  return {
    reads: 0,
    async send(method, params) {
      if (method === 'Page.getFrameTree') return { frameTree };
      assert.equal(method, 'Page.createIsolatedWorld');
      assert.equal(params.frameId, 'saved');
      return { executionContextId: 42 };
    },
    async evaluate(expression, contextId) {
      if (!contextId) {
        const frames = [{ ...visible, title:'Other', src:draft.frame.url }, { ...visible, title:name, src:url }];
        return runInNewContext(expression, { document:{ querySelectorAll: () => frames } });
      }
      assert.equal(contextId, 42);
      this.reads++;
      const document = {
        readyState: this.reads === 1 ? 'loading' : 'complete',
        body: { innerText: 'חיפוש' },
        documentElement: { dir:'rtl', lang:'he', scrollWidth:400, clientWidth:400 },
        images: [{ complete:this.reads >= 3, naturalWidth:200, currentSrc:'blob:test' }],
      };
      return runInNewContext(expression, { document });
    },
    close() { this.closed = true; },
  };
}

test('navigates with expanded and collapsed sidebar labels, skipping the studio back button', () => {
  for (const label of ['Apps', 'אפליקציות']) {
    for (const expanded of [true, false]) {
      const button = { ...visible, closest: () => null, getAttribute: () => expanded ? null : label, textContent: expanded ? label : '' };
      const buttons = [{ ...button, closest: () => ({}) }, { ...button, getClientRects: () => [] }, button];
      assert.equal(runInNewContext(appsButton, { document:{ querySelectorAll: () => buttons } }), button);
    }
  }
});

test('uses the exact matching frame inside the host when present', async () => {
  const host = page({ ...main, childFrames:[draft, saved] });
  const probe = await probeSavedApp({ host, name, interval:0 });
  assert.equal(probe.dir, 'rtl');
  assert.equal(probe.text, 'חיפוש');
  assert.equal(host.closed, undefined);
});

test('waits for a matching out-of-process iframe and loaded images, then closes only its session', async () => {
  const host = page(main), child = page(saved);
  const target = { type:'iframe', url };
  let attempts = 0;
  const probe = await probeSavedApp({
    host, name, interval:0,
    listTargets: async () => ++attempts === 1 ? [] : [{ type:'iframe', url:draft.frame.url }, { type:'page', url }, target],
    connect: async t => { assert.equal(t, target); return child; },
  });
  assert.equal(probe.images[0].loaded, true);
  assert.equal(child.reads, 4);
  assert.equal(child.closed, true);
  assert.equal(host.closed, undefined);
});

test('reports an unavailable probe instead of reading any stale iframe', async () => {
  const host = page(main);
  await assert.rejects(probeSavedApp({
    host, name, interval:0, timeout:0,
    listTargets: async () => [{ type:'iframe', url:draft.frame.url }],
  }), /No matching sandbox/);
});

test('closes a detached iframe session and checks the replacement sandbox URL', async () => {
  const host = page({ frame:main.frame }), old = page(draft), fresh = page(saved);
  let active = draft.frame.url;
  host.evaluate = async () => active;
  old.send = async () => { active = url; throw Error('Context destroyed'); };
  const probe = await probeSavedApp({
    host, name, interval:0,
    listTargets: async () => [draft, saved].map(t => ({ type:'iframe', url:t.frame.url })),
    connect: async t => t.url === url ? fresh : old,
  });
  assert.equal(old.closed, true);
  assert.equal(fresh.closed, true);
  assert.equal(probe.text, 'חיפוש');
});
