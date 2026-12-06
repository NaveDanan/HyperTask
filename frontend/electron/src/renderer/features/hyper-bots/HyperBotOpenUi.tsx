import { useTr } from '@/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDirection } from '@base-ui/react/direction-provider';
import { BuiltinActionType } from '@openuidev/react-lang';
import {
  HyperBotOpenUiActionSchema,
  hyperOpenUiStringLiterals,
  type HyperBotOpenUiAction,
  type HyperBotOpenUiValue,
} from '@shared/HyperOpenUiSpec';
import type { HyperBotsApi } from '@shared/HyperBots';
import { HyperOpenUi, type HyperOpenUiActionEvent } from '@/features/hyper-openui';
import { textDirection } from '@/lib/HyperTextDirection';

type Props = {
  roomId: string;
  messageId: string;
  code: string;
  onAction?: HyperBotsApi['act'];
};

function toScalar(value: unknown): string | number | boolean | null | undefined {
  if (typeof value === 'string' || typeof value === 'boolean' || value === null) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return undefined;
}

function toOpenUiValue(value: unknown): HyperBotOpenUiValue | undefined {
  const scalar = toScalar(value);
  if (scalar !== undefined) return scalar;
  if (Array.isArray(value)) {
    const items: Array<string | number | boolean | null> = [];
    for (const item of value) {
      const s = toScalar(item);
      if (s !== undefined) items.push(s);
    }
    return items;
  }
  return undefined;
}

function normalizeContext(raw: unknown): Record<string, HyperBotOpenUiValue> | undefined {
  if (raw === undefined || raw === null) return undefined;
  const direct = toOpenUiValue(raw);
  if (direct !== undefined) return { value: direct };
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const out: Record<string, HyperBotOpenUiValue> = {};
    for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
      const normalized = toOpenUiValue(val);
      if (normalized !== undefined) out[key] = normalized;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return undefined;
}

/**
 * The values of the clicked control's own form. OpenUI hands over its whole state snapshot (every form,
 * loose fields and $variables) when there is no form, so nothing is sent outside a form.
 */
function normalizeFormState(
  raw: Record<string, unknown> | undefined,
  formName?: string,
): Record<string, HyperBotOpenUiValue> | undefined {
  if (!raw || typeof raw !== 'object' || !formName) return undefined;
  const form = raw[formName];
  if (!form || typeof form !== 'object' || Array.isArray(form)) return undefined;
  const out: Record<string, HyperBotOpenUiValue> = {};
  for (const [key, entry] of Object.entries(form as Record<string, unknown>)) {
    if (key.startsWith('$')) continue;
    const unwrapped = entry && typeof entry === 'object' && !Array.isArray(entry) && 'value' in entry
      ? (entry as { value: unknown }).value
      : entry;
    const normalized = toOpenUiValue(unwrapped);
    if (normalized !== undefined) out[key] = normalized;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Converts an OpenUI Renderer ActionEvent into the strictly validated HyperBots IPC action payload. */
export function hyperBotOpenUiBuildAction(event: HyperOpenUiActionEvent) {
  if (event.type !== BuiltinActionType.ContinueConversation) return null;
  const label = (event.humanFriendlyMessage || '').trim() || 'Interactive reply';
  const context = normalizeContext(event.params?.context);
  const formState = normalizeFormState(event.formState, event.formName);
  return HyperBotOpenUiActionSchema.safeParse({
    type: 'continue_conversation',
    label,
    ...(event.sourceStatementId ? { sourceStatementId: event.sourceStatementId } : {}),
    ...(event.formName ? { formName: event.formName } : {}),
    ...(context ? { context } : {}),
    ...(formState ? { formState } : {}),
  });
}

export function HyperBotOpenUi({ roomId, messageId, code, onAction }: Props) {
  const { tr } = useTr();
  const chatDirection = useDirection();
  const direction = useMemo(() => textDirection(hyperOpenUiStringLiterals(code).join('\n')), [code]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const retry = useRef(new Map<string, string>());
  // Steps of one click arrive synchronously; they are sent in order. A click while sending is ignored.
  const batch = useRef<HyperBotOpenUiAction[] | null>(null);
  const active = useRef(false);
  const mounted = useRef(true);
  const onActionRef = useRef(onAction);
  useEffect(() => { onActionRef.current = onAction; }, [onAction]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const send = useCallback(async (actions: HyperBotOpenUiAction[]) => {
    const submit = onActionRef.current;
    if (!submit) return;
    active.current = true;
    setSending(true);
    setError(undefined);
    try {
      // Retrying a click reuses each step's id, so steps that already went through are not sent twice.
      const keys = actions.map(action => JSON.stringify(action));
      for (const [index, action] of actions.entries()) {
        const key = keys[index]!;
        const clientMessageId = retry.current.get(key) ?? crypto.randomUUID();
        retry.current.set(key, clientMessageId);
        const result = await submit({ roomId, messageId, clientMessageId, action });
        if (!result.ok) {
          if (mounted.current) setError(result.message);
          return;
        }
      }
      for (const key of keys) retry.current.delete(key);
    } catch {
      if (mounted.current) setError('hyperBots.openUi.sendErrorRetry');
    } finally {
      active.current = false;
      if (mounted.current) setSending(false);
    }
  }, [roomId, messageId]);

  const handleAction = useCallback((event: HyperOpenUiActionEvent) => {
    if (!onActionRef.current || active.current) return;
    const parsed = hyperBotOpenUiBuildAction(event);
    if (!parsed) return;
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'hyperBots.openUi.sendError');
      return;
    }
    if (batch.current) {
      batch.current.push(parsed.data);
      return;
    }
    const actions = [parsed.data];
    batch.current = actions;
    queueMicrotask(() => {
      batch.current = null;
      void send(actions);
    });
  }, [send]);

  if (!code.trim()) return null;

  return (
    <div className="hyper-bot-openui" aria-busy={sending}>
      <div className="hyper-bot-openui__surface" inert={!onAction}>
        <HyperOpenUi
          code={code}
          surface="chat"
          direction={direction === 'rtl' ? direction : chatDirection}
          onAction={handleAction}
        />
      </div>
      {sending && <p className="hyper-bot-openui__status" role="status">{tr('hyperBots.openUi.sending')}</p>}
      {error && <p className="hyper-bot-openui__status is-error" dir="auto" role="alert">{tr(error)}</p>}
    </div>
  );
}
