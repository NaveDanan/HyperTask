// Ported from bot-hq (web/src/styles/cards.css), Copyright (c) 2026 Nick Vasilescu, MIT License. See features/hyper-bots/NOTICE.md.
import { useI18nStore, useTr } from '@/i18n';
import { useId, useState } from 'react';
import { Check, ChevronRight, CircleAlert, CircleSlash, Eye, LoaderCircle, PencilLine, Send, TriangleAlert } from 'lucide-react';
import { hyperMirrorIcon } from '@/components/HyperDirectionalIcon';
import { HYPER_BOTS_TOOLS, HYPER_CLOUD_RUN_APPROVAL, HYPER_CLOUD_REPLY_APPROVAL, hyperBotApprovalGroupKey, hyperBotIsCoreTool, type HyperBotsApproval, type HyperBotsCardRow, type HyperBotsDelivery, type HyperBotsSettings } from '@shared/HyperBots';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  hyperBotApprovalButtons,
  hyperBotApprovalDestination,
  hyperBotApprovalHeadlineAction,
  hyperBotApprovalRisk,
  hyperBotFormatActors,
  hyperBotFormatApprovalSummary,
  hyperBotGroupApprovalsByDestination,
  hyperBotStepSummary,
  hyperBotToolLabel,
  hyperBotTurnButtons,
  hyperBotTurnHeadlineAction,
  type HyperBotApprovalRisk,
} from './HyperBotApprovalFormat';
import { HyperBotToolLogo } from './HyperBotBrandLogos';
import { textDirection } from '@/lib/HyperTextDirection';
const botName = (settings: HyperBotsSettings | null | undefined, id: string) => settings?.bots.find(bot => bot.id === id)?.name ?? id;
type Decide = (id: string, approved: boolean, delivery?: HyperBotsDelivery) => void;
// Only mail can be saved as a draft; project sharing is a delivery that sends workspace invitations.
const hyperInviteDelivery = (name: string) => name === 'hypertask_share_project';

const HyperSendIcon = hyperMirrorIcon(Send);

function HyperApprovalRiskBadge({ risk }: { risk: HyperBotApprovalRisk }) {
  const Icon = risk.kind === 'read' ? Eye : risk.kind === 'delete' ? TriangleAlert : risk.kind === 'send' ? HyperSendIcon : PencilLine;
  return <span className="hb-approval__risk" data-risk={risk.level} data-kind={risk.kind}>
    <Icon size={12} aria-hidden="true" />
    <span>{risk.label}</span>
  </span>;
}

function HyperApprovalRawDetails({ approval, formattedSummary }: { approval: HyperBotsApproval; formattedSummary: string }) {
  const { tr } = useTr();
  return <details className="hb-approval__details">
    <summary className="hb-approval__details-toggle">
      <ChevronRight size={12} aria-hidden="true" className="hb-approval__details-chevron hyper-mirror-icon" />
      <span>{tr('hyperBots.approval.details')}</span>
    </summary>
    <div className="hb-approval__details-body">
      {formattedSummary !== approval.summary && <p className="hb-approval__raw-summary" dir="auto">{approval.summary}</p>}
      <pre dir="ltr" className="hb-approval__args">{JSON.stringify(approval.args, null, 2)}</pre>
    </div>
  </details>;
}

