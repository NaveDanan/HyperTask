import { describe, expect, it, vi } from 'vitest';
import { HyperAppInteractionCheck, HyperAppCheckTimeout, hyperAppCheckCall, hyperAppDestructiveControl, hyperAppStorageLost, type HyperAppCheckDebugger } from './HyperAppInteractionCheck';

function debuggerFixture(oopif = false) {
  let listener: (...args: any[]) => void = () => {};
  let attached = false;
  const emit = (method: string, params: unknown, session = '') => listener({}, method, params, session);
  const command = vi.fn(async (method: string, params?: Record<string, any>, session?: string): Promise<any> => {
    if (method === 'Page.getFrameTree') {
      const app = { frame: { id: 'app', url: 'about:srcdoc', parentId: 'host' } };
      if (session === 'child-session') return { frameTree: app };
      return { frameTree: { frame: { id: 'host' }, childFrames: oopif ? undefined : [app] } };
    }
    if (method === 'Runtime.enable') emit('Runtime.executionContextCreated', { context: { id: 7, auxData: { frameId: 'app' } } }, session);
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 42 };
    if (method === 'DOM.describeNode') return { node: { nodeName: 'INPUT', attributes: ['type', 'file', 'ACCEPT', '.csv,.xlsx', 'class', 'hidden'] } };
    if (method === 'Runtime.evaluate') {
      if (params?.expression.endsWith('("controls",null)')) return { result: { value: [{ token: 1, control: 'Add expense' }, { token: 2, control: 'Delete all' }] } };
      if (params?.expression.endsWith('("point",1)')) return { result: { value: { x: 30, y: 45, dialog: false } } };
      return { result: { value: { text: 'Expenses', controls: [], dir: 'ltr', lang: 'en' } } };
    }
    return {};
  });
  const cdp: HyperAppCheckDebugger = {
    isAttached: () => attached, attach: () => { attached = true; }, detach: () => { attached = false; }, sendCommand: command,
    on: (_event, next) => { listener = next; if (oopif) emit('Target.attachedToTarget', { targetInfo: { targetId: 'app', type: 'iframe' }, sessionId: 'child-session' }); }, removeListener: () => {},
  };
  return { cdp, command, emit };
}

