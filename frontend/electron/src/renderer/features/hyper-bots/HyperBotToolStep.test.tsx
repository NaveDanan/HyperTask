// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HYPER_BOTS_DEFAULT_SETTINGS, hyperBotsWithDirectRooms, type HyperBotsApproval, type HyperBotsSettings } from '@shared/HyperBots';
import { HyperBotTurnTools } from './HyperBotApproval';
import { HyperBotSettingsDialog, hyperBotParseStepLimit } from './HyperBotSettingsDialog';

const css = readFileSync('src/renderer/features/hyper-bots/HyperBot.css', 'utf8');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2026-12-06T10:00:00.000Z';
const approval = (n: number, patch: Partial<HyperBotsApproval> = {}): HyperBotsApproval => ({
  id: id(n), runId: id(50), roomId: 'ops', botId: 'scribe', toolCallId: 'call_' + n, tool: 'outlook_list_messages', access: 'read', args: {}, card: null, delivery: null,
  summary: 'List the 20 newest messages in Inbox', destination: 'Outlook mail on this PC', status: 'done', decidedBy: 'policy', result: null, error: null, createdAt: at, updatedAt: at, ...patch,
});

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
});
function mountTools(approvals: HyperBotsApproval[], onDecide = vi.fn()) {
  const container = document.createElement('div');
  container.setAttribute('data-hyper-bot', '');
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<HyperBotTurnTools approvals={approvals} settings={HYPER_BOTS_DEFAULT_SETTINGS} deciding={[]} onDecide={onDecide} />));
  mounted = { root, container };
  const step = (n: number) => [...container.querySelectorAll<HTMLElement>('.hb-tool-step')][n - 1]!;
  const row = (n: number) => step(n).querySelector<HTMLElement>('[role="button"]')!;
  const details = (n: number) => step(n).querySelector<HTMLElement>('.hb-tool-step__details')!;
  return { container, step, row, details, onDecide };
}
const press = (element: HTMLElement, key: string) => act(() => { element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });

