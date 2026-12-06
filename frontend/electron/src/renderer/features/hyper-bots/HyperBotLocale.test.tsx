// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, HYPER_BOTS_TOOLS, HYPER_BOTS_TOOL_GROUPS, hyperBotsWithDirectRooms, type HyperBotsConnections } from '@shared/HyperBots';
import { setLocale } from '@/i18n';
import { missingHyperTranslationKeys, withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HyperBotFileCard } from './HyperBotFileCard';
import { HyperBotGroupDialog } from './HyperBotGroupDialog';
import { HyperBotMentionPopover } from './HyperBotMentionPopover';
import { HyperBotPickers } from './HyperBotPickers';
import { HyperBotSettingsDialog } from './HyperBotSettingsDialog';
import { HyperBotSidebar } from './HyperBotSidebar';
import { HyperBotsComposer } from './HyperBotComposer';
import { HyperCloudSchedules } from './HyperCloudSchedules';

const settings = hyperBotsWithDirectRooms(HYPER_BOTS_DEFAULT_SETTINGS);

it('loads the Hebrew Bots catalog for the sidebar, composer, mentions, settings, files and cloud schedules', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('hypertask', { hyperCloud: { act: vi.fn(async () => []), onEvent: () => () => {} } });
  await withHyperTestLocale('he', async () => {
    const bot = settings.bots[0]!;
    const room = settings.rooms.find(room => room.kind === 'direct' && room.botIds[0] === bot.id)!;
    const connections: HyperBotsConnections = { model: { ready: true, detail: 'gpt-x' }, outlook: { ready: true, detail: 'Outlook' }, jira: { ready: true, detail: 'Jira' } };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<>
        <HyperBotSidebar settings={settings} roomId={room.id} connections={connections}
          summaries={{ [room.id]: { preview: 'התראות GitHub', pendingApprovals: 2, activeRun: false, unread: true } }}
          onSelect={vi.fn()} onCreate={vi.fn()} onGroup={vi.fn()} />
        <HyperBotsComposer text="שלום" model="" models={[]} sending={false} hint="" name={bot.name}
          onText={vi.fn()} onModel={vi.fn()} onSend={vi.fn()} />
        <HyperBotMentionPopover id="mentions" kind="slash-command" query="" options={[]}
          peopleLoading={false} peopleError={null} activeIndex={-1} onActiveChange={vi.fn()} onSelect={vi.fn()} />
        <HyperBotSettingsDialog settings={settings} bot={bot} room={room} connections={connections} onSave={vi.fn()} onClose={vi.fn()} />
        <HyperBotGroupDialog settings={settings} onSave={vi.fn()} onClose={vi.fn()} onSelect={vi.fn()} />
        <HyperBotFileCard file={{ botId: bot.id, name: 'התראות GitHub.md', size: 1536 }} />
        <HyperCloudSchedules workspaceId="workspace-1" bots={settings.bots} />
      </>));
      const html = document.body.innerHTML;
      for (const label of [
        'הסרגל הצדדי של Hyper-Bot', 'שתי בקשות ממתינות לאישור שלך', 'הודעה אל Scout',
        'לא נמצאו פקודות תואמות.', 'הגדרות הבוט', 'מספר מרבי של שלבים בכל הרצה',
        'בפיקוח', 'צ׳אט קבוצתי חדש', 'יש לבחור לפחות שני בוטים', 'תזמונים',
      ]) expect(html.includes(label), label).toBe(true);
      expect(html.includes('dir="auto">התראות GitHub</bdi>.md')).toBe(true);
      expect(missingHyperTranslationKeys([
        ...Object.keys(HYPER_BOTS_TOOLS).map(tool => 'hyperBots.tools.label.' + tool),
        ...Object.keys(HYPER_BOTS_TOOL_GROUPS).map(group => 'hyperBots.tools.group.' + group),
        'hyperBots.composer.command.create-skill',
      ])).toEqual([]);
    } finally {
      act(() => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });
});

it('updates an open picker on language switch and follows inline arrow navigation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  await withHyperTestLocale('en-US', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onChange = vi.fn();
    try {
      act(() => root.render(<HyperBotPickers shape="blob" color="black" onShape={onChange} onColor={vi.fn()} />));
      const first = container.querySelector<HTMLButtonElement>('[role="radio"]')!;
      const press = (key: string) => act(() => {
        first.focus();
        first.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      });
      expect(first.getAttribute('aria-label')).toBe('blob');
      press('ArrowRight');
      expect(onChange).toHaveBeenLastCalledWith('cloud');

      await act(async () => { await setLocale('he'); });
      expect(document.documentElement.lang).toBe('he');
      expect(document.documentElement.dir).toBe('rtl');
      expect(first.getAttribute('aria-label')).toBe('צורה אמורפית');
      press('ArrowLeft');
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(onChange).toHaveBeenLastCalledWith('cloud');
      expect(document.activeElement?.getAttribute('aria-label')).toBe('ענן');
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
