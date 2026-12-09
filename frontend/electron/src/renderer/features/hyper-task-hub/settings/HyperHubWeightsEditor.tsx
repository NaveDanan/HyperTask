// Ranking weights with a live preview (M5 E5). The draft is ranked by main over one frozen input; nothing is
// saved until Save. The diff (Sol's hyperPreviewWeights) shows which tasks move and by how much.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Minus, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { HYPER_HUB_WEIGHT_PRESETS, type HyperHubSignal, type HyperHubWeights, type HyperHubWeightsDiff } from '@shared/HyperTaskHub';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Slider } from '@/components/ui/slider';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { useHyperTaskHub } from '../state/useHyperTaskHub';
import { useTr } from '@/i18n';

const hyperHubSignals: { signal: HyperHubSignal; label: string; description: string }[] = [
  { signal: 'slack', label: 'hyperTaskHub.weights.deadlineSlack', description: 'hyperTaskHub.weights.slackHelp' },
  { signal: 'importance', label: 'hyperTaskHub.weights.importance', description: 'hyperTaskHub.weights.importanceHelp' },
  { signal: 'unblocking', label: 'hyperTaskHub.weights.unblockingOthers', description: 'hyperTaskHub.weights.unblockingHelp' },
  { signal: 'age', label: 'hyperTaskHub.weights.age', description: 'hyperTaskHub.weights.ageHelp' },
];
const hyperHubPresetLabels: Record<typeof HYPER_HUB_WEIGHT_PRESETS[number]['id'], string> = {
  balanced: 'hyperTaskHub.weights.balanced', deadlines: 'hyperTaskHub.weights.deadlineFirst', unblock: 'hyperTaskHub.weights.unblockOthers',
};
export const hyperHubWeightPresets: { id: string; label: string; weights: HyperHubWeights }[] =
  HYPER_HUB_WEIGHT_PRESETS.map(preset => ({ id: preset.id, label: hyperHubPresetLabels[preset.id], weights: preset.weights }));
const hyperHubDefaultWeights = hyperHubWeightPresets[0].weights;
const sameWeights = (a: HyperHubWeights, b: HyperHubWeights) => hyperHubSignals.every(({ signal }) => a[signal] === b[signal]);

function HyperMove({ from, to }: { from: number; to: number }) {
  const { tr } = useTr();
  const delta = from - to;
  if (!delta) return <span className="inline-flex w-10 items-center justify-end text-muted-foreground" aria-label={tr('hyperTaskHub.weights.noChange')}><Minus className="size-3" /></span>;
  const up = delta > 0;
  return <span className={cn('inline-flex w-10 items-center justify-end gap-0.5 tabular-nums', up ? 'text-success-foreground dark:text-success' : 'text-muted-foreground')} aria-label={up ? tr('hyperTaskHub.weights.rankUp', { namedArgs: { count: delta } }) : tr('hyperTaskHub.weights.rankDown', { namedArgs: { count: -delta } })}>
    {up ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}{Math.abs(delta)}
  </span>;
}

