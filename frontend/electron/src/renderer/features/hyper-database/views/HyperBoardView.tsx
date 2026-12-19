import { useTr } from '@/i18n';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Columns3, Eye, MoreHorizontal, Plus, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { restrictToHorizontalAxis } from '@dnd-kit/modifiers';
import { FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldVisibility } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import { Kanban, KanbanBoard, KanbanOverlay, type KanbanCommitMeta } from '@/components/reui/kanban';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/reui/alert';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { ScrollArea, ScrollBar } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { useHyperDatabaseScan } from '../useHyperDatabaseScan';
import { hyperHubDisplaySourceLink, useHyperDatabaseDisplayState } from '../useHyperDatabase';
import type { HyperCell, HyperDatabaseViewProps } from '../HyperDatabaseTypes';
import { HyperBoardToolbar } from './board/HyperBoardToolbar';
import type { HyperEmbeddedHeader } from './board/HyperToolbarControls';
import { HyperBoardColumn } from './board/HyperBoardColumn';
import { HyperBoardCard } from './board/HyperBoardCard';
import { HyperBoardCardDetail } from './board/HyperBoardCardDetail';
import { useHyperReminderRow } from '@/features/hyper-reminders/useHyperReminderRow';
import { hyperMentionPeople } from '@/features/hyper-people/hyperMentions';
import { hyperIsPeopleField } from '@/features/hyper-people/HyperPeopleProperty';
import { resolveHyperProjectForViewId } from '@/features/hyper-project-chat/HyperProjectChatStore';
import { useWorkspaceStore } from '@/features/sidebar/stores/workspace-store';
import { HyperBoardDragMonitor } from './board/HyperBoardDragMonitor';
import { hyperBoardCreateOptions, hyperBoardDefaultFields, hyperBoardFieldsInitialized, hyperBoardGroupField, hyperBoardGroupFields, hyperBoardGroupName, hyperBoardOrderedGroups, hyperBoardPersistMove, hyperBoardTitle, hyperBoardValue, hyperBoardVisibleFields, type HyperBoardValue } from './board/hyperBoardModel';
import { hyperBoardGroupDot } from './board/hyperBoardColors';

export interface HyperBoardViewProps extends HyperDatabaseViewProps {
  embeddedHeader?: HyperEmbeddedHeader;
  extraToolbarSlot?: ReactNode;
  rowFilter?: (rowId: string, cells: Record<string, HyperCell> | undefined) => boolean;
  filterFieldIds?: readonly string[];
  onClearExternalFilters?: () => void;
}

