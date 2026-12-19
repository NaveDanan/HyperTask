import { useMemo, useState, type JSX } from 'react';
import { Users } from 'lucide-react';
import { hyperAggregateProjects } from '@shared/HyperGeneralAggregation';
import { Badge } from '@/components/reui/badge';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useHyperGeneralProjectViews } from '@/features/hyper-home/useHyperGeneralProjectViews';
import { useWorkspaceStore } from '@/features/sidebar/stores/workspace-store';
import { useTr } from '@/i18n';
import { HyperContactsView } from './HyperContactsView';

const ALL_PROJECTS_VALUE = '__all__';

export function HyperContactsPage(): JSX.Element {
  const { tr } = useTr();
  const workspaceId = useWorkspaceStore((s) => s.currentWorkspace?.workspaceId) ?? '';
  const allViews = useHyperGeneralProjectViews(Boolean(workspaceId), workspaceId);
  const projects = useMemo(() => hyperAggregateProjects(allViews), [allViews]);

  const [selectedProjectId, setSelectedProjectId] = useState<string>(ALL_PROJECTS_VALUE);
  const [count, setCount] = useState<number | null>(null);

  const selectedProject = useMemo(
    () =>
      selectedProjectId === ALL_PROJECTS_VALUE
        ? undefined
        : projects.find((project) => project.id === selectedProjectId),
    [projects, selectedProjectId],
  );

  // Fall back to All Contacts if the selected project disappears.
  const activeProjectId = selectedProject?.id;

  if (!workspaceId) {
    return (
      <div className="flex h-full items-center justify-center bg-background p-6">
        <Empty className="max-w-md border border-border bg-card">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Users className="size-5" />
            </EmptyMedia>
            <EmptyTitle>{tr('hyperContacts.page.noWorkspaceTitle')}</EmptyTitle>
            <EmptyDescription>{tr('hyperContacts.page.noWorkspaceDescription')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <h1 className="truncate text-lg font-semibold tracking-tight text-foreground">
            {tr('hyperContacts.page.title')}
          </h1>
          {count !== null && (
            <Badge variant="secondary" size="sm" radius="full" className="tabular-nums">
              {count}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Select
            value={activeProjectId ?? ALL_PROJECTS_VALUE}
            onValueChange={(value) => {
              if (value) setSelectedProjectId(value);
            }}
          >
            <SelectTrigger
              size="sm"
              className="min-w-44"
              aria-label={tr('hyperContacts.page.filterByProject')}
            >
              <SelectValue>
                {selectedProject
                  ? selectedProject.name || selectedProject.id
                  : tr('hyperContacts.page.allContacts')}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value={ALL_PROJECTS_VALUE}>{tr('hyperContacts.page.allContacts')}</SelectItem>
              {projects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  <span dir="auto">{project.name || project.id}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </header>

      <div className="min-h-0 flex-1">
        <HyperContactsView
          workspaceId={workspaceId}
          projectId={activeProjectId}
          projectName={selectedProject?.name}
          onCountChange={setCount}
        />
      </div>
    </div>
  );
}
