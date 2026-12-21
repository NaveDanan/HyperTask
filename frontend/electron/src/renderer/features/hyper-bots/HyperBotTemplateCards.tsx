import { useId, useRef, useState } from 'react';
import { BookmarkCheck, BookmarkPlus, ChevronRight, ExternalLink, Files, LoaderCircle } from 'lucide-react';
import type { IpcResult } from '@shared/api';
import type { HyperBotsApprovalStatus } from '@shared/HyperBots';
import type { HyperBotTemplateOffer, HyperBotTemplatePicker } from '@shared/HyperBotTemplates';
import { HyperFileTypeIcon } from '@/components/HyperFileTypeIcon';
import { Button } from '@/components/ui/button';
import { useTr } from '@/i18n';
import { HyperBotFileNameText } from './HyperBotFileCard';
import './HyperBotTemplateCards.css';

function useTemplateAction() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const submitting = useRef(false);
  const invoke = async (action: () => Promise<IpcResult<unknown>>) => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFailed(false);
    try { setFailed(!(await action()).ok); }
    catch { setFailed(true); }
    finally { submitting.current = false; setBusy(false); }
  };
  return { invoke, busy, failed };
}

export function HyperBotTemplateSaveCard({ messageId, offer, status }: {
  messageId: string; offer: HyperBotTemplateOffer; status?: HyperBotsApprovalStatus;
}) {
  const { tr } = useTr();
  const title = useId(), detail = useId();
  const [name, setName] = useState(() => offer.file.name.replace(/\.[^.]+$/u, '').slice(0, 80));
  const valid = /[\p{L}\p{N}]/u.test(name) && !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(name);
  const { invoke, busy, failed } = useTemplateAction();
  if (offer.dismissed) return null;
  if (offer.saveRunId) return status === 'done'
    ? <p className="hb-template-saved" role="status"><BookmarkCheck size={16} aria-hidden="true" />{tr('hyperBots.templates.saved')}</p>
    : null;
  const answer = (templateName: string | null) => void invoke(() =>
    window.hypertask.hyperBots.answerTemplate({ messageId, offerId: offer.id, templateName }));
  return <form className="hb-template" aria-labelledby={title} aria-describedby={detail} aria-busy={busy}
    onSubmit={event => { event.preventDefault(); if (valid) answer(name.trim()); }}>
    <strong id={title} className="hb-template__title"><BookmarkPlus size={17} aria-hidden="true" />{tr('hyperBots.templates.offer')}</strong>
    <p className="hb-template__note" id={detail}><HyperBotFileNameText name={offer.file.name} /> · {tr('hyperBots.templates.fullCopy')}</p>
    <label className="hb-template__name">{tr('hyperBots.templates.name')}
      <input className="hb-text-input" dir="auto" required maxLength={80} disabled={busy} value={name} aria-invalid={!valid}
        onChange={event => setName(event.target.value)} />
      {!valid && <span className="hb-template__note">{tr('hyperBots.templates.nameHint')}</span>}
    </label>
    <div className="hb-template__actions">
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => answer(null)}>{tr('hyperBots.templates.dismiss')}</Button>
      <Button type="submit" size="sm" disabled={busy || !valid}>{busy && <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}{tr('hyperBots.templates.save')}</Button>
    </div>
    {failed && <p role="alert" className="text-destructive">{tr('hyperBots.templates.saveError')}</p>}
  </form>;
}

export function HyperBotTemplatePickerCard({ picker, botName, botId, runId }: {
  picker: HyperBotTemplatePicker; botName: string; botId: string; runId: string;
}) {
  const { tr } = useTr();
  const title = useId(), detail = useId();
  const { invoke, busy, failed } = useTemplateAction();
  const choose = (templateId: string | null) => void invoke(() =>
    window.hypertask.hyperBots.chooseTemplate({ runId, pickerId: picker.id, templateId }));
  const exact = picker.format === 'docx' || picker.format === 'pptx';
  return <section className="hb-template" aria-labelledby={title} aria-describedby={detail} aria-busy={busy}>
    <p className="hb-template__note"><bdi>{botName}</bdi> · <HyperBotFileNameText name={picker.name} /></p>
    <strong id={title} className="hb-template__title"><Files size={17} aria-hidden="true" />{tr('hyperBots.templates.choose')}</strong>
    <p id={detail} className="hb-template__note">{tr(exact ? 'hyperBots.templates.exact' : 'hyperBots.templates.design')}</p>
    <ul className="hb-template__options">
      {picker.options.map(item => <li key={item.templateId}>
        <button type="button" className="hb-template__option" disabled={busy} onClick={() => choose(item.templateId)}>
          <HyperFileTypeIcon name={'reference.' + item.extension} size={26} />
          <span><bdi dir="auto">{item.name}</bdi> <small dir="ltr">{item.extension.toUpperCase()}</small>
            {item.description && item.description !== item.name + ' · ' + item.extension.toUpperCase() &&
              <span dir="auto" className="hb-template__note">{item.description}</span>}
          </span>
          <ChevronRight size={16} aria-hidden="true" className="hyper-mirror-icon" />
        </button>
        <Button type="button" size="icon-sm" variant="ghost" disabled={busy}
          aria-label={tr('hyperBots.templates.preview', { namedArgs: { name: item.name } })}
          title={tr('hyperBots.templates.preview', { namedArgs: { name: item.name } })}
          onClick={() => void invoke(() => window.hypertask.hyperBots.openTemplate({ botId, templateId: item.templateId }))}>
          <ExternalLink aria-hidden="true" />
        </Button>
      </li>)}
    </ul>
    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => choose(null)}>
      {tr('hyperBots.templates.skip')}
    </Button>
    {failed && <p role="alert" className="text-destructive">{tr('hyperBots.templates.choiceError')}</p>}
  </section>;
}
