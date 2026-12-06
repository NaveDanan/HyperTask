// Ported from bot-hq (web/src/components/modals/CreateBotModal.tsx), Copyright (c) 2026 Nick Vasilescu, MIT License. See features/hyper-bots/NOTICE.md.
import { useHyperDirection, useTr } from '@/i18n';
import { HYPER_BOT_AVATAR_SHAPES, HYPER_BOT_AVATAR_COLORS, type HyperBotAvatarShape, type HyperBotAvatarColor, type HyperBotMode } from '@shared/HyperBots';
import { HyperBotAvatar } from './HyperBotAvatar';
import { palette } from './HyperBotColors';
import { cn } from '@/lib/utils';
const ROWS = [HYPER_BOT_AVATAR_SHAPES.slice(0, 5), HYPER_BOT_AVATAR_SHAPES.slice(5, 10), HYPER_BOT_AVATAR_SHAPES.slice(10)];
const COLOR_ROWS = [HYPER_BOT_AVATAR_COLORS.slice(0, 6), HYPER_BOT_AVATAR_COLORS.slice(6)];
function navigate(event: React.KeyboardEvent, direction: 'ltr' | 'rtl', index: number, length: number, pick: (index: number) => void) {
  const forward = direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
  const backward = direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
  const delta = event.key === forward || event.key === 'ArrowDown' ? 1 : event.key === backward || event.key === 'ArrowUp' ? -1 : 0;
  if (!delta && event.key !== 'Home' && event.key !== 'End') return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? length - 1 : (index + delta + length) % length;
  pick(next);
  event.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
}
export function HyperBotPickers({ shape, color, onShape, onColor }: { shape: HyperBotAvatarShape; color: HyperBotAvatarColor; onShape: (value: HyperBotAvatarShape) => void; onColor: (value: HyperBotAvatarColor) => void }) {
  const { tr } = useTr();
  const direction = useHyperDirection();
  return <><div className="shape-grid" role="radiogroup" aria-label={tr('hyperBots.picker.shape')}>{ROWS.map((row, i) => <div key={i} className="shape-grid__row">{row.map(s => <button key={s} type="button" role="radio" tabIndex={shape === s ? 0 : -1} aria-checked={shape === s} aria-label={tr('hyperBots.picker.shapes.' + s)} className="shape-cell" onClick={() => onShape(s)} onKeyDown={event => navigate(event, direction, HYPER_BOT_AVATAR_SHAPES.indexOf(s), HYPER_BOT_AVATAR_SHAPES.length, index => onShape(HYPER_BOT_AVATAR_SHAPES[index]!))}><HyperBotAvatar shape={s} color={color} size={36} ring={shape === s} /></button>)}</div>)}</div>
    <div className="swatches" role="radiogroup" aria-label={tr('hyperBots.picker.color')}>{COLOR_ROWS.map((row, i) => <div key={i} className="swatches__row">{row.map(c => <button key={c} type="button" role="radio" tabIndex={color === c ? 0 : -1} aria-checked={color === c} aria-label={tr('hyperBots.picker.colors.' + c)} className="swatch-cell" onClick={() => onColor(c)} onKeyDown={event => navigate(event, direction, HYPER_BOT_AVATAR_COLORS.indexOf(c), HYPER_BOT_AVATAR_COLORS.length, index => onColor(HYPER_BOT_AVATAR_COLORS[index]!))}><span className={cn('swatch', color === c && 'is-selected')} style={{ background: palette(c).fill }} /></button>)}</div>)}</div></>;
}
export function HyperBotModePicker({ mode, onChange }: { mode: HyperBotMode; onChange: (mode: HyperBotMode) => void }) {
  const { tr } = useTr();
  const direction = useHyperDirection();
  return <div className="mode-pick" role="radiogroup" aria-label={tr('hyperBots.picker.type')}>{(['personal', 'teammate'] as const).map((value, i) => <button key={value} type="button" role="radio" tabIndex={mode === value ? 0 : -1} aria-checked={mode === value} className={cn('mode-pick__opt', mode === value && 'is-active')} onClick={() => onChange(value)} onKeyDown={event => navigate(event, direction, i, 2, index => onChange(index === 0 ? 'personal' : 'teammate'))}>
    <span className="mode-pick__title">{value === 'personal' ? tr('hyperBots.common.personal') : tr('hyperBots.common.teammate')}</span><span className="mode-pick__sub">{value === 'personal' ? tr('hyperBots.picker.personalDescription') : tr('hyperBots.picker.teammateDescription')}</span>
  </button>)}</div>;
}
