import { tr as translate, useTr } from '@/i18n';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';

export function HyperCalendarDeleteDialog({ open, onOpenChange, onDelete, busy, description = translate('hyperDatabase.deleteEventHint') }: { open: boolean; onOpenChange: (open: boolean) => void; onDelete: () => void; busy: boolean; description?: string }) {
  const { tr } = useTr();
  return <AlertDialog open={open} onOpenChange={next => { if (!busy) onOpenChange(next); }}>
    <AlertDialogContent className="rounded-xl shadow-xl">
      <AlertDialogHeader><AlertDialogTitle>{tr('hyperDatabase.deleteEvent')}</AlertDialogTitle><AlertDialogDescription>{description}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel disabled={busy}>{tr('hyperDatabase.cancel')}</AlertDialogCancel><AlertDialogAction variant="destructive" disabled={busy} onClick={onDelete}>{busy ? tr('hyperDatabase.deleting') : tr('hyperDatabase.delete')}</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
