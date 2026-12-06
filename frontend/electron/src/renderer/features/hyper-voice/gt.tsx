// Compatibility for marked t3code voice messages carried by runtime errors and settings.
import { decodeOptions, mFallback, msg } from 'gt-i18n';
import { tr, useI18nStore, useTr } from '@/i18n';
import english from '@/i18n/areas/HyperVoice.en-US.json';
import type { MFunctionType } from 'gt-i18n/types';
import type { ReactNode } from 'react';

export { msg };

/** gt-react's `T`: translatable JSX. */
export function T({ children }: { children?: ReactNode; id?: string; context?: string }) {
  return <>{children}</>;
}

/** gt-react's `Var`: a value inside `T` that is not translated. */
export function Var({ children }: { children?: ReactNode; name?: string }) {
  return <>{children}</>;
}

const voiceMessageKeys = new Map(Object.entries(english.hyperVoice.messages).map(([key, text]) => [text, `hyperVoice.messages.${key}`]));

function resolveVoiceMessage<T extends string | null | undefined>(translate: typeof tr, message: T, options?: Parameters<MFunctionType>[1]): T extends string ? string : T {
  if (typeof message !== 'string') return mFallback(message, options);
  const encoded = decodeOptions(message);
  const source = typeof encoded?.$_source === 'string' ? encoded.$_source : message;
  const key = voiceMessageKeys.get(source);
  if (!key) return mFallback(message, options);
  const namedArgs: Record<string, string | number> = {};
  for (const [name, value] of Object.entries({ ...encoded, ...options })) {
    if (!name.startsWith('$') && (typeof value === 'string' || typeof value === 'number')) namedArgs[name] = value;
  }
  return translate(key, { namedArgs }) as T extends string ? string : T;
}

export const m: MFunctionType = (message, options) => resolveVoiceMessage(tr, message, options);

/** Resolve marked messages without changing the English error carried by the runtime. */
export function useMessages(): MFunctionType {
  const { tr } = useTr();
  return (message, options) => resolveVoiceMessage(tr, message, options);
}

/** gt-react's `useLocale`. */
export function useLocale() {
  return useI18nStore(state => state.locale);
}

/** t3code's MessageResolver (apps/web/src/i18n/messages.ts). */
export type MessageResolver = typeof m;
