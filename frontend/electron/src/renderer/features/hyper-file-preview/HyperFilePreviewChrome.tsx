// Ported from t3code (apps/web/src/components/files/fileSurfaceChrome.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import type { ReactNode } from 'react';
import { useTr } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Toggle } from '@/components/ui/toggle';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/** One icon action in a preview header or toolbar: a button, or a toggle when `pressed` is given. */
export function HyperFilePreviewAction(props: {
  readonly label: string;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  const pressed = props.pressed;
  const control = pressed === undefined
    ? <Button type="button" className="shrink-0" disabled={props.disabled ?? false} onClick={props.onPress} aria-label={props.label} variant="ghost" size="icon-sm" />
    : <Toggle className="shrink-0" pressed={pressed} disabled={props.disabled ?? false} onPressedChange={props.onPress} aria-label={props.label} variant="default" size="sm" />;
  return <Tooltip>
    <TooltipTrigger render={control}>{props.children}</TooltipTrigger>
    <TooltipContent>{props.label}</TooltipContent>
  </Tooltip>;
}

export function HyperFilePreviewNotice(props: { readonly children: ReactNode }) {
  return <div role="status" className="hfp-notice">{props.children}</div>;
}

export function HyperFilePreviewLoading(props: { readonly className?: string }) {
  const { tr } = useTr();
  return <div role="status" aria-label={tr('hyperBots.preview.loading')} className={cn('hfp-center text-muted-foreground', props.className)}>
    <Spinner className="size-6" />
  </div>;
}

export function HyperFilePreviewFailure(props: { readonly message: string; readonly onRetry?: () => void; readonly children?: ReactNode }) {
  const { tr } = useTr();
  return <div role="alert" className="hfp-center hfp-failure">
    <p className="text-destructive" dir="auto">{props.message}</p>
    {props.children}
    {props.onRetry && <button type="button" onClick={props.onRetry} className="hfp-retry">{tr('hyperBots.preview.retry')}</button>}
  </div>;
}
