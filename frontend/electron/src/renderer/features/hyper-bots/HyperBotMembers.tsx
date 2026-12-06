// Ported from bot-hq (web/src/components/MembersCard.tsx), Copyright (c) 2026 Nick Vasilescu, MIT License. See features/hyper-bots/NOTICE.md.
import { useTr } from '@/i18n';
import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { HyperBotsRoom, HyperBotsSettings } from '@shared/HyperBots';
import { HyperBotAvatarFor } from './HyperBotAvatar';
export function HyperBotMembers({ room, settings, saving, error, onSave }: { room: HyperBotsRoom; settings: HyperBotsSettings; saving: boolean; error?: string; onSave: (settings: HyperBotsSettings) => Promise<boolean> }) {
  const { tr } = useTr();
  const [adding, setAdding] = useState(false);
  const save = (botIds: string[]) => { if (!saving && botIds.length) void onSave({ ...settings, rooms: settings.rooms.map(row => row.id === room.id ? { ...row, botIds } : row) }); };
  const candidates = settings.bots.filter(bot => !room.botIds.includes(bot.id));
  return <div className="panel-card members">{room.botIds.map(id => { const bot = settings.bots.find(row => row.id === id); if (!bot) return null;
    return <div key={id} className="panel-row members__row"><HyperBotAvatarFor bot={bot} size={24} /><span className="members__text"><span className="members__name" dir="auto">{bot.name}</span></span><button type="button" className="icon-btn members__remove" aria-label={tr('hyperBots.members.remove', { namedArgs: { name: bot.name } })} title={room.botIds.length <= 1 ? tr('hyperBots.members.keepOne') : tr('hyperBots.members.remove', { namedArgs: { name: bot.name } })} disabled={saving || room.botIds.length <= 1} onClick={() => save(room.botIds.filter(value => value !== id))}><X size={12} /></button></div>;
  })}{adding ? <div className="members__add">{candidates.length ? candidates.map(bot => <button key={bot.id} type="button" className="panel-row panel-row--link" disabled={saving} onClick={() => { setAdding(false); save([...room.botIds, bot.id]); }}><HyperBotAvatarFor bot={bot} size={20} /><span className="panel-row__title" dir="auto">{bot.name}</span></button>) : <div className="panel-empty">{tr('hyperBots.members.everyBot')}</div>}<button type="button" className="panel-row panel-row--action" onClick={() => setAdding(false)}>{tr('hyperBots.common.done')}</button></div> : <button type="button" className="panel-row panel-row--action" disabled={saving} onClick={() => setAdding(true)}><Plus size={12} />{tr('hyperBots.members.addBot')}</button>}
  {error && <p role="alert" className="card__error">{error}</p>}<p className="members__hint">{tr('hyperBots.members.hint')}</p></div>;
}
