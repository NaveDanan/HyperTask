import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Calendar,
  Check,
  CheckCircle2,
  ExternalLink,
  LoaderCircle,
  Mail,
  Mic,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings,
  Sparkles,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  HyperAssistantBotCandidate,
  HyperAssistantIntent,
  HyperAssistantPerson,
  HyperAssistantPersonSlot,
  HyperVoiceCommandPlan,
} from '@shared/HyperAssistant';
import { HYPER_BOTS_TOOLS, type HyperBotsDelivery, type HyperBotsToolName } from '@shared/HyperBots';
import { useTr } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { HyperBotAvatar, hyperBotAvatarOf } from '@/features/hyper-bots/HyperBotAvatar';
import { HyperBotTurnApproval, hyperBotApprovalGroups } from '@/features/hyper-bots/HyperBotApproval';
import { HyperBotPermissions } from '@/features/hyper-bots/HyperBotPermissions';
import { HyperBotRichText } from '@/features/hyper-bots/HyperBotMentionPopover';
import { HyperMarkdown } from '@/features/hyper-openbot/transcript/HyperMarkdown';
import { hyperApplyConfirmedPeople, hyperCandidateUsesWeekday, hyperConfirmedVoicePeople } from '@shared/HyperAssistantPeople';
import { HyperPersonAvatar } from '@/features/hyper-people/HyperPersonCard';
import { cn } from '@/lib/utils';
import type { HyperVoiceAssistantPhase, HyperVoiceConversation, HyperVoiceExecutionState } from './useHyperVoiceAssistant';
import { HyperVoiceOwnerTurn, HyperVoiceReplyBox, HyperVoiceThread, useHyperVoiceScrollToTurn } from './HyperVoiceConversation';
import type { HyperVoiceModelDownloadView } from './HyperVoiceModelDownload';
import { HyperVoiceModelDownloadButton } from './HyperVoiceModelDownloadButton';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Builds the live Step 1 command preview from the editable command text and current confirmed
 * people slots without duplicating the selected bot handle chip.
 */
export function buildStep1CommandPreview(
  commandText: string,
  peopleSlots: readonly HyperAssistantPersonSlot[],
  selectedBot: HyperAssistantBotCandidate | null,
): { readonly previewText: string; readonly hasLeadingBotChip: boolean } {
  let body = commandText.trim();
  const handle = selectedBot?.handle?.trim() ?? '';
  let hasLeadingBotChip = false;

  // Avoid duplicating @bot if user kept/typed the handle at the start of commandText.
  if (handle && body) {
    const escapedHandle = escapeRegExp(handle);
    const leadingHandleRe = new RegExp(`^${escapedHandle}(?:[\\s,:;-]+|$)`, 'iu');
    if (leadingHandleRe.test(body)) {
      hasLeadingBotChip = true;
    }
  }

  body = hyperApplyConfirmedPeople(body, hyperConfirmedVoicePeople(peopleSlots), true);

  return { previewText: body, hasLeadingBotChip };
}

function intentBadge(intent: HyperAssistantIntent, tr: ReturnType<typeof useTr>['tr']) {
  switch (intent) {
    case 'meeting':
      return {
        icon: <Calendar className="size-3.5" aria-hidden="true" />,
        label: tr('hyperVoiceAssistant.intent.meeting'),
      };
    case 'email':
    case 'mail-search':
      return {
        icon: <Mail className="size-3.5" aria-hidden="true" />,
        label: intent === 'mail-search' ? tr('hyperVoiceAssistant.intent.mailSearch') : tr('hyperVoiceAssistant.intent.email'),
      };
    default:
      return {
        icon: <Sparkles className="size-3.5" aria-hidden="true" />,
        label: tr('hyperVoiceAssistant.intent.general'),
      };
  }
}

