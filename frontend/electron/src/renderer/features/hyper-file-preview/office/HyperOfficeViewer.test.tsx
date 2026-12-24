// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import HyperOfficeViewer from './HyperOfficeViewer';
import type { OfficeWorkerRequest, OfficeWorkerResult } from './HyperOfficeProtocol';

/** Stands in for the preparing worker: answers each file with `reply`. */
class FakeWorker extends EventTarget {
  static started: FakeWorker[] = [];
  static reply: (request: OfficeWorkerRequest) => OfficeWorkerResult = () => ({ type: 'error', code: 'office-invalid', message: 'office-invalid' });
  terminated = false;
  constructor(readonly url: URL) {
    super();
    FakeWorker.started.push(this);
  }
  postMessage(request: OfficeWorkerRequest) {
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: FakeWorker.reply(request) })));
  }
  terminate() {
    this.terminated = true;
  }
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
  FakeWorker.started = [];
  vi.unstubAllGlobals();
});

async function mount(name: string, size: number) {
  vi.stubGlobal('Worker', FakeWorker);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(<HyperOfficeViewer data={new Uint8Array([0x50, 0x4b])} name={name} size={size} positionKey={name} />));
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  return container;
}

it('shows why an Office file could not be previewed, and Try again prepares it again', async () => {
  const root = await mount('report.docx', 2);
  expect(FakeWorker.started).toHaveLength(1);
  expect(FakeWorker.started[0]!.url.pathname).toContain('HyperOfficePrepare.worker');
  const alert = root.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain('This file is damaged, encrypted, or not a valid Office document.');
  expect(alert?.textContent).toContain('Save it or open it in another app.');
  expect(FakeWorker.started[0]!.terminated).toBe(true);
  await act(async () => [...root.querySelectorAll('button')].find(button => button.textContent === 'Try again')!.click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(FakeWorker.started).toHaveLength(2);
});

it('refuses a file over 50 MB before it starts a worker', async () => {
  const root = await mount('big.xlsx', 51 * 1024 * 1024);
  expect(FakeWorker.started).toHaveLength(0);
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('Preview limited to files under 50 MB.');
});
