import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Copy, Pencil } from 'lucide-react';
import type { HyperBotsMessage } from '@shared/HyperBots';
import { hyperParseMentions } from '@shared/HyperPeopleMentions';
import { hyperBotsSameEdit } from '@shared/HyperBotMessageEdit';
import { Button } from '@/components/ui/button';

/**
 * The text a message's copy button puts on the clipboard: an owner message as typed, with people mentions as "@Name";
 * a bot reply as its Markdown. Tool cards, files and approvals are not part of a message's text.
 */
export function hyperBotMessageCopyText(message: Pick<HyperBotsMessage, 'author' | 'text'>): string {
  if (message.author.kind !== 'user') return message.text;
  return hyperParseMentions(message.text).map(part => part.kind === 'mention' ? '@' + part.person.name : part.text).join('');
}

export async function hyperBotWriteClipboard(text: string): Promise<boolean> {
  try {
    const bridge = typeof window !== 'undefined' ? window.hypertask?.clipboard : undefined;
    if (bridge) { bridge.writeText(text); return true; }
    await navigator.clipboard.writeText(text);
    return true;
  } catch { return false; }
}

const COPIED_MS = 1500;

/** Copy and (for the owner's typed messages) Edit, shown on hover or keyboard focus of a message. */
export function HyperBotMessageActions({ message, onEdit, editBlocked }: {
  message: Pick<HyperBotsMessage, 'author' | 'text'>;
  /** Given only for a message the owner can edit. */
  onEdit?: () => void;
  /** Why editing is unavailable now; the edit button is disabled with this as its tooltip. */
  editBlocked?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    if (!await hyperBotWriteClipboard(hyperBotMessageCopyText(message))) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };
  return <div className="hb-msg-actions" data-copied={copied || undefined}>
    <button type="button" className="icon-btn icon-btn--plain" aria-label="Copy message" title={copied ? 'Copied' : 'Copy message'} onClick={() => void copy()}>
      {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
    </button>
    {onEdit && <button type="button" className="icon-btn icon-btn--plain" aria-label="Edit message" title={editBlocked ?? 'Edit message'} disabled={!!editBlocked} onClick={onEdit}>
      <Pencil size={14} aria-hidden />
    </button>}
    <span role="status" className="sr-only">{copied ? 'Copied' : ''}</span>
  </div>;
}

/**
 * Inline editor for a sent owner message. Enter saves, Shift+Enter adds a line, Esc cancels. Saving replaces the
 * message and drops everything after it, so the bots answer again from here. Save stays off until the text the bots
 * would receive differs from the message's own (hyperBotsSameEdit: trailing spaces, an email's casing in a mention or
 * another credential in place of a removed one are no change), so an unchanged message is never answered a second time.
 */
export function HyperBotMessageEditor({ initial, draft: text, onDraft, blocked, notice, onSave, onCancel }: {
  /** The message's own text. */
  initial: string;
  /** The draft, kept by the caller (HyperBotsOutbox.editing) so a remount never loses it. */
  draft: string;
  onDraft: (text: string) => void;
  /** Why saving is unavailable now (a bot is still answering, a send is in flight). */
  blocked?: string;
  /** Why the last save was refused (the chat changed); the draft stays so it can be saved again. */
  notice?: string;
  onSave: (text: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = Math.min(element.scrollHeight, 320) + 'px';
  }, [text]);
  const unchanged = hyperBotsSameEdit(initial, text);
  const disabled = saving || !!blocked || !text.trim() || unchanged;
  const save = async () => {
    if (disabled) return;
    setSaving(true);
    try { if (await onSave(text)) return; } finally { setSaving(false); }
  };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Keys that confirm or cancel an IME composition belong to the input method, not to the editor.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      // A save in flight still commits, so the editor stays open until it settles.
      if (!saving) onCancel();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void save(); }
  };
  return <div className="hb-msg-editor">
    <textarea ref={area} dir="auto" className="hb-msg-editor__input" aria-label="Edit message" value={text} rows={1}
      onChange={event => onDraft(event.target.value)} onKeyDown={keyDown} />
    {notice && !saving && <p className="hb-msg-editor__notice" role="alert">{notice}</p>}
    <p className="hb-msg-editor__hint" role={blocked && !saving ? 'status' : undefined}>{saving ? 'Saving…' : blocked ?? 'Saving replaces this message and everything after it. Enter to save · Shift+Enter for a new line · Esc to cancel'}</p>
    <div className="hb-msg-editor__actions">
      <Button variant="ghost" size="sm" disabled={saving} onClick={onCancel}>Cancel</Button>
      <Button size="sm" disabled={disabled} title={blocked ?? (unchanged ? 'Change the message to save it.' : undefined)} onClick={() => void save()}>Save</Button>
    </div>
  </div>;
}
