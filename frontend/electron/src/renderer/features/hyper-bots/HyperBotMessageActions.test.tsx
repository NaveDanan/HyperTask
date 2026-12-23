// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HYPER_BOTS_DEFAULT_SETTINGS, HYPER_BOTS_EDIT_CHANGED, type HyperBotsMessage, type HyperBotsRunSummary, type HyperBotsSnapshot } from '@shared/HyperBots';
import { HyperBotTranscript } from './HyperBotTranscript';
import { hyperBotsEditBlocked } from './HyperBotChat';
import { hyperBotMessageCopyText } from './HyperBotMessageActions';
import { HyperBotsOutbox, type HyperBotsEditOutcome } from './HyperBotsController';

const css = readFileSync('src/renderer/features/hyper-bots/HyperBot.css', 'utf8');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2026-12-06T10:00:00.000Z';
const message = (n: number, patch: Partial<HyperBotsMessage> = {}): HyperBotsMessage => ({ id: id(n), roomId: 'ops', clientMessageId: id(n + 100), author: { kind: 'user' }, text: `Message ${n}`, model: null, runId: null, hop: 0, createdAt: at, ...patch });
const run = (status: HyperBotsRunSummary['status']): HyperBotsRunSummary => ({ id: id(60), roomId: 'ops', botId: 'scout', triggerMessageId: id(1), model: 'gpt-x', status, steps: 0, error: null, createdAt: at, updatedAt: at });
const snapshot = (patch: Partial<HyperBotsSnapshot> = {}): HyperBotsSnapshot => ({
  settings: HYPER_BOTS_DEFAULT_SETTINGS, roomId: 'ops', runs: [], approvals: [],
  messages: [message(1, { text: 'שלום, @[Dana Levi](mailto:dana@example.com) מה המצב?' }), message(2, { author: { kind: 'bot', botId: 'scout' }, runId: id(60), text: '**Hello** from the bot\n\n- one' })],
  connections: { model: { ready: true, detail: 'gpt-x' }, outlook: { ready: false, problem: 'x' }, jira: { ready: false, problem: 'x' } }, ...patch,
});

let mounted: { root: Root; container: HTMLElement } | null = null;
const writeText = vi.fn();
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  writeText.mockReset();
  (window as unknown as { hypertask: unknown }).hypertask = { clipboard: { writeText, readText: async () => '' } };
});
afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
  vi.useRealTimers();
});

function mount(props: { snapshot?: HyperBotsSnapshot; onEdit?: (messageId: string, text: string, seenMessageId: string) => Promise<HyperBotsEditOutcome>; editBlocked?: string; editStore?: HyperBotsOutbox } = {}) {
  const container = document.createElement('div');
  container.setAttribute('data-hyper-bot', '');
  document.body.append(container);
  const root = createRoot(container);
  const draw = (next: typeof props) => act(() => root.render(<HyperBotTranscript snapshot={next.snapshot ?? snapshot()} name="Scout" members={[]} deciding={[]} onDecide={() => {}} onEdit={next.onEdit} editBlocked={next.editBlocked} editStore={next.editStore} />));
  draw(props);
  mounted = { root, container };
  const article = (n: number) => container.querySelector<HTMLElement>(`[data-message-id="${id(n)}"]`)!;
  const buttonIn = (n: number, label: string) => article(n).querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  return { container, article, buttonIn, rerender: draw };
}
const click = async (element: HTMLElement) => { await act(async () => { element.click(); }); };
const type = (area: HTMLTextAreaElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value);
  area.dispatchEvent(new Event('input', { bubbles: true }));
});
const key = async (area: HTMLTextAreaElement, init: KeyboardEventInit) => { await act(async () => { area.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); }); };

