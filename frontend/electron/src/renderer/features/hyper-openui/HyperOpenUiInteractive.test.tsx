// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { isReactiveSchema } from '@openuidev/lang-core';
import {
  HyperOpenUiCheckBoxProps,
  HyperOpenUiChoicePickerProps,
  HyperOpenUiDateTimeInputProps,
  HyperOpenUiSelectProps,
  HyperOpenUiSliderProps,
  HyperOpenUiSwitchProps,
  HyperOpenUiTextFieldProps,
  type HyperBotOpenUiAction,
} from '@shared/HyperOpenUiSpec';
import { HyperBotOpenUi } from '@/features/hyper-bots/HyperBotOpenUi';
import { HyperOpenUi, type HyperOpenUiActionEvent } from './HyperOpenUiRenderer';

const MESSAGE_ID = '00000000-0000-4000-8000-000000000001';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // happy-dom has no trusted events; the components only act on trusted (user) events.
  Object.defineProperty(Event.prototype, 'isTrusted', { get: () => true, configurable: true });
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});

let mounted: { root: Root; container: HTMLElement } | null = null;

afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
});

function mount(ui: React.ReactNode): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { root, container };
  act(() => root.render(ui));
  return container;
}

function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function buttonNamed(container: HTMLElement, name: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(item => item.textContent?.trim() === name);
  if (!button) throw new Error(`No button named ${name}`);
  return button;
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

/** Renders a chat panel the way the transcript does and records every action it sends to the main process. */
function mountChat(code: string, respond?: () => Promise<{ ok: true; value: never } | { ok: false; message: string }>) {
  const sent: HyperBotOpenUiAction[] = [];
  const onAction = vi.fn(async (input: { action: HyperBotOpenUiAction }) => {
    sent.push(input.action);
    return respond ? respond() : { ok: true as const, value: undefined as never };
  });
  const container = mount(<HyperBotOpenUi roomId="ops" messageId={MESSAGE_ID} code={code} onAction={onAction as never} />);
  return { container, sent, onAction };
}

describe('HyperOpenUi interactive behavior', () => {
  it('lays out a Hebrew chat panel and isolates text fields, actions and table cells', async () => {
    const code = [
      'root = Root([card])',
      'card = Card([field, table, btn], "בחירת הודעות", "סיכום מבצעים")',
      'field = TextField("name", "שם הקטגוריה", "הקלידו כאן")',
      'table = Table(["כותרת", "Count"], [["מבצעים (Outlook)", 41]])',
      'btn = Button("אישור בחירה", @ToAssistant("אישור בחירה"))',
    ].join('\n');
    const { container, sent } = mountChat(code);
    expect(container.querySelector('[data-hyper-openui="chat"]')?.getAttribute('dir')).toBe('rtl');
    const input = container.querySelector('input')!;
    expect(input.getAttribute('dir')).toBe('rtl');
    typeInto(input, 'Outlook');
    expect(input.getAttribute('dir')).toBe('auto');
    expect([...container.querySelectorAll('th, td')].map(cell => cell.getAttribute('dir'))).toEqual(['auto', 'auto', 'auto', 'auto']);
    const button = buttonNamed(container, 'אישור בחירה');
    expect(button.querySelector('bdi')?.textContent).toBe('אישור בחירה');
    await click(button);
    expect(sent[0]?.label).toBe('אישור בחירה');
  });

  it('marks every bindable input prop reactive so actions read the current $variable', async () => {
    for (const schema of [
      HyperOpenUiTextFieldProps.shape.value,
      HyperOpenUiCheckBoxProps.shape.checked,
      HyperOpenUiSwitchProps.shape.checked,
      HyperOpenUiChoicePickerProps.shape.value,
      HyperOpenUiSelectProps.shape.value,
      HyperOpenUiSliderProps.shape.value,
      HyperOpenUiDateTimeInputProps.shape.value,
    ]) expect(isReactiveSchema(schema)).toBe(true);

    const code = [
      '$focus = "Release"',
      '$urgent = false',
      'root = Root([form])',
      'form = Form("plan", [field, urgent, btn])',
      'field = TextField("focus", "Focus", null, "shortText", $focus)',
      'urgent = Switch("urgent", "Urgent", $urgent)',
      'btn = Button("Go", @ToAssistant("Go", {focus: $focus, urgent: $urgent}), "primary")',
    ].join('\n');
    const { container, sent } = mountChat(code);
    typeInto(container.querySelector('input')!, 'QA');
    await click(container.querySelector('[role="switch"]') as HTMLElement);
    await click(buttonNamed(container, 'Go'));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.context).toEqual({ focus: 'QA', urgent: true });
    expect(sent[0]!.formState).toEqual({ focus: 'QA', urgent: true });
  });

  it('sends only what the clicked control declares: no state from other forms or unrelated fields', async () => {
    const code = [
      'root = Root([draftForm, loose, ask, askForm])',
      'draftForm = Form("draft", [secret])',
      'secret = TextField("secret", "Private draft")',
      'loose = TextField("note", "Loose note")',
      'ask = Button("Ask", @ToAssistant("Ask"))',
      'askForm = Form("ask", [topic, askBtn])',
      'topic = TextField("topic", "Topic")',
      'askBtn = Button("Send", @ToAssistant("Send"), "primary")',
    ].join('\n');
    const { container, sent } = mountChat(code);
    const inputs = container.querySelectorAll('input');
    typeInto(inputs[0]!, 'do not share');
    typeInto(inputs[1]!, 'loose text');
    typeInto(inputs[2]!, 'Roadmap');

    await click(buttonNamed(container, 'Ask'));
    expect(sent[0]).toEqual({ type: 'continue_conversation', label: 'Ask', sourceStatementId: 'ask' });

    await click(buttonNamed(container, 'Send'));
    expect(sent[1]).toEqual({
      type: 'continue_conversation', label: 'Send', sourceStatementId: 'askBtn', formName: 'ask', formState: { topic: 'Roadmap' },
    });
  });

  it('identifies inline and conditional buttons by their program identity', async () => {
    const code = [
      '$more = true',
      'root = Root([card])',
      'card = Card([Button("Show budget", @ToAssistant("Explain")), Button("Explain", @ToAssistant("Explain more")), cond])',
      'cond = $more ? Button("Yes", @ToAssistant("Yes please")) : Text("Nothing else")',
    ].join('\n');
    const { container, sent } = mountChat(code);
    await click(buttonNamed(container, 'Explain'));
    await click(buttonNamed(container, 'Show budget'));
    await click(buttonNamed(container, 'Yes'));
    expect(sent.map(action => action.sourceStatementId)).toEqual(['card.1', 'card.0', 'cond.0']);
  });

  it('sends every @ToAssistant step of a multi-step action, one after another', async () => {
    const code = ['root = Root([btn])', 'btn = Button("Go", Action([@ToAssistant("First step"), @ToAssistant("Second step")]))'].join('\n');
    let release!: () => void;
    const first = new Promise<void>(resolve => { release = resolve; });
    let calls = 0;
    const { container, sent } = mountChat(code, async () => {
      calls++;
      if (calls === 1) await first;
      return { ok: true, value: undefined as never };
    });
    await click(buttonNamed(container, 'Go'));
    expect(sent.map(action => action.label)).toEqual(['First step']);
    await act(async () => { release(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(sent.map(action => action.label)).toEqual(['First step', 'Second step']);
  });

  it('submits a single-field form with Enter through its primary button', async () => {
    const code = [
      'root = Root([form])',
      'form = Form("search", [query, go])',
      'query = TextField("query", "Search")',
      'go = Button("Search", @ToAssistant("Search"), "primary")',
    ].join('\n');
    const { container, sent } = mountChat(code);
    typeInto(container.querySelector('input')!, 'budget');
    // The browser submits a form that has one text field when Enter is pressed in it.
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(sent).toEqual([{
      type: 'continue_conversation', label: 'Search', sourceStatementId: 'go', formName: 'search', formState: { query: 'budget' },
    }]);
  });

  it('shows the fallback instead of an empty panel for malformed, oversized, or empty programs', () => {
    const fallback = (code: string) => {
      const container = mount(<HyperOpenUi code={code} surface="chat" />);
      const found = Boolean(container.querySelector('[data-hyper-openui-fallback]'));
      act(() => mounted!.root.unmount());
      container.remove();
      mounted = null;
      return found;
    };
    expect(fallback('root = Root([t])\nt = Text("hi")\n???')).toBe(true);
    expect(fallback('root = Root([t])\nt = Text(null)')).toBe(true);
    const bomb = ['root = Root([a])', 'a = Stack([b, b, b, b])', 'b = Stack([c, c, c, c])', 'c = Stack([d, d, d, d])',
      'd = Stack([e, e, e, e])', 'e = Stack([f, f, f, f])', 'f = Stack([g, g, g, g])', 'g = Text("x")'].join('\n');
    expect(fallback(bomb)).toBe(true);
    expect(fallback('root = Root([t])\nt = Text("hi")')).toBe(false);
  });

  it('forwards the clicked node identity with the renderer action event', async () => {
    const events: HyperOpenUiActionEvent[] = [];
    const container = mount(
      <HyperOpenUi code={'root = Root([Button("Inline", @ToAssistant("Inline"))])'} surface="chat" onAction={event => events.push(event)} />,
    );
    await click(buttonNamed(container, 'Inline'));
    expect(events[0]?.sourceStatementId).toBe('root.0');
  });
});
