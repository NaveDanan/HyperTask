import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  ArrowRightLeft,
  AtSign,
  Bot,
  Hash,
  MessageSquareReply,
  PencilLine,
  Plus,
  PlusCircle,
  Send,
  SmilePlus,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type { HyperBotsDelivery } from '@shared/HyperBots';
import type {
  HyperKanbanSyncKind,
  HyperProjectBotInfo,
  HyperProjectContact,
  HyperProjectMember,
  HyperProjectMessage,
  HyperProjectRole,
  HyperProjectRun,
} from '@shared/HyperProjectCollab';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Progress } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/reui/badge';
import { floatingSurfaceClass } from '@/components/app/menu-row';
import { HyperBotsApprovalCard } from '@/features/hyper-bots/HyperBotApproval';
import { HyperMarkdown } from '@/features/hyper-openbot/transcript/HyperMarkdown';
import { useI18nStore, useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import {
  EMPTY_HYPER_PROJECT_CHAT_SLICE,
  getHyperProjectKey,
  resolveHyperBotMentions,
  useHyperProjectChatStore,
  type HyperProjectOutboxItem,
} from './HyperProjectChatStore';

export interface HyperProjectChatViewProps {
  workspaceId: string;
  projectId: string;
  projectName: string;
  prefillMention?: string | null;
  onOpenTask?: (target: { viewId: string; rowId: string }) => void;
  onOpenContacts?: () => void;
}

const QUICK_EMOJIS = ['👍', '✅', '👀', '🔥', '❤️', '🚀'] as const;
const GROUP_WINDOW_MS = 5 * 60 * 1000;

function initials(name: string): string {
  const parts = name.trim().split(/\s+/u).filter(Boolean);
  if (!parts.length) return '?';
  return parts
    .slice(0, 2)
    .map((p) => Array.from(p)[0] ?? '')
    .join('')
    .toUpperCase();
}

function roleBadgeVariant(role: HyperProjectRole): 'info-light' | 'warning-light' | 'secondary' | 'outline' {
  switch (role) {
    case 'owner':
      return 'info-light';
    case 'lead':
      return 'warning-light';
    case 'viewer':
      return 'outline';
    default:
      return 'secondary';
  }
}

function runStatusVariant(
  status: HyperProjectRun['status'],
): 'info-light' | 'warning-light' | 'success-light' | 'destructive-light' | 'secondary' {
  switch (status) {
    case 'succeeded':
      return 'success-light';
    case 'failed':
    case 'expired':
      return 'destructive-light';
    case 'awaiting_owner_approval':
      return 'warning-light';
    case 'running':
    case 'claimed':
    case 'queued':
      return 'info-light';
    default:
      return 'secondary';
  }
}

function sortBotsWithMainFirst(bots: readonly HyperProjectBotInfo[], mainBotId: string | null): HyperProjectBotInfo[] {
  return [...bots].sort((a, b) => {
    const aMain = a.isMainBot || (mainBotId !== null && a.botId === mainBotId);
    const bMain = b.isMainBot || (mainBotId !== null && b.botId === mainBotId);
    if (aMain !== bMain) return aMain ? -1 : 1;
    if (a.available !== b.available) return a.available ? -1 : 1;
    return a.displayName.localeCompare(b.displayName);
  });
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatDayDivider(iso: string, locale: string, todayLabel: string, yesterdayLabel: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const now = new Date();
  const key = dayKey(iso);
  const today = dayKey(now.toISOString());
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (key === today) return todayLabel;
  if (key === dayKey(yesterday.toISOString())) return yesterdayLabel;
  return new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric' }).format(date);
}

function sameAuthor(a: HyperProjectMessage, b: HyperProjectMessage): boolean {
  if (a.author.kind !== b.author.kind) return false;
  if (a.author.kind === 'user' && b.author.kind === 'user') return a.author.userId === b.author.userId;
  if (a.author.kind === 'bot' && b.author.kind === 'bot') return a.author.botId === b.author.botId;
  return false;
}

function renderTextWithMentions(
  text: string,
  bots: readonly HyperProjectBotInfo[],
  contacts: readonly HyperProjectContact[],
): ReactNode {
  const names = [
    ...bots.map((bot) => ({ label: bot.displayName, kind: 'bot' as const })),
    ...contacts.map((c) => ({ label: c.contact.displayName, kind: 'contact' as const })),
  ]
    .filter((entry) => entry.label.trim().length > 0)
    .sort((a, b) => b.label.length - a.label.length);

  if (names.length === 0) return text;

  const parts: ReactNode[] = [];
  let cursor = 0;
  let matchKey = 0;
  const lower = text.toLocaleLowerCase();

  while (cursor < text.length) {
    const at = text.indexOf('@', cursor);
    if (at === -1) {
      parts.push(text.slice(cursor));
      break;
    }
    const prev = at > 0 ? text[at - 1] ?? '' : '';
    if (prev && /[\p{L}\p{N}_]/u.test(prev)) {
      parts.push(text.slice(cursor, at + 1));
      cursor = at + 1;
      continue;
    }
    const matched = names.find((entry) => {
      const candidate = entry.label.toLocaleLowerCase();
      if (!lower.startsWith(candidate, at + 1)) return false;
      const after = text[at + 1 + entry.label.length] ?? '';
      return !after || !/[\p{L}\p{N}_]/u.test(after);
    });
    if (!matched) {
      parts.push(text.slice(cursor, at + 1));
      cursor = at + 1;
      continue;
    }
    if (at > cursor) parts.push(text.slice(cursor, at));
    const token = text.slice(at, at + 1 + matched.label.length);
    parts.push(
      <span
        key={`m-${matchKey++}`}
        className={cn(
          'inline-flex items-center rounded-md px-1 py-0.5 text-xs font-medium',
          matched.kind === 'bot' ? 'bg-info/15 text-info-foreground' : 'bg-primary/10 text-primary',
        )}
      >
        <bdi>{token}</bdi>
      </span>,
    );
    cursor = at + 1 + matched.label.length;
  }

  return parts;
}

function getKanbanMetadata(message: HyperProjectMessage) {
  const meta = message.metadata ?? {};
  const viewId = typeof meta.viewId === 'string' && meta.viewId ? meta.viewId : null;
  const rowId = typeof meta.rowId === 'string' && meta.rowId ? meta.rowId : null;
  const taskTitle = typeof meta.taskTitle === 'string' && meta.taskTitle ? meta.taskTitle : message.text;
  const kindRaw = typeof meta.kind === 'string' ? meta.kind : 'updated';
  const kind: HyperKanbanSyncKind =
    kindRaw === 'assigned' || kindRaw === 'status_changed' || kindRaw === 'created' || kindRaw === 'updated'
      ? kindRaw
      : 'updated';
  const status = typeof meta.status === 'string' && meta.status ? meta.status : null;
  const assignees = Array.isArray(meta.assignees)
    ? meta.assignees.flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return [];
        const record = entry as Record<string, unknown>;
        const name = typeof record.name === 'string' ? record.name : '';
        const email = typeof record.email === 'string' ? record.email : '';
        return name || email ? [{ name: name || email, email }] : [];
      })
    : [];
  return { viewId, rowId, taskTitle, kind, status, assignees };
}