it('copies a user message with mentions as names and a bot reply as its Markdown, then shows Copied briefly', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const view = mount();
  const userCopy = view.buttonIn(1, 'Copy message')!;
  expect(userCopy.title).toBe('Copy message');
  await click(userCopy);
  expect(writeText).toHaveBeenLastCalledWith('שלום, @Dana Levi מה המצב?');
  expect(userCopy.title).toBe('Copied');
  expect(view.article(1).querySelector('[role="status"]')?.textContent).toBe('Copied');
  await act(async () => { vi.advanceTimersByTime(1600); });
  expect(userCopy.title).toBe('Copy message');
  await click(view.buttonIn(2, 'Copy message')!);
  expect(writeText).toHaveBeenLastCalledWith('**Hello** from the bot\n\n- one');
  // Approval cards and tools are outside the message text.
  expect(hyperBotMessageCopyText({ author: { kind: 'bot', botId: 'scout' }, text: 'Done.' })).toBe('Done.');
});

it('offers Edit only on the owner’s typed messages; Esc and Cancel close the editor without saving', async () => {
  const onEdit = vi.fn(async (): Promise<HyperBotsEditOutcome> => ({ ok: true }));
  const view = mount({ snapshot: snapshot({ messages: [...snapshot().messages, message(3, { text: 'Selected “Yes”', interaction: { messageId: id(2), action: {} as never } })] }), onEdit });
  expect(view.buttonIn(2, 'Edit message')).toBeNull();
  expect(view.buttonIn(3, 'Edit message')).toBeNull();
  await click(view.buttonIn(1, 'Edit message')!);
  let area = view.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit message"]')!;
  expect(area.value).toBe('שלום, @[Dana Levi](mailto:dana@example.com) מה המצב?');
  expect(area.getAttribute('dir')).toBe('rtl');
  expect(document.activeElement).toBe(area);
  await key(area, { key: 'Escape' });
  expect(view.container.querySelector('textarea')).toBeNull();
  await click(view.buttonIn(1, 'Edit message')!);
  area = view.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit message"]')!;
  type(area, 'changed');
  await click([...view.container.querySelectorAll('button')].find(button => button.textContent === 'Cancel')!);
  expect(view.container.querySelector('textarea')).toBeNull();
  expect(view.article(1).textContent).toContain('מה המצב?');
  expect(onEdit).not.toHaveBeenCalled();
});

it('never drops an open draft for another message: Edit elsewhere stays off until it is saved or discarded', async () => {
  const onEdit = vi.fn(async (): Promise<HyperBotsEditOutcome> => ({ ok: true }));
  const editStore = new HyperBotsOutbox();
  const view = mount({ snapshot: snapshot({ messages: [...snapshot().messages, message(3, { text: 'Second question' })] }), onEdit, editStore });
  await click(view.buttonIn(3, 'Edit message')!);
  type(view.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit message"]')!, 'Second question, changed');
  const other = view.buttonIn(1, 'Edit message')!;
  expect(other.disabled).toBe(true);
  expect(other.title).toBe('Save or discard your other edit first.');
  await click(other);
  expect(editStore.editing('ops')).toMatchObject({ messageId: id(3), draft: 'Second question, changed' });
  // Discarded, the other message can be edited again.
  await click([...view.container.querySelectorAll('button')].find(button => button.textContent === 'Cancel')!);
  expect(view.buttonIn(1, 'Edit message')!.disabled).toBe(false);
  expect(view.buttonIn(1, 'Edit message')!.title).toBe('Edit message');
});

it('Shift+Enter keeps editing; Enter saves the new text and closes the editor; a refused save keeps it open', async () => {
  const onEdit = vi.fn(async (_id: string, _text: string, _seen: string): Promise<HyperBotsEditOutcome> => ({ ok: false }));
  const view = mount({ onEdit });
  await click(view.buttonIn(1, 'Edit message')!);
  const area = view.container.querySelector<HTMLTextAreaElement>('textarea')!;
  type(area, 'שורה ראשונה\nsecond line');
  await key(area, { key: 'Enter', shiftKey: true });
  expect(onEdit).not.toHaveBeenCalled();
  await key(area, { key: 'Enter' });
  expect(onEdit).toHaveBeenLastCalledWith(id(1), 'שורה ראשונה\nsecond line', id(2));
  expect(view.container.querySelector('textarea')).not.toBeNull();
  onEdit.mockResolvedValueOnce({ ok: true });
  await click([...view.container.querySelectorAll('button')].find(button => button.textContent === 'Save')!);
  expect(onEdit).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector('textarea')).toBeNull();
});

