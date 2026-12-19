import { useTr } from '@/i18n';
import { useEffect, useState } from 'react';
import { useWorkspaceStore } from '@/features/sidebar/stores/workspace-store';
import { resolveHyperProjectForViewId } from '@/features/hyper-project-chat/HyperProjectChatStore';
import { HyperMentionTextarea } from './HyperMentionInput';
import { HyperPeoplePicker } from './HyperPeoplePicker';
import { hyperMentionPeople } from './hyperMentions';
import { hyperIsPeopleField } from './HyperPeopleProperty';
import type { HyperField } from '../hyper-database/HyperDatabaseTypes';
import type { HyperDatabaseController } from '../hyper-database/HyperDatabaseController';

export function HyperPeopleTextProperty({ controller, rowId, field, value, disabled }: { controller: HyperDatabaseController; rowId: string; field: HyperField; value: string; disabled?: boolean }) {
  const { tr } = useTr();
  const [draft, setDraft] = useState(value), [error, setError] = useState('');
  const [project, setProject] = useState<{ projectId: string; projectName: string } | null>(null);
  const workspaceId = useWorkspaceStore((s) => s.currentWorkspace?.workspaceId ?? '');

  useEffect(() => { setDraft(value); }, [value]);

  useEffect(() => {
    if (!hyperIsPeopleField(field.proto)) return;
    let alive = true;
    void resolveHyperProjectForViewId(controller.viewId).then(found => {
      if (alive) setProject(found);
    });
    return () => { alive = false; };
  }, [controller.viewId, field.proto]);

  const broadcastAssigned = (nextText: string) => {
    const api = typeof window !== 'undefined' ? window.hypertask?.hyperProjects : undefined;
    if (!api?.broadcastKanbanUpdate || !workspaceId) return;
    const primary = controller.state.fields.find(f => f.isPrimary);
    const taskTitle = (primary ? controller.state.cells[rowId]?.[primary.id]?.display : '') || tr('hyperDatabase.untitled');
    const assignees = hyperMentionPeople(nextText).map(p => ({ name: p.name, email: p.email }));
    void (async () => {
      const target = project ?? (await resolveHyperProjectForViewId(controller.viewId));
      if (!target) return;
      await api.broadcastKanbanUpdate(
        workspaceId,
        target.projectId,
        {
          clientRequestId: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `kb-${Date.now()}`,
          viewId: controller.viewId,
          rowId,
          taskTitle,
          kind: 'assigned',
          assignees,
          postToChat: true,
        },
        target.projectName || undefined,
      );
    })().catch(() => {});
  };

  const save = async (next: string) => {
    setError('');
    try {
      await controller.updateCell(rowId, field.id, { kind: 'text', text: next });
    } catch {
      setError(tr('hyperPeople.textProperty.saveFailed', { namedArgs: { name: `\u2068${field.name}\u2069` } }));
    }
  };

  return <div className="min-w-0 w-full">
    {hyperIsPeopleField(field.proto)
      ? <HyperPeoplePicker
          label={field.name}
          value={draft}
          disabled={disabled}
          workspaceId={workspaceId || undefined}
          projectId={project?.projectId}
          onChange={async next => {
            await controller.updateCell(rowId, field.id, { kind: 'text', text: next });
            setDraft(next);
            broadcastAssigned(next);
          }}
        />
      : <HyperMentionTextarea aria-label={field.name} className="min-h-8 border-0 px-2 py-1 shadow-none" placeholder={tr('hyperPeople.textProperty.empty')} value={draft} disabled={disabled} onChange={event => setDraft(event.target.value)} onBlur={() => { if (draft !== value) void save(draft); }} />}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </div>;
}