function KanbanKindIcon({ kind }: { kind: HyperKanbanSyncKind }) {
  switch (kind) {
    case 'assigned':
      return <UserCheck className="size-4 text-info-foreground" />;
    case 'status_changed':
      return <ArrowRightLeft className="size-4 text-warning-foreground" />;
    case 'created':
      return <PlusCircle className="size-4 text-success-foreground" />;
    default:
      return <PencilLine className="size-4 text-muted-foreground" />;
  }
}

interface UnifiedSuggestion {
  key: string;
  kind: 'bot' | 'contact';
  displayName: string;
  subtitle: string;
  isMainBot?: boolean;
  available?: boolean;
  avatarUrl?: string;
  role?: HyperProjectRole;
  roleLabel?: string;
  bot?: HyperProjectBotInfo;
  contact?: HyperProjectContact;
}

function HyperProjectChatComposer({
  projectName,
  placeholder,
  bots,
  mainBotId,
  contacts,
  disabled,
  prefillMention,
  compact,
  onSend,
  onTyping,
}: {
  projectName: string;
  placeholder?: string;
  bots: readonly HyperProjectBotInfo[];
  mainBotId: string | null;
  contacts: readonly HyperProjectContact[];
  disabled?: boolean;
  prefillMention?: string | null;
  compact?: boolean;
  onSend: (payload: { text: string; mentionBotId?: string; mentionContributionId?: string }) => void;
  onTyping?: (typing: boolean) => void;
}) {
  const { tr } = useTr();
  const [text, setText] = useState('');
  const [selectedBot, setSelectedBot] = useState<HyperProjectBotInfo | null>(null);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTypingRef = useRef(false);
  const lastPrefillRef = useRef<string | null>(null);

  useEffect(() => {
    if (prefillMention && prefillMention !== lastPrefillRef.current) {
      lastPrefillRef.current = prefillMention;
      const prefix = `@${prefillMention.replace(/^@/, '').trim()} `;
      setText((prev) => (prev.includes(prefix.trim()) ? prev : `${prev}${prev && !/\s$/u.test(prev) ? ' ' : ''}${prefix}`));
      const botMatch = bots.find((b) => b.displayName.toLocaleLowerCase() === prefillMention.replace(/^@/, '').trim().toLocaleLowerCase());
      if (botMatch) setSelectedBot(botMatch);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    } else if (!prefillMention) {
      lastPrefillRef.current = null;
    }
  }, [prefillMention, bots]);

  useEffect(() => {
    return () => {
      if (typingTimerRef.current !== null) clearTimeout(typingTimerRef.current);
      if (isTypingRef.current) {
        onTyping?.(false);
        isTypingRef.current = false;
      }
    };
  }, [onTyping]);

  const sortedBots = useMemo(() => sortBotsWithMainFirst(bots, mainBotId), [bots, mainBotId]);

  const suggestions = useMemo<UnifiedSuggestion[]>(() => {
    const q = mentionQuery.trim().toLocaleLowerCase();
    const botItems: UnifiedSuggestion[] = sortedBots
      .filter((bot) => !q || bot.displayName.toLocaleLowerCase().includes(q))
      .map((bot) => {
        const isMain = bot.isMainBot || (mainBotId !== null && bot.botId === mainBotId);
        return {
          key: `bot:${bot.contributionId ?? bot.botId}`,
          kind: 'bot',
          displayName: bot.displayName,
          subtitle: isMain ? tr('hyperProjectChat.header.mainBot') : tr('hyperProjectChat.header.projectBot'),
          isMainBot: isMain,
          available: bot.available,
          bot,
        };
      });
    const contactItems: UnifiedSuggestion[] = contacts
      .filter((c) => {
        if (!q) return true;
        return (
          c.contact.displayName.toLocaleLowerCase().includes(q) ||
          c.contact.email.toLocaleLowerCase().includes(q) ||
          c.inChargeOf.toLocaleLowerCase().includes(q)
        );
      })
      .map((c) => ({
        key: `contact:${c.contactId}`,
        kind: 'contact',
        displayName: c.contact.displayName,
        subtitle: c.inChargeOf ? tr('hyperProjectChat.drawer.inChargeOf', { namedArgs: { area: c.inChargeOf } }) : c.roleLabel || tr(`hyperProjectChat.roles.${c.role}`),
        avatarUrl: c.contact.avatarUrl,
        role: c.role,
        roleLabel: c.roleLabel,
        contact: c,
      }));
    return [...botItems, ...contactItems];
  }, [sortedBots, mainBotId, contacts, mentionQuery, tr]);

  const resolvedBot = useMemo(() => {
    if (selectedBot && resolveHyperBotMentions(text, [selectedBot]).length > 0) {
      return selectedBot;
    }
    const matches = resolveHyperBotMentions(text, sortedBots);
    return matches.length === 1 ? matches[0]! : matches[0] ?? null;
  }, [selectedBot, text, sortedBots]);

  const notifyTyping = (nextText: string) => {
    if (!onTyping) return;
    if (!nextText.trim()) {
      if (typingTimerRef.current !== null) clearTimeout(typingTimerRef.current);
      if (isTypingRef.current) {
        onTyping(false);
        isTypingRef.current = false;
      }
      return;
    }
    if (!isTypingRef.current) {
      onTyping(true);
      isTypingRef.current = true;
    }
    if (typingTimerRef.current !== null) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      onTyping(false);
      isTypingRef.current = false;
    }, 2500);
  };

  const detectMention = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const match = /(?:^|\s)@([^\n@]*)$/u.exec(before);
    if (match) {
      setMentionQuery(match[1] ?? '');
      setMentionOpen(true);
      setActiveIndex(0);
    } else {
      setMentionOpen(false);
      setMentionQuery('');
    }
  };

  const insertSuggestion = (item: UnifiedSuggestion) => {
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? text.length;
    const before = text.slice(0, caret);
    const match = /(?:^|\s)@([^\n@]*)$/u.exec(before);
    const token = `@${item.displayName} `;
    let nextValue: string;
    let nextCaret: number;
    if (mentionOpen && match) {
      const start = before.length - (match[1]?.length ?? 0) - 1;
      nextValue = text.slice(0, start) + token + text.slice(caret);
      nextCaret = start + token.length;
    } else {
      const sep = caret > 0 && !/\s/u.test(text[caret - 1] ?? '') ? ' ' : '';
      nextValue = text.slice(0, caret) + sep + token + text.slice(caret);
      nextCaret = caret + sep.length + token.length;
    }
    setText(nextValue);
    if (item.kind === 'bot' && item.bot) setSelectedBot(item.bot);
    setMentionOpen(false);
    setMentionQuery('');
    notifyTyping(nextValue);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed || disabled) return;
    onSend({
      text: trimmed,
      ...(resolvedBot
        ? {
            mentionBotId: resolvedBot.botId,
            ...(resolvedBot.contributionId ? { mentionContributionId: resolvedBot.contributionId } : {}),
          }
        : {}),
    });
    setText('');
    setSelectedBot(null);
    setMentionOpen(false);
    setMentionQuery('');
    if (typingTimerRef.current !== null) clearTimeout(typingTimerRef.current);
    if (isTypingRef.current) {
      onTyping?.(false);
      isTypingRef.current = false;
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionOpen && suggestions.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndex((idx) => (idx + 1) % suggestions.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex((idx) => (idx - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        const chosen = suggestions[activeIndex];
        if (chosen) insertSuggestion(chosen);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMentionOpen(false);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const botSuggestions = suggestions.filter((s) => s.kind === 'bot');
  const contactSuggestions = suggestions.filter((s) => s.kind === 'contact');
  const resolvedIsMain =
    resolvedBot && (resolvedBot.isMainBot || (mainBotId !== null && resolvedBot.botId === mainBotId));

  return (
    <div className={cn('relative shrink-0 border-t border-border bg-background', compact ? 'p-2.5' : 'px-4 py-3')}>
      {mentionOpen && (
        <div
          role="listbox"
          aria-label={tr('hyperProjectChat.composer.mentionsLabel')}
          className={cn(
            floatingSurfaceClass,
            'absolute inset-x-3 bottom-full z-20 mb-2 max-h-72 overflow-y-auto p-1.5',
          )}
        >
          {suggestions.length === 0 ? (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
              {tr('hyperProjectChat.composer.noMatches')}
            </p>
          ) : (
            <>
              {botSuggestions.length > 0 && (
                <div className="mb-1">
                  <p className="px-2 py-1 text-2xs font-medium text-muted-foreground">
                    {tr('hyperProjectChat.composer.botsSection')}
                  </p>
                  {botSuggestions.map((item) => {
                    const globalIdx = suggestions.indexOf(item);
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="option"
                        aria-selected={globalIdx === activeIndex}
                        onMouseDown={(e) => e.preventDefault()}
                        onMouseEnter={() => setActiveIndex(globalIdx)}
                        onClick={() => insertSuggestion(item)}
                        className={cn(
                          'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors',
                          globalIdx === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                        )}
                      >
                        <span className="relative flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                          <Bot className="size-3.5" />
                          <span
                            aria-hidden
                            className={cn(
                              'absolute -end-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-popover',
                              item.available ? 'bg-success' : 'bg-muted-foreground/50',
                            )}
                          />
                        </span>
                        <span dir="auto" className="min-w-0 truncate font-medium">
                          {item.displayName}
                        </span>
                        <Badge variant={item.isMainBot ? 'info-light' : 'secondary'} size="xs" className="shrink-0">
                          {item.subtitle}
                        </Badge>
                      </button>
                    );
                  })}
                </div>
              )}
              {contactSuggestions.length > 0 && (
                <div>
                  <p className="px-2 py-1 text-2xs font-medium text-muted-foreground">
                    {tr('hyperProjectChat.composer.contactsSection')}
                  </p>
                  {contactSuggestions.map((item) => {
                    const globalIdx = suggestions.indexOf(item);
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="option"
                        aria-selected={globalIdx === activeIndex}
                        onMouseDown={(e) => e.preventDefault()}
                        onMouseEnter={() => setActiveIndex(globalIdx)}
                        onClick={() => insertSuggestion(item)}
                        className={cn(
                          'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors',
                          globalIdx === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                        )}
                      >
                        <Avatar size="sm" className="shrink-0">
                          {item.avatarUrl && <AvatarImage src={item.avatarUrl} alt="" />}
                          <AvatarFallback className="text-2xs">{initials(item.displayName)}</AvatarFallback>
                        </Avatar>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span dir="auto" className="truncate font-medium">
                              {item.displayName}
                            </span>
                            {item.role && (
                              <Badge variant={roleBadgeVariant(item.role)} size="xs" className="shrink-0">
                                {item.roleLabel || tr(`hyperProjectChat.roles.${item.role}`)}
                              </Badge>
                            )}
                          </div>
                          {item.subtitle && (
                            <p dir="auto" className="truncate text-2xs text-muted-foreground">
                              {item.subtitle}
                            </p>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {resolvedBot && (
        <div className="mb-1.5 flex items-center gap-1.5">
          <Badge variant="info-light" size="sm" className="gap-1.5">
            <Bot className="size-3" />
            <bdi>
              {resolvedIsMain
                ? tr('hyperProjectChat.composer.willNotifyMain', { namedArgs: { name: resolvedBot.displayName } })
                : tr('hyperProjectChat.composer.willNotify', { namedArgs: { name: resolvedBot.displayName } })}
            </bdi>
          </Badge>
        </div>
      )}

      <form
        className="flex items-end gap-2 rounded-lg border border-input bg-card p-1.5 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled}
          aria-label={tr('hyperProjectChat.composer.mentionButton')}
          aria-expanded={mentionOpen}
          onClick={() => {
            setMentionOpen((open) => !open);
            setMentionQuery('');
            setActiveIndex(0);
            textareaRef.current?.focus();
          }}
        >
          <AtSign className="size-4" />
        </Button>
        <textarea
          ref={textareaRef}
          rows={compact ? 1 : 2}
          dir="auto"
          disabled={disabled}
          value={text}
          maxLength={16_384}
          aria-label={tr('hyperProjectChat.composer.label', { namedArgs: { name: projectName } })}
          placeholder={placeholder ?? tr('hyperProjectChat.composer.placeholder', { namedArgs: { name: projectName } })}
          onChange={(e) => {
            const next = e.target.value;
            setText(next);
            detectMention(next, e.target.selectionStart ?? next.length);
            notifyTyping(next);
          }}
          onKeyDown={handleKeyDown}
          className="max-h-40 min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1 text-sm text-foreground outline-none placeholder:text-muted-foreground disabled:opacity-50"
        />
        <Button
          type="submit"
          size={compact ? 'icon-sm' : 'sm'}
          disabled={disabled || !text.trim()}
          aria-label={tr('hyperProjectChat.composer.send')}
        >
          <Send className="size-4 hyper-mirror-icon" />
          {!compact && <span>{tr('hyperProjectChat.composer.send')}</span>}
        </Button>
      </form>
      {!compact && (
        <p className="mt-1 px-1 text-2xs text-muted-foreground">{tr('hyperProjectChat.composer.hint')}</p>
      )}
    </div>
  );
}

export function HyperProjectChatView({
  workspaceId,
  projectId,
  projectName,
  prefillMention = null,
  onOpenTask,
  onOpenContacts,
}: HyperProjectChatViewProps) {
  const { tr } = useTr();
  const locale = useI18nStore((s) => s.locale);
  const key = getHyperProjectKey(workspaceId, projectId);
  const slice = useHyperProjectChatStore((s) => s.projects[key] ?? EMPTY_HYPER_PROJECT_CHAT_SLICE);
  const subscribeProject = useHyperProjectChatStore((s) => s.subscribeProject);
  const unsubscribeProject = useHyperProjectChatStore((s) => s.unsubscribeProject);
  const loadProjectState = useHyperProjectChatStore((s) => s.loadProjectState);
  const loadEarlierMessages = useHyperProjectChatStore((s) => s.loadEarlierMessages);
  const sendMessage = useHyperProjectChatStore((s) => s.sendMessage);
  const retryOutbox = useHyperProjectChatStore((s) => s.retryOutbox);
  const toggleReaction = useHyperProjectChatStore((s) => s.toggleReaction);
  const sendTyping = useHyperProjectChatStore((s) => s.sendTyping);
  const updateSettings = useHyperProjectChatStore((s) => s.updateSettings);
  const assignBot = useHyperProjectChatStore((s) => s.assignBot);
  const revokeBot = useHyperProjectChatStore((s) => s.revokeBot);
  const setDrawerMode = useHyperProjectChatStore((s) => s.setDrawerMode);
  const openThread = useHyperProjectChatStore((s) => s.openThread);
  const closeDrawer = useHyperProjectChatStore((s) => s.closeDrawer);
  const decideApproval = useHyperProjectChatStore((s) => s.decideApproval);

  const [assignOpen, setAssignOpen] = useState(false);
  const [drawerPrefill, setDrawerPrefill] = useState<string | null>(null);
  const [busyBotId, setBusyBotId] = useState<string | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const prependHeightRef = useRef<number | null>(null);
  const followTailRef = useRef(true);

  useEffect(() => {
    void subscribeProject(workspaceId, projectId, projectName);
    return () => {
      unsubscribeProject(workspaceId, projectId);
    };
  }, [workspaceId, projectId, projectName, subscribeProject, unsubscribeProject]);

  useEffect(() => {
    if (prefillMention) setDrawerPrefill(prefillMention);
  }, [prefillMention]);

  const timeFormat = useMemo(
    () => new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }),
    [locale],
  );
  const percentFormat = useMemo(
    () => new Intl.NumberFormat(locale, { style: 'percent' }),
    [locale],
  );

  const sortedBots = useMemo(
    () => sortBotsWithMainFirst(slice.roomBots, slice.mainBotId),
    [slice.roomBots, slice.mainBotId],
  );

  const contactByUserId = useMemo(() => {
    const map = new Map<string, HyperProjectContact>();
    for (const c of slice.contacts) {
      if (c.userId) map.set(c.userId, c);
      if (c.contact.userId) map.set(c.contact.userId, c);
    }
    return map;
  }, [slice.contacts]);

  const memberByUserId = useMemo(() => {
    const map = new Map<string, HyperProjectMember>();
    for (const m of slice.members) map.set(m.userId, m);
    return map;
  }, [slice.members]);

  const rootMessages = useMemo(
    () => slice.messages.filter((m) => m.replyToSeq == null),
    [slice.messages],
  );

  const repliesByParent = useMemo(() => {
    const map = new Map<number, HyperProjectMessage[]>();
    for (const msg of slice.messages) {
      if (msg.replyToSeq == null) continue;
      const list = map.get(msg.replyToSeq);
      if (list) list.push(msg);
      else map.set(msg.replyToSeq, [msg]);
    }
    return map;
  }, [slice.messages]);

  const activeThreadParent = useMemo(
    () => (slice.threadSeq != null ? slice.messages.find((m) => m.seq === slice.threadSeq) ?? null : null),
    [slice.messages, slice.threadSeq],
  );
  const activeThreadReplies = slice.threadSeq != null ? repliesByParent.get(slice.threadSeq) ?? [] : [];
  const mainOutbox = slice.outbox.filter((item) => item.replyToSeq == null);
  const threadOutbox = slice.threadSeq != null ? slice.outbox.filter((item) => item.replyToSeq === slice.threadSeq) : [];

  const linkedTriggerSeqs = useMemo(() => {
    const set = new Set<number>();
    for (const run of slice.runs) if (run.triggerSeq != null) set.add(run.triggerSeq);
    return set;
  }, [slice.runs]);

  const activeOrphanRuns = useMemo(
    () =>
      slice.runs.filter(
        (run) =>
          (run.triggerSeq == null || !slice.messages.some((m) => m.seq === run.triggerSeq)) &&
          ['queued', 'claimed', 'awaiting_owner_approval', 'running'].includes(run.status),
      ),
    [slice.runs, slice.messages],
  );

  useLayoutEffect(() => {
    const area = transcriptRef.current;
    if (!area) return;
    if (prependHeightRef.current !== null) {
      area.scrollTop += area.scrollHeight - prependHeightRef.current;
      prependHeightRef.current = null;
    } else if (followTailRef.current) {
      area.scrollTop = area.scrollHeight;
    }
  }, [rootMessages.length, mainOutbox.length, slice.runs.length]);

  const resolveUser = (userId: string) => {
    const contact = contactByUserId.get(userId);
    const member = memberByUserId.get(userId);
    const isSelf = userId === slice.currentUserId;
    const name = isSelf
      ? contact?.contact.displayName || member?.name || tr('hyperProjectChat.message.you')
      : contact?.contact.displayName || member?.name || member?.email || tr('hyperProjectChat.message.member');
    return {
      name,
      avatarUrl: contact?.contact.avatarUrl ?? '',
      role: contact?.role,
      roleLabel: contact?.roleLabel,
      isSelf,
    };
  };

  const typingNames = useMemo(
    () => Object.keys(slice.typingUsers).map((uid) => resolveUser(uid).name),
    [slice.typingUsers, contactByUserId, memberByUserId, slice.currentUserId],
  );

  const typingLabel =
    typingNames.length === 1
      ? tr('hyperProjectChat.composer.typingOne', { namedArgs: { name: typingNames[0]! } })
      : typingNames.length === 2
        ? tr('hyperProjectChat.composer.typingTwo', { namedArgs: { a: typingNames[0]!, b: typingNames[1]! } })
        : typingNames.length > 2
          ? tr('hyperProjectChat.composer.typingMany', { namedArgs: { count: typingNames.length } })
          : '';

  const isAssignedLocalBot = (botId: string) =>
    slice.roomBots.some((b) => b.botId === botId && b.assigned);

  const handleToggleLocalBot = async (bot: { id: string; name: string; isMainBot: boolean }) => {
    setBusyBotId(bot.id);
    try {
      const existing = slice.roomBots.find((b) => b.botId === bot.id && b.assigned);
      if (existing) {
        await revokeBot(workspaceId, projectId, existing.contributionId ?? existing.botId);
      } else {
        await assignBot(workspaceId, projectId, bot.id, bot.name);
      }
    } finally {
      setBusyBotId(null);
    }
  };

  const channelName = slice.channel?.projectName || projectName;
  const memberAvatars = slice.contacts.length > 0
    ? slice.contacts.map((c) => ({ id: c.contactId, name: c.contact.displayName, avatarUrl: c.contact.avatarUrl }))
    : slice.members.map((m) => ({ id: m.userId, name: m.name || m.email, avatarUrl: '' }));
  const totalMemberCount = Math.max(slice.contacts.length, slice.members.length);

  const renderRunStrip = (run: HyperProjectRun) => (
    <div
      key={run.id}
      role="status"
      data-run-status={run.status}
      className="mt-1.5 flex max-w-md flex-col gap-1 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs"
    >
      <div className="flex items-center gap-2">
        <Bot className="size-3.5 shrink-0 text-muted-foreground" />
        <bdi className="truncate font-medium text-foreground">{run.displayName}</bdi>
        <Badge variant={runStatusVariant(run.status)} size="xs" className="ms-auto shrink-0">
          {tr(`hyperProjectChat.run.${run.status}`)}
        </Badge>
      </div>
      {run.status === 'running' && run.progress != null && (
        <div className="flex items-center gap-2">
          <Progress value={Math.min(100, Math.max(0, run.progress))} className="h-1.5 flex-1" />
          <span className="text-2xs text-muted-foreground tabular-nums">
            {percentFormat.format(run.progress / 100)}
          </span>
        </div>
      )}
    </div>
  );

  const renderReactions = (message: HyperProjectMessage) => {
    if (!message.reactions.length) return null;
    return (
      <div className="mt-1.5 flex flex-wrap gap-1">
        {message.reactions.map((reaction) => {
          const reactedByMe = Boolean(slice.currentUserId && reaction.userIds.includes(slice.currentUserId));
          return (
            <button
              key={reaction.emoji}
              type="button"
              aria-pressed={reactedByMe}
              aria-label={tr('hyperProjectChat.message.reactWith', { namedArgs: { emoji: reaction.emoji } })}
              onClick={() => void toggleReaction(workspaceId, projectId, message.seq, reaction.emoji)}
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs transition-colors',
                reactedByMe
                  ? 'border-primary/40 bg-primary/10 text-primary'
                  : 'border-border bg-background text-foreground hover:bg-accent',
              )}
            >
              <span>{reaction.emoji}</span>
              <span className="font-bold text-2xs tabular-nums">{reaction.userIds.length}</span>
            </button>
          );
        })}
      </div>
    );
  };

  const renderHoverActions = (message: HyperProjectMessage, allowThread: boolean) => (
    <div
      className={cn(
        floatingSurfaceClass,
        'pointer-events-none absolute -top-3 end-2 z-10 flex items-center gap-0.5 p-0.5 opacity-0 transition-opacity group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 group-focus-within/msg:pointer-events-auto group-focus-within/msg:opacity-100',
      )}
    >
      {QUICK_EMOJIS.slice(0, 3).map((emoji) => (
        <Button
          key={emoji}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={tr('hyperProjectChat.message.reactWith', { namedArgs: { emoji } })}
          onClick={() => void toggleReaction(workspaceId, projectId, message.seq, emoji)}
        >
          <span className="text-xs">{emoji}</span>
        </Button>
      ))}
      <Popover>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={tr('hyperProjectChat.message.react')}
            />
          }
        >
          <SmilePlus className="size-3.5" />
        </PopoverTrigger>
        <PopoverContent align="end" className={cn(floatingSurfaceClass, 'flex w-auto gap-0.5 p-1')}>
          {QUICK_EMOJIS.map((emoji) => (
            <Button
              key={emoji}
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={tr('hyperProjectChat.message.reactWith', { namedArgs: { emoji } })}
              onClick={() => void toggleReaction(workspaceId, projectId, message.seq, emoji)}
            >
              <span className="text-sm">{emoji}</span>
            </Button>
          ))}
        </PopoverContent>
      </Popover>
      {allowThread && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={tr('hyperProjectChat.message.replyInThread')}
          onClick={() => openThread(workspaceId, projectId, message.seq)}
        >
          <MessageSquareReply className="size-3.5" />
        </Button>
      )}
    </div>
  );

  const renderMessageRow = (message: HyperProjectMessage, grouped: boolean, inThread = false) => {
    if (message.messageKind === 'system') {
      return (
        <li key={message.seq} className="px-2 py-1 text-center text-xs text-muted-foreground">
          <span dir="auto">{message.text}</span>
        </li>
      );
    }

    if (message.messageKind === 'kanban') {
      const info = getKanbanMetadata(message);
      const replyCount = !inThread ? (repliesByParent.get(message.seq)?.length ?? 0) : 0;
      return (
        <li
          key={message.seq}
          data-message-kind="kanban"
          className="group/msg relative rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/40"
        >
          {renderHoverActions(message, !inThread)}
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted">
                <KanbanKindIcon kind={info.kind} />
              </span>
              <span className="text-xs font-medium text-muted-foreground">
                {tr(`hyperProjectChat.kanban.${info.kind}`)}
              </span>
              {info.status && (
                <Badge variant="secondary" size="sm">
                  <bdi>{info.status}</bdi>
                </Badge>
              )}
              <time className="ms-auto text-2xs text-muted-foreground tabular-nums" dateTime={message.createdAt}>
                {timeFormat.format(new Date(message.createdAt))}
              </time>
            </div>
            <p dir="auto" className="mt-1.5 text-sm font-medium text-foreground">
              {info.taskTitle}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {info.assignees.map((assignee) => (
                <Badge key={assignee.email || assignee.name} variant="outline" size="xs" className="gap-1">
                  <bdi>{assignee.name}</bdi>
                </Badge>
              ))}
              {info.viewId && info.rowId && onOpenTask && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="ms-auto h-7 text-xs"
                  onClick={() => onOpenTask({ viewId: info.viewId!, rowId: info.rowId! })}
                >
                  {tr('hyperProjectChat.kanban.openTask')}
                </Button>
              )}
            </div>
            {renderReactions(message)}
            {replyCount > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mt-1.5 h-6 gap-1.5 px-2 text-xs text-primary"
                onClick={() => openThread(workspaceId, projectId, message.seq)}
              >
                <MessageSquareReply className="size-3.5" />
                {replyCount === 1
                  ? tr('hyperProjectChat.message.replyCountOne')
                  : tr('hyperProjectChat.message.replyCountOther', { namedArgs: { count: replyCount } })}
              </Button>
            )}
          </div>
        </li>
      );
    }

    const isBot = message.author.kind === 'bot';
    const userInfo = message.author.kind === 'user' ? resolveUser(message.author.userId) : null;
    const botAuthor = message.author.kind === 'bot' ? message.author : null;
    const botMeta = botAuthor ? slice.roomBots.find((b) => b.botId === botAuthor.botId) : undefined;
    const botIsMain =
      botAuthor !== null &&
      Boolean(botMeta?.isMainBot || (slice.mainBotId !== null && botAuthor.botId === slice.mainBotId));
    const displayName = message.author.kind === 'bot' ? message.author.displayName : userInfo?.name ?? '';
    const linkedRuns = slice.runs.filter((run) => run.triggerSeq === message.seq);
    const replyCount = !inThread ? (repliesByParent.get(message.seq)?.length ?? 0) : 0;

    return (
      <li
        key={message.seq}
        data-message-seq={message.seq}
        data-grouped={grouped ? 'true' : 'false'}
        className={cn(
          'group/msg relative flex items-start gap-2.5 rounded-lg px-2 transition-colors hover:bg-muted/40',
          grouped ? 'py-0.5' : 'pt-2 pb-1',
        )}
      >
        {renderHoverActions(message, !inThread)}
        <div className="w-8 shrink-0">
          {grouped ? (
            <time
              dateTime={message.createdAt}
              className="block pt-0.5 text-center text-2xs text-muted-foreground opacity-0 tabular-nums transition-opacity group-hover/msg:opacity-100"
            >
              {timeFormat.format(new Date(message.createdAt))}
            </time>
          ) : isBot ? (
            <div className="flex size-8 items-center justify-center rounded-full bg-info/15 text-info-foreground">
              <Bot className="size-4" />
            </div>
          ) : (
            <Avatar className="size-8">
              {userInfo?.avatarUrl && <AvatarImage src={userInfo.avatarUrl} alt="" />}
              <AvatarFallback className="text-xs font-medium">{initials(displayName)}</AvatarFallback>
            </Avatar>
          )}
        </div>
        <div className="min-w-0 flex-1">
          {!grouped && (
            <div className="flex flex-wrap items-center gap-1.5">
              <bdi className="text-sm font-semibold text-foreground">{displayName}</bdi>
              {isBot ? (
                <Badge variant={botIsMain ? 'info-light' : 'secondary'} size="xs">
                  {botIsMain ? tr('hyperProjectChat.header.mainBot') : tr('hyperProjectChat.header.projectBot')}
                </Badge>
              ) : (
                userInfo?.role && (
                  <Badge variant={roleBadgeVariant(userInfo.role)} size="xs">
                    {userInfo.roleLabel || tr(`hyperProjectChat.roles.${userInfo.role}`)}
                  </Badge>
                )
              )}
              <time className="text-2xs text-muted-foreground tabular-nums" dateTime={message.createdAt}>
                {timeFormat.format(new Date(message.createdAt))}
              </time>
            </div>
          )}
          {isBot ? (
            <div className="mt-0.5 min-w-0 text-sm text-foreground">
              <HyperMarkdown content={message.text} directional />
            </div>
          ) : (
            <p dir="auto" className="mt-0.5 max-w-prose break-words whitespace-pre-wrap text-sm leading-relaxed text-foreground">
              {renderTextWithMentions(message.text, slice.roomBots, slice.contacts)}
            </p>
          )}
          {linkedRuns.map(renderRunStrip)}
          {renderReactions(message)}
          {replyCount > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-1 h-6 gap-1.5 px-2 text-xs text-primary"
              onClick={() => openThread(workspaceId, projectId, message.seq)}
            >
              <MessageSquareReply className="size-3.5" />
              {replyCount === 1
                ? tr('hyperProjectChat.message.replyCountOne')
                : tr('hyperProjectChat.message.replyCountOther', { namedArgs: { count: replyCount } })}
            </Button>
          )}
        </div>
      </li>
    );
  };

  const renderOutboxRow = (item: HyperProjectOutboxItem) => (
    <li key={item.clientRequestId} className="flex items-start gap-2.5 rounded-lg px-2 py-1.5 opacity-80">
      <Avatar className="size-8 shrink-0">
        <AvatarFallback className="text-xs font-medium">{initials(tr('hyperProjectChat.message.you'))}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-foreground">{tr('hyperProjectChat.message.you')}</p>
        <p dir="auto" className="mt-0.5 max-w-prose break-words whitespace-pre-wrap text-sm text-foreground">
          {item.text}
        </p>
        <div className="mt-1 flex items-center gap-2 text-xs">
          {item.failed ? (
            <>
              <span role="alert" className="text-destructive">
                {tr('hyperProjectChat.message.sendFailed')}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 text-xs"
                onClick={() => void retryOutbox(workspaceId, projectId, item.clientRequestId)}
              >
                {tr('hyperProjectChat.message.retry')}
              </Button>
            </>
          ) : (
            <span role="status" className="text-muted-foreground">
              {tr('hyperProjectChat.message.sending')}
            </span>
          )}
        </div>
      </div>
    </li>
  );

  const errorText = slice.error
    ? slice.error.startsWith('hyperProjectChat.')
      ? tr(slice.error)
      : slice.error
    : null;

  return (
    <section
      data-slot="hyper-project-chat"
      aria-label={tr('hyperProjectChat.header.channelLabel', { namedArgs: { name: channelName } })}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      {/* Channel Header */}
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Hash className="size-4 shrink-0 text-muted-foreground" />
          <h2 dir="auto" className="truncate text-sm font-semibold text-foreground">
            {channelName}
          </h2>
          {slice.connectionStatus !== 'cloud' && (
            <Badge variant={slice.connectionStatus === 'offline' ? 'warning-light' : 'outline'} size="xs">
              {tr(`hyperProjectChat.mode.${slice.connectionStatus}`)}
            </Badge>
          )}
        </div>

        {/* Active Bot Pills */}
        {sortedBots.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {sortedBots.map((bot) => {
              const isMain = bot.isMainBot || (slice.mainBotId !== null && bot.botId === slice.mainBotId);
              return (
                <Badge
                  key={bot.contributionId ?? bot.botId}
                  variant={isMain ? 'info-light' : 'secondary'}
                  size="sm"
                  className="gap-1.5"
                >
                  <span
                    aria-hidden
                    className={cn(
                      'size-2 shrink-0 rounded-full',
                      bot.available ? 'bg-success' : 'bg-muted-foreground/50',
                    )}
                  />
                  <bdi>{bot.displayName}</bdi>
                  <span className="text-2xs opacity-80">
                    {isMain ? tr('hyperProjectChat.header.mainBot') : tr('hyperProjectChat.header.projectBot')}
                  </span>
                </Badge>
              );
            })}
          </div>
        )}

        <div className="ms-auto flex items-center gap-1.5">
          {/* Stacked Member Avatars + Count */}
          <button
            type="button"
            onClick={() => setDrawerMode(workspaceId, projectId, slice.drawerMode === 'team' ? 'none' : 'team')}
            className="flex h-8 items-center gap-2 rounded-lg border border-border px-2 text-xs text-foreground transition-colors hover:bg-accent"
            aria-label={
              totalMemberCount === 1
                ? tr('hyperProjectChat.header.membersCountOne')
                : tr('hyperProjectChat.header.membersCount', { namedArgs: { count: totalMemberCount } })
            }
          >
            {memberAvatars.length > 0 && (
              <span className="flex items-center gap-1">
                {memberAvatars.slice(0, 3).map((m) => (
                  <Avatar key={m.id} size="sm" className="ring-1 ring-border/60">
                    {m.avatarUrl && <AvatarImage src={m.avatarUrl} alt="" />}
                    <AvatarFallback className="bg-muted text-2xs font-medium text-foreground">
                      {Array.from(m.name.trim())[0]?.toUpperCase() ?? '?'}
                    </AvatarFallback>
                  </Avatar>
                ))}
                {totalMemberCount > 3 && (
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-2xs font-medium text-muted-foreground ring-1 ring-border/60 tabular-nums">
                    +{totalMemberCount - 3}
                  </span>
                )}
              </span>
            )}
            <span className="ps-0.5 font-bold tabular-nums">{totalMemberCount}</span>
          </button>

          {/* + Assign Bot Popover */}
          <Popover open={assignOpen} onOpenChange={setAssignOpen}>
            <PopoverTrigger
              render={
                <Button type="button" variant="outline" size="sm" className="gap-1.5" />
              }
            >
              <Plus className="size-3.5" />
              <span>{tr('hyperProjectChat.header.assignBot')}</span>
            </PopoverTrigger>
            <PopoverContent align="end" className={cn(floatingSurfaceClass, 'w-80 p-3')}>
              <h3 className="text-sm font-semibold text-foreground">
                {tr('hyperProjectChat.header.assignBotTitle')}
              </h3>

              <div className="mt-3 space-y-3">
                <label className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-foreground">
                      {tr('hyperProjectChat.header.includeMainBot')}
                    </p>
                    <p className="text-2xs text-muted-foreground">
                      {tr('hyperProjectChat.header.includeMainBotHint')}
                    </p>
                  </div>
                  <Switch
                    size="sm"
                    aria-label={tr('hyperProjectChat.header.includeMainBot')}
                    checked={Boolean(slice.channel?.mainBotEnabled)}
                    onCheckedChange={(checked) =>
                      void updateSettings(workspaceId, projectId, { mainBotEnabled: checked })
                    }
                  />
                </label>

                <label className="flex items-start justify-between gap-3 border-t border-border pt-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-foreground">
                      {tr('hyperProjectChat.header.kanbanSync')}
                    </p>
                    <p className="text-2xs text-muted-foreground">
                      {tr('hyperProjectChat.header.kanbanSyncHint')}
                    </p>
                  </div>
                  <Switch
                    size="sm"
                    aria-label={tr('hyperProjectChat.header.kanbanSync')}
                    checked={Boolean(slice.channel?.kanbanSyncEnabled)}
                    onCheckedChange={(checked) =>
                      void updateSettings(workspaceId, projectId, { kanbanSyncEnabled: checked })
                    }
                  />
                </label>

                <div className="border-t border-border pt-3">
                  <p className="mb-2 text-2xs font-medium text-muted-foreground">
                    {tr('hyperProjectChat.header.availableBots')}
                  </p>
                  {slice.localBots.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {tr('hyperProjectChat.header.noLocalBots')}
                    </p>
                  ) : (
                    <ul className="space-y-1.5">
                      {slice.localBots.map((bot) => {
                        const assigned = isAssignedLocalBot(bot.id);
                        return (
                          <li
                            key={bot.id}
                            className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <Bot className="size-3.5 shrink-0 text-muted-foreground" />
                              <span dir="auto" className="truncate text-xs font-medium">
                                {bot.name}
                              </span>
                              {bot.isMainBot && (
                                <Badge variant="info-light" size="xs">
                                  {tr('hyperProjectChat.header.mainBot')}
                                </Badge>
                              )}
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              variant={assigned ? 'outline' : 'default'}
                              className="h-6 px-2 text-2xs"
                              disabled={busyBotId === bot.id}
                              onClick={() => void handleToggleLocalBot(bot)}
                            >
                              {assigned
                                ? tr('hyperProjectChat.header.revoke')
                                : tr('hyperProjectChat.header.assign')}
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            </PopoverContent>
          </Popover>

          {/* Team & Bots Drawer Toggle */}
          <Button
            type="button"
            variant={slice.drawerMode === 'team' ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={slice.drawerMode === 'team'}
            onClick={() => setDrawerMode(workspaceId, projectId, slice.drawerMode === 'team' ? 'none' : 'team')}
            className="gap-1.5"
          >
            <Users className="size-4" />
            <span>{tr('hyperProjectChat.header.teamAndBots')}</span>
          </Button>
        </div>
      </header>

      {/* Main Split: Stream + Collapsible Drawer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* Owner Approval Banner (Cloud mode only) */}
          {slice.mode === 'cloud' && slice.approvals.length > 0 && (
            <div
              aria-label={tr('hyperProjectChat.message.ownerApproval')}
              className="max-h-64 shrink-0 space-y-2 overflow-y-auto border-b border-border bg-muted/30 px-4 py-2.5"
            >
              <h3 className="text-xs font-semibold text-foreground">
                {tr('hyperProjectChat.message.ownerApproval')}
              </h3>
              {slice.approvalError && (
                <p role="alert" className="text-xs text-destructive">
                  {tr(slice.approvalError)}
                </p>
              )}
              {slice.approvals.map((approval) => (
                <HyperBotsApprovalCard
                  key={approval.id}
                  approval={approval}
                  botName={
                    slice.localBots.find((b) => b.id === approval.botId)?.name ??
                    slice.roomBots.find((b) => b.botId === approval.botId)?.displayName ??
                    approval.botId
                  }
                  busy={slice.decidingApprovalId === approval.id}
                  onDecide={(id: string, approved: boolean, delivery?: HyperBotsDelivery) =>
                    void decideApproval(workspaceId, projectId, id, approved, delivery)
                  }
                />
              ))}
            </div>
          )}

          {/* Transcript */}
          <div
            ref={transcriptRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              followTailRef.current = el.scrollHeight - el.clientHeight - el.scrollTop < 60;
            }}
            className="min-h-0 flex-1 overflow-y-auto px-4 py-3 [overflow-anchor:none]"
          >
            {slice.loading && !slice.channel ? (
              <div className="flex h-full items-center justify-center">
                <Spinner className="size-5 text-muted-foreground" />
              </div>
            ) : slice.accessRevoked ? (
              <Empty className="h-full">
                <EmptyHeader>
                  <EmptyTitle>{tr('hyperProjectChat.message.accessRevoked')}</EmptyTitle>
                </EmptyHeader>
              </Empty>
            ) : (
              <>
                {errorText && (
                  <div role="alert" className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
                    <span>{errorText}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-6 text-xs"
                      onClick={() => void loadProjectState(workspaceId, projectId, projectName)}
                    >
                      {tr('hyperProjectChat.message.retry')}
                    </Button>
                  </div>
                )}

                {slice.hasMore && (
                  <div className="mb-3 flex justify-center">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={slice.loadingEarlier}
                      onClick={() => {
                        prependHeightRef.current = transcriptRef.current?.scrollHeight ?? null;
                        void loadEarlierMessages(workspaceId, projectId);
                      }}
                    >
                      {slice.loadingEarlier
                        ? tr('hyperProjectChat.message.loadingEarlier')
                        : tr('hyperProjectChat.message.loadEarlier')}
                    </Button>
                  </div>
                )}

                {rootMessages.length === 0 && mainOutbox.length === 0 ? (
                  <Empty className="h-full min-h-48">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <Hash className="size-5 text-muted-foreground" />
                      </EmptyMedia>
                      <EmptyTitle>{tr('hyperProjectChat.message.emptyTitle')}</EmptyTitle>
                      <EmptyDescription>{tr('hyperProjectChat.message.emptyDescription')}</EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <ol aria-label={tr('hyperProjectChat.message.transcriptLabel')} className="space-y-0.5">
                    {rootMessages.map((msg, idx) => {
                      const prev = idx > 0 ? rootMessages[idx - 1] : undefined;
                      const showDay = !prev || dayKey(prev.createdAt) !== dayKey(msg.createdAt);
                      const grouped =
                        !showDay &&
                        Boolean(prev) &&
                        prev!.messageKind === 'chat' &&
                        msg.messageKind === 'chat' &&
                        sameAuthor(prev!, msg) &&
                        Math.abs(new Date(msg.createdAt).getTime() - new Date(prev!.createdAt).getTime()) < GROUP_WINDOW_MS &&
                        !linkedTriggerSeqs.has(prev!.seq);

                      return (
                        <Fragment key={msg.seq}>
                          {showDay && (
                            <li className="my-3 flex items-center gap-3" aria-hidden="false">
                              <span className="h-px flex-1 bg-border" />
                              <span className="text-2xs font-medium text-muted-foreground">
                                {formatDayDivider(
                                  msg.createdAt,
                                  locale,
                                  tr('hyperProjectChat.message.today'),
                                  tr('hyperProjectChat.message.yesterday'),
                                )}
                              </span>
                              <span className="h-px flex-1 bg-border" />
                            </li>
                          )}
                          {renderMessageRow(msg, grouped)}
                        </Fragment>
                      );
                    })}
                    {mainOutbox.map(renderOutboxRow)}
                  </ol>
                )}

                {activeOrphanRuns.length > 0 && (
                  <div className="mt-2 space-y-1 px-2">
                    {activeOrphanRuns.map(renderRunStrip)}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Typing Indicator Strip */}
          {typingLabel && (
            <div role="status" className="shrink-0 px-4 pb-1 text-xs text-muted-foreground">
              {typingLabel}
            </div>
          )}

          {/* Main Composer */}
          <HyperProjectChatComposer
            projectName={channelName}
            bots={slice.roomBots}
            mainBotId={slice.mainBotId}
            contacts={slice.contacts}
            disabled={slice.accessRevoked}
            prefillMention={drawerPrefill}
            onTyping={(typing) => sendTyping(workspaceId, projectId, typing)}
            onSend={(payload) => {
              followTailRef.current = true;
              setDrawerPrefill(null);
              void sendMessage(workspaceId, projectId, { ...payload, replyToSeq: null });
            }}
          />
        </div>

        {/* Right Collapsible Drawer: Thread or Team & Bots */}
        {slice.drawerMode !== 'none' && (
          <aside
            data-slot="hyper-project-chat-drawer"
            aria-label={
              slice.drawerMode === 'thread'
                ? tr('hyperProjectChat.drawer.threadTitle')
                : tr('hyperProjectChat.drawer.teamTitle')
            }
            className="flex w-80 max-w-[42%] shrink-0 flex-col border-s border-border bg-card"
          >
            <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-3">
              <h3 className="text-sm font-semibold text-foreground">
                {slice.drawerMode === 'thread'
                  ? tr('hyperProjectChat.drawer.threadTitle')
                  : tr('hyperProjectChat.drawer.teamTitle')}
              </h3>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={tr('hyperProjectChat.drawer.close')}
                onClick={() => closeDrawer(workspaceId, projectId)}
              >
                <X className="size-4" />
              </Button>
            </div>

            {slice.drawerMode === 'thread' ? (
              <>
                <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
                  {activeThreadParent ? (
                    <ol className="space-y-1">
                      {renderMessageRow(activeThreadParent, false, true)}
                      <li className="my-2 border-t border-border" />
                      {activeThreadReplies.length === 0 && threadOutbox.length === 0 ? (
                        <li className="px-2 py-4 text-center text-xs text-muted-foreground">
                          {tr('hyperProjectChat.drawer.threadEmpty')}
                        </li>
                      ) : (
                        activeThreadReplies.map((reply) => renderMessageRow(reply, false, true))
                      )}
                      {threadOutbox.map(renderOutboxRow)}
                    </ol>
                  ) : (
                    <p className="p-4 text-center text-xs text-muted-foreground">
                      {tr('hyperProjectChat.drawer.threadEmpty')}
                    </p>
                  )}
                </div>
                {activeThreadParent && (
                  <HyperProjectChatComposer
                    compact
                    projectName={channelName}
                    placeholder={tr('hyperProjectChat.drawer.threadPlaceholder')}
                    bots={slice.roomBots}
                    mainBotId={slice.mainBotId}
                    contacts={slice.contacts}
                    disabled={slice.accessRevoked}
                    onSend={(payload) =>
                      void sendMessage(workspaceId, projectId, {
                        ...payload,
                        replyToSeq: activeThreadParent.seq,
                      })
                    }
                  />
                )}
              </>
            ) : (
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
                {/* Contacts */}
                <section>
                  <div className="mb-2 flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-muted-foreground">
                      {tr('hyperProjectChat.drawer.contactsHeading')}
                    </h4>
                    {onOpenContacts && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-2xs"
                        onClick={onOpenContacts}
                      >
                        {tr('hyperProjectChat.drawer.openContacts')}
                      </Button>
                    )}
                  </div>
                  {slice.contacts.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {tr('hyperProjectChat.drawer.noContacts')}
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {slice.contacts.map((member) => (
                        <li
                          key={member.contactId}
                          className="flex items-start gap-2 rounded-lg border border-border bg-background p-2"
                        >
                          <div className="relative shrink-0">
                            <Avatar size="sm">
                              {member.contact.avatarUrl && <AvatarImage src={member.contact.avatarUrl} alt="" />}
                              <AvatarFallback className="text-2xs">
                                {initials(member.contact.displayName)}
                              </AvatarFallback>
                            </Avatar>
                            <span
                              aria-hidden
                              className={cn(
                                'absolute -end-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-background',
                                member.online ? 'bg-success' : 'bg-muted-foreground/40',
                              )}
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1">
                              <span dir="auto" className="truncate text-xs font-medium text-foreground">
                                {member.contact.displayName}
                              </span>
                              <Badge variant={roleBadgeVariant(member.role)} size="xs">
                                {member.roleLabel || tr(`hyperProjectChat.roles.${member.role}`)}
                              </Badge>
                            </div>
                            {member.inChargeOf && (
                              <p dir="auto" className="mt-0.5 text-2xs text-muted-foreground">
                                {tr('hyperProjectChat.drawer.inChargeOf', { namedArgs: { area: member.inChargeOf } })}
                              </p>
                            )}
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`${tr('hyperProjectChat.drawer.mention')} ${member.contact.displayName}`}
                            onClick={() => setDrawerPrefill(member.contact.displayName)}
                          >
                            <AtSign className="size-3.5" />
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {/* Bots */}
                <section className="border-t border-border pt-3">
                  <h4 className="mb-2 text-xs font-semibold text-muted-foreground">
                    {tr('hyperProjectChat.drawer.botsHeading')}
                  </h4>
                  {sortedBots.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{tr('hyperProjectChat.drawer.noBots')}</p>
                  ) : (
                    <ul className="space-y-2">
                      {sortedBots.map((bot) => {
                        const isMain = bot.isMainBot || (slice.mainBotId !== null && bot.botId === slice.mainBotId);
                        return (
                          <li
                            key={bot.contributionId ?? bot.botId}
                            className="flex items-center gap-2 rounded-lg border border-border bg-background p-2"
                          >
                            <span className="relative flex size-7 shrink-0 items-center justify-center rounded-full bg-info/15 text-info-foreground">
                              <Bot className="size-3.5" />
                              <span
                                aria-hidden
                                className={cn(
                                  'absolute -end-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-background',
                                  bot.available ? 'bg-success' : 'bg-muted-foreground/40',
                                )}
                              />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1">
                                <span dir="auto" className="truncate text-xs font-medium">
                                  {bot.displayName}
                                </span>
                                <Badge variant={isMain ? 'info-light' : 'secondary'} size="xs">
                                  {isMain
                                    ? tr('hyperProjectChat.header.mainBot')
                                    : tr('hyperProjectChat.header.projectBot')}
                                </Badge>
                              </div>
                              <p className="text-2xs text-muted-foreground">
                                {bot.available
                                  ? tr('hyperProjectChat.header.online')
                                  : tr('hyperProjectChat.header.offline')}
                              </p>
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`${tr('hyperProjectChat.drawer.mention')} ${bot.displayName}`}
                              onClick={() => setDrawerPrefill(bot.displayName)}
                            >
                              <AtSign className="size-3.5" />
                            </Button>
                            {bot.isLocal && !isMain && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-6 px-1.5 text-2xs"
                                onClick={() => void revokeBot(workspaceId, projectId, bot.contributionId ?? bot.botId)}
                              >
                                {tr('hyperProjectChat.drawer.revoke')}
                              </Button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              </div>
            )}
          </aside>
        )}
      </div>
    </section>
  );
}