function slotStatusBadge(status: HyperAssistantPersonSlot['status'], tr: ReturnType<typeof useTr>['tr']) {
  switch (status) {
    case 'exact':
      return {
        label: tr('hyperVoiceAssistant.personStatus.exact'),
        className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      };
    case 'fuzzy':
      return {
        label: tr('hyperVoiceAssistant.personStatus.fuzzy'),
        className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
      };
    case 'ambiguous':
      return {
        label: tr('hyperVoiceAssistant.personStatus.ambiguous'),
        className: 'bg-amber-500/20 text-amber-800 dark:text-amber-200',
      };
    case 'unresolved':
      return {
        label: tr('hyperVoiceAssistant.personStatus.unresolved'),
        className: 'bg-destructive/15 text-destructive',
      };
  }
}

function PeopleSearchInline({
  initialQuery,
  placeholder,
  searchPeople,
  onPick,
  onClose,
}: {
  readonly initialQuery: string;
  readonly placeholder: string;
  readonly searchPeople: (query: string) => Promise<HyperAssistantPerson[]>;
  readonly onPick: (person: HyperAssistantPerson) => void;
  readonly onClose: () => void;
}) {
  const { tr } = useTr();
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<HyperAssistantPerson[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    const timer = setTimeout(() => {
      void searchPeople(trimmed)
        .then((list) => {
          if (!alive) return;
          setResults(list);
          setLoading(false);
        })
        .catch(() => {
          if (!alive) return;
          setError(tr('hyperVoiceAssistant.searchUnavailable'));
          setLoading(false);
        });
    }, 220);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, searchPeople]);

  return (
    <div className="mt-1 space-y-1.5 rounded-lg border border-border bg-background/80 p-2">
      <div className="flex items-center gap-1.5">
        <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          dir="auto"
          className="h-7 text-xs [unicode-bidi:plaintext] text-start"
          autoFocus
        />
        <Button type="button" variant="ghost" size="icon-sm" aria-label={tr('hyperVoice.hud.closeSearch')} onClick={onClose}>
          <X className="size-3.5" />
        </Button>
      </div>
      <div className="max-h-36 space-y-1 overflow-y-auto" role="listbox">
        {loading ? (
          <p className="flex items-center gap-1.5 px-1 py-1.5 text-xs text-muted-foreground">
            <LoaderCircle className="size-3 animate-spin" />
            {tr('hyperVoiceAssistant.searchingDirectory')}
          </p>
        ) : error ? (
          <p className="px-1 py-1 text-xs text-destructive">{error}</p>
        ) : results.length > 0 ? (
          results.map((person) => (
            <button
              key={person.email}
              type="button"
              role="option"
              onClick={() => onPick(person)}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs hover:bg-accent"
            >
              <HyperPersonAvatar person={person} className="size-6 text-[10px]" />
              <div className="min-w-0 flex-1">
                <p dir="auto" className="truncate font-medium text-foreground">
                  {person.name}
                </p>
                <p dir="auto" className="truncate text-[11px] text-muted-foreground">
                  {[person.title, person.department, person.email].filter(Boolean).join(' · ')}
                </p>
              </div>
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground">
                {person.source === 'ad' ? 'AD' : 'Outlook'}
              </span>
            </button>
          ))
        ) : query.trim().length >= 2 ? (
          <p className="px-1 py-1 text-xs text-muted-foreground">
            {tr('hyperVoiceAssistant.noPeopleFound')}
          </p>
        ) : (
          <p className="px-1 py-1 text-xs text-muted-foreground">
            {tr('hyperVoiceAssistant.typeToSearchPeople')}
          </p>
        )}
      </div>
    </div>
  );
}

