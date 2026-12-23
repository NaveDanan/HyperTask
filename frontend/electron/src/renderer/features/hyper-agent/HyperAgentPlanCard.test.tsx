// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { HyperAgentPlanCard } from './HyperAgentPlanCard';
import type { HyperAgentPlan } from '@shared/HyperAgent';
import type { HyperBotsEvent } from '@shared/HyperBots';

const initial: HyperAgentPlan = { plan: [{ step: 'בדיקת קבצים', status: 'in_progress' }, { step: 'בדיקת התוצאה', status: 'pending' }], updatedAt: '2026-12-21T12:00:00Z' };
let clean: (() => void) | undefined;
afterEach(() => { clean?.(); clean = undefined; });
it('renders a keyboard-accessible checklist with mixed-direction text, explicit statuses, and a rotating active spinner', () => {
  const html = renderToStaticMarkup(<HyperAgentPlanCard plan={initial} />);
  expect(html).toContain('<summary>'); expect(html).toContain('בדיקת קבצים'); expect(html).toContain('dir="auto"');
  expect(html).toContain('data-status="in_progress"'); expect(html).toContain('0 / 2');
  expect(html).toContain('data-slot="spinner"');
  expect(html).toContain('animate-spin');
  expect(html).not.toContain('motion-reduce:animate-none');
});
it('accepts only matching run events and unsubscribes on unmount', () => {
  let receive!: (event: HyperBotsEvent) => void;
  const off = vi.fn(), old = Object.getOwnPropertyDescriptor(window, 'hypertask');
  Object.defineProperty(window, 'hypertask', { configurable: true, value: { hyperBots: { onEvent: (handler: typeof receive) => { receive = handler; return off; } } } });
  const container = document.createElement('div'), root = createRoot(container); document.body.append(container);
  const render = (node: ReactNode) => act(() => root.render(node));
  clean = () => { act(() => root.unmount()); container.remove(); if (old) Object.defineProperty(window, 'hypertask', old); else Reflect.deleteProperty(window, 'hypertask'); };
  render(<HyperAgentPlanCard scope={{ kind: 'bot-run', id: 'run', roomId: 'room', botId: 'bot' }} />);
  const event = (id: string): HyperBotsEvent => ({ type: 'agent', roomId: 'room', runId: id, event: { kind: 'plan.updated', plan: initial, seq: 1, at: 0, scope: { kind: 'bot-run', id, roomId: 'room', botId: 'bot' } } });
  act(() => receive(event('different'))); expect(container.textContent).toBe('');
  act(() => receive(event('run'))); expect(container.textContent).toContain('בדיקת קבצים');
  act(() => root.unmount()); expect(off).toHaveBeenCalledTimes(1);
  clean = () => { container.remove(); if (old) Object.defineProperty(window, 'hypertask', old); else Reflect.deleteProperty(window, 'hypertask'); };
});