describe('HyperBotTurnTools compact steps', () => {
  it('spins only for active calls with unconditional animate-spin', () => {
    const statuses = ['approved', 'executing', 'done', 'failed', 'denied', 'skipped', 'unknown'] as const;
    const { row } = mountTools(statuses.map((status, i) => approval(i + 1, { status })));
    statuses.forEach((status, i) => {
      const icon = row(i + 1).querySelector('.hb-tool-step__status svg')!;
      expect(icon.classList.contains('animate-spin'), status).toBe(status === 'approved' || status === 'executing');
      expect(icon.classList.contains('motion-reduce:animate-none'), status).toBe(false);
    });
  });

  it('shows each decided call as one collapsed line with icon, title, summary and status', () => {
    const view = mountTools([approval(1), approval(2, { status: 'executing', decidedBy: 'owner' })]);
    const row = view.row(1);
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(row.getAttribute('tabindex')).toBe('0');
    expect(view.details(1).hidden).toBe(true);
    expect(row.querySelector('.hb-tool-step__title')!.textContent).toBe('List Outlook mail');
    expect(row.querySelector('.hb-tool-step__snippet')!.textContent).toBe('List the 20 newest messages in Inbox');
    expect(row.querySelector('.hb-tool-step__snippet')!.getAttribute('dir')).toBe('auto');
    expect(row.querySelector('.hb-tool-step__status')!.textContent).toBe('done (allowed by policy)');
    expect(row.querySelector('.hb-tool-step__chevron')).not.toBeNull();
    // The Bot · Read · to … line and the error only appear expanded.
    expect(view.container.textContent).not.toContain('Scribe · Read');
    expect(view.row(2).querySelector('.hb-tool-step__status')!.textContent).toBe('running');
  });

  it('isolates English-led mixed summaries and mirrors Hebrew steps', () => {
    const mixed = 'Mark 7 Outlook messages: add מבצעים';
    const hebrew = 'Outlook סימן שבע הודעות: מבצעים';
    const view = mountTools([approval(1, { summary: mixed }), approval(2, { summary: hebrew })]);
    const snippet = (n: number) => view.row(n).querySelector('.hb-tool-step__snippet')!;
    expect(snippet(1).getAttribute('dir')).toBe('auto');
    expect(snippet(1).textContent).toBe(mixed);
    expect(view.step(2).getAttribute('dir')).toBe('rtl');
    expect(snippet(2).getAttribute('dir')).toBe('rtl');
    expect(snippet(2).textContent).toBe(hebrew);
    act(() => view.row(2).click());
    expect(view.details(2).querySelector('.hb-tool-step__summary')?.getAttribute('dir')).toBe('rtl');
  });

  it('expands on click and on Enter or Space, and collapses again', () => {
    const view = mountTools([approval(1)]);
    act(() => view.row(1).click());
    expect(view.row(1).getAttribute('aria-expanded')).toBe('true');
    expect(view.details(1).hidden).toBe(false);
    expect(view.row(1).getAttribute('aria-controls')).toBe(view.details(1).id);
    expect(view.details(1).textContent).toContain('List the 20 newest messages in Inbox');
    expect(view.details(1).textContent).toContain('Scribe · Read · to Outlook mail on this PC');
    // The line's summary is not repeated while the full details are open.
    expect(view.row(1).querySelector('.hb-tool-step__snippet')).toBeNull();
    press(view.row(1), 'Enter');
    expect(view.row(1).getAttribute('aria-expanded')).toBe('false');
    expect(view.details(1).hidden).toBe(true);
    press(view.row(1), ' ');
    expect(view.row(1).getAttribute('aria-expanded')).toBe('true');
    press(view.row(1), 'Escape');
    expect(view.row(1).getAttribute('aria-expanded')).toBe('true');
    press(view.row(1), ' ');
    expect(view.row(1).getAttribute('aria-expanded')).toBe('false');
  });

  it('shows the error on the collapsed line of a failed or unknown step, and in full when expanded', () => {
    const error = 'Outlook did not answer; the message may not have moved.';
    const view = mountTools([approval(1, { status: 'unknown', error, tool: 'outlook_move_messages', access: 'write', decidedBy: 'owner' }), approval(2, { status: 'failed', error: null, decidedBy: 'owner' })]);
    expect(view.step(1).dataset.status).toBe('unknown');
    const snippet = view.row(1).querySelector('.hb-tool-step__snippet')!;
    expect(snippet.textContent).toBe(error);
    expect(snippet.classList.contains('hb-tool-step__snippet--error')).toBe(true);
    expect(view.row(1).getAttribute('title')).toBe(error);
    expect(view.row(1).querySelector('.hb-tool-step__status')!.textContent).toBe('unknown');
    // Without an error text, a failed step still shows its summary and a red status.
    expect(view.row(2).querySelector('.hb-tool-step__snippet')!.textContent).toBe('List the 20 newest messages in Inbox');
    expect(view.row(2).querySelector('.hb-tool-step__status')!.textContent).toBe('failed');
    act(() => view.row(1).click());
    expect(view.details(1).querySelector('.hb-tool-step__error')!.textContent).toBe(error);
    expect(view.details(1).textContent).toContain('Scribe · Write');
  });

  it('keeps approval cards fully open and actionable, never collapsed', () => {
    const view = mountTools([approval(1, { status: 'pending', decidedBy: null, tool: 'jira_create_issue', access: 'write', summary: 'Create OPS issue "Fix login"' }), approval(2)]);
    const card = view.container.querySelector<HTMLElement>('.hb-turn-tools__approval')!;
    expect(card.textContent).toContain('Waiting for you');
    expect(card.textContent).toContain('Create OPS issue "Fix login"');
    expect(card.querySelector('[aria-expanded]')).toBeNull();
    const approve = [...card.querySelectorAll('button')].find(button => button.textContent === 'Create issue')!;
    act(() => approve.click());
    expect(view.onDecide).toHaveBeenCalledWith(id(1), true);
    expect(view.container.querySelectorAll('.hb-tool-step')).toHaveLength(1);
  });

  it('styles steps as single truncated lines that work right to left', () => {
    expect(css).toMatch(/\.hb-tool-step__snippet \{[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/);
    expect(css).toMatch(/\.hb-tool-step__title \{[^}]*text-overflow: ellipsis;/);
    const { row } = mountTools([approval(1)]);
    expect(row(1).querySelector('.hb-tool-step__chevron')?.classList.contains('hyper-mirror-icon')).toBe(true);
    expect(css).toMatch(/\.hb-tool-step\[data-open\] \.hb-tool-step__chevron \{ rotate: calc\(90deg \* var\(--hyper-inline-sign\)\); \}/);
    expect(css).toMatch(/\.hb-turn-tools \{[^}]*padding-inline-start: 12px;/);
    expect(css).toMatch(/\.hb-tool-step__snippet--error,/);
  });

  it('wraps a long title once the step is open instead of keeping it clipped', () => {
    const open = css.match(/\.hb-tool-step\[data-open\] \.hb-tool-step__title \{([^}]*)\}/)?.[1] ?? '';
    expect(open).toMatch(/white-space: normal;/);
    expect(open).toMatch(/max-width: none;/);
    expect(open).toMatch(/overflow: visible;/);
    expect(open).toMatch(/overflow-wrap: anywhere;/);
    const view = mountTools([approval(1)]);
    expect(view.step(1).hasAttribute('data-open')).toBe(false);
    act(() => view.row(1).click());
    expect(view.step(1).hasAttribute('data-open')).toBe(true);
  });

  it('shows main’s English step summary, destination and card labels in Hebrew from their keys, English otherwise', async () => {
    const moved = approval(1, { tool: 'outlook_update_messages', access: 'write', args: { ids: ['a', 'b', 'c'] }, summary: 'Mark 3 Outlook messages: flag',
      destinationText: { key: 'outlookMail' } });
    const card = approval(2, { status: 'pending', decidedBy: null, tool: 'excel_live_write', access: 'write',
      card: [{ label: 'Workbook', value: 'Budget.xlsx' }, { label: 'Brand new label', value: 'kept' }] });
    const english = mountTools([moved]);
    expect(english.row(1).querySelector('.hb-tool-step__snippet')!.textContent).toBe('Mark 3 Outlook messages: flag');
    act(() => english.row(1).click());
    expect(english.details(1).textContent).toContain('to Outlook mail on this PC');
    act(() => mounted!.root.unmount()); mounted!.container.remove(); mounted = null;
    await withHyperTestLocale('he', () => {
      const view = mountTools([moved, card]);
      // Mail updates keep main's full text, which names each change, rather than a count-only translation.
      expect(view.row(1).querySelector('.hb-tool-step__snippet')!.textContent).toBe('Mark 3 Outlook messages: flag');
      act(() => view.row(1).click());
      expect(view.details(1).textContent).toContain('הדואר של Outlook במחשב הזה');
      const labels = [...view.container.querySelectorAll('.hb-approval__row-label')].map(label => label.textContent);
      // A label without a catalog entry keeps main's English.
      expect(labels).toEqual(['חוברת עבודה', 'Brand new label']);
      act(() => mounted!.root.unmount()); mounted!.container.remove(); mounted = null;
    });
  });
});

describe('HyperBotSettingsDialog step limit', () => {
  function mountDialog(settings: HyperBotsSettings) {
    const onSave = vi.fn(async (_next: HyperBotsSettings) => true);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const bot = settings.bots[0]!;
    const room = settings.rooms.find(row => row.kind === 'direct' && row.botIds[0] === bot.id)!;
    act(() => root.render(<HyperBotSettingsDialog settings={settings} bot={bot} room={room} onSave={onSave} onClose={() => {}} />));
    mounted = { root, container };
    const input = () => [...document.querySelectorAll<HTMLLabelElement>('label')].find(label => label.textContent?.startsWith('Step limit per run'))!.querySelector('input')!;
    const submit = () => [...document.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find(button => button.textContent === 'Save')!;
    const type = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
    return { onSave, input, submit, type };
  }

  it('parses only whole numbers from 1 to 200', () => {
    expect(['1', ' 75 ', '200'].map(hyperBotParseStepLimit)).toEqual([1, 75, 200]);
    expect(['', '0', '201', '1.5', '-3', 'abc', '1e2'].map(hyperBotParseStepLimit)).toEqual(Array(7).fill(undefined));
  });

  it('shows 50 by default, saves a new value and blocks saving an invalid one', async () => {
    const view = mountDialog(hyperBotsWithDirectRooms(structuredClone(HYPER_BOTS_DEFAULT_SETTINGS)));
    expect(view.input().value).toBe('50');
    expect(document.body.textContent).toContain('Applies to all bots.');
    view.type('500');
    expect(view.input().getAttribute('aria-invalid')).toBe('true');
    expect(document.body.textContent).toContain('Enter a whole number from 1 to 200.');
    expect(view.submit().disabled).toBe(true);
    view.type('120');
    expect(view.submit().disabled).toBe(false);
    await act(async () => { view.submit().click(); });
    expect(view.onSave.mock.calls[0]![0].stepLimit).toBe(120);
  });

  it('leaves the step limit out of the saved settings when the owner did not change it', async () => {
    const view = mountDialog(hyperBotsWithDirectRooms(structuredClone(HYPER_BOTS_DEFAULT_SETTINGS)));
    await act(async () => { view.submit().click(); });
    expect('stepLimit' in view.onSave.mock.calls[0]![0]).toBe(false);
  });
});

it('uses Hebrew tool status, access labels and dual step count', async () => {
  await withHyperTestLocale('he', () => {
    const view = mountTools([
      approval(1), approval(2, { status: 'pending', turnId: 'turn-1' }),
      approval(3, { status: 'pending', turnId: 'turn-1' }),
    ]);
    expect(view.container.querySelector('ol')?.getAttribute('aria-label')).toBe('כלים ששימשו במענה הזה');
    expect(view.container.querySelector('.hb-approval__count')?.textContent).toBe('שתי פעולות');
    expect(view.row(1).querySelector('.hb-tool-step__status')?.textContent).toBe('הושלם (לפי מדיניות ההרשאות)');
    press(view.row(1), 'Enter');
    expect(view.details(1).querySelector('.hb-tool-step__meta')?.textContent).toContain('Scribe · קריאה · אל Outlook');
    act(() => mounted!.root.unmount());
    view.container.remove();
    mounted = null;
  });
});