describe('trusted app interaction checks', () => {
  it('uses a separate world and native input in an opaque out-of-process frame', async () => {
    vi.useFakeTimers();
    try {
      const fixture = debuggerFixture(true), stop = vi.fn();
      const checker = await HyperAppInteractionCheck.open(fixture.cdp, new AbortController().signal, stop);
      await checker!.bind();
      const work = checker!.interact(); await vi.runAllTimersAsync(); await work;
      expect(fixture.command).toHaveBeenCalledWith('Page.createIsolatedWorld', expect.objectContaining({ frameId: 'app', worldName: 'hyper-check', grantUniveralAccess: false }), 'child-session');
      expect(fixture.command).toHaveBeenCalledWith('Runtime.evaluate', expect.objectContaining({ contextId: 42, returnByValue: true, awaitPromise: true, timeout: 1200 }), 'child-session');
      expect(fixture.command.mock.calls.filter(([method]) => method === 'Input.dispatchMouseEvent').map(([, params]) => params!.type)).toEqual(['mousePressed', 'mouseReleased']);
      expect(checker!.interactions).toEqual([{ control: 'Add expense', ok: true }]);
      checker!.close(); expect(fixture.cdp.isAttached()).toBe(false); expect(stop).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('intercepts file choosers in the host and the app frame, and answers one with the chosen file under the control that opened it', async () => {
    vi.useFakeTimers();
    try {
      const fixture = debuggerFixture(true), choose = vi.fn(async () => ['C:\\scratch\\0\\costs.csv']);
      const checker = await HyperAppInteractionCheck.open(fixture.cdp, new AbortController().signal, vi.fn(), choose);
      await checker!.bind();
      const intercepted = fixture.command.mock.calls.filter(([method]) => method === 'Page.setInterceptFileChooserDialog');
      expect(intercepted.map(([, params, session]) => [params, session])).toEqual([[{ enabled: true }, undefined], [{ enabled: true }, 'child-session']]);
      // The click on "Add expense" opens a chooser; the import it starts throws.
      const dispatch = fixture.command.getMockImplementation()!;
      fixture.command.mockImplementation(async (method, params, session) => {
        if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased') fixture.emit('Page.fileChooserOpened', { frameId: 'app', mode: 'selectSingle', backendNodeId: 77 }, 'child-session');
        if (method === 'DOM.setFileInputFiles') setTimeout(() => fixture.emit('Runtime.exceptionThrown', { exceptionDetails: { executionContextId: 7, exception: { description: 'Error: no Vendor column' } } }, 'child-session'), 300);
        return dispatch(method, params, session);
      });
      const work = checker!.interact(); await vi.runAllTimersAsync(); await work;
      expect(choose).toHaveBeenCalledWith({ accept: '.csv,.xlsx', multiple: false });
      expect(fixture.command).toHaveBeenCalledWith('DOM.setFileInputFiles', { files: ['C:\\scratch\\0\\costs.csv'], backendNodeId: 77 }, 'child-session');
      expect(checker!.chosen).toEqual(['costs.csv']);
      expect(checker!.issues().errors).toEqual([{ phase: 'interact', control: 'Add expense', detail: 'Error: no Vendor column' }]);
      expect(checker!.interactions).toEqual([{ control: 'Add expense', ok: false }]);
      checker!.close();
    } finally { vi.useRealTimers(); }
  });
  it('leaves a chooser unanswered when nothing fits, and never fails the click', async () => {
    vi.useFakeTimers();
    try {
      const fixture = debuggerFixture(), choose = vi.fn(async () => []);
      const checker = await HyperAppInteractionCheck.open(fixture.cdp, new AbortController().signal, vi.fn(), choose);
      await checker!.bind();
      const dispatch = fixture.command.getMockImplementation()!;
      fixture.command.mockImplementation(async (method, params, session) => {
        if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased') fixture.emit('Page.fileChooserOpened', { frameId: 'app', mode: 'selectMultiple', backendNodeId: 5 });
        return dispatch(method, params, session);
      });
      const work = checker!.interact(); await vi.runAllTimersAsync(); await work;
      expect(choose).toHaveBeenCalledWith({ accept: '.csv,.xlsx', multiple: true });
      expect(fixture.command.mock.calls.some(([method]) => method === 'DOM.setFileInputFiles')).toBe(false);
      expect(checker!.interactions).toEqual([{ control: 'Add expense', ok: true }]);
      checker!.close();
    } finally { vi.useRealTimers(); }
  });
  it('captures native exceptions and console errors only from the app frame', async () => {
    const fixture = debuggerFixture(), checker = await HyperAppInteractionCheck.open(fixture.cdp, new AbortController().signal, vi.fn());
    await checker!.bind();
    fixture.emit('Runtime.exceptionThrown', { exceptionDetails: { executionContextId: 7, text: 'Uncaught', exception: { description: 'TypeError: bad input' } } });
    fixture.emit('Runtime.exceptionThrown', { exceptionDetails: { executionContextId: 999, text: 'Host only' } });
    fixture.emit('Runtime.consoleAPICalled', { executionContextId: 7, type: 'error', args: [{ value: 'Could not save' }] });
    expect(checker!.issues()).toEqual({ errors: [{ phase: 'load', control: undefined, detail: 'TypeError: bad input' }], warnings: ['Could not save'] });
    checker!.close();
  });
  it('falls back without taking over an existing debugger session', async () => {
    const fixture = debuggerFixture(); fixture.cdp.attach('1.3');
    const detach = vi.spyOn(fixture.cdp, 'detach');
    expect(await HyperAppInteractionCheck.open(fixture.cdp, new AbortController().signal, vi.fn())).toBeNull();
    expect(detach).not.toHaveBeenCalled();
  });
  it('destroys an unresponsive sandbox and reports an actionable app error', async () => {
    vi.useFakeTimers();
    try {
      const stop = vi.fn(), check = hyperAppCheckCall(new Promise<never>(() => {}), 'Save', new AbortController().signal, stop);
      const assertion = expect(check).rejects.toThrow(HyperAppCheckTimeout);
      await vi.advanceTimersByTimeAsync(1500); await assertion;
      expect(stop).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it('detects lost saved data while allowing additions and empty first-use state', () => {
    expect(hyperAppStorageLost({ expenses: [{ amount: 12 }] }, { expenses: [] })).toBe(true);
    expect(hyperAppStorageLost({ entries: [1, 2, 3] }, { entries: [1] })).toBe(true);
    expect(hyperAppStorageLost({ records: { a: 1, b: 2 } }, { records: { a: 1 } })).toBe(true);
    expect(hyperAppStorageLost({ entries: [{ id: 1, title: 'Book' }] }, { entries: [{ id: 1 }] })).toBe(true);
    expect(hyperAppStorageLost({ entries: [1] }, { entries: [1], newKey: 42 })).toBe(false);
    expect(hyperAppStorageLost({ records: { a: 1 } }, { records: { a: 1, b: 2 } })).toBe(false);
    expect(hyperAppStorageLost({ records: { a: 1 } }, { records: { a: 2, b: 1 } })).toBe(true);
    expect(hyperAppStorageLost({ entries: [{ id: 1 }] }, { entries: [{ id: 2 }, { id: 1, title: 'Book' }] })).toBe(false);
    expect(hyperAppStorageLost({ entries: [1, 1] }, { entries: [1, 2] })).toBe(true);
    expect(hyperAppStorageLost({ caption: 'Trip' }, {})).toBe(true);
    expect(hyperAppStorageLost({ expenses: [] }, { expenses: [{ amount: 12 }], categories: ['Food'] })).toBe(false);
    expect(hyperAppStorageLost({}, {})).toBe(false);
  });
  it.each(['Delete photo', 'Remove item', 'Clear all', 'Reset', 'מחק', 'הסר', 'נקה', 'אפס'])('skips destructive control %s', name => expect(hyperAppDestructiveControl(name)).toBe(true));
});
