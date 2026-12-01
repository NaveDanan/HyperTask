import { HyperHomeProjectFilter } from '@/features/hyper-home/HyperHomeProjectFilter';
import { useHyperHomeKanbanSync } from '@/features/hyper-home/useHyperHomeKanbanSync';
import { HyperBoardView } from './HyperBoardView';
import type { HyperDatabaseViewProps } from '../HyperDatabaseTypes';
import type { HyperEmbeddedHeader } from './board/HyperToolbarControls';

/** General's standalone tab uses the same sync/filter as its Home widget. */
export function HyperGeneralBoardView(props: HyperDatabaseViewProps & { embeddedHeader?: HyperEmbeddedHeader }) {
  const sync = useHyperHomeKanbanSync(props.controller, props.state);
  return <HyperBoardView {...props} extraToolbarSlot={<HyperHomeProjectFilter projects={sync.projects} totalCardCount={sync.totalCardCount}
    selectedProjects={sync.selectedProjects} onToggleProject={sync.toggleProject} onSelectAllProjects={sync.selectAllProjects} />}
    rowFilter={sync.rowFilter} filterFieldIds={sync.filterFieldIds} onClearExternalFilters={sync.selectAllProjects} />;
}
