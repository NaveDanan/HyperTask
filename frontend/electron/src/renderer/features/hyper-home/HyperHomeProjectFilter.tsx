import { FolderKanban } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { PopoverTitle } from '@/components/ui/popover';
import { hyperBoardOptionColor } from '@/features/hyper-database/views/board/hyperBoardColors';
import { HyperExpandablePopover } from '@/features/hyper-database/views/board/HyperToolbarControls';
import { cn } from '@/lib/utils';
import type { HyperHomeProjectOption } from './useHyperHomeKanbanSync';
import { useTr } from '@/i18n';

export interface HyperHomeProjectFilterProps {
  projects: readonly HyperHomeProjectOption[];
  totalCardCount?: number;
  selectedProjects: ReadonlySet<string>;
  onToggleProject: (projectKey: string) => void;
  onSelectAllProjects: () => void;
  disabled?: boolean;
}

/**
 * Compact expandable toolbar filter for Home's Hyper-Kanban.
 * Defaults to "All projects" (empty selection) and lets users filter by one or more projects.
 */
export function HyperHomeProjectFilter({
  projects,
  totalCardCount,
  selectedProjects,
  onToggleProject,
  onSelectAllProjects,
  disabled,
}: HyperHomeProjectFilterProps) {
  const { tr, plural } = useTr();
  const isFiltered = selectedProjects.size > 0;
  const selectedOptions = projects.filter(project => selectedProjects.has(project.key));
  const namedProjects = projects.filter(project => !project.unassigned);
  const unassignedProject = projects.find(project => project.unassigned);

  const label = !isFiltered
    ? tr('hyperWorkspace.home.allProjects')
    : selectedProjects.size === 1
      ? (selectedOptions[0]?.unassigned ? tr('hyperWorkspace.home.noProject') : selectedOptions[0]?.name ?? plural('hyperWorkspace.home.projectsCount', 1))
      : plural('hyperWorkspace.home.projectsCount', selectedProjects.size);

  const tooltip = !isFiltered
    ? tr('hyperWorkspace.home.allProjectsTooltip')
    : selectedOptions.length
      ? tr('hyperWorkspace.home.projectsTooltip', { namedArgs: { projects: selectedOptions.map(option => option.unassigned ? tr('hyperWorkspace.home.noProject') : option.name).join(', ') } })
      : tr('hyperWorkspace.home.projectsSelected', { namedArgs: { count: selectedProjects.size } });

  const ariaLabel = !isFiltered
    ? tr('hyperWorkspace.home.allProjectsFilter')
    : tr('hyperWorkspace.home.projectFilter', { namedArgs: { label } });

  return (
    <HyperExpandablePopover
      icon={<FolderKanban className="size-4" />}
      label={<bdi dir="auto">{label}</bdi>}
      ariaLabel={ariaLabel}
      tooltip={tooltip}
      active={isFiltered}
      badge={selectedProjects.size > 1 ? selectedProjects.size : undefined}
      disabled={disabled}
      align="end"
      contentClassName="w-60 gap-2 p-3"
    >
      <div data-hyper-home-project-filter="true" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <PopoverTitle>{tr('hyperWorkspace.home.projects')}</PopoverTitle>
          {isFiltered ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={onSelectAllProjects}
            >{tr('hyperWorkspace.home.reset')}</Button>
          ) : null}
        </div>

        <label
          data-hyper-project-option="all"
          className="flex cursor-pointer items-center gap-2 rounded-sm py-1 text-sm font-medium hover:text-foreground"
        >
          <Checkbox
            checked={!isFiltered}
            onCheckedChange={checked => {
              if (checked || isFiltered) onSelectAllProjects();
            }}
          />
          <span className="min-w-0 flex-1 truncate">{tr('hyperWorkspace.home.allProjects')}</span>
          {totalCardCount !== undefined ? (
            <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">{totalCardCount}</span>
          ) : null}
        </label>

        {namedProjects.length > 0 || unassignedProject ? (
          // Scroll only a long list: sub-pixel row heights otherwise show a scrollbar for two rows.
          <div className={cn('flex max-h-60 flex-col gap-0.5 border-t border-border pt-2', namedProjects.length > 6 && 'overflow-y-auto')}>
            {namedProjects.map(project => (
              <label
                key={project.key}
                data-hyper-project-option={project.key}
                className="flex cursor-pointer items-center gap-2 rounded-sm py-1 text-sm hover:text-foreground"
              >
                <Checkbox
                  checked={selectedProjects.has(project.key)}
                  onCheckedChange={() => onToggleProject(project.key)}
                />
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-2 shrink-0 rounded-full',
                    project.color !== undefined ? hyperBoardOptionColor(project.color).dot : 'bg-muted-foreground/50',
                  )}
                />
                <bdi dir="auto" className="min-w-0 flex-1 truncate hyper-text-ui-start">
                  {project.name}
                </bdi>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{project.count}</span>
              </label>
            ))}

            {unassignedProject ? (
              <label
                data-hyper-project-option={unassignedProject.key}
                className="mt-1 flex cursor-pointer items-center gap-2 border-t border-border pt-2 pb-1 text-sm text-muted-foreground hover:text-foreground"
              >
                <Checkbox
                  checked={selectedProjects.has(unassignedProject.key)}
                  onCheckedChange={() => onToggleProject(unassignedProject.key)}
                />
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-muted-foreground/40" />
                <span className="min-w-0 flex-1 truncate">{tr('hyperWorkspace.home.noProject')}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{unassignedProject.count}</span>
              </label>
            ) : null}
          </div>
        ) : null}
        {namedProjects.length === 0 && (
          <p className="border-t border-border pt-2 text-xs text-muted-foreground">{tr('hyperWorkspace.home.noProjects')}</p>
        )}
      </div>
    </HyperExpandablePopover>
  );
}
