// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeAll, expect, it, vi } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { UserWorkspacePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';

const listeners: Array<{ off: ReturnType<typeof vi.fn> }> = [];
const desktop = {
  onWindowRequest: vi.fn(() => { const off = vi.fn(); listeners.push({ off }); return off; }),
  replyWindowRequest: vi.fn(),
};
(window as unknown as { hypertask: unknown }).hypertask = { desktop };

const { useHyperWindowBridge } = await import('./HyperWindowBridge');
const { useWorkspaceStore } = await import('../sidebar/stores/workspace-store');

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });

it('restarts the window bridge for the newly active workspace after a sidebar workspace switch', () => {
  const user = { userAuthType: 0, id: 1n, email: 'owner@example.com' };
  function Host() { useHyperWindowBridge('ws-1', user); return null; }
  const container = document.createElement('div');
  const root = createRoot(container);
  act(() => root.render(createElement(Host)));
  expect(desktop.onWindowRequest).toHaveBeenCalledTimes(1);
  // The window stays; only the active workspace changes.
  act(() => useWorkspaceStore.setState({ currentWorkspace: create(UserWorkspacePBSchema, { workspaceId: 'ws-2', name: 'Two' }) }));
  expect(listeners[0]!.off).toHaveBeenCalledTimes(1);
  expect(desktop.onWindowRequest).toHaveBeenCalledTimes(2);
  act(() => root.unmount());
  expect(listeners[1]!.off).toHaveBeenCalledTimes(1);
});
