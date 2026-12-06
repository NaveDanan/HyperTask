import { plural, tr as translateNow, useI18nStore, useTr } from '@/i18n';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
export type HyperOutlookSendKind = 'invite' | 'update' | 'cancel' | 'response';
const people = (count: number) => plural('hyperOutlook.sendConfirm.attendees', count, {
  namedArgs: { count: new Intl.NumberFormat(useI18nStore.getState().locale).format(count) },
});
export function hyperOutlookSendCopy(kind: HyperOutlookSendKind, count: number) {
  if (kind === 'invite') return { title: translateNow('hyperOutlook.sendConfirm.sendInvitationToValue', { namedArgs: { value: String(people(count)) } }), description: translateNow('hyperOutlook.sendConfirm.outlookWillEmailTheMeetingInvitation'), action: translateNow('hyperOutlook.sendConfirm.send') };
  if (kind === 'cancel') return { title: translateNow('hyperOutlook.sendConfirm.cancelMeetingForValue', { namedArgs: { value: String(people(count)) } }), description: translateNow('hyperOutlook.sendConfirm.outlookWillEmailACancellationAnd'), action: translateNow('hyperOutlook.sendConfirm.sendCancellation') };
  if (kind === 'response') return { title: translateNow('hyperOutlook.sendConfirm.sendResponseToTheOrganizer'), description: translateNow('hyperOutlook.sendConfirm.outlookWillEmailYourResponse'), action: translateNow('hyperOutlook.sendConfirm.send') };
  return { title: translateNow('hyperOutlook.sendConfirm.sendUpdateToValue', { namedArgs: { value: String(people(count)) } }), description: translateNow('hyperOutlook.sendConfirm.outlookWillEmailTheChangeCancel'), action: translateNow('hyperOutlook.sendConfirm.sendUpdate') };
}
export function HyperOutlookSendConfirm({ count, kind, onConfirm, onCancel }: { count: number; kind: HyperOutlookSendKind; onConfirm: () => void; onCancel: () => void }) {
  const { tr } = useTr();
  const cancel = useRef<HTMLButtonElement>(null), copy = hyperOutlookSendCopy(kind, count);
  return <Dialog open onOpenChange={open => { if (!open) onCancel(); }}><DialogContent className="rounded-xl shadow-xl sm:max-w-md" initialFocus={cancel} showCloseButton={false}>
    <DialogHeader><DialogTitle>{copy.title}</DialogTitle><DialogDescription>{copy.description}</DialogDescription></DialogHeader>
    <DialogFooter><Button ref={cancel} variant="outline" onClick={onCancel}>{tr('button.cancel')}</Button><Button variant={kind === 'cancel' ? 'destructive' : 'default'} onClick={onConfirm}>{copy.action}</Button></DialogFooter>
  </DialogContent></Dialog>;
}
export function useHyperOutlookSendConfirm() {
  const [request, setRequest] = useState<{ count: number; kind: HyperOutlookSendKind } | null>(null);
  const pending = useRef<((value: boolean) => void) | null>(null);
  useEffect(() => () => { pending.current?.(false); pending.current = null; }, []);
  const settle = (value: boolean) => { const resolve = pending.current; pending.current = null; setRequest(null); resolve?.(value); };
  const confirm = (count: number, kind: HyperOutlookSendKind = 'update') => new Promise<boolean>(resolve => { pending.current?.(false); pending.current = resolve; setRequest({ count, kind }); });
  return { confirm, dialog: request === null ? null : <HyperOutlookSendConfirm count={request.count} kind={request.kind} onConfirm={() => settle(true)} onCancel={() => settle(false)} /> };
}