export function HyperBotsApprovalCard({ approval, botName, busy, onDecide }: { approval: HyperBotsApproval; botName: string; busy: boolean; onDecide: Decide }) {
  const { tr } = useTr();
  const tool = HYPER_BOTS_TOOLS[approval.tool as keyof typeof HYPER_BOTS_TOOLS];
  const locale = useI18nStore(state => state.locale);
  const risk = hyperBotApprovalRisk(approval);
  const buttons = hyperBotApprovalButtons(approval, locale);
  const action = tr('hyperBots.approval.wantsAction', { namedArgs: { action: hyperBotApprovalHeadlineAction(approval, locale) } });
  const formattedSummary = hyperBotFormatApprovalSummary(approval, locale);
  const destination = hyperBotApprovalDestination(approval, locale);
  const rows = approval.card ?? [];
  const isCloud = approval.tool === HYPER_CLOUD_RUN_APPROVAL || approval.tool === HYPER_CLOUD_REPLY_APPROVAL;
  const spinner = busy && <LoaderCircle className="animate-spin motion-reduce:animate-none" />;
  return <section aria-label={`${botName} ${action}`} data-risk={risk.level} className="card approval-card hb-approval">
    <div className="hb-approval__head">
      <div className="hb-approval__head-top">
        <HyperApprovalRiskBadge risk={risk} />
        {!isCloud && <span className="hb-approval__tool hb-tool-name"><HyperBotToolLogo tool={approval.tool} /><span>{hyperBotToolLabel(approval.tool, tr)}</span></span>}
      </div>
      <h3 className="hb-approval__title"><bdi>{botName}</bdi> {action}</h3>
    </div>
    <div className="hb-approval__body">
      {destination && <div className="hb-approval__target"><span className="hb-approval__target-value" dir="auto">{destination}</span></div>}
      <p dir="auto" className="hb-approval__summary">{formattedSummary}</p>
      {isCloud
        ? <p className="hb-approval__note">{tr(approval.tool === HYPER_CLOUD_RUN_APPROVAL ? 'hyperBots.approval.reviewLater' : 'hyperBots.approval.roomReply')}</p>
        : <>
          {!!rows.length && <HyperBotsCardRows rows={rows} />}
          <HyperApprovalRawDetails approval={approval} formattedSummary={formattedSummary} />
        </>}
    </div>
    <div className="hb-approval__actions">
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => onDecide(approval.id, false)}>{buttons.decline}</Button>
      {hyperInviteDelivery(approval.tool)
        ? <Button type="button" size="sm" disabled={busy} onClick={() => onDecide(approval.id, true, 'send')}>{spinner}{buttons.approve}</Button>
        : tool?.delivery
        ? buttons.draftOnly
          // The bot asked for a draft only: Save to Drafts is the one way to approve it, so nothing can be sent from here.
          ? <Button type="button" size="sm" disabled={busy} onClick={() => onDecide(approval.id, true, 'draft')}>{spinner}{buttons.draft}</Button>
          : <>
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => onDecide(approval.id, true, 'draft')}>{buttons.draft}</Button>
          <Button type="button" size="sm" disabled={busy} onClick={() => onDecide(approval.id, true, 'send')}>{spinner}{buttons.approve}</Button>
        </>
        : <Button type="button" size="sm" className={cn(risk.kind === 'delete' && 'hb-approval__btn--danger')} disabled={busy} onClick={() => onDecide(approval.id, true)}>{spinner}{buttons.approve}</Button>}
    </div>
  </section>;
}

export function hyperBotApprovalGroups(approvals: HyperBotsApproval[]): HyperBotsApproval[][] {
  const groups = new Map<string, HyperBotsApproval[]>();
  for (const approval of approvals) {
    if (approval.status !== 'pending') continue;
    const key = hyperBotApprovalGroupKey(approval);
    const group = groups.get(key);
    if (group) group.push(approval); else groups.set(key, [approval]);
  }
  return [...groups.values()];
}

