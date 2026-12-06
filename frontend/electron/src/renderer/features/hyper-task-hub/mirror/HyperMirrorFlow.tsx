// Add to Hyper-Kanban (M5 E7). An explicit, previewed copy of one task's title and link into the shared board.
// The current core cannot delete conditionally, so there is no Undo: the toast offers Open instead.
import { useEffect, useRef, useState } from 'react';
import { SquareKanban } from 'lucide-react';
import { toast } from 'sonner';
import { create } from 'zustand';
import type { HyperHubMirrorPreview, HyperHubRejectCode, HyperHubTaskView } from '@shared/HyperTaskHub';
import { Alert, AlertTitle } from '@/components/reui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { useHyperTaskHub } from '../state/useHyperTaskHub';
import { useTr } from '@/i18n';

const hyperMirrorErrors: Record<HyperHubRejectCode, string> = {
  'scope-changed': 'hyperTaskHub.mirror.scopeChanged',
  'revision-conflict': 'hyperTaskHub.page.revisionConflict',
  unavailable: 'hyperTaskHub.mirror.unavailable',
  'access-denied': 'hyperTaskHub.mirror.accessDenied',
  invalid: 'hyperTaskHub.mirror.invalid',
};

interface HyperMirrorRequestStore {
  task: HyperHubTaskView | null;
  key: number;
  open: (task: HyperHubTaskView) => void;
  close: () => void;
}
export const useHyperMirrorRequest = create<HyperMirrorRequestStore>(set => ({
  task: null, key: 0,
  open: task => set(state => ({ task, key: state.key + 1 })),
  close: () => set({ task: null }),
}));

function HyperMirrorRow({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="flex min-w-0 items-baseline gap-3 px-3 py-2">
    <dt className="w-20 shrink-0 text-xs text-muted-foreground">{label}</dt>
    <dd className="min-w-0 flex-1 text-sm">{children}</dd>
  </div>;
}

export function HyperMirrorController({ onOpenHandle }: { onOpenHandle: (handle: string) => void }) {
  const { tr } = useTr();
  const task = useHyperMirrorRequest(s => s.task);
  const key = useHyperMirrorRequest(s => s.key);
  const close = useHyperMirrorRequest(s => s.close);
  const [preview, setPreview] = useState<HyperHubMirrorPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!task) return;
    const snapshot = useHyperTaskHub.getState().snapshot;
    setPreview(null); setError(null); setApplying(false);
    if (!snapshot) { setError(tr(hyperMirrorErrors.unavailable)); return; }
    let current = true;
    void useHyperTaskHub.getState().previewMirror({ scopeGeneration: snapshot.scopeGeneration, expectedRevision: snapshot.revision, taskId: task.id }).then(result => {
      if (!current) return;
      if (result.ok) setPreview(result.preview); else setError(tr(hyperMirrorErrors[result.code]));
    });
    return () => { current = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!task) return null;
  const apply = async () => {
    if (!preview) return;
    setApplying(true);
    const result = await useHyperTaskHub.getState().applyMirror({ token: preview.token });
    setApplying(false);
    if (!result.ok) { setError(tr(hyperMirrorErrors[result.code])); setPreview(null); return; }
    close();
    toast(tr('hyperTaskHub.mirror.addedToHyperKanban'), { action: { label: tr('hyperTaskHub.board.open'), onClick: () => onOpenHandle(result.handle) } });
  };

  return <Dialog open onOpenChange={open => { if (!open && !applying) close(); }}>
    <DialogContent data-hyper-mirror className="grid-cols-[minmax(0,1fr)] sm:max-w-md" initialFocus={cancelRef}>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><SquareKanban className="size-4 text-muted-foreground" />{tr('hyperTaskHub.mirror.confirmTitle')}</DialogTitle>
        <DialogDescription>{tr('hyperTaskHub.mirror.mirrorDescription')}</DialogDescription>
      </DialogHeader>
      {error ? <Alert variant="warning"><AlertTitle>{error}</AlertTitle></Alert>
        : !preview ? <div aria-busy="true" className="flex flex-col gap-2"><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-full" /></div>
        : <dl className="flex min-w-0 flex-col divide-y rounded-lg border">
          <HyperMirrorRow label={tr('hyperTaskHub.page.board')}><bdi>{preview.destination}</bdi></HyperMirrorRow>
          <HyperMirrorRow label={tr('hyperTaskHub.mirror.visibleTo')}><bdi>{preview.audience}</bdi></HyperMirrorRow>
          <HyperMirrorRow label={tr('hyperTaskHub.mirror.title')}><bdi dir="auto">{preview.title}</bdi></HyperMirrorRow>
          <HyperMirrorRow label={tr('hyperTaskHub.mirror.link')}><span className="block font-mono text-xs break-all text-muted-foreground" dir="ltr">{preview.link}</span></HyperMirrorRow>
        </dl>}
      <DialogFooter>
        <Button ref={cancelRef} variant="outline" disabled={applying} onClick={close}>{tr('hyperTaskHub.brief.cancel')}</Button>
        <Button disabled={!preview || applying} onClick={() => void apply()}>{applying && <Spinner className="size-3.5" />}{tr('hyperTaskHub.mirror.addToHyperKanban')}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
