import { useEffect, useState } from 'react';
import { type HyperOpenBotServiceAction, type HyperOpenBotServiceState } from '@shared/HyperOpenBotService';
import { Button } from '@/components/ui/button';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useTr } from '@/i18n';
const INITIAL: HyperOpenBotServiceState = { backend: 'mmems-personal', phase: 'idle', ready: false, problem: 'services_stopped', checks: [], autoStart: true, checkedAt: null };
export function useHyperOpenBotService() {
  const { tr } = useTr();
  const [state, setState] = useState(INITIAL);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let current = true, version = 0;
    const api = window.hypertask.hyperOpenBot.service;
    const release = api.onState(next => { if (current) { version++; setState(next); setError(undefined); } });
    const request = version;
    void api.state()
      .then(next => { if (current && request === version) { setState(next); setError(undefined); } })
      .catch(() => { if (current && request === version) setError(tr('hyperOpenBot.services.statusUnavailable')); });
    return () => { current = false; release(); };
  }, []);
  return { state, error };
}
export function HyperServiceStatus({ state, error }: { state: HyperOpenBotServiceState; error?: string }) {
  const { tr } = useTr();
  const [expanded, setExpanded] = useState(false);
  const [confirm, setConfirm] = useState<'stop' | 'restart'>();
  const [failure, setFailure] = useState<string>();
  const [pending, setPending] = useState(false);
  const busy = pending || state.phase !== 'idle';
  const checking = !error && !state.checkedAt && state.problem === 'services_stopped';
  async function run(action: HyperOpenBotServiceAction) {
    if (busy) return;
    setPending(true); setFailure(undefined); setConfirm(undefined);
    try { await window.hypertask.hyperOpenBot.service.run(action); }
    catch { setFailure(tr('hyperOpenBot.services.operationFailed')); }
    finally { setPending(false); }
  }
  return <section aria-label={tr('hyperOpenBot.services.openBotServiceStatus')} className="shrink-0 border-b border-border bg-background px-4 py-2 text-sm">
    <div className="flex flex-wrap items-center gap-2"><span role="status" className={state.ready ? 'text-muted-foreground' : 'text-warning'}>{state.phase !== 'idle' ? tr('hyperOpenBot.services.servicePhase', { namedArgs: { phase: tr(`hyperOpenBot.services.phase.${state.phase}`) } }) : state.ready ? tr('hyperOpenBot.services.openBotReadyMMEMSBackend') : checking ? tr('hyperOpenBot.services.checkingOpenBotServices') : state.problem === 'unsupported' ? tr('hyperOpenBot.services.openBotUnavailableOnThisPlatform') : tr('hyperOpenBot.services.openBotConnectionNeedsAttention')}</span>
      <Button variant="ghost" size="sm" className="ms-auto" aria-expanded={expanded || !state.ready} onClick={() => setExpanded(value => !value)}>{tr('hyperOpenBot.services.aIServices')}</Button></div>
    {(expanded || !state.ready) && <div className="mt-2 space-y-3">
      <p>{state.phase !== 'idle' ? tr('hyperOpenBot.services.workingHelp') : checking ? tr('hyperOpenBot.services.checkingHelp') : tr(`hyperOpenBot.services.problem.${state.problem}`)}</p>
      <p className="text-xs text-muted-foreground">{tr('hyperOpenBot.services.backendHelp')}</p>
      {state.checks.length > 0 && <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">{state.checks.map(check => <div key={check.id} className="flex gap-1"><dt className="capitalize">{tr(`hyperOpenBot.services.check.${check.id}`)}</dt><dd>{tr(`hyperOpenBot.services.check.${check.state}`)}</dd></div>)}</dl>}
      <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={busy} onClick={() => void run('check')}>{tr('hyperOpenBot.services.checkAIReadiness')}</Button>
        {!state.ready && <Button size="sm" disabled={busy || ['unsupported', 'signed_out', 'profile_required'].includes(state.problem)} onClick={() => void run('start')}>{tr('hyperOpenBot.services.startAIServices')}</Button>}
        <Button variant="outline" size="sm" disabled={busy || !state.checks.some(check => check.id === 'deployment' && check.state !== 'missing' && check.state !== 'unknown')} onClick={() => setConfirm('restart')}>{tr('hyperOpenBot.services.restartAIServices')}</Button>
        <Button variant="outline" size="sm" disabled={busy || !state.checks.some(check => (check.id === 'deployment' && check.state === 'ready') || (['server', 'worker', 'computer', 'harness', 'postgres'].includes(check.id) && ['ready', 'unhealthy'].includes(check.state)))} onClick={() => setConfirm('stop')}>{tr('hyperOpenBot.services.stopAIServices')}</Button></div>
      <AlertDialog open={!!confirm} onOpenChange={open => { if (!open) setConfirm(undefined); }}>
        {confirm && <AlertDialogContent><AlertDialogHeader>
          <AlertDialogTitle>{confirm === 'stop' ? tr('hyperOpenBot.services.stopManagedAIServices') : tr('hyperOpenBot.services.restartManagedAIServices')}</AlertDialogTitle>
          <AlertDialogDescription>{confirm === 'stop' ? tr('hyperOpenBot.services.stop') : tr('hyperOpenBot.services.restart')}{' ' + tr('hyperOpenBot.services.confirmHelp')}</AlertDialogDescription>
        </AlertDialogHeader><AlertDialogFooter>
          <AlertDialogCancel>{tr('hyperOpenBot.browser.cancel')}</AlertDialogCancel><AlertDialogAction disabled={busy} onClick={() => void run(confirm)}>{confirm === 'stop' ? tr('hyperOpenBot.services.confirmStop') : tr('hyperOpenBot.services.confirmRestart')}</AlertDialogAction>
        </AlertDialogFooter></AlertDialogContent>}
      </AlertDialog>
    </div>}
    {(error || failure) && <p role="alert" className="mt-2 text-sm text-destructive">{error || failure}</p>}
  </section>;
}