export function HyperHubWeightsEditor() {
  const { tr, plural } = useTr();
  const snapshot = useHyperTaskHub(s => s.snapshot);
  const saved = snapshot?.settings.weights ?? hyperHubDefaultWeights;
  const [draft, setDraft] = useState<HyperHubWeights>(saved);
  const [diff, setDiff] = useState<HyperHubWeightsDiff | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const seq = useRef(0);
  const savedKey = hyperHubSignals.map(({ signal }) => saved[signal]).join('/');

  // A new saved value (after Save, or from another window) resets the draft.
  useEffect(() => { setDraft(saved); }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = hyperHubSignals.reduce((sum, { signal }) => sum + draft[signal], 0);
  const valid = total > 0 && hyperHubSignals.every(({ signal }) => Number.isFinite(draft[signal]) && draft[signal] >= 0);
  const changed = !sameWeights(draft, saved);
  const preset = hyperHubWeightPresets.find(item => sameWeights(item.weights, draft))?.id ?? '';

  // Debounced preview (150 ms). An invalid draft keeps the last valid preview.
  useEffect(() => {
    if (!snapshot || !valid) return;
    if (!changed) { setDiff(null); return; }
    const request = ++seq.current;
    setPreviewing(true);
    const timer = setTimeout(() => {
      void useHyperTaskHub.getState().previewWeights({ scopeGeneration: snapshot.scopeGeneration, expectedRevision: snapshot.revision, seq: request, draft }).then(result => {
        if (request !== seq.current) return;
        setPreviewing(false);
        if (result.ok) setDiff(result.diff);
      });
    }, 150);
    return () => clearTimeout(timer);
  }, [draft, snapshot, valid, changed]);

  const titles = useMemo(() => new Map((snapshot?.tasks ?? []).map(task => [task.id, task.title])), [snapshot]);
  const save = async () => {
    if (!snapshot || !valid || !changed) return;
    setSaving(true);
    try {
      const result = await useHyperTaskHub.getState().saveWeights({ scopeGeneration: snapshot.scopeGeneration, expectedRevision: snapshot.revision, weights: draft });
      if ('ok' in result && !result.ok) toast.error(result.code === 'revision-conflict' || result.code === 'scope-changed' ? tr('hyperTaskHub.weights.changedDuringEdit') : tr('hyperTaskHub.weights.saveFailed'));
      else toast(tr('hyperTaskHub.weights.rankingWeightsSaved'));
    } finally { setSaving(false); }
  };

  return <div className="flex flex-col gap-4">
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup aria-label={tr('hyperTaskHub.weights.weightPresets')} variant="outline" size="sm" className="max-w-full flex-wrap" value={preset ? [preset] : []}
        onValueChange={value => { const next = hyperHubWeightPresets.find(item => item.id === value[0]); if (next) setDraft(next.weights); }}>
        {hyperHubWeightPresets.map(item => <ToggleGroupItem key={item.id} value={item.id}>{tr(item.label)}</ToggleGroupItem>)}
      </ToggleGroup>
      <Button variant="ghost" size="sm" className="ms-auto" disabled={sameWeights(draft, hyperHubDefaultWeights)} onClick={() => setDraft(hyperHubDefaultWeights)}><RotateCcw className="size-4" />{tr('hyperTaskHub.weights.reset')}</Button>
    </div>
    {/* A narrow page (small window, open side panel) puts each slider under its label instead of squeezing the label. */}
    <div className="@container flex flex-col divide-y rounded-lg border">
      {hyperHubSignals.map(({ signal, label, description }) => {
        const share = total > 0 ? Math.round(100 * draft[signal] / total) : 0;
        return <div key={signal} data-hyper-weight-row className="grid grid-cols-[minmax(0,1fr)_3.5rem] items-center gap-x-4 gap-y-2 px-4 py-3 @xl:grid-cols-[minmax(0,1fr)_minmax(8rem,14rem)_3.5rem]">
          <div className="col-span-2 min-w-0 @xl:col-span-1">
            <p className="text-sm font-medium">{tr(label)}</p>
            <p className="text-xs text-muted-foreground">{tr(description)}</p>
          </div>
          <Slider className="min-w-0" aria-label={tr(label)} min={0} max={100} step={1} value={[draft[signal]]} onValueChange={value => setDraft(previous => ({ ...previous, [signal]: Array.isArray(value) ? value[0] : value }))} />
          <span className="text-end text-sm tabular-nums" aria-label={tr('hyperTaskHub.weights.percentageOfScore', { namedArgs: { percentage: share } })}>{share}%</span>
        </div>;
      })}
    </div>
    {!valid && <p className="text-xs text-destructive">{tr('hyperTaskHub.weights.nonZero')}</p>}

    <section aria-live="polite" className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{tr('hyperTaskHub.weights.preview')}</span>
        {!changed ? <span>{tr('hyperTaskHub.weights.previewHelp')}</span>
          : previewing && !diff ? <span>{tr('hyperTaskHub.weights.ranking')}</span>
          : diff ? <span>{diff.movedCount === 0 ? tr('hyperTaskHub.weights.noRankChanges') : plural('hyperTaskHub.weights.taskMoves', diff.movedCount)}</span> : null}
      </div>
      {changed && (diff ? <ol className={cn('flex flex-col divide-y rounded-lg border text-sm transition-opacity', previewing && 'opacity-60')}>
        {diff.topTen.map(row => <li key={row.taskId} className="flex items-center gap-3 px-3 py-1.5">
          <span className="w-5 text-end text-xs tabular-nums text-muted-foreground">{row.newPosition}</span>
          <HyperMove from={row.oldPosition} to={row.newPosition} />
          <bdi dir="auto" className="min-w-0 flex-1 truncate">{titles.get(row.taskId) ?? tr('hyperTaskHub.weights.task')}</bdi>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{(row.oldScoreCents / 100).toFixed(1)} → {(row.newScoreCents / 100).toFixed(1)}</span>
        </li>)}
      </ol> : <Skeleton className="h-40 w-full" />)}
    </section>

    <div className="flex items-center justify-end gap-2">
      <Button variant="outline" size="sm" disabled={!changed || saving} onClick={() => setDraft(saved)}>{tr('hyperTaskHub.brief.cancel')}</Button>
      <Button size="sm" disabled={!changed || !valid || saving || !snapshot} onClick={() => void save()}>{saving ? 'Saving…' : tr('hyperTaskHub.weights.saveWeights')}</Button>
    </div>
  </div>;
}
