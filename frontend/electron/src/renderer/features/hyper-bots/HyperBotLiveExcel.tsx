import { FileSpreadsheet } from 'lucide-react';
import type { HyperBotConfig, HyperBotsConnectionState } from '@shared/HyperBots';
import { useTr } from '@/i18n';
import { HyperBotToggle } from './HyperBotTools';

/**
 * Bot settings switch for live Excel control (HyperBotConfig.liveExcel), off by default. Turning it on adds the live
 * Excel tools; each write and save asks unless the owner turns off Ask for that tool. `connection` says whether
 * desktop Excel can be driven on this PC.
 */
export function HyperBotLiveExcelSwitch({ bot, connection, disabled, onChange }: {
  bot: HyperBotConfig; connection?: HyperBotsConnectionState; disabled?: boolean; onChange: (on: boolean) => void;
}) {
  const { tr } = useTr();
  const on = bot.liveExcel === true;
  const title = tr('hyperBotLiveExcel.title');
  return <div className="grid gap-1 rounded-lg border border-border px-3 py-2.5 text-sm">
    <div className="flex items-center gap-2">
      <FileSpreadsheet size={15} aria-hidden="true" />
      <span className="min-w-0 flex-1 font-medium">{title}</span>
      <HyperBotToggle label={title} on={on} disabled={disabled} onChange={onChange} />
    </div>
    <p className="text-xs text-muted-foreground">{tr('hyperBotLiveExcel.description')}</p>
    {connection && !connection.ready && !connection.checking &&
      <p role="status" className={on ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
        {tr('hyperBotLiveExcel.unavailable', { namedArgs: { problem: connection.problem } })}
      </p>}
    {on && connection?.ready && <p role="status" className="text-xs text-muted-foreground">{tr('hyperBotLiveExcel.ready')}</p>}
  </div>;
}