const hyperBoardColumnModifiers = [restrictToHorizontalAxis];
const hyperBoardItemId = (id: string) => id;
export function HyperBoardView({ controller, state: databaseState, embeddedHeader, extraToolbarSlot, rowFilter, filterFieldIds, onClearExternalFilters, openRow }: HyperBoardViewProps) {
  const { tr } = useTr();
  const state = useHyperDatabaseDisplayState(databaseState);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [excluded, setExcluded] = useState(new Set<string>());
  const [hideEmpty, setHideEmpty] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [fieldsBusy, setFieldsBusy] = useState(false);
  const [adding, setAdding] = useState<{ groupId: string; position: 'top' | 'bottom' } | null>(null);
  const [newGroup, setNewGroup] = useState<string | null>(null);
  const [groupBusy, setGroupBusy] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const focusReturn = useRef<HTMLElement | null>(null);
  const initialized = useRef(false);
  const grouping = useRef(false);
  const selfBroadcastRows = useRef(new Map<string, number>());
  const workspaceId = useWorkspaceStore(s => s.currentWorkspace?.workspaceId ?? '');
  const selfUserId = useWorkspaceStore(s => (s.userProfile?.id != null ? String(s.userProfile.id) : ''));
  const [owningProject, setOwningProject] = useState<{ projectId: string; projectName: string } | null>(null);
  const groupField = hyperBoardGroupField(state);
  const fields = useMemo(() => hyperBoardVisibleFields(state), [state.fields, state.view]);
  const groups = useMemo(() => hyperBoardOrderedGroups(state.groups), [state.groups]);
  const scanFieldIds = useMemo(() => {
    const ids = new Set(state.fields.filter(f => f.isPrimary || f.type === FieldType.SingleSelect || f.type === FieldType.MultiSelect).map(f => f.id));
    if (filterFieldIds) for (const id of filterFieldIds) ids.add(id);
    return [...ids];
  }, [state.fields, filterFieldIds]);
  const needsScan = Boolean(query.trim() || rowFilter);
  const scan = useHyperDatabaseScan(controller, state, state.rowIds, scanFieldIds, needsScan);
  const authoritative = useMemo(() => {
    const baseState = needsScan ? { ...state, cells: scan.cells } : state;
    const filteredState = rowFilter
      ? {
          ...baseState,
          rowIds: baseState.rowIds.filter(id => {
            const cached = state.cells[id];
            const scanned = scan.cells[id];
            const merged = cached && scanned ? { ...cached, ...scanned } : scanned ?? cached;
            return rowFilter(id, merged);
          }),
        }
      : baseState;
    return hyperBoardValue(filteredState, query, excluded, hideEmpty);
  }, [state.groups, state.rowIds, state.fields, state.cells, scan.cells, needsScan, rowFilter, query, excluded, hideEmpty]);
  const [value, setValue] = useState<HyperBoardValue>(authoritative);
  const closeDetail = useCallback(() => setDetail(null), []);
  useHyperReminderRow(openRow, state.status === 'ready', state.rowIds, rowId => { focusReturn.current = null; setDetail(rowId); });
  const openDetail = useCallback((rowId: string, element: HTMLElement) => { focusReturn.current = element; setDetail(rowId); }, []);

  useEffect(() => { const timer = setTimeout(() => setQuery(search), 150); return () => clearTimeout(timer); }, [search]);
  useEffect(() => { if (!active && !moving) setValue(authoritative); }, [state.revision, authoritative, active, moving]);
  useEffect(() => {
    let alive = true;
    void resolveHyperProjectForViewId(controller.viewId).then(found => {
      if (alive) setOwningProject(found);
    });
    return () => { alive = false; };
  }, [controller.viewId]);
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.hypertask?.hyperProjects : undefined;
    if (!workspaceId || !owningProject?.projectId || !api?.subscribeProject) return;
    void api.subscribeProject(workspaceId, owningProject.projectId).catch(() => {});
    return () => {
      void api.unsubscribeProject?.(workspaceId, owningProject.projectId)?.catch(() => {});
    };
  }, [workspaceId, owningProject?.projectId]);
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.hypertask?.hyperProjects : undefined;
    if (!api?.onEvent) return;
    return api.onEvent(event => {
      if (event.type !== 'project_kanban_updated') return;
      const matchesView = event.viewId === controller.viewId;
      const matchesProject = Boolean(owningProject && event.projectId === owningProject.projectId);
      if (!matchesView && !matchesProject) return;
      if (selfUserId && event.actorUserId === selfUserId) return;
      const recentAt = selfBroadcastRows.current.get(event.rowId);
      if (recentAt && Date.now() - recentAt < 3000) return;
      controller.invalidateRow(event.rowId);
      void controller.refresh();
    });
  }, [controller, owningProject, selfUserId]);
  useEffect(() => {
    if (state.status !== 'ready') return;
    // Preload a small card viewport; search uses the retained scan above.
    const rows = [...new Set(groups.filter(group => group.isVisible).flatMap(group => group.rows.slice(0, 20).map(row => row.id)))];
    const wanted = [...new Set([...fields.map(field => field.id), ...state.fields.filter(field => field.type === FieldType.SingleSelect || field.type === FieldType.MultiSelect).map(field => field.id)])];
    void controller.loadRows(rows, wanted).catch(() => toast.error(tr('hyperDatabase.loadCardsError')));
  }, [controller, groups, fields, state.status, state.fields]);
  useEffect(() => {
    if (state.status !== 'ready' || groupField || grouping.current) return;
    const candidate = hyperBoardGroupFields(state.fields)[0];
    if (!candidate) return;
    grouping.current = true;
    void controller.setGroupByField(candidate.id).catch(() => toast.error(tr('hyperDatabase.groupBoardError'))).finally(() => { grouping.current = false; });
  }, [controller, state.status, state.fields, groupField]);
  useEffect(() => {
    if (state.status !== 'ready' || !state.fields.length || hyperBoardFieldsInitialized(state) || initialized.current) return;
    initialized.current = true;
    setFieldsBusy(true);
    void (async () => {
      const defaults = new Set(hyperBoardDefaultFields(state.fields).map(field => field.id));
      for (const field of state.fields) {
        const visibility = defaults.has(field.id) ? FieldVisibility.AlwaysShown : FieldVisibility.AlwaysHidden;
        if (field.settings.visibility !== visibility) await controller.updateFieldSettings(field.id, { visibility });
      }
      await controller.updateViewExtra({ hyper_board_card_fields_initialized: true });
    })().catch(() => { initialized.current = false; toast.error(tr('hyperDatabase.saveCardFieldsSettingsError')); }).finally(() => setFieldsBusy(false));
  }, [controller, state.status, state.fields, state.view]);

  const firstGroup = Object.keys(value)[0] ?? groups.find(group => group.isVisible && !excluded.has(group.groupId))?.groupId;
  const newCard = async () => {
    if (!firstGroup || creating) return;
    setCreating(true);
    try { const row = await controller.createRow(hyperBoardCreateOptions(controller.state, firstGroup, '')); focusReturn.current = document.querySelector('[data-hyper-board]'); setDetail(row.id); }
    catch { toast.error(tr('hyperDatabase.addCardError')); }
    finally { setCreating(false); }
  };
  const commit = (next: HyperBoardValue, meta: KanbanCommitMeta<string>) => {
    if (meta.kind === 'column' && groups.find(group => group.groupId === meta.overContainer)?.isDefault) { setValue(meta.previousValue); return; }
    setMoving(true);
    void hyperBoardPersistMove(controller, next, meta).then(() => {
      if (meta.kind === 'item' && meta.activeContainer !== meta.overContainer) {
        const api = typeof window !== 'undefined' ? window.hypertask?.hyperProjects : undefined;
        if (!api?.broadcastKanbanUpdate || !workspaceId) return;
        const rowId = String(meta.event.active.id);
        selfBroadcastRows.current.set(rowId, Date.now());
        const targetGroup = groups.find(g => g.groupId === meta.overContainer);
        const status = targetGroup ? hyperBoardGroupName(targetGroup, groupField?.type === FieldType.Checkbox) : meta.overContainer;
        const taskTitle = hyperBoardTitle(controller.state, rowId) || tr('hyperDatabase.untitled');
        const peopleField = controller.state.fields.find(f => hyperIsPeopleField(f.proto));
        const peopleCell = peopleField ? controller.state.cells[rowId]?.[peopleField.id] : undefined;
        const assignees = peopleCell?.kind === 'text' ? hyperMentionPeople(peopleCell.text).map(p => ({ name: p.name, email: p.email })) : [];
        void (async () => {
          const project = owningProject ?? (await resolveHyperProjectForViewId(controller.viewId));
          if (!project) return;
          await api.broadcastKanbanUpdate(
            workspaceId,
            project.projectId,
            {
              clientRequestId: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `kb-${Date.now()}`,
              viewId: controller.viewId,
              rowId,
              taskTitle,
              kind: 'status_changed',
              status,
              assignees,
              postToChat: true,
            },
            project.projectName || undefined,
          );
        })().catch(() => {});
      }
    }).catch(async () => {
      setValue(meta.previousValue);
      toast.error(meta.kind === 'column' ? tr('hyperDatabase.moveGroupError') : tr('hyperDatabase.moveCardError'));
      await controller.refresh();
    }).finally(() => setMoving(false));
  };
  const addGroup = async () => {
    if (!newGroup?.trim() || groupBusy) return;
    setGroupBusy(true);
    try { await controller.createGroup(newGroup.trim()); setNewGroup(null); }
    catch { toast.error(tr('hyperDatabase.addGroupError')); }
    finally { setGroupBusy(false); }
  };
  const loading = state.status === 'idle' || state.status === 'loading';
  const checkbox = groupField?.type === FieldType.Checkbox;
  const hidden = groups.filter(group => !group.isVisible);
  return <div className="flex h-full min-h-0 flex-col bg-background text-foreground focus-visible:outline-none" data-hyper-board="true" tabIndex={0} aria-label={tr('hyperDatabase.kanbanBoard')} onKeyDown={event => {
    if (event.key.toLowerCase() !== 'n' || event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
    if ((event.target as HTMLElement).closest('input, textarea, button, [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [contenteditable=true]')) return;
    event.preventDefault(); void newCard();
  }}>
    <HyperBoardToolbar fields={state.fields} groupField={groupField} groups={groups} visibleFields={fields} search={search} onSearch={setSearch} excluded={excluded} onExcluded={(id, hide) => setExcluded(previous => { const next = new Set(previous); if (hide) next.add(id); else next.delete(id); return next; })} hideEmpty={hideEmpty} onHideEmpty={setHideEmpty} onGroupField={id => { setExcluded(new Set()); void controller.setGroupByField(id).catch(() => toast.error(tr('hyperDatabase.changeGroupingError'))); }} onFieldVisibility={(id, visible) => { setFieldsBusy(true); void controller.updateFieldSettings(id, { visibility: visible ? FieldVisibility.AlwaysShown : FieldVisibility.AlwaysHidden }).catch(() => toast.error(tr('hyperDatabase.saveCardFieldsError'))).finally(() => setFieldsBusy(false)); }} onNew={() => void newCard()} loading={loading} disabled={!groupField || !firstGroup || creating || moving} fieldsBusy={fieldsBusy} embeddedHeader={embeddedHeader} extraToolbarSlot={extraToolbarSlot} />
    {state.error ? <Alert variant="destructive" className="mx-4 mt-4 w-auto"><TriangleAlert className="size-4" /><AlertTitle>{tr('hyperDatabase.loadBoardError')}</AlertTitle><AlertDescription>{state.error}</AlertDescription><AlertAction><Button variant="outline" size="sm" onClick={() => void controller.refresh()}>{tr('hyperDatabase.retry')}</Button></AlertAction></Alert> : null}
    {loading ? <div className="flex min-h-0 flex-1 gap-3 overflow-hidden p-4">{[0, 1, 2].map(id => <Skeleton key={id} className="h-64 w-72 shrink-0 rounded-lg" />)}</div> : !hyperBoardGroupFields(state.fields).length ? <Empty className="flex-1"><EmptyHeader><EmptyMedia variant="icon"><Columns3 className="size-5" /></EmptyMedia><EmptyTitle>{tr('hyperDatabase.boardNeedsStatus')}</EmptyTitle><EmptyDescription>{tr('hyperDatabase.addStatusHint')}</EmptyDescription></EmptyHeader><EmptyContent><Button disabled={groupBusy} onClick={async () => { setGroupBusy(true); try { const field = await controller.createField('Status', FieldType.SingleSelect); await controller.setGroupByField(field.id); } catch { toast.error(tr('hyperDatabase.addStatusError')); } finally { setGroupBusy(false); } }}><Plus className="size-4" />{tr('hyperDatabase.addStatus')}</Button></EmptyContent></Empty> : groupField ?
      <ScrollArea className="min-h-0 flex-1 overflow-hidden [&_[data-slot=scroll-area-viewport]]:overflow-y-hidden"><Kanban value={value} onValueChange={setValue} getItemValue={hyperBoardItemId} modifiers={active && active in value ? hyperBoardColumnModifiers : undefined} onValueCommit={commit} restoreOnCancel onDragStart={event => { setActive(String(event.active.id)); setOver(null); }} onDragEnd={() => { setActive(null); setOver(null); }} onDragCancel={() => { setActive(null); setOver(null); }} className="h-full">
        <HyperBoardDragMonitor value={value} onOver={setOver} />
        <KanbanBoard className="flex h-full w-max min-w-full items-stretch gap-3 p-4">
          {Object.keys(value).map(groupId => { const group = groups.find(item => item.groupId === groupId); return group ? <HyperBoardColumn key={groupId} controller={controller} state={state} group={group} rowIds={value[groupId]} fields={fields} groupField={groupField} search={Boolean(query.trim() || rowFilter)} over={active !== null && over === groupId} busy={moving} draggedRowId={active} addPosition={adding?.groupId === groupId ? adding.position : undefined} onAdd={position => setAdding(position ? { groupId, position } : null)} onOpen={openDetail} /> : null; })}
          {!Object.keys(value).length ? <Empty className="w-72 shrink-0 border border-dashed border-border"><EmptyHeader><EmptyTitle>{tr('hyperDatabase.noGroups')}</EmptyTitle><EmptyDescription>{tr('hyperDatabase.noGroupsHint')}</EmptyDescription></EmptyHeader><EmptyContent><Button variant="outline" size="sm" onClick={() => { setExcluded(new Set()); setHideEmpty(false); setSearch(''); onClearExternalFilters?.(); }}>{tr('hyperDatabase.clearFilters')}</Button></EmptyContent></Empty> : null}
          {!checkbox ? <div className="w-72 shrink-0">{newGroup !== null ? <Input dir="auto" autoFocus aria-label={tr('hyperDatabase.newGroupName')} placeholder={tr('hyperDatabase.groupName')} value={newGroup} disabled={groupBusy} onChange={event => setNewGroup(event.target.value)} onBlur={() => { if (!newGroup.trim()) setNewGroup(null); }} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void addGroup(); } if (event.key === 'Escape') setNewGroup(null); }} /> : <Button variant="ghost" size="sm" className="w-full justify-start text-muted-foreground" onClick={() => setNewGroup('')}><Plus className="size-4" />{tr('hyperDatabase.addGroup')}</Button>}</div> : null}
          {hidden.length ? <div className="w-56 shrink-0 space-y-2 p-2"><p className="text-xs font-medium text-muted-foreground">{tr('hyperDatabase.hiddenGroups')}</p>{hidden.map(group => <div key={group.groupId} className="flex items-center gap-1"><Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start" onClick={() => { void controller.hideGroup(group.groupId, false).catch(() => toast.error(tr('hyperDatabase.showGroupError'))); }}><span className={cn('size-2 shrink-0 rounded-full', hyperBoardGroupDot(group, checkbox))} /><span className="truncate">{hyperBoardGroupName(group, checkbox)}</span><span className="ms-auto text-xs text-muted-foreground">{group.rows.length}</span></Button><DropdownMenu><DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label={tr('hyperDatabase.hiddenGroupActions', { namedArgs: { name: hyperBoardGroupName(group, checkbox) } })} />}><MoreHorizontal className="size-3.5" /></DropdownMenuTrigger><DropdownMenuContent className="w-56"><DropdownMenuItem onClick={() => { void controller.hideGroup(group.groupId, false).catch(() => toast.error(tr('hyperDatabase.showGroupError'))); }}><Eye className="size-4" />{tr('hyperDatabase.show')}</DropdownMenuItem></DropdownMenuContent></DropdownMenu></div>)}</div> : null}
        </KanbanBoard>
        <KanbanOverlay>{({ value: id, variant }) => { if (variant === 'item') return <HyperBoardCard state={state} rowId={String(id)} fields={fields} groupFieldId={groupField.id} overlay />; const group = groups.find(item => item.groupId === id); return group ? <HyperBoardColumn controller={controller} state={state} group={group} rowIds={value[group.groupId] ?? []} fields={fields} groupField={groupField} search={Boolean(query.trim() || rowFilter)} overlay onAdd={() => {}} onOpen={openDetail} /> : null; }}</KanbanOverlay>
      </Kanban><ScrollBar orientation="horizontal" className="h-2.5 flex-col border-t border-transparent" /></ScrollArea> : <div className="flex gap-3 p-4"><Skeleton className="h-64 w-72" /></div>}
    <HyperBoardCardDetail controller={controller} state={state} rowId={detail} sourceLink={hyperHubDisplaySourceLink(databaseState, detail)} returnFocus={focusReturn.current} onClose={closeDetail} />
  </div>;
}