export function HyperBotTurnApproval({ approvals, settings, deciding, onDecide }: {
  approvals: HyperBotsApproval[]; settings?: HyperBotsSettings | null; deciding: readonly string[]; onDecide: Decide;
}) {
  const { tr, plural } = useTr();
  const locale = useI18nStore(state => state.locale);
  const first = approvals[0];
  if (!first) return null;
  const busy = approvals.some(row => deciding.includes(row.id));
  if (!first.turnId) return <HyperBotsApprovalCard approval={first} botName={botName(settings, first.botId)} busy={busy} onDecide={onDecide} />;
  const actors = hyperBotFormatActors(approvals.map(row => botName(settings, row.botId)));
  const multiBot = new Set(approvals.map(row => row.botId)).size > 1;
  const action = tr(actors.plural ? 'hyperBots.approval.wantAction' : 'hyperBots.approval.wantsAction', {
    namedArgs: { action: hyperBotTurnHeadlineAction(approvals, locale) },
  });
  const allRead = approvals.every(row => row.access === 'read');
  const risk: HyperBotApprovalRisk = allRead
    ? { level: 'read', kind: 'read', label: tr('hyperBots.approval.readOnly') }
    : { level: 'write', kind: 'write', label: tr('hyperBots.approval.changesData') };
  const buttons = hyperBotTurnButtons(approvals);
  const destGroups = hyperBotGroupApprovalsByDestination(approvals);
  const subtitle = allRead
    ? plural('hyperBots.approval.readSubtitle', approvals.length, { namedArgs: { actors: actors.text } })
    : tr('hyperBots.approval.actionsSubtitle', { namedArgs: { actors: actors.text } });
  return <section aria-label={`${actors.text} ${action}`} data-risk={risk.level} className="card approval-card hb-approval">
    <div className="hb-approval__head">
      <div className="hb-approval__head-top">
        <HyperApprovalRiskBadge risk={risk} />
        <span className="hb-approval__count">{plural('hyperBots.approval.steps', approvals.length)}</span>
      </div>
      <h3 className="hb-approval__title"><bdi>{actors.text}</bdi> {action}</h3>
      <p className="hb-approval__subtitle">{subtitle}</p>
      {approvals.some(row => hyperBotIsCoreTool(row.tool)) && <p className="hb-approval__note">{tr('hyperBots.approval.workspaceScope')}</p>}
    </div>
    <div className="hb-approval__body">
      {destGroups.map((group, groupIndex) => { const destination = hyperBotApprovalDestination(group.items[0]!, locale); return <div key={group.destination ?? `group-${groupIndex}`} className="hb-approval__group">
        {destination && <div className="hb-approval__target"><span className="hb-approval__target-value" dir="auto">{destination}</span></div>}
        <ul className="hb-approval__steps">
          {group.items.map(row => {
            const formattedSummary = hyperBotFormatApprovalSummary(row, locale);
            const rows = row.card ?? [];
            return <li key={row.id} id={'hyper-bot-request-' + row.id} tabIndex={-1} className="hb-approval__step">
              <div className="hb-approval__step-head">
                <span className="hb-approval__tool hb-tool-name"><HyperBotToolLogo tool={row.tool} /><span>{hyperBotToolLabel(row.tool, tr)}</span></span>
                {multiBot && <span className="hb-approval__step-bot"><bdi>{botName(settings, row.botId)}</bdi></span>}
              </div>
              <p dir="auto" className="hb-approval__step-summary">{formattedSummary}</p>
              {!!rows.length && <HyperBotsCardRows rows={rows} />}
              <HyperApprovalRawDetails approval={row} formattedSummary={formattedSummary} />
            </li>;
          })}
        </ul>
      </div>; })}
    </div>
    <div className="hb-approval__actions">
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => onDecide(first.id, false)}>{buttons.decline}</Button>
      <Button type="button" size="sm" disabled={busy} onClick={() => onDecide(first.id, true)}>{busy && <LoaderCircle className="animate-spin motion-reduce:animate-none" />}{buttons.approve}</Button>
    </div>
  </section>;
}
/** What the owner approves, line by line. Each value takes its own direction, so Hebrew reads right to left; paths stay left to right. */
function HyperBotsCardRows({ rows }: { rows: HyperBotsCardRow[] }) {
  const { tr, plural } = useTr();
  const locale = useI18nStore(state => state.locale);
  return <dl className="hb-approval__rows">
    {rows.map((row, index) => {
      // A row with an id is translated by it (with its count); older rows by their English label.
      const key = 'hyperBots.approval.row.' + (row.id ?? row.label.toLowerCase().split(/[ /]+/).join('-').split('’').join(''));
      const outside = /^Outside (\S+)$/.exec(row.label);
      const label = outside ? tr('hyperBots.approval.outsideDomain', { namedArgs: { domain: outside[1]! } })
        : row.count !== undefined ? plural(key, row.count) : tr(key);
      const path = /^(?:\/|files\/|[a-z]:[\\/]|\\\\|[a-z][a-z\d+.-]*:\/\/)/i.test(row.value);
      const content = path
        ? row.value.split(/([\\/?&=#])/).map((part, at) => at % 2 ? part : <bdi key={at}>{part}</bdi>)
        : row.value;
      const shown = <bdi>{locale === 'en-US' || label === key ? row.label : label}</bdi>;
      return <div key={row.id ? row.id + '-' + index : index} className={cn('hb-approval__row', row.long && 'hb-approval__row--long', row.tone === 'warning' && 'hb-approval__row--warning bg-warning-surface text-warning-foreground')}>
        {row.folded
          ? <><dt className="hb-approval__row-label">{shown}</dt>
            <dd className="hb-approval__row-value hb-approval__row-value--long">
              <details className="hb-approval__folded">
                <summary className="hb-approval__details-toggle"><ChevronRight size={12} aria-hidden="true" className="hb-approval__details-chevron hyper-mirror-icon" /><span>{tr('hyperBots.approval.showAll')}</span></summary>
                <div dir="auto" className="hb-approval__folded-value">{row.value}</div>
              </details>
            </dd></>
          : <><dt className="hb-approval__row-label">{shown}</dt>
            {row.long
              ? <dd dir={path ? 'ltr' : 'auto'} className="hb-approval__row-value hb-approval__row-value--long">{content}</dd>
              : <dd className="hb-approval__row-value"><bdi dir={path ? 'ltr' : 'auto'} className="hb-approval__row-bdi">{content}</bdi></dd>}</>}
      </div>;
    })}
  </dl>;
}
function approvalOutcome(approval: HyperBotsApproval, tr: ReturnType<typeof useTr>['tr']) {
  const status = approval.status === 'done' && approval.delivery ? approval.delivery === 'draft' ? 'draft' : 'sent'
    : approval.status === 'skipped' && approval.error ? 'skippedWithReason' : approval.status;
  const label = tr('hyperBots.approval.status.' + status);
  return approval.decidedBy === 'policy'
    ? tr('hyperBots.approval.policyStatus', { namedArgs: { status: label } })
    : label;
}
const hyperBotStepFailed = (approval: HyperBotsApproval) => approval.status === 'failed' || approval.status === 'unknown';

/** One decided tool call: a single line (tool icon, title, one-line summary, status) the owner can expand for the full details. */
export function HyperBotToolStep({ approval, settings }: { approval: HyperBotsApproval; settings: HyperBotsSettings }) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const title = hyperBotToolLabel(approval.tool, tr);
  const Status = approval.status === 'done' ? Check : hyperBotStepFailed(approval) ? CircleAlert :
    approval.status === 'skipped' || approval.status === 'denied' ? CircleSlash : LoaderCircle;
  // A failed step shows what went wrong on its line; the request itself stays in the details.
  const errorLine = hyperBotStepFailed(approval) && !!approval.error;
  const summary = hyperBotStepSummary(approval, locale);
  const destination = hyperBotApprovalDestination(approval, locale);
  const snippet = errorLine ? approval.error! : summary;
  const status = approvalOutcome(approval, tr);
  const toggle = () => setOpen(value => !value);
  const direction = textDirection(snippet) === 'rtl' ? 'rtl' : undefined;
  return <li className="hb-tool-step" dir={direction} data-status={approval.status} data-open={open || undefined}>
    <div role="button" tabIndex={0} className="hb-tool-step__line" aria-expanded={open} aria-controls={detailsId}
      title={open ? undefined : snippet} onClick={toggle}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); } }}>
      <ChevronRight size={13} aria-hidden="true" className="hb-tool-step__chevron hyper-mirror-icon" />
      <HyperBotToolLogo tool={approval.tool} />
      <strong className="hb-tool-step__title" dir="auto">{title}</strong>
      {!open && <span className={cn('hb-tool-step__snippet', errorLine && 'hb-tool-step__snippet--error')} dir={direction ?? 'auto'}>{snippet}</span>}
      <span className="hb-tool-step__status"><Status size={13} aria-hidden="true" className={Status === LoaderCircle ? 'motion-safe:animate-spin' : undefined} /><bdi>{status}</bdi></span>
    </div>
    <div id={detailsId} className="hb-tool-step__details" hidden={!open}>
      {open && <>
        <p className="hb-tool-step__summary" dir={textDirection(summary) ?? 'auto'}>{summary}</p>
        <p className="hb-tool-step__meta"><bdi>{botName(settings, approval.botId)}</bdi> · {approval.access === 'read' ? tr('hyperBots.common.read') : tr('hyperBots.common.write')}{destination && <> · {tr('hyperBots.approval.to')} <bdi>{destination}</bdi></>}</p>
        {approval.error && <p className="hb-tool-step__error" dir={direction ?? 'auto'}>{approval.error}</p>}
      </>}
    </div>
  </li>;
}