it('saves with the newest message shown when the editor opened, even after newer messages arrive', async () => {
  const onEdit = vi.fn(async (_id: string, _text: string, _seen: string): Promise<HyperBotsEditOutcome> => ({ ok: false }));
  const view = mount({ onEdit });
  await click(view.buttonIn(1, 'Edit message')!);
  // A message is sent from the composer and answered while the editor is open.
  view.rerender({ onEdit, snapshot: snapshot({ messages: [...snapshot().messages, message(3, { text: 'Draft the agenda' }), message(4, { author: { kind: 'bot', botId: 'scout' }, runId: id(61), text: 'Agenda' })] }) });
  const area = view.container.querySelector<HTMLTextAreaElement>('textarea')!;
  type(area, 'And Tuesday?');
  await key(area, { key: 'Enter' });
  // Main compares this with the room's newest message and refuses the save, so message 3 and its reply are never erased.
  expect(onEdit).toHaveBeenLastCalledWith(id(1), 'And Tuesday?', id(2));
  // Opened again, the editor takes the newest message now shown.
  await click([...view.container.querySelectorAll('button')].find(button => button.textContent === 'Cancel')!);
  await click(view.buttonIn(1, 'Edit message')!);
  const reopened = view.container.querySelector<HTMLTextAreaElement>('textarea')!;
  type(reopened, 'And Wednesday?');
  await key(reopened, { key: 'Enter' });
  expect(onEdit).toHaveBeenLastCalledWith(id(1), 'And Wednesday?', id(4));
});

it('keeps Save off while the text is unchanged (trailing spaces aside), so an unchanged message is never answered again', async () => {
  const onEdit = vi.fn(async (): Promise<HyperBotsEditOutcome> => ({ ok: true }));
  const view = mount({ onEdit });
  await click(view.buttonIn(1, 'Edit message')!);
  const area = view.container.querySelector<HTMLTextAreaElement>('textarea')!;
  const save = () => [...view.container.querySelectorAll('button')].find(button => button.textContent === 'Save')!;
  expect(save().disabled).toBe(true);
  expect(save().title).toBe('Change the message to save it.');
  await key(area, { key: 'Enter' });
  await click(save());
  const original = area.value;
  type(area, original + '  \n');
  expect(save().disabled).toBe(true);
  await key(area, { key: 'Enter' });
  expect(onEdit).not.toHaveBeenCalled();
  // Leading spaces are a change: four of them before a fence turn a code block into text the bots route on.
  type(area, '    ' + original);
  expect(save().disabled).toBe(false);
  type(area, 'Something else');
  expect(save().disabled).toBe(false);
  await click(save());
  expect(onEdit).toHaveBeenCalledTimes(1);
  expect(view.container.querySelector('textarea')).toBeNull();
});

it('keeps Save off for changes the bots would not see: an email’s casing in a mention, or another credential where one was removed', async () => {
  const onEdit = vi.fn(async (): Promise<HyperBotsEditOutcome> => ({ ok: true }));
  const reminder = '\n\n(Please use a secure vault card if you need the removed credential.)';
  const sent = 'Ask @[Dana Levi](mailto:dana@example.com) to log in, [credential removed]' + reminder;
  const view = mount({ onEdit, snapshot: snapshot({ messages: [message(1, { text: sent }), message(2, { author: { kind: 'bot', botId: 'scout' }, runId: id(60), text: 'Done' })] }) });
  await click(view.buttonIn(1, 'Edit message')!);
  const area = view.container.querySelector<HTMLTextAreaElement>('textarea')!;
  const save = () => [...view.container.querySelectorAll('button')].find(button => button.textContent === 'Save')!;
  type(area, 'Ask @[Dana Levi](mailto:DANA@Example.COM) to log in, [credential removed]' + reminder);
  expect(save().disabled).toBe(true);
  type(area, 'Ask @[Dana Levi](mailto:dana@example.com) to log in, password: other-secret' + reminder);
  expect(save().disabled).toBe(true);
  await key(area, { key: 'Enter' });
  expect(onEdit).not.toHaveBeenCalled();
  type(area, 'Ask @[Dana Levi](mailto:dana@example.com) to log in tomorrow');
  expect(save().disabled).toBe(false);
});

