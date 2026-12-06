// Ported from bot-hq (web/src/components/modals/CreateBotModal.tsx), Copyright (c) 2026 Nick Vasilescu, MIT License. See features/hyper-bots/NOTICE.md.
import { useTr } from '@/i18n';
import { HYPER_BOT_FILE_TOOLS } from '@shared/HyperBots';
import { useState } from 'react';
import type { HyperBotAvatarShape, HyperBotAvatarColor, HyperBotMode, HyperBotsConnections, HyperBotsPermissionLevel, HyperBotsSettings, HyperBotsToolName } from '@shared/HyperBots';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { HyperBotAvatar } from './HyperBotAvatar';
import { HyperBotPickers, HyperBotModePicker } from './HyperBotPickers';
import { HyperBotModal, HyperBotModalHeader } from './HyperBotModal';
import { hyperBotCreate } from './HyperBotSettings';
import { HyperBotPermissions } from './HyperBotPermissions';
import { HyperBotConnectionPicker } from './HyperBotConnectionPicker';
import { HyperBotModelSelect } from './HyperBotEngine';
export function HyperBotCreateDialog({ settings, connections, models = [], onSave, onSelect, onClose, onGroup, error }: { settings: HyperBotsSettings; connections?: HyperBotsConnections; models?: string[]; onSave: (settings: HyperBotsSettings) => Promise<boolean>; onSelect: (id: string) => void; onClose: () => void; onGroup: () => void; error?: string }) {
  const { tr } = useTr();
  const [name, setName] = useState(''), [shape, setShape] = useState<HyperBotAvatarShape>('heart'), [color, setColor] = useState<HyperBotAvatarColor>('orange');
  const [mode, setMode] = useState<HyperBotMode>('personal'), [busy, setBusy] = useState(false), [localError, setError] = useState('');
  const [permissionLevel, setPermissionLevel] = useState<HyperBotsPermissionLevel>('supervised');
  const [tools, setTools] = useState<HyperBotsToolName[]>(() => settings.fileToolsVersion ? [...HYPER_BOT_FILE_TOOLS] : []);
  const [model, setModel] = useState('');
  const [instructions, setInstructions] = useState('');
  const create = async () => {
    if (!name.trim() || busy || settings.bots.length >= 8) return;
    setBusy(true); setError('');
    try { const next = hyperBotCreate(settings, { name, avatar: { shape, color }, mode, permissionLevel, tools, model, instructions });
      if (await onSave(next.settings)) { onSelect(next.settings.rooms.find(room => room.kind === 'direct' && room.botIds[0] === next.bot.id)!.id); onClose(); }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return <HyperBotModal onClose={onClose} className="create-modal" label={tr('hyperBots.create.title')}><form onSubmit={event => { event.preventDefault(); void create(); }}>
    <HyperBotModalHeader label={tr('hyperBots.create.title')} onClose={onClose} />
    <div className="create-modal__body"><HyperBotAvatar shape={shape} color={color} size={96} className="create-modal__preview" />
      <Input className="hb-text-input create-modal__name" dir="auto" placeholder={tr('hyperBots.create.namePlaceholder')} value={name} maxLength={40} onChange={event => setName(event.target.value)} autoFocus aria-label={tr('hyperBots.common.botName')} />
      <HyperBotPickers shape={shape} color={color} onShape={setShape} onColor={setColor} /><HyperBotModePicker mode={mode} onChange={setMode} />
      <div className="grid w-full gap-3">
        <div className="flex items-center justify-between gap-2 text-sm"><span>{tr('hyperBots.common.model')}</span><HyperBotModelSelect id="new-bot" model={model} models={models} defaultModel={connections?.model.defaultModel} onChange={setModel} /></div>
        <label className="grid gap-1 text-sm">{tr('hyperBots.common.instructions')}<Textarea dir="auto" value={instructions} onChange={event => setInstructions(event.target.value)} rows={2} maxLength={4000} placeholder={tr('hyperBots.create.defaultInstructions')} /></label>
        <HyperBotPermissions disabled={busy} selection={{ permissions: { level: permissionLevel, legacyReadOverrides: false }, onChange: setPermissionLevel }} />
        <HyperBotConnectionPicker connections={connections} tools={tools} onChange={setTools} disabled={busy} />
      </div>
      {(localError || error) && <p role="alert" className="card__error">{localError || error}</p>}
    </div><div className="modal__footer"><Button type="button" variant="link" className="link-btn link-btn--small modal__alternative" onClick={onGroup}>{tr('hyperBots.create.groupInstead')}</Button><Button type="button" variant="secondary" size="sm" onClick={onClose}>{tr('button.cancel')}</Button><Button type="submit" size="sm" disabled={!name.trim() || busy || settings.bots.length >= 8}>{busy ? tr('hyperBots.common.creating') : tr('hyperBots.create.create')}</Button></div>
  </form></HyperBotModal>;
}
