import { Bug, Crosshair, X } from 'lucide-react';
import { useTr } from '@/i18n';
import { hyperTheatreFocusLabel, type HyperTheatreFocus } from './HyperTheatreStudio';
import './HyperTheatre.css';

/** Composer dock chips for what the next request carries: a pointed element and runtime errors. */
export function HyperTheatreChips({ focus, errors, removeFocus, removeErrors, disabled }: {
  focus?: HyperTheatreFocus; errors?: string[]; removeFocus: () => void; removeErrors: () => void; disabled?: boolean;
}) {
  const { tr } = useTr();
  const t = (key: string, namedArgs?: Record<string, string>) => tr('hyperApps.theatre.' + key, namedArgs && { namedArgs });
  if (!focus && !errors?.length) return null;
  const label = focus && hyperTheatreFocusLabel(focus);
  return <ul className="ht-chips" aria-label={t('attached')}>
    {focus && <li className="ht-chip" data-kind="focus" title={hyperTheatreFocusLabel(focus, 120)}>
      <Crosshair aria-hidden="true" />
      <span className="ht-chip-text"><span className="sr-only">{t('pointedAt')} </span><bdi dir="auto">{label}</bdi></span>
      <button type="button" disabled={disabled} aria-label={t('removeFocus')} title={t('removeFocus')} onClick={removeFocus}><X /></button>
    </li>}
    {!!errors?.length && <li className="ht-chip" data-kind="errors" title={errors.join('\n')}>
      <Bug aria-hidden="true" />
      <span className="ht-chip-text">{t('errorsAttached', { count: String(errors.length) })}</span>
      <button type="button" disabled={disabled} aria-label={t('removeErrors')} title={t('removeErrors')} onClick={removeErrors}><X /></button>
    </li>}
  </ul>;
}
