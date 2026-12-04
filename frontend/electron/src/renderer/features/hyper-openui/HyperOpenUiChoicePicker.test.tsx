// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HyperOpenUi } from './HyperOpenUiRenderer';

let defaultValueCalls = 0;

// Pass-through, except that it stops a runaway render loop (by reporting a value as already set) after 200
// renders, so a regression fails this test instead of hanging the worker.
vi.mock('@openuidev/react-lang', async importOriginal => {
  const actual = await importOriginal<typeof import('@openuidev/react-lang')>();
  return {
    ...actual,
    useSetDefaultValue: (options: Parameters<typeof actual.useSetDefaultValue>[0]) => {
      defaultValueCalls++;
      return actual.useSetDefaultValue(defaultValueCalls > 200 ? { ...options, existingValue: options.defaultValue } : options);
    },
  };
});

it('renders a multi-select ChoicePicker in a form without a render loop', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const code = [
    'root = Root([form])',
    'form = Form("prefs", [picker])',
    'picker = ChoicePicker("tags", [{label: "A", value: "a"}, {label: "B", value: "b"}], "Tags", true, "checkbox", false, ["a"])',
  ].join('\n');
  let updates = 0;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<HyperOpenUi code={code} surface="chat" onStateUpdate={() => { updates++; }} />);
    });
    expect(updates).toBeLessThan(5);
    expect(defaultValueCalls).toBeLessThan(20);
    expect(container.textContent).toContain('Tags');
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