it('keeps the draft when the edited message is remounted: regrouped by an earlier message, or the transcript opened again', async () => {
  const onEdit = vi.fn(async (): Promise<HyperBotsEditOutcome> => ({ ok: false }));
  const editStore = new HyperBotsOutbox();
  const view = mount({ onEdit, editStore });
  await click(view.buttonIn(1, 'Edit message')!);
  type(view.container.querySelector<HTMLTextAreaElement>('textarea')!, 'And Tuesday?');
  // An earlier message from the owner loads: message 1 now joins its group, so the group is drawn anew.
  const earlier = snapshot({ messages: [message(0, { text: 'Hello' }), ...snapshot().messages] });
  view.rerender({ onEdit, editStore, snapshot: earlier });
  expect(view.article(0).closest('.transcript-group')).toBe(view.article(1).closest('.transcript-group'));
  expect(view.container.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('And Tuesday?');
  // The whole transcript is unmounted and opened again.
  act(() => mounted!.root.unmount());
  mounted!.container.remove();
  const again = mount({ onEdit, editStore, snapshot: earlier });
  expect(again.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit message"]')?.value).toBe('And Tuesday?');
  await key(again.container.querySelector<HTMLTextAreaElement>('textarea')!, { key: 'Enter' });
  expect(onEdit).toHaveBeenLastCalledWith(id(1), 'And Tuesday?', id(2));
});

it('when the edited message is no longer shown, keeps the draft with a notice to copy or discard it', async () => {
  const editStore = new HyperBotsOutbox();
  const onEdit = vi.fn(async (): Promise<HyperBotsEditOutcome> => ({ ok: true }));
  const view = mount({ onEdit, editStore });
  await click(view.buttonIn(1, 'Edit message')!);
  type(view.container.querySelector<HTMLTextAreaElement>('textarea')!, 'And Tuesday?');
  // Another window replaced the message, so it is gone from this chat.
  view.rerender({ onEdit, editStore, snapshot: snapshot({ messages: [message(5, { text: 'Edited elsewhere' })] }) });
  const notice = view.container.querySelector<HTMLElement>('[aria-label="Unsaved edit"]')!;
  expect(notice.getAttribute('role')).toBe('alert');
  expect(notice.textContent).toContain('your edit was not saved');
  expect(notice.querySelector('textarea')?.value).toBe('And Tuesday?');
  await click([...notice.querySelectorAll('button')].find(button => button.textContent === 'Copy draft')!);
  expect(writeText).toHaveBeenLastCalledWith('And Tuesday?');
  await click([...notice.querySelectorAll('button')].find(button => button.textContent === 'Discard draft')!);
  expect(view.container.querySelector('[aria-label="Unsaved edit"]')).toBeNull();
  expect(editStore.editing('ops')).toBeUndefined();
  expect(onEdit).not.toHaveBeenCalled();
});

it('a save refused because the chat changed keeps the draft and the newer messages on screen; only a second Save applies it', async () => {
  const onEdit = vi.fn(async (_id: string, _text: string, _seen: string): Promise<HyperBotsEditOutcome> => ({ ok: true }));
  const view = mount({ onEdit });
  await click(view.buttonIn(1, 'Edit message')!);
  // While the editor is open, a message is sent from the composer and answered.
  const newer = snapshot({ messages: [...snapshot().messages, message(3, { text: 'Draft the agenda' }), message(4, { author: { kind: 'bot', botId: 'scout' }, runId: id(61), text: 'Agenda ready' })] });
  view.rerender({ onEdit, snapshot: newer });
  const area = view.container.querySelector<HTMLTextAreaElement>('textarea')!;
  type(area, 'And Tuesday?');
  onEdit.mockResolvedValueOnce({ ok: false, message: HYPER_BOTS_EDIT_CHANGED, seenMessageId: id(4) });
  await key(area, { key: 'Enter' });
  expect(onEdit).toHaveBeenCalledTimes(1);
  expect(onEdit).toHaveBeenLastCalledWith(id(1), 'And Tuesday?', id(2));
  // The editor stays open with the draft and says why; the newer messages stay visible. Nothing is retried on its own.
  expect(view.container.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('And Tuesday?');
  expect(view.container.querySelector('.hb-msg-editor [role="alert"]')?.textContent).toBe(HYPER_BOTS_EDIT_CHANGED);
  expect(HYPER_BOTS_EDIT_CHANGED).toMatch(/chat changed.*Review the newer messages.*press Save again.*drop everything after the edited message/);
  expect(view.article(3).textContent).toContain('Draft the agenda');
  expect(view.article(4).textContent).toContain('Agenda ready');
  expect(onEdit).toHaveBeenCalledTimes(1);
  // A deliberate second Save goes against the newest message now shown, and closes the editor once accepted.
  await click([...view.container.querySelectorAll('button')].find(button => button.textContent === 'Save')!);
  expect(onEdit).toHaveBeenCalledTimes(2);
  expect(onEdit).toHaveBeenLastCalledWith(id(1), 'And Tuesday?', id(4));
  expect(view.container.querySelector('textarea')).toBeNull();
});

it('disables Edit and Save while a bot is answering, waiting, or a message is sending', async () => {
  const ready = { phase: 'ready' as const, models: [], saving: false, deciding: [] };
  for (const status of ['queued', 'running', 'waiting_approval'] as const) {
    expect(hyperBotsEditBlocked({ ...ready, sending: false, snapshot: snapshot({ runs: [run(status)] }) })).toBe('Wait for the bot to finish before editing.');
  }
  expect(hyperBotsEditBlocked({ ...ready, sending: false, snapshot: snapshot({ runs: [run('done'), run('failed')] }) })).toBeUndefined();
  expect(hyperBotsEditBlocked({ ...ready, sending: true, snapshot: snapshot() })).toBe('Wait for your message to send before editing.');
  const onEdit = vi.fn(async (): Promise<HyperBotsEditOutcome> => ({ ok: true }));
  const view = mount({ onEdit });
  await click(view.buttonIn(1, 'Edit message')!);
  view.rerender({ onEdit, editBlocked: 'Wait for the bot to finish before editing.' });
  const save = [...view.container.querySelectorAll('button')].find(button => button.textContent === 'Save')!;
  expect(save.disabled).toBe(true);
  await key(view.container.querySelector<HTMLTextAreaElement>('textarea')!, { key: 'Enter' });
  expect(onEdit).not.toHaveBeenCalled();
  await click([...view.container.querySelectorAll('button')].find(button => button.textContent === 'Cancel')!);
  const edit = view.buttonIn(1, 'Edit message')!;
  expect(edit.disabled).toBe(true);
  expect(edit.title).toBe('Wait for the bot to finish before editing.');
  expect(view.buttonIn(1, 'Copy message')!.disabled).toBe(false);
});

it('keeps the timestamp, Copy and Edit inside the request and the bot footer outside the reply', () => {
  const view = mount({ onEdit: async () => ({ ok: true }) });
  const footer = view.article(1).querySelector('.bubble.is-user > .hb-request-footer')!;
  expect(footer.querySelector('time')?.dateTime).toBe(at);
  expect(footer.contains(view.buttonIn(1, 'Copy message'))).toBe(true);
  expect(footer.contains(view.buttonIn(1, 'Edit message'))).toBe(true);
  expect(view.article(2).querySelector('.bubble.is-agent + .hb-turn-footer time')?.getAttribute('datetime')).toBe(at);
  expect(css).toContain('.bubble-wrap:is(:hover, :focus-within) .hb-request-footer');
});

it('lets message text be selected although the app body is unselectable, and reveals actions on focus', () => {
  expect(css).toMatch(/\[data-hyper-bot\] \.bubble \{ user-select: text;/);
  expect(css).toMatch(/\.bubble-wrap:focus-within \.hb-msg-actions/);
  const view = mount();
  expect(view.article(1).querySelector('.bubble')).not.toBeNull();
  expect(view.article(1).querySelector('.hb-msg-actions')).not.toBeNull();
});

it('keeps the editor open while a save is in flight: Cancel is disabled and Esc does nothing until it settles', async () => {
  let settle: (outcome: HyperBotsEditOutcome) => void = () => {};
  const onEdit = vi.fn((_id: string, _text: string) => new Promise<HyperBotsEditOutcome>(resolve => { settle = resolve; }));
  const view = mount({ onEdit });
  await click(view.buttonIn(1, 'Edit message')!);
  const area = view.container.querySelector<HTMLTextAreaElement>('textarea')!;
  type(area, 'new text');
  await key(area, { key: 'Enter' });
  expect(onEdit).toHaveBeenCalledTimes(1);
  const cancel = [...view.container.querySelectorAll('button')].find(button => button.textContent === 'Cancel')!;
  expect(cancel.disabled).toBe(true);
  await click(cancel);
  await key(area, { key: 'Escape' });
  expect(view.container.querySelector('textarea')).not.toBeNull();
  expect(view.container.textContent).toContain('Saving…');
  // A refused save leaves the draft open and cancellable again.
  await act(async () => { settle({ ok: false }); });
  expect(view.container.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('new text');
  expect(cancel.disabled).toBe(false);
  await key(area, { key: 'Escape' });
  expect(view.container.querySelector('textarea')).toBeNull();
});

it('leaves Esc and Enter to the input method while a composition is in progress', async () => {
  const onEdit = vi.fn(async (): Promise<HyperBotsEditOutcome> => ({ ok: true }));
  const view = mount({ onEdit });
  await click(view.buttonIn(1, 'Edit message')!);
  const area = view.container.querySelector<HTMLTextAreaElement>('textarea')!;
  type(area, 'にほんご');
  await key(area, { key: 'Escape', isComposing: true });
  await key(area, { key: 'Escape', keyCode: 229 } as KeyboardEventInit);
  await key(area, { key: 'Enter', isComposing: true });
  await key(area, { key: 'Enter', keyCode: 229 } as KeyboardEventInit);
  expect(view.container.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('にほんご');
  expect(onEdit).not.toHaveBeenCalled();
  await key(area, { key: 'Escape' });
  expect(view.container.querySelector('textarea')).toBeNull();
});

it('lays out each line of a sent message in its own direction, and copy and edit keep the exact text', async () => {
  const text = 'GitHub מותקן כאן עכשיו?\nכן, בדקתי.\n\nnpm run build';
  const onEdit = vi.fn(async (): Promise<HyperBotsEditOutcome> => ({ ok: true }));
  const view = mount({ snapshot: snapshot({ messages: [message(1, { text })] }), onEdit });
  const plain = view.article(1).querySelector<HTMLElement>('.bubble__plain')!;
  expect(plain.getAttribute('dir')).toBe('rtl');
  expect([...plain.querySelectorAll<HTMLElement>('[data-hyper-line]')].map(line => [line.textContent, line.getAttribute('dir')]))
    .toEqual([['GitHub מותקן כאן עכשיו?', 'rtl'], ['כן, בדקתי.', 'rtl'], ['', 'rtl'], ['npm run build', 'ltr']]);
  await click(view.buttonIn(1, 'Copy message')!);
  expect(writeText).toHaveBeenLastCalledWith(text);
  await click(view.buttonIn(1, 'Edit message')!);
  const area = view.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit message"]')!;
  expect(area.value).toBe(text);
  // The same text on one line or on several lines reads right to left in the editor too.
  expect(area.getAttribute('dir')).toBe('rtl');
  type(area, 'Build complete?');
  expect(area.getAttribute('dir')).toBe('ltr');
});

it('uses Hebrew message controls and keeps the edited message direction after a locale switch', async () => {
  await withHyperTestLocale('he', async () => {
    const view = mount({ onEdit: vi.fn(async () => ({ ok: true })) });
    try {
      expect(view.buttonIn(1, 'העתקת הודעה')).not.toBeNull();
      expect(view.article(2).querySelector('.hyper-markdown p')?.getAttribute('dir')).toBe('auto');
      await click(view.buttonIn(1, 'עריכת הודעה')!);
      const input = view.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="עריכת הודעה"]');
      expect(input?.getAttribute('dir')).toBe('rtl');
      expect(view.container.textContent).toContain('Enter');
      expect(view.container.textContent).toContain('ביטול');
    } finally {
      act(() => mounted!.root.unmount());
      view.container.remove();
      mounted = null;
    }
  });
});
