// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS } from '@shared/HyperBots';
import type { HyperAgentLiveTool } from '../hyper-agent/useHyperAgentRun';
import { HyperBotPreviewContext } from './HyperBotPreview';
import { HyperBotToolGroup } from './HyperBotToolGroup';

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => { document.body.innerHTML = ''; });

const step = (id: string, tool: string, args: Record<string, unknown>, status: HyperAgentLiveTool['status'] = 'done'): HyperAgentLiveTool =>
  ({ id, step: 1, tool, args, status, startedAt: 1, finishedAt: 2 });

it('links the files of finished reads and edits, never a failed step, a new file or copy, or a deleted or moved one', () => {
  const open = vi.fn();
  const tools = [
    step('read', 'bot_read_file', { name: 'orders.csv' }),
    step('failed', 'bot_read_file', { name: 'missing.csv' }, 'failed'),
    step('created', 'bot_create_file', { name: 'report.xlsx' }),
    // An artifact edit saves an edited copy whose name can differ, so it is not linked either.
    step('copy', 'bot_artifact_edit', { inputName: 'plan.docx', outputName: 'plan-v2.docx' }),
    step('edited', 'bot_apply_patch', { files: ['notes.md'], addedLines: 1, removedLines: 0, fileVerb: 'edited' }),
    step('deleted', 'bot_apply_patch', { files: ['old.md'], addedLines: 0, removedLines: 3, fileVerb: 'deleted' }),
    step('moved', 'bot_apply_patch', { files: ['a.md'], addedLines: 0, removedLines: 0, fileVerb: 'moved' }),
    // Stored before the verb was kept: unknown, so no link.
    step('older', 'bot_apply_patch', { files: ['legacy.md'], addedLines: 1, removedLines: 1 }),
  ];
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<HyperBotPreviewContext.Provider value={open}>
    <HyperBotToolGroup tools={tools} approvalsById={new Map()} settings={HYPER_BOTS_DEFAULT_SETTINGS} botId="scout" />
  </HyperBotPreviewContext.Provider>));
  const links = [...container.querySelectorAll<HTMLElement>('.hb-cot-row__file-link')];
  expect(links.map(link => link.textContent)).toEqual(['orders.csv', 'notes.md']);
  act(() => links[0]!.click());
  expect(open).toHaveBeenCalledWith({ botId: 'scout', name: 'orders.csv' });
  act(() => root.unmount());
});

it('lets Escape and shortcuts pass a focused file link to the window, but keeps Enter on the link', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<HyperBotPreviewContext.Provider value={vi.fn()}>
    <HyperBotToolGroup tools={[step('read', 'bot_read_file', { name: 'orders.csv' })]} approvalsById={new Map()} settings={HYPER_BOTS_DEFAULT_SETTINGS} botId="scout" />
  </HyperBotPreviewContext.Provider>));
  const seen: string[] = [];
  const onKey = (event: KeyboardEvent) => seen.push(event.key);
  window.addEventListener('keydown', onKey);
  const link = container.querySelector<HTMLElement>('.hb-cot-row__file-link')!;
  for (const key of ['Escape', 'b', 'Enter', ' ']) {
    act(() => { link.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ctrlKey: key === 'b', altKey: key === 'b' })); });
  }
  window.removeEventListener('keydown', onKey);
  expect(seen).toEqual(['Escape', 'b']);
  act(() => root.unmount());
});
