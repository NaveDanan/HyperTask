// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HYPER_BOT_EXCEL_LIVE_TOOLS, HYPER_BOTS_DEFAULT_SETTINGS, HYPER_BOTS_PERMISSION_LEVELS, hyperBotsWithDirectRooms, type HyperBotsConnections, type HyperBotsSettings } from '@shared/HyperBots';
import { HyperBotSettingsDialog } from './HyperBotSettingsDialog';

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

const TITLE = 'Allow this bot to control open Excel workbooks';
const connections = (excel?: HyperBotsConnections['excel']): HyperBotsConnections => ({
  model: { ready: true, detail: 'gpt-x' }, outlook: { ready: false, problem: 'Open Outlook.' }, jira: { ready: false, problem: 'Set up Jira.' }, ...(excel && { excel }),
});

function mount(settings: HyperBotsSettings, excel?: HyperBotsConnections['excel']) {
  const onSave = vi.fn(async (_next: HyperBotsSettings) => true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const bot = settings.bots[0]!;
  const room = settings.rooms.find(row => row.kind === 'direct' && row.botIds[0] === bot.id)!;
  act(() => root.render(<HyperBotSettingsDialog settings={settings} bot={bot} room={room} connections={connections(excel)} onSave={onSave} onClose={() => {}} />));
  mounted = { root, container };
  const toggle = () => document.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${TITLE}"]`)!;
  const save = async () => {
    const submit = [...document.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find(button => button.textContent === 'Save')!;
    await act(async () => { submit.click(); });
  };
  return { onSave, toggle, save };
}

describe('HyperBotSettingsDialog live Excel switch', () => {
  it('is off by default, turns on every live Excel tool, and reports when Excel is unavailable', async () => {
    const settings = hyperBotsWithDirectRooms(structuredClone(HYPER_BOTS_DEFAULT_SETTINGS));
    const view = mount(settings, { ready: false, problem: 'Live Excel control needs desktop Microsoft Excel on Windows.' });
    expect(view.toggle().getAttribute('aria-checked')).toBe('false');
    expect(document.body.textContent).toContain('Changes and saves ask for your approval first and show the workbook, sheet and range, unless you turn off Ask for that tool');
    expect(document.body.textContent).toContain('Unavailable on this PC: Live Excel control needs desktop Microsoft Excel on Windows.');

    act(() => view.toggle().click());
    expect(view.toggle().getAttribute('aria-checked')).toBe('true');
    await view.save();
    const saved = view.onSave.mock.calls[0]![0].bots[0]!;
    expect(saved.liveExcel).toBe(true);
    expect(saved.tools).toEqual(expect.arrayContaining([...HYPER_BOT_EXCEL_LIVE_TOOLS]));
    expect(Object.keys(saved.toolPolicies ?? {}).some(tool => tool.startsWith('excel_live_'))).toBe(false);
  });

  it('turning it off removes the tools and any per-tool choice for them', async () => {
    const base = hyperBotsWithDirectRooms(structuredClone(HYPER_BOTS_DEFAULT_SETTINGS));
    const settings = { ...base, bots: base.bots.map((bot, index) => index === 0
      ? { ...bot, liveExcel: true, tools: [...bot.tools, ...HYPER_BOT_EXCEL_LIVE_TOOLS], toolPolicies: { excel_live_write: 'allow' as const } } : bot) };
    const view = mount(settings, { ready: true, detail: 'Desktop Microsoft Excel is available' });
    expect(view.toggle().getAttribute('aria-checked')).toBe('true');
    expect(document.body.textContent).toContain('Desktop Microsoft Excel is available.');
    act(() => view.toggle().click());
    await view.save();
    const saved = view.onSave.mock.calls[0]![0].bots[0]!;
    expect(saved.liveExcel).toBeUndefined();
    expect(saved.tools.some(tool => tool.startsWith('excel_live_'))).toBe(false);
  });
});

describe('HyperBotSettingsDialog permission level', () => {
  it('keeps the owner’s explicit Ask choices when the level changes', async () => {
    const base = hyperBotsWithDirectRooms(structuredClone(HYPER_BOTS_DEFAULT_SETTINGS));
    const first = base.bots[0]!;
    const [asked, allowed] = first.tools;
    const settings = { ...base, bots: base.bots.map((bot, index) => index === 0
      ? { ...bot, permissionLevel: 'supervised' as const, toolPolicies: { [asked!]: 'ask' as const, [allowed!]: 'allow' as const } } : bot) };
    const view = mount(settings);
    const radios = document.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    act(() => radios[HYPER_BOTS_PERMISSION_LEVELS.indexOf('full')]!.click());
    await view.save();
    const saved = view.onSave.mock.calls[0]![0].bots[0]!;
    expect(saved.permissionLevel).toBe('full');
    expect(saved.toolPolicies).toEqual({ [asked!]: 'ask' });
  });
});