function PersonConfirmationSlot({
  slot,
  searchPeople,
  onSelectCandidate,
  onRemove,
}: {
  readonly slot: HyperAssistantPersonSlot;
  readonly searchPeople: (query: string) => Promise<HyperAssistantPerson[]>;
  readonly onSelectCandidate: (slotId: string, person: HyperAssistantPerson) => void;
  readonly onRemove: (slotId: string) => void;
}) {
  const { tr } = useTr();
  const byName = slot.role === 'from' && slot.status === 'unresolved';
  const [searching, setSearching] = useState(!slot.selected && !slot.candidates.length && !byName);
  const badge = byName
    ? { label: tr('hyperVoiceAssistant.senderByName'), className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300' }
    : slotStatusBadge(slot.status, tr);

  return (
    <div className="hva-person-card" data-status={byName ? 'by-name' : slot.status} data-testid={`person-slot-${slot.id}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <UserCheck className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span dir="auto" className="truncate text-xs font-medium text-muted-foreground">
            “{slot.rawName}”
          </span>
          <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium', badge.className)}>
            {badge.label}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="rounded px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/10"
            onClick={() => setSearching((v) => !v)}
          >
            {searching
              ? tr('hyperVoiceAssistant.closeSearch')
              : tr('hyperVoiceAssistant.changeOrSearch')}
          </button>
          <button
            type="button"
            aria-label={tr('hyperVoiceAssistant.removePerson')}
            className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={() => onRemove(slot.id)}
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>

      {slot.selected ? (
        <div className="flex items-center gap-2.5 rounded-lg bg-muted/40 px-2.5 py-1.5">
          <HyperPersonAvatar person={slot.selected} className="size-7 text-[11px]" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <p dir="auto" className="truncate text-xs font-semibold text-foreground">
                {slot.selected.name}
              </p>
              <span className="rounded bg-background/80 px-1.5 py-0.5 text-[10px] font-medium uppercase text-muted-foreground">
                {slot.selected.source === 'ad' ? 'AD' : 'Outlook'}
              </span>
            </div>
            {(slot.selected.title || slot.selected.department) && (
              <p dir="auto" className="truncate text-[11px] text-muted-foreground">
                {[slot.selected.title, slot.selected.department].filter(Boolean).join(' · ')}
              </p>
            )}
            <p dir="auto" className="truncate text-[11px] text-muted-foreground">
              {slot.selected.email}
            </p>
          </div>
        </div>
      ) : byName ? (
        <p dir="auto" className="text-start text-xs text-muted-foreground">{tr('hyperVoiceAssistant.searchSenderByName')}</p>
      ) : (
        <p dir="auto" className={cn('text-start text-xs', slot.candidates.length ? 'text-muted-foreground' : 'text-destructive')}>
          {slot.error || (slot.candidates.length > 0
            ? tr('hyperVoiceAssistant.chooseDirectoryMatch')
            : tr('hyperVoiceAssistant.personUnresolvedHint'))}
        </p>
      )}

      {slot.cutShort && (
        <p dir="auto" className="text-start text-xs text-muted-foreground">
          {tr('hyperVoiceAssistant.directorySearchCutShort')}
        </p>
      )}

      {slot.candidates.length > (slot.selected ? 1 : 0) && (
        <div className="space-y-1">
          <p dir="auto" className="text-start text-[11px] font-medium text-muted-foreground">
            {tr('hyperVoiceAssistant.possibleMatches')}{' '}
            <span className="tabular-nums">{slot.candidates.length}</span>
          </p>
          <div className="flex flex-col gap-1">
            {slot.candidates.map((candidate) => {
              const isSelected =
                slot.selected?.email.toLowerCase() === candidate.email.toLowerCase();
              return (
                <button
                  key={candidate.email}
                  type="button"
                  onClick={() => onSelectCandidate(slot.id, candidate)}
                  className={cn(
                    'flex items-center gap-2 rounded-md border px-2 py-1 text-start text-xs transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                    isSelected
                      ? 'border-primary bg-primary/10 text-foreground'
                      : 'border-border/70 bg-background/50 hover:bg-accent',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-4 shrink-0 items-center justify-center rounded-full border',
                      isSelected ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/40',
                    )}
                  >
                    {isSelected && <Check className="size-2.5" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <bdi className="truncate font-medium" title={candidate.name}>{candidate.name}</bdi>
                      {slot.weekday && (
                        <bdi className="shrink-0 text-[11px] text-muted-foreground">
                          {hyperCandidateUsesWeekday(slot, candidate) ? slot.weekday.suffix.trim() + ' ' : ''}{slot.weekday.time}
                        </bdi>
                      )}
                    </span>
                    <span className="flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
                      <bdi dir="ltr" className="max-w-full break-all">{candidate.email}</bdi>
                      {(candidate.title || candidate.department) && (
                        <bdi className="min-w-0 flex-1 truncate" title={[candidate.title, candidate.department].filter(Boolean).join(' · ')}>
                          {[candidate.title, candidate.department].filter(Boolean).join(' · ')}
                        </bdi>
                      )}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {searching && (
        <PeopleSearchInline
          initialQuery={slot.query || slot.rawName}
          placeholder={tr('hyperVoiceAssistant.searchPeoplePlaceholder')}
          searchPeople={searchPeople}
          onPick={(person) => {
            onSelectCandidate(slot.id, person);
            setSearching(false);
          }}
          onClose={() => setSearching(false)}
        />
      )}
    </div>
  );
}

export interface HyperVoiceHudProps {
  readonly phase: HyperVoiceAssistantPhase;
  readonly errorMessage: string | null;
  readonly missingLocalModel: boolean;
  /** The setup card's speech model download, as its button shows it. */
  readonly modelDownload: HyperVoiceModelDownloadView;
  readonly plan: HyperVoiceCommandPlan | null;
  readonly commandText: string;
  readonly commandChanged: boolean;
  readonly onCommandTextChange: (text: string) => void;
  readonly selectedBot: HyperAssistantBotCandidate | null;
  readonly onSelectBot: (botId: string) => void;
  readonly peopleSlots: readonly HyperAssistantPersonSlot[];
  readonly unresolvedCount: number;
  readonly missingTools: readonly HyperBotsToolName[];
  readonly enableMissingTools: boolean;
  readonly onEnableMissingToolsChange: (enabled: boolean) => void;
  readonly onSelectCandidate: (slotId: string, person: HyperAssistantPerson) => void;
  readonly onRemovePerson: (slotId: string) => void;
  readonly onAddPerson: (person: HyperAssistantPerson) => void;
  readonly onSearchPeople: (query: string) => Promise<HyperAssistantPerson[]>;
  readonly execution: HyperVoiceExecutionState | null;
  readonly decidingIds: readonly string[];
  readonly onParseTypedCommand: (text: string) => void;
  readonly onConfirmDispatch: () => void;
  readonly onDecideApproval: (approvalId: string, approved: boolean, delivery?: HyperBotsDelivery) => void;
  readonly onReRecord: () => void;
  readonly onCancel: () => void;
  readonly onEnableLocalMultilingual: () => void;
  /** Stops the speech model download; main deletes the partial files. */
  readonly onStopModelDownload: () => void;
  readonly onOpenVoiceSettings: () => void;
  readonly onOpenInHyperBot: () => void;
  /** The voice conversation the owner can follow up on. Without it the card shows the current turn only. */
  readonly conversation?: HyperVoiceConversation | null;
  /** The owner's words for a follow-up that is still being sent. */
  readonly pendingOwnerText?: string | null;
  readonly followUpHotkey?: string;
  readonly onSendFollowUp?: (text: string) => void;
}

/**
 * Glass HUD card beneath the HyperVoiceSphere:
 * - Voice first-run setup (with typed fallback & 1-click Whisper Large v3 Turbo setup)
 * - Step 1: Bot & People Confirmation Card (EN + HE bidi, candidate disambiguation, Outlook live search, missing-tools toggle)
 * - Step 2: Live Bot Execution & Inline Outlook Write Approval (`HyperBotsApprovalCard`)
 */
export function HyperVoiceHud(props: HyperVoiceHudProps) {
  const { tr } = useTr();
  const [addingPerson, setAddingPerson] = useState(false);
  const [typedDraft, setTypedDraft] = useState('');
  const conversation = props.conversation ?? null;
  const ownerText = props.execution?.ownerText ?? props.pendingOwnerText ?? null;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const currentTurnRef = useRef<HTMLDivElement | null>(null);
  useHyperVoiceScrollToTurn(bodyRef, currentTurnRef, [
    conversation?.exchanges.length,
    ownerText,
    props.execution?.reply?.text,
    props.execution?.pendingApprovals.length,
  ]);

  if (props.phase === 'needs-setup') {
    return (
      <section className="hva-hud" aria-label={tr('hyperVoice.hud.setUpVoiceInput')}>
        <header className="hva-hud__header">
          <div className="flex items-center gap-2">
            <Mic className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-sm font-semibold">
              {props.missingLocalModel
                ? tr('hyperVoiceAssistant.downloadModelTitle')
                : tr('hyperVoiceAssistant.setupTitle')}
            </h2>
          </div>
          <Button type="button" variant="ghost" size="icon-sm" onClick={props.onCancel} aria-label={tr('hyperSettings.navigation.close')}>
            <X className="size-4" />
          </Button>
        </header>
        <div className="hva-hud__body">
          <p className="text-xs leading-relaxed text-muted-foreground">
            {tr('hyperVoiceAssistant.setupDescription')}
          </p>
          {props.errorMessage && (
            <p role="alert" className="rounded-md bg-destructive/12 px-2.5 py-1.5 text-xs text-destructive">
              {props.errorMessage}
            </p>
          )}
          <div className="flex flex-col gap-2">
            <HyperVoiceModelDownloadButton
              view={props.modelDownload}
              onStart={props.onEnableLocalMultilingual}
              onStop={props.onStopModelDownload}
            />
            <Button type="button" variant="outline" size="sm" onClick={props.onOpenVoiceSettings}>
              <Settings className="size-3.5" />
              {tr('hyperVoiceAssistant.openVoiceSettings')}
            </Button>
          </div>
          <form
            className="mt-1 flex items-center gap-1.5 border-t border-border/60 pt-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (typedDraft.trim()) props.onParseTypedCommand(typedDraft.trim());
            }}
          >
            <Input
              value={typedDraft}
              onChange={(e) => setTypedDraft(e.target.value)}
              dir="auto"
              placeholder={tr('hyperVoiceAssistant.typeFallbackPlaceholder')}
              className="h-8 text-xs [unicode-bidi:plaintext] text-start"
            />
            <Button type="submit" size="sm" variant="secondary" disabled={!typedDraft.trim()}>
              <Send className="hyper-mirror-icon size-3.5" />
            </Button>
          </form>
        </div>
      </section>
    );
  }

  if (props.phase === 'confirming' && props.plan) {
    const { plan, selectedBot, commandChanged } = props;
    const { groupBotIds } = plan;
    const opensGroup = groupBotIds && plan.groupAction !== 'send';
    const peopleSlots = commandChanged ? [] : props.peopleSlots;
    const missingTools = commandChanged ? [] : props.missingTools;
    const intent = intentBadge(plan.intent, tr);
    const botAvatar = selectedBot ? hyperBotAvatarOf(selectedBot) : null;
    const targetReady = props.unresolvedCount === 0 && (groupBotIds ? groupBotIds.length >= 2 : selectedBot);
    const canDispatch = Boolean(props.commandText.trim() && (commandChanged || (plan.signedIn && targetReady)));
    const groupHandles = groupBotIds?.flatMap(id => plan.availableBots.find(bot => bot.id === id)?.handle ?? []) ?? [];
    const previewCommand = opensGroup && !commandChanged ? plan.normalizedText : props.commandText;
    const livePreview = buildStep1CommandPreview(previewCommand, peopleSlots, selectedBot);

    return (
      <section
        className="hva-hud"
        data-testid="hyper-voice-confirm-hud"
        aria-label={tr('hyperVoiceAssistant.confirmTitle')}
      >
        <header className="hva-hud__header">
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-primary">
              {intent.icon}
              {intent.label}
            </span>
            <h2 className="truncate text-xs font-semibold text-foreground">
              {opensGroup
                ? tr('hyperVoiceAssistant.confirmGroupTitle')
                : groupBotIds ? tr('hyperVoiceAssistant.confirmTitle')
                : tr('hyperVoiceAssistant.step1Title')}
            </h2>
          </div>
          {!groupBotIds && plan.availableBots.length > 0 && (
            <div className="flex items-center gap-1.5">
              {botAvatar && (
                <HyperBotAvatar shape={botAvatar.shape} color={botAvatar.color} size={20} />
              )}
              <select
                aria-label={tr('hyperVoiceAssistant.targetBot')}
                value={selectedBot?.id ?? ''}
                onChange={(e) => props.onSelectBot(e.target.value)}
                dir="auto"
                className="h-7 max-w-[155px] rounded-md border border-border bg-background/80 px-2 text-xs font-medium text-foreground outline-none focus:border-primary"
              >
                {plan.availableBots.map((bot) => (
                  <option key={bot.id} value={bot.id}>
                    {bot.handle} ({bot.name})
                  </option>
                ))}
              </select>
            </div>
          )}
        </header>

        <div className="hva-hud__body">
          {!plan.signedIn && (
            <p role="alert" className="flex items-center gap-1.5 rounded-md bg-destructive/12 px-2.5 py-2 text-xs text-destructive">
              <AlertTriangle className="size-3.5 shrink-0" />
              {tr('hyperVoiceAssistant.signInRequired')}
            </p>
          )}

          {plan.warnings.map((warning, i) => (
            <p key={i} className="flex items-start gap-1.5 rounded-md bg-amber-500/12 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span dir="auto">{warning}</span>
            </p>
          ))}

          <div>
            <div className="hva-section-label">
              {tr('hyperVoiceAssistant.recognizedCommand')}
            </div>
            <div
              dir="auto"
              data-testid="hyper-voice-step1-preview"
              className="mb-1.5 rounded-lg bg-muted/45 px-2.5 py-1.5 text-xs leading-relaxed text-foreground [unicode-bidi:plaintext] text-start"
            >
              {selectedBot && !livePreview.hasLeadingBotChip && (
                <span dir="auto" className="hva-chip-bot me-1.5">
                  {selectedBot.handle}
                </span>
              )}
              {plan.groupAction === 'send' && !commandChanged && groupHandles.map((handle) => (
                <span key={handle} dir="auto" className="hva-chip-bot me-1.5">{handle}</span>
              ))}
              <HyperBotRichText
                text={livePreview.previewText}
                bots={plan.availableBots}
                botChipClass="hva-chip-bot"
                personChipClass="hva-chip-person"
              />
            </div>
            <Textarea
              aria-label={tr('hyperVoiceAssistant.editCommand')}
              value={props.commandText}
              onChange={(e) => props.onCommandTextChange(e.target.value)}
              rows={2}
              dir="auto"
              className="min-h-[54px] resize-none text-xs [unicode-bidi:plaintext] text-start"
            />
          </div>

          {!opensGroup && <div>
            <div className="flex items-center justify-between">
              <div className="hva-section-label">
                {tr('hyperVoiceAssistant.matchedPeople', {
                  namedArgs: { count: peopleSlots.length },
                })}
              </div>
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/10"
                onClick={() => setAddingPerson((v) => !v)}
              >
                <UserPlus className="size-3" />
                {tr('hyperVoiceAssistant.addPerson')}
              </button>
            </div>

            {peopleSlots.length > 0 ? (
              <div className="space-y-2">
                {peopleSlots.map((slot) => (
                  <PersonConfirmationSlot
                    key={JSON.stringify([slot.id, slot.query, slot.candidates.length === 0])}
                    slot={slot}
                    searchPeople={props.onSearchPeople}
                    onSelectCandidate={props.onSelectCandidate}
                    onRemove={props.onRemovePerson}
                  />
                ))}
              </div>
            ) : (
              <p className="rounded-lg border border-dashed border-border/80 px-2.5 py-2 text-xs text-muted-foreground">
                {tr('hyperVoiceAssistant.noPeopleDetected')}
              </p>
            )}

            {addingPerson && (
              <PeopleSearchInline
                initialQuery=""
                placeholder={tr('hyperVoiceAssistant.searchPeoplePlaceholder')}
                searchPeople={props.onSearchPeople}
                onPick={(person) => {
                  props.onAddPerson(person);
                  setAddingPerson(false);
                }}
                onClose={() => setAddingPerson(false)}
              />
            )}
          </div>}

          {(selectedBot || plan.groupAction === 'send') && <HyperBotPermissions
            key={plan.groupAction === 'send' ? 'group' : selectedBot?.id}
            botId={plan.groupAction === 'send' ? undefined : selectedBot?.id}
          />}
          {missingTools.length > 0 && selectedBot && (
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-xs">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={props.enableMissingTools}
                onChange={(e) => props.onEnableMissingToolsChange(e.target.checked)}
              />
              <span className="leading-snug text-foreground">
                {tr('hyperVoiceAssistant.enableMissingTools', {
                    namedArgs: {
                      bot: selectedBot.handle,
                      tools: missingTools
                        .map((tool) => HYPER_BOTS_TOOLS[tool]?.label ?? tool)
                        .join(', '),
                    },
                  })}
              </span>
            </label>
          )}
        </div>

        <footer className="hva-hud__footer">
          <div className="flex items-center gap-1.5">
            <Button type="button" variant="ghost" size="sm" onClick={props.onCancel}>
              {tr('hyperVoiceAssistant.cancel')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={props.onReRecord}>
              <RotateCcw className="size-3.5" />
              {tr('hyperVoiceAssistant.rerecord')}
            </Button>
          </div>
          <Button
            type="button"
            size="sm"
            disabled={!canDispatch}
            onClick={props.onConfirmDispatch}
            data-testid="hyper-voice-confirm-send"
          >
            <Send className="hyper-mirror-icon size-3.5" />
            {commandChanged
              ? tr('hyperVoiceAssistant.reviewChanges')
              : plan.groupAction === 'send' ? tr('hyperVoiceAssistant.sendToGroup')
              : opensGroup ? plan.targetRoomId
                ? tr('hyperVoiceAssistant.openGroup')
                : tr('hyperVoiceAssistant.createGroup')
              : selectedBot ? tr('hyperVoiceAssistant.confirmAndSendTo', {
                  namedArgs: { bot: selectedBot.handle },
                })
              : tr('hyperVoiceAssistant.confirmAndSend')}
          </Button>
        </footer>
      </section>
    );
  }

  if (
    ((props.phase === 'executing' || props.phase === 'done') && (props.execution || (conversation && ownerText))) ||
    (props.phase === 'error' && conversation)
  ) {
    const { execution } = props;
    const isDone = props.phase === 'done';
    const isError = props.phase === 'error';
    const botName = execution?.botName ?? conversation?.botName ?? '';
    const waitingApproval = (execution?.pendingApprovals.length ?? 0) > 0;

    return (
      <section
        className="hva-hud"
        data-hyper-bot
        data-testid="hyper-voice-execution-hud"
        aria-label={tr('hyperVoiceAssistant.executionTitle')}
      >
        <header className="hva-hud__header">
          <div className="flex min-w-0 items-center gap-2">
            {isError ? (
              <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden="true" />
            ) : isDone ? (
              <CheckCircle2 className="size-4 shrink-0 text-emerald-500" aria-hidden="true" />
            ) : (
              <LoaderCircle className="size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
            )}
            <span dir="auto" className="truncate text-xs font-semibold text-foreground">
              {isError
                ? tr('hyperVoiceAssistant.errorTitle')
                : waitingApproval
                ? tr('hyperVoiceAssistant.waitingApproval', {
                    namedArgs: { bot: botName },
                  })
                : isDone
                  ? tr('hyperVoiceAssistant.completedBy', {
                      namedArgs: { bot: botName },
                    })
                  : tr('hyperVoiceAssistant.working', {
                      namedArgs: { bot: botName },
                    })}
            </span>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={props.onOpenInHyperBot}>
            <ExternalLink className="size-3.5" />
            {tr('hyperVoiceAssistant.openInHyperBot')}
          </Button>
        </header>

        <div ref={bodyRef} className="hva-hud__body">
          {conversation && <HyperVoiceThread exchanges={conversation.exchanges} botName={botName} />}
          {conversation && ownerText && (
            <div ref={currentTurnRef}>
              <HyperVoiceOwnerTurn text={ownerText} />
            </div>
          )}

          {props.errorMessage && (
            <p role="alert" className="rounded-md bg-destructive/12 px-2.5 py-1.5 text-xs text-destructive">
              {props.errorMessage}
            </p>
          )}

          {execution && hyperBotApprovalGroups(execution.pendingApprovals).map(group => <HyperBotTurnApproval
            key={group[0]!.id} approvals={group} settings={execution.botSettings}
            deciding={props.decidingIds} onDecide={props.onDecideApproval}
          />)}

          {execution && execution.decidedApprovals.length > 0 && (
            <div className="space-y-1">
              {execution.decidedApprovals.map((approval) => (
                <div
                  key={approval.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/35 px-2.5 py-1.5 text-xs"
                >
                  <span dir="auto" className="truncate font-medium">
                    {HYPER_BOTS_TOOLS[approval.tool as HyperBotsToolName]?.label ?? approval.tool}
                  </span>
                  <span className="shrink-0 text-[11px] capitalize text-muted-foreground">
                    {approval.status === 'done' && approval.delivery
                      ? approval.delivery === 'draft'
                        ? tr('hyperVoiceAssistant.savedToDrafts')
                        : tr('hyperVoiceAssistant.sent')
                      : tr(`hyperVoice.hud.approvalStatus.${approval.status}`)}
                  </span>
                </div>
              ))}
            </div>
          )}

          {execution?.reply ? (
            <div className="rounded-xl border border-border/70 bg-card/90 p-3 text-xs">
              <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <Bot className="size-3.5" aria-hidden="true" />
                <span dir="auto">
                  {execution.botSettings?.bots.find((bot) => bot.id === execution.reply?.botId)?.name ?? execution.reply.botId}
                </span>
              </div>
              <HyperMarkdown
                content={execution.reply.text}
                directional
                className="[&_li]:text-start [&_p]:text-start"
              />
            </div>
          ) : !waitingApproval && !isError ? (
            <p dir="auto" className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground [unicode-bidi:plaintext] text-start">
              {tr('hyperVoiceAssistant.preparingAction')}
            </p>
          ) : null}
        </div>

        {conversation && props.onSendFollowUp && (
          <HyperVoiceReplyBox
            botName={botName}
            busy={props.phase === 'executing'}
            hotkey={props.followUpHotkey ?? ''}
            autoFocus={isDone || isError}
            onSend={props.onSendFollowUp}
          />
        )}

        <footer className="hva-hud__footer">
          <Button type="button" variant="outline" size="sm" onClick={props.onReRecord}>
            <Plus className="size-3.5" />
            {tr('hyperVoiceAssistant.newCommand')}
          </Button>
          <Button type="button" variant={isDone ? 'default' : 'ghost'} size="sm" onClick={props.onCancel}>
            {isDone ? tr('hyperVoiceAssistant.done') : tr('hyperVoiceAssistant.hide')}
          </Button>
        </footer>
      </section>
    );
  }

  if (props.phase === 'error') {
    return (
      <section className="hva-hud" role="alert" aria-label={tr('hyperVoice.hud.voiceAssistantError')}>
        <header className="hva-hud__header">
          <div className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
            <h2 className="text-xs font-semibold">
              {tr('hyperVoiceAssistant.errorTitle')}
            </h2>
          </div>
          <Button type="button" variant="ghost" size="icon-sm" onClick={props.onCancel} aria-label={tr('hyperSettings.navigation.close')}>
            <X className="size-4" />
          </Button>
        </header>
        <div className="hva-hud__body">
          <p dir="auto" className="text-xs leading-relaxed text-foreground [unicode-bidi:plaintext] text-start">
            {props.errorMessage || tr('hyperVoiceAssistant.genericError')}
          </p>
        </div>
        <footer className="hva-hud__footer">
          <Button type="button" variant="outline" size="sm" onClick={props.onOpenVoiceSettings}>
            <Settings className="size-3.5" />
            {tr('hyperVoiceAssistant.openVoiceSettings')}
          </Button>
          <div className="flex items-center gap-1.5">
            {props.execution && (
              <Button type="button" variant="ghost" size="sm" onClick={props.onOpenInHyperBot}>
                {tr('hyperVoiceAssistant.openInHyperBot')}
              </Button>
            )}
            <Button type="button" size="sm" onClick={props.onReRecord}>
              <RotateCcw className="size-3.5" />
              {tr('hyperVoiceAssistant.tryAgain')}
            </Button>
          </div>
        </footer>
      </section>
    );
  }

  return null;
}