export function HyperBotTurnTools({ approvals, settings, deciding, onDecide }: {
  approvals: HyperBotsApproval[]; settings: HyperBotsSettings; deciding: string[];
  onDecide: (id: string, approved: boolean, delivery?: HyperBotsDelivery) => void;
}) {
  const { tr } = useTr();
  return <ol className="hb-turn-tools" aria-label={tr('hyperBots.approval.toolsUsed')}>{hyperBotApprovalGroups(approvals).map(group => <li key={group[0]!.id} className="hb-turn-tools__approval" id={group[0]!.turnId ? undefined : 'hyper-bot-request-' + group[0]!.id} tabIndex={-1}>
    <p className="hb-tool-waiting">{tr('hyperBots.approval.waitingForYou')}</p>
    <HyperBotTurnApproval approvals={group} settings={settings} deciding={deciding} onDecide={onDecide} />
  </li>)}{approvals.filter(approval => approval.status !== 'pending').map(approval => <HyperBotToolStep key={approval.id} approval={approval} settings={settings} />)}</ol>;
}
/** `flat`: the bare list, for the details panel, whose section already says "Recent decisions". */
export function HyperBotsDecided({ approvals, settings, flat }: { approvals: HyperBotsApproval[]; settings: HyperBotsSettings; flat?: boolean }) {
  const { tr } = useTr();
  const list = <ul className={cn('space-y-1', !flat && 'mt-1')}>
      {approvals.map(approval => <li key={approval.id} className="flex flex-wrap gap-x-2">
        <bdi className="font-medium text-foreground">{botName(settings, approval.botId)}</bdi>
        <span className="hb-tool-name"><HyperBotToolLogo tool={approval.tool} />{hyperBotToolLabel(approval.tool, tr)}</span>
        <span className={cn(approval.status === 'failed' || approval.status === 'unknown' ? 'text-destructive' : approval.status === 'denied' ? 'text-warning' : '')}>{approvalOutcome(approval, tr)}</span>
        {approval.destination && <span className="min-w-0 break-words">{tr('hyperBots.approval.to')} <bdi>{approval.destination}</bdi></span>}
        {approval.error && <span className="min-w-0 break-words">{approval.error}</span>}
      </li>)}
    </ul>;
  return flat ? <div className="text-xs text-muted-foreground">{list}</div> : <details className="text-xs text-muted-foreground">
    <summary className="cursor-pointer">{tr('hyperBots.approval.recentCount', { namedArgs: { count: approvals.length } })}</summary>
    {list}
  </details>;
}
