// Ported from bot-hq (web/src/components/config/BotSettingsModal.tsx), Copyright (c) 2026 Nick Vasilescu, MIT License. See features/hyper-bots/NOTICE.md.
import { useI18nStore, useTr } from '@/i18n';
import { useId, useState } from 'react';
import { hyperBotsPermissions, hyperBotSetLiveExcel, hyperBotSetPermissionLevel, hyperBotsStepLimit, HYPER_BOTS_STEP_LIMIT, type HyperBotConfig, type HyperBotsConnections, type HyperBotsRoom, type HyperBotsSettings } from '@shared/HyperBots';
import { ArrowLeft, BookOpen, ChevronRight, FolderOpen, Heart } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { HyperBotAvatar, hyperBotAvatarOf } from './HyperBotAvatar';
import { HyperBotPickers, HyperBotModePicker } from './HyperBotPickers';
import { HyperBotModal, HyperBotModalHeader } from './HyperBotModal';
import { hyperBotDelete, hyperBotUpdate } from './HyperBotSettings';
import { HyperBotConnectionPicker } from './HyperBotConnectionPicker';
import { HyperBotLiveExcelSwitch } from './HyperBotLiveExcel';
import { HyperBotPermissions } from './HyperBotPermissions';
import { HyperBotSkills } from './HyperBotSkills';
import { HyperBotFilesView } from './HyperBotFilesView';
import { HyperBotPreviewContext, useHyperBotPreview } from './HyperBotPreview';
import { HyperBotPersonalization } from './HyperBotPersonalization';
export function HyperBotInstructions({ bot, onChange }: { bot: HyperBotConfig; onChange: (bot: HyperBotConfig) => void }) {
  const { tr } = useTr();
  return <label className="settings-instructions">{tr('hyperBots.common.instructions')}<Textarea dir="auto" aria-label={tr('hyperBots.settings.instructionsFor', { namedArgs: { id: bot.id } })} value={bot.instructions} rows={4} maxLength={4000} onChange={event => onChange({ ...bot, instructions: event.target.value })} /></label>;
}
/** The typed step limit, or undefined when it is not a whole number within HYPER_BOTS_STEP_LIMIT. */
export function hyperBotParseStepLimit(text: string): number | undefined {
  const value = /^\s*\d+\s*$/.test(text) ? Number(text) : NaN;
  return hyperBotsStepLimit(value) === value ? value : undefined;
}
/** Owner-only: the most steps one run may take, for every bot. Bots have no tool that reads or changes it. */
export function HyperBotStepLimitSetting({ value, onChange, disabled }: { value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const number = new Intl.NumberFormat(locale);
  const invalid = hyperBotParseStepLimit(value) === undefined, helpId = useId();
  return <label className="settings-instructions">{tr('hyperBots.settings.stepLimit')}
    <Input type="number" dir="ltr" inputMode="numeric" min={HYPER_BOTS_STEP_LIMIT.min} max={HYPER_BOTS_STEP_LIMIT.max} step={1} className="hb-text-input" aria-describedby={helpId}
      aria-invalid={invalid || undefined} disabled={disabled} value={value} onChange={event => onChange(event.target.value)} />
    <span id={helpId}>{invalid ? tr('hyperBots.settings.stepRange', { namedArgs: { min: number.format(HYPER_BOTS_STEP_LIMIT.min), max: number.format(HYPER_BOTS_STEP_LIMIT.max) } })
      : tr('hyperBots.settings.stepHelp', { namedArgs: { limit: number.format(HYPER_BOTS_STEP_LIMIT.default) } })}</span>
  </label>;
}
type HyperBotSettingsSection = 'settings' | 'skills' | 'personalization' | 'files';

export function HyperBotSettingsDialog({ settings, bot, room, connections, onSave, onClose, error, initialSection = 'settings', userId }: {
  settings: HyperBotsSettings; bot?: HyperBotConfig; room: HyperBotsRoom; connections?: HyperBotsConnections;
  onSave: (settings: HyperBotsSettings) => Promise<boolean>; onClose: () => void; error?: string;
  initialSection?: HyperBotSettingsSection;
  /** Signed-in user, so the Files view layout is remembered per user. */
  userId?: string;
}) {
  const { tr } = useTr();
  const [draft, setDraft] = useState<HyperBotConfig | undefined>(bot && { ...bot, avatar: hyperBotAvatarOf(bot) }), [name, setName] = useState(bot?.name ?? room.name), [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false);
  const [section, setSection] = useState(initialSection);
  const [editedPermissions, setEditedPermissions] = useState(false);
  const [editedConnections, setEditedConnections] = useState(false);
  const [stepLimit, setStepLimit] = useState(() => String(hyperBotsStepLimit(settings.stepLimit)));
  // Only an edited field is saved, so saving another field never writes back a limit changed while the dialog was open.
  const [editedStepLimit, setEditedStepLimit] = useState(false);
  // Opening a file in the preview closes this dialog, so while settings have unsaved edits a file opens as before.
  const [initial] = useState(() => ({ draft, name }));
  const edited = draft !== initial.draft || name !== initial.name || editedPermissions || editedConnections || editedStepLimit;
  const openPreview = useHyperBotPreview();
  const stepLimitValue = hyperBotParseStepLimit(stepLimit);
  const label = bot ? tr('hyperBots.common.botSettings') : tr('hyperBots.common.groupSettings');
  const currentDraft = bot && draft ? {
    ...draft,
    tools: editedConnections ? draft.tools : bot.tools,
    permissionLevel: editedPermissions ? draft.permissionLevel : bot.permissionLevel,
    // A new level keeps the owner's explicit Ask choices (hyperBotSetPermissionLevel), never widening a tool they chose to approve.
    toolPolicies: editedPermissions ? draft.toolPolicies : bot.toolPolicies,
  } : draft;
  const save = async (deleting = false) => {
    if (busy || !deleting && (!name.trim() || stepLimitValue === undefined)) return;
    setBusy(true);
    const edited = currentDraft ? hyperBotUpdate(settings, { ...currentDraft, name: name.trim() }) : { ...settings, rooms: settings.rooms.map(row => row.id === room.id ? { ...row, name: name.trim() } : row) };
    const next = deleting ? bot ? hyperBotDelete(settings, bot.id) : { ...settings, rooms: settings.rooms.filter(row => row.id !== room.id) }
      : editedStepLimit && stepLimitValue !== undefined && stepLimitValue !== hyperBotsStepLimit(settings.stepLimit) ? { ...edited, stepLimit: stepLimitValue } : edited;
    try { if (await onSave(next)) onClose(); } finally { setBusy(false); }
  };
  if (section === 'skills' && bot) {
    return <HyperBotModal onClose={onClose} className="create-modal settings-modal" label={tr('hyperBots.settings.skillsFor', { namedArgs: { name: bot.name } })}>
      <HyperBotModalHeader label={tr('hyperBots.settings.skillsFor', { namedArgs: { name: bot.name } })} onClose={onClose} />
      <div className="create-modal__body !items-stretch">
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setSection('settings')} autoFocus>
          <ArrowLeft aria-hidden="true" className="hyper-mirror-icon" />{tr('hyperBots.common.botSettings')}
        </Button>
        <HyperBotSkills botId={bot.id} />
      </div>
    </HyperBotModal>;
  }
  if (section === 'files' && bot) {
    const title = tr('hyperBots.settings.filesFor', { namedArgs: { name: bot.name } });
    return <HyperBotModal onClose={onClose} className="create-modal settings-modal hb-files-modal" label={title}>
      <HyperBotModalHeader label={title} onClose={onClose} />
      <div className="create-modal__body !items-stretch">
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setSection('settings')} autoFocus>
          <ArrowLeft aria-hidden="true" className="hyper-mirror-icon" />{tr('hyperBots.common.botSettings')}
        </Button>
        <HyperBotPreviewContext.Provider value={edited ? null : openPreview}>
          <HyperBotFilesView key={bot.id} botId={bot.id} botName={bot.name} userId={userId} />
        </HyperBotPreviewContext.Provider>
      </div>
    </HyperBotModal>;
  }
  if (section === 'personalization' && bot) {
    const title = tr('hyperBots.settings.memorySoulFor', { namedArgs: { name: bot.name } });
    return <HyperBotModal onClose={onClose} className="create-modal settings-modal" label={title}>
      <HyperBotModalHeader label={title} onClose={onClose} />
      <div className="create-modal__body !items-stretch">
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setSection('settings')} autoFocus>
          <ArrowLeft aria-hidden="true" className="hyper-mirror-icon" />{tr('hyperBots.common.botSettings')}
        </Button>
        <HyperBotPersonalization key={bot.id} botId={bot.id} />
      </div>
    </HyperBotModal>;
  }
  return <HyperBotModal onClose={onClose} className="create-modal settings-modal" label={label}><form onSubmit={event => { event.preventDefault(); void save(); }}><HyperBotModalHeader label={label} onClose={onClose} />
    <div className="create-modal__body">{draft && <HyperBotAvatar shape={draft.avatar?.shape} color={draft.avatar?.color} size={64} />}
      <Input dir="auto" aria-label={bot ? tr('hyperBots.common.botName') : tr('hyperBots.common.groupName')} className="hb-text-input create-modal__name" value={name} maxLength={40} onChange={event => setName(event.target.value)} />
      {draft && <><HyperBotPickers shape={draft.avatar?.shape ?? 'blob'} color={draft.avatar?.color ?? 'black'} onShape={shape => setDraft({ ...draft, avatar: { shape, color: draft.avatar?.color ?? 'black' } })} onColor={color => setDraft({ ...draft, avatar: { shape: draft.avatar?.shape ?? 'blob', color } })} /><HyperBotModePicker mode={draft.mode ?? 'personal'} onChange={mode => setDraft({ ...draft, mode })} />
      <HyperBotInstructions bot={draft} onChange={setDraft} /></>}
      {currentDraft && <div className="grid w-full gap-3">
        <HyperBotPermissions disabled={busy} selection={{ permissions: hyperBotsPermissions(settings, currentDraft), onChange: level => {
          setEditedPermissions(true);
          setDraft(hyperBotSetPermissionLevel(currentDraft, level));
        } }} />
        <HyperBotConnectionPicker connections={connections} tools={currentDraft.tools} disabled={busy} onChange={tools => {
          setEditedConnections(true);
          setDraft({ ...currentDraft, tools });
        }} />
        <HyperBotLiveExcelSwitch bot={currentDraft} connection={connections?.excel} disabled={busy} onChange={on => {
          setEditedConnections(true);
          setDraft(hyperBotSetLiveExcel(currentDraft, on));
        }} />
        <Button type="button" variant="outline" className="justify-start" disabled={busy} onClick={() => setSection('files')}>
          <FolderOpen aria-hidden="true" />{tr('hyperBots.common.files')}<ChevronRight className="ms-auto hyper-mirror-icon" aria-hidden="true" />
        </Button>
        <Button type="button" variant="outline" className="justify-start" disabled={busy} onClick={() => setSection('personalization')}>
          <Heart aria-hidden="true" />{tr('hyperBots.common.memorySoul')}<ChevronRight className="ms-auto hyper-mirror-icon" aria-hidden="true" />
        </Button>
        <Button type="button" variant="outline" className="justify-start" disabled={busy} onClick={() => setSection('skills')}>
          <BookOpen aria-hidden="true" />{tr('hyperBots.common.skills')}<ChevronRight className="ms-auto hyper-mirror-icon" aria-hidden="true" />
        </Button>
      </div>}
      <HyperBotStepLimitSetting value={stepLimit} onChange={value => { setEditedStepLimit(true); setStepLimit(value); }} disabled={busy} />
      <div className="delete-bot">{confirm ? <><p>{tr('hyperBots.settings.deleteNamed', { namedArgs: { name: bot?.name ?? room.name } })} {bot ? tr('hyperBots.settings.botDeleteEffect') : tr('hyperBots.settings.groupDeleteEffect')}</p><div><Button variant="ghost" size="sm" onClick={() => setConfirm(false)}>{bot ? tr('hyperBots.settings.keepBot') : tr('hyperBots.settings.keepGroup')}</Button><Button variant="destructive" size="sm" disabled={busy} onClick={() => void save(true)}>{tr('hyperBots.settings.confirmDelete')}</Button></div></>
        : <Button type="button" variant="destructive" size="sm" disabled={!!bot && settings.bots.length <= 1} title={bot && settings.bots.length <= 1 ? tr('hyperBots.settings.keepOne') : undefined} onClick={() => setConfirm(true)}>{bot ? tr('hyperBots.settings.deleteBot') : tr('hyperBots.settings.deleteGroup')}</Button>}{bot && settings.bots.length <= 1 && <p>{tr('hyperBots.settings.keepOne')}</p>}</div>
      {error && <p role="alert" className="card__error">{error}</p>}
    </div><div className="modal__footer"><Button type="button" variant="secondary" size="sm" onClick={onClose}>{tr('button.cancel')}</Button><Button type="submit" size="sm" disabled={!name.trim() || stepLimitValue === undefined || busy}>{busy ? tr('hyperBots.common.saving') : tr('button.save')}</Button></div>
  </form></HyperBotModal>;
}
