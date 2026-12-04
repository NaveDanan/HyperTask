// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HYPER_BOTS_CORE_TOOL_NAMES } from '@shared/HyperBotsCoreTools';
import { HYPER_BOTS_DEFAULT_SETTINGS, HYPER_BOTS_TOOLS, type HyperBotsSettings } from '@shared/HyperBots';
import type { HyperDesktopSettingsSnapshot } from '@shared/HyperDesktop';
import { HYPER_UPDATES_DEFAULT_URI } from '@shared/HyperUpdates';

vi.mock('@/ui/toast', () => ({ showToast: vi.fn() }));

// The bridge main exposes: settings are read once, then main broadcasts every change to open windows.
let changed: ((snapshot: HyperDesktopSettingsSnapshot) => void) | undefined;
const snapshot = (developerMode: boolean): HyperDesktopSettingsSnapshot => ({
  autoStart: true, closeToTray: true, autoStartSupported: true, autoStartApplied: true, hotkey: 'Ctrl+Alt+Space', hotkeyRegistered: true,
  updateReleaseUri: HYPER_UPDATES_DEFAULT_URI, developerMode,
});
const desktop = {
  getSettings: vi.fn(async () => snapshot(false)),
  setSettings: vi.fn(async (patch: Partial<HyperDesktopSettingsSnapshot>) => ({ ...snapshot(false), ...patch })),
  onSettingsChanged: vi.fn((listener: (value: HyperDesktopSettingsSnapshot) => void) => { changed = listener; return () => { changed = undefined; }; }),
};
(window as unknown as { hypertask: unknown }).hypertask = { desktop };

const { HyperBotTools } = await import('./HyperBotTools');
const { HyperDesktopSettingsView } = await import('../settings/HyperDesktopSettingsSection');
const { hyperDeveloperMode } = await import('../settings/HyperDeveloperMode');
const { setLocale } = await import('@/i18n');

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(async () => {
  await setLocale('en-US');
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
});
async function mount(element: React.ReactElement) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => { root.render(element); });
  return container;
}
const coreLabels = HYPER_BOTS_CORE_TOOL_NAMES.map(name => HYPER_BOTS_TOOLS[name].label);

describe('Developer mode and core tools in Bot settings', () => {
  it('hides core tools by default and shows them, with approval switches, as soon as Developer mode turns on', async () => {
    const settings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS) as HyperBotsSettings;
    const bot = settings.bots[0]!;
    const onSave = vi.fn(async () => true);
    const container = await mount(<HyperBotTools settings={settings} bot={bot} saving={false} onSave={onSave} />);
    expect(desktop.getSettings).toHaveBeenCalled();
    expect(container.textContent).not.toContain('Core tools');
    for (const label of coreLabels) expect(container.textContent).not.toContain(label);

    await act(async () => { changed!(snapshot(true)); });
    expect(container.querySelector('[role="region"]')?.getAttribute('aria-label')).toBe('Core tools of @scout');
    for (const label of coreLabels) expect(container.querySelector(`[aria-label="Ask before: ${label}"]`), label).not.toBeNull();
    expect(container.textContent).toContain('Destructive');
    // Destructive tools ask by default; turning Ask off is the owner's explicit per-tool Allow.
    const trash = container.querySelector<HTMLButtonElement>(`[aria-label="Ask before: ${HYPER_BOTS_TOOLS.hypertask_trash_page.label}"]`)!;
    expect(trash.getAttribute('aria-checked')).toBe('true');
    await act(async () => { trash.click(); });
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ bots: expect.arrayContaining([expect.objectContaining({ id: 'scout', toolPolicies: { hypertask_trash_page: 'allow' } })]) }));
    // The tool list is never changed: core tools stay implicit.
    expect((onSave.mock.calls[0] as unknown as [HyperBotsSettings])[0].bots[0]!.tools).toEqual(bot.tools);

    await act(async () => { changed!(snapshot(false)); });
    expect(container.textContent).not.toContain('Core tools');
  });

  it('shows the core tools heading, intro and live Excel labels in the UI language', async () => {
    await setLocale('de-DE');
    const settings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS) as HyperBotsSettings;
    settings.bots[0] = { ...settings.bots[0]!, liveExcel: true, tools: [...settings.bots[0]!.tools, 'excel_live_list', 'excel_live_read', 'excel_live_write', 'excel_live_save'] };
    hyperDeveloperMode.set(true);
    try {
      const container = await mount(<HyperBotTools settings={settings} bot={settings.bots[0]!} saving={false} onSave={vi.fn(async () => true)} />);
      await act(async () => { changed?.(snapshot(true)); });
      const region = container.querySelector('[role="region"]')!;
      expect(region.getAttribute('aria-label')).toBe('Kern-Tools von @scout');
      expect(region.querySelector('h2')?.textContent).toBe('Kern-Tools');
      expect(region.textContent).toContain('Jeder Bot hat Kern-Tools');
      expect(container.textContent).not.toContain('Core tools');
      const headings = [...container.querySelectorAll('h3')].map(h => h.textContent);
      expect(headings).toContain('Geöffnete Excel-Arbeitsmappen');
      expect(headings).not.toContain('Open Excel workbooks');
      expect(container.textContent).toContain('Zellen in geöffneten Excel-Arbeitsmappen ändern');
      expect(container.querySelector('[aria-label="Ask before: Geöffnete Excel-Arbeitsmappen speichern"]')).not.toBeNull();
    } finally {
      hyperDeveloperMode.set(false);
    }
  });

  it('offers the Developer mode switch on the Desktop page and publishes the change to open UI', async () => {
    const onUpdate = vi.fn();
    const container = await mount(<HyperDesktopSettingsView settings={snapshot(false)} onUpdate={onUpdate} />);
    expect(container.textContent).toContain('Developer mode');
    expect(container.textContent).toContain('Bots can use core tools whether or not this is on');
    const toggle = container.querySelector<HTMLElement>('[aria-label="Developer mode"]')!;
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await act(async () => { toggle.click(); });
    expect(onUpdate).toHaveBeenCalledWith({ developerMode: true });

    const seen: boolean[] = [];
    const stop = hyperDeveloperMode.subscribe(() => seen.push(hyperDeveloperMode.get()));
    hyperDeveloperMode.set(true);
    hyperDeveloperMode.set(true);
    hyperDeveloperMode.set(false);
    stop();
    expect(seen).toEqual([true, false]);
  });
});
