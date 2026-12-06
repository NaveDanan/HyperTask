// Command palette entries for Task Hub (spec D9.1): "Task Hub: Do this first", "Task Hub: Triage" and
// "Prep: <next meeting>". They only navigate; none of them changes a task.
import { useEffect, useMemo } from 'react';
import { useHyperHubBriefRequest } from './brief/useHyperHubBriefRequest';
import { hyperOpenTaskHub } from './HyperTaskHubNavigation';
import { hyperSelectMeetings, hyperSelectToday } from './state/HyperTaskHubSelectors';
import { useHyperTaskHub } from './state/useHyperTaskHub';
import { useTr } from '@/i18n';

export interface HyperTaskHubCommand {
  id: 'do-first' | 'triage' | 'prep';
  label: string;
  detail?: string;
  run: () => void;
}

const hyperCommandWords = ['task hub', 'do this first', 'triage', 'prep', 'meeting', 'focus'];

/** The Task Hub commands to show for a palette query; all of them when the query is empty. */
export function useHyperTaskHubCommands(query: string | null | undefined): HyperTaskHubCommand[] {
  const { tr } = useTr();
  const snapshot = useHyperTaskHub(s => s.snapshot);
  useEffect(() => { if (!useHyperTaskHub.getState().snapshot) void useHyperTaskHub.getState().load(); }, []);
  const { ready, today, triage, meeting } = useMemo(() => {
    const ready = !!snapshot?.settings.setupComplete;
    const today = snapshot && ready ? hyperSelectToday(snapshot) : null;
    const triage = snapshot?.tasks.filter(task => task.state === 'review').length ?? 0;
    const now = Date.now();
    const meeting = snapshot && ready ? hyperSelectMeetings(snapshot, { now: { kind: 'instant', iso: new Date(now).toISOString() } })
      .find(item => Date.parse(item.agendaItem.interval.start.iso) > now) ?? null : null;
    return { ready, today, triage, meeting };
  }, [snapshot]);
  const commands: HyperTaskHubCommand[] = [
      { id: 'do-first', label: tr('hyperTaskHub.page.focusCommand'), detail: today?.recommendation?.task.title ?? (ready ? undefined : tr('hyperTaskHub.page.setUpTaskHub')), run: () => hyperOpenTaskHub('focus') },
      { id: 'triage', label: tr('hyperTaskHub.page.triageCommand'), detail: triage ? tr('hyperTaskHub.board.triageCount', { namedArgs: { count: triage } }) : undefined, run: () => hyperOpenTaskHub('board') },
    ];
    if (meeting && !meeting.agendaItem.private) {
      commands.push({ id: 'prep', label: tr('hyperTaskHub.page.prepareCommand', { namedArgs: { meeting: meeting.agendaItem.title ?? tr('hyperTaskHub.page.nextMeeting') } }), run: () => { useHyperHubBriefRequest.getState().open(meeting.agendaItem.id); hyperOpenTaskHub(); } });
    }
  const needle = query?.trim().toLocaleLowerCase() ?? '';
  if (!needle) return commands;
  // Show the commands for Task Hub words, and Prep when the meeting's name matches.
  return commands.filter(command => command.label.toLocaleLowerCase().includes(needle) || (needle.length >= 3 && hyperCommandWords.some(word => word.startsWith(needle))));
}
