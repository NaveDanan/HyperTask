import { useId, useMemo, useState } from 'react';
import { ChevronRight, CircleAlert, CircleSlash, Eye } from 'lucide-react';
import type { HyperBotsApproval, HyperBotsSettings } from '@shared/HyperBots';
import type { HyperAgentLiveTool } from '@/features/hyper-agent/useHyperAgentRun';
import { hyperAgentFormatDuration } from '@/features/hyper-agent/useHyperAgentRun';
import { HyperFileTypeIcon } from '@/components/HyperFileTypeIcon';
import { useI18nStore, useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import { textDirection } from '@/lib/HyperTextDirection';
import {
  hyperBotApprovalDestination,
  hyperBotFormatToolRow,
  hyperBotStepSummary,
  hyperBotToolGroupHeadline,
  hyperBotToolLabel,
} from './HyperBotApprovalFormat';
import { HyperBotFileNameText } from './HyperBotFileCard';
import { HyperBotSpinner } from './HyperBotSpinner';
import { useHyperBotPreview } from './HyperBotPreview';
import { HyperBotFileName, HyperBotProjectId } from '@shared/HyperBotFiles';

/**
 * Steps whose named file is a stored bot or project file the preview panel can open. A new file can be saved as
 * "name (2).ext", so steps that save a new file are left out (creating, and artifact edits, which save an edited copy);
 * their file card in the reply opens the saved file.
 */
const PREVIEW_TOOLS = new Set(['bot_read_file', 'bot_artifact_inspect', 'bot_apply_patch']);

export interface HyperBotToolGroupProps {
  tools: readonly HyperAgentLiveTool[];
  approvalsById: ReadonlyMap<string, HyperBotsApproval>;
  settings: HyperBotsSettings;
  defaultOpen?: boolean;
  /** The bot that ran the steps: its file names open in the preview panel. */
  botId?: string;
}

function renderPatchLines(patch: string) {
  const lines = patch.split(/\r?\n/).slice(0, 80);
  return (
    <pre className="hb-cot-detail__code" dir="ltr">
      {lines.map((line, index) => {
        const cls =
          line.startsWith('+') && !line.startsWith('+++')
            ? 'hb-cot-diff-line--add'
            : line.startsWith('-') && !line.startsWith('---')
              ? 'hb-cot-diff-line--del'
              : line.startsWith('@@') || line.startsWith('***')
                ? 'hb-cot-diff-line--meta'
                : undefined;
        return (
          <span key={index} className={cn('hb-cot-diff-line', cls)}>
            {line}
            {'\n'}
          </span>
        );
      })}
    </pre>
  );
}

function HyperBotToolRow({
  item,
  approval,
  settings,
  botId,
}: {
  item: HyperAgentLiveTool;
  approval?: HyperBotsApproval;
  settings: HyperBotsSettings;
  botId?: string;
}) {
  const { tr } = useTr();
  const openPreview = useHyperBotPreview();
  const locale = useI18nStore(state => state.locale);
  const [open, setOpen] = useState(false);
  const detailsId = useId();

  const effectiveSummary = approval ? hyperBotStepSummary(approval, locale) : item.title;
  const formatted = useMemo(
    () =>
      hyperBotFormatToolRow(
        {
          tool: item.tool,
          title: effectiveSummary,
          target: item.target,
          args: item.args,
          status: item.status,
          error: item.error ?? approval?.error ?? undefined,
          uncertain: approval?.status === 'unknown',
        },
        tr,
      ),
    [item.tool, effectiveSummary, item.target, item.args, item.status, item.error, approval?.error, approval?.status, tr],
  );

  const destination = approval ? hyperBotApprovalDestination(approval, locale) : null;
  const patchText =
    typeof approval?.args === 'object' && approval.args && 'patch' in approval.args && typeof (approval.args as { patch?: unknown }).patch === 'string'
      ? (approval.args as { patch: string }).patch
      : undefined;
  const hasDiff = formatted.addedLines !== undefined || formatted.removedLines !== undefined;
  const isCommandStyle = formatted.category === 'action' || formatted.category === 'command';
  const showExpandChevron = formatted.category !== 'edit' && (isCommandStyle || formatted.isError || Boolean(patchText));
  const botDisplay = settings.bots.find(b => b.id === approval?.botId)?.name;

  const targetText = formatted.target ?? '';
  const direction = textDirection(targetText) === 'rtl' ? 'rtl' : undefined;
  const toggle = () => setOpen(v => !v);
  // A file a finished step read or edited opens in the preview panel (its current version). A patch opens only when it
  // is known to have edited or added its file, never one it deleted or moved.
  const projectId = HyperBotProjectId.safeParse(item.args?.projectId).data;
  const previewName = HyperBotFileName.safeParse(formatted.fileName).data;
  const fileBot = approval?.botId ?? botId;
  const preview = openPreview && fileBot && previewName && PREVIEW_TOOLS.has(item.tool) && item.status === 'done'
    && (item.tool !== 'bot_apply_patch' || formatted.fileVerb === 'edited' || formatted.fileVerb === 'created')
    ? () => openPreview({ botId: fileBot, name: previewName, ...(projectId && { projectId }) })
    : null;

  return (
    <li
      className="hb-cot-row-item"
      data-status={item.status}
      data-category={formatted.category}
      data-open={open || undefined}
    >
      <div
        role="button"
        tabIndex={0}
        className="hb-cot-row"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={toggle}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggle();
          }
        }}
      >
        {item.status === 'running' && <HyperBotSpinner size={14} tone="accent" />}
        {item.status === 'failed' && <CircleAlert size={13} aria-hidden="true" className="hb-cot-row__err-icon" />}
        {item.status === 'denied' && <CircleSlash size={13} aria-hidden="true" className="hb-cot-row__muted-icon" />}

        <span className="hb-cot-row__verb">{formatted.verb}</span>

        {formatted.fileName && (
          <HyperFileTypeIcon name={formatted.fileName} size={14} variant="inline" className="hb-cot-row__file-icon" />
        )}

        {targetText && (
          <span className="hb-cot-row__target" dir={direction ?? 'auto'} title={targetText}>
            {formatted.fileName && formatted.target === formatted.fileName ? (
              preview ? (
                <button
                  type="button"
                  className="hb-cot-row__file-link"
                  aria-label={tr('hyperBots.preview.openNamed', { namedArgs: { name: formatted.fileName } })}
                  onClick={event => { event.stopPropagation(); preview(); }}
                  // Enter and Space press this link, not the row around it; Escape and shortcuts still reach the window.
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}
                >
                  <HyperBotFileNameText name={formatted.fileName} />
                </button>
              ) : (
                <HyperBotFileNameText name={formatted.fileName} />
              )
            ) : (
              targetText
            )}
          </span>
        )}

        {formatted.range && <span className="hb-cot-row__range">{formatted.range}</span>}

        {hasDiff && (
          <span className="hb-cot-row__diff" dir="ltr">
            {formatted.addedLines !== undefined && <span className="hb-cot-diff--add">+{formatted.addedLines}</span>}
            {formatted.removedLines !== undefined && <span className="hb-cot-diff--del">-{formatted.removedLines}</span>}
          </span>
        )}

        {formatted.category === 'edit' && item.status === 'done' && approval?.status !== 'unknown' && (
          <Eye size={13} aria-hidden="true" className="hb-cot-row__eye" />
        )}

        {item.status === 'failed' && formatted.errorText && (
          <span className="hb-cot-row__status-note hb-cot-row__status-note--error">
            · {formatted.errorText}
          </span>
        )}
        {item.status === 'denied' && (
          <span className="hb-cot-row__status-note">· {tr('hyperBots.cot.denied')}</span>
        )}

        {showExpandChevron && (
          <ChevronRight size={11} aria-hidden="true" className="hb-cot-chevron hb-cot-row__chevron hyper-mirror-icon" />
        )}
      </div>

      {open && (
        <div id={detailsId} className="hb-cot-detail">
          <div className="hb-cot-detail__head" dir="ltr">
            <span className="hb-cot-detail__cwd">{destination ?? 'bot'} $</span>
            <span className="hb-cot-detail__bin">{hyperBotToolLabel(item.tool, tr)}</span>
            {targetText && <span className="hb-cot-detail__arg">{targetText}</span>}
            {item.durationMs !== undefined && (
              <span className="hb-cot-detail__dur">{hyperAgentFormatDuration(item.durationMs)}</span>
            )}
          </div>
          <div className="hb-cot-detail__body">
            {effectiveSummary && (
              <p className="hb-cot-detail__summary" dir={textDirection(effectiveSummary) ?? 'auto'}>
                {effectiveSummary}
              </p>
            )}
            {patchText && renderPatchLines(patchText)}
            {!patchText && item.args && Object.keys(item.args).length > 0 && (
              <pre className="hb-cot-detail__code" dir="ltr">
                {JSON.stringify(item.args, null, 2)}
              </pre>
            )}
            {(item.error || approval?.error) && (
              <p className="hb-cot-detail__error" dir="auto">
                {item.error ?? approval?.error}
              </p>
            )}
            {(botDisplay || destination) && (
              <p className="hb-cot-detail__meta">
                {botDisplay && <bdi>{botDisplay}</bdi>}
                {botDisplay && destination && ' · '}
                {destination && <bdi>{destination}</bdi>}
              </p>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

/**
 * Antigravity Level 1 + Level 2 grouped tool cluster:
 * - Level 1 (+12px indent): natural comma-joined disclosure ("Explored files, edited files ⌄")
 * - Level 2 (+24px indent): borderless 34px-pitch rows with #121213 hover pills, scroll-fade masks & 4px thumb
 */
export function HyperBotToolGroup({ tools, approvalsById, settings, defaultOpen = true, botId }: HyperBotToolGroupProps) {
  const { tr } = useTr();
  const [open, setOpen] = useState(defaultOpen);
  const running = tools.some(t => t.status === 'running');

  const headline = useMemo(() => {
    // Steps that failed, were declined or have an unknown outcome did not surely explore, edit or run anything, so they
    // do not name the group; steps still running name it in the present tense.
    const category = (t: HyperAgentLiveTool) => hyperBotFormatToolRow({ tool: t.tool, title: t.title, target: t.target, args: t.args, status: t.status }, tr).category;
    const done = tools.filter(t => t.status === 'done' && approvalsById.get(t.approvalId ?? '')?.status !== 'unknown').map(category);
    const active = tools.filter(t => t.status === 'running').map(category);
    if (!done.length && !active.length) return tr('hyperBots.cot.group.notCompleted');
    const unfinished = new Set(active.filter(cat => !done.includes(cat)));
    return hyperBotToolGroupHeadline([...done, ...active], running, tr, unfinished);
  }, [tools, approvalsById, running, tr]);

  if (!tools.length) return null;
  const scrollable = tools.length > 8;

  return (
    <div className="hb-cot-group" data-open={open || undefined}>
      <button
        type="button"
        className="hb-cot-toggle hb-cot-toggle--l1"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <span>{headline}</span>
        <ChevronRight size={12} aria-hidden="true" className="hb-cot-chevron hyper-mirror-icon" />
      </button>
      {open && (
        <div className={cn('hb-cot-group__list-wrap', scrollable && 'is-scrollable')}>
          <ol className="hb-cot-group__list" aria-label={headline}>
            {tools.map(item => (
              <HyperBotToolRow
                key={item.id}
                item={item}
                approval={item.approvalId ? approvalsById.get(item.approvalId) : undefined}
                settings={settings}
                botId={botId}
              />
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
