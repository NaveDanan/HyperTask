// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { create, toBinary } from '@bufbuild/protobuf';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FieldPBSchema, FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldSettingsPBSchema } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import { GroupPBSchema } from '@shared/protobuf/hyper-database2/group_pb';
import { SelectOptionColorPB, SelectOptionPBSchema, SingleSelectTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import { ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { UserWorkspacePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import type { HyperProjectEvent } from '@shared/HyperProjectCollab';
import { HyperPeopleFieldIcon } from '@shared/HyperPeopleProperty';
import { Kanban } from '@/components/reui/kanban';
import { HyperDatabaseController } from '../../HyperDatabaseController';
import type { HyperDatabaseState, HyperField } from '../../HyperDatabaseTypes';
import { HyperBoardView } from '../HyperBoardView';
import { HyperBoardCardDetail } from './HyperBoardCardDetail';
import { useWorkspaceStore } from '@/features/sidebar/stores/workspace-store';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
vi.mock('@/components/reui/kanban', async importOriginal => {
  const actual = await importOriginal<typeof import('@/components/reui/kanban')>();
  return { ...actual, Kanban: vi.fn(actual.Kanban) };
});
vi.mock('@/features/hyper-reminders/HyperReminderButton', () => ({ HyperReminderButton: () => null }));
vi.mock('@/features/hyper-project-chat/HyperProjectChatStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/hyper-project-chat/HyperProjectChatStore')>();
  return {
    ...actual,
    resolveHyperProjectForViewId: vi.fn(async () => ({ projectId: 'proj-1', projectName: 'Launch Roadmap' })),
  };
});

function makeSelectField(id: string, name: string, type: FieldType.SingleSelect | FieldType.MultiSelect, options: Array<{ id: string; name: string }>): HyperField {
  const optionProtos = options.map((opt) =>
    create(SelectOptionPBSchema, { id: opt.id, name: opt.name, color: SelectOptionColorPB.Blue }),
  );
  const typeOptionData = toBinary(SingleSelectTypeOptionPBSchema, create(SingleSelectTypeOptionPBSchema, { options: optionProtos }));
  return {
    id,
    name,
    type,
    isPrimary: false,
    options: optionProtos,
    settings: create(FieldSettingsPBSchema, { fieldId: id }),
    proto: create(FieldPBSchema, { id, name, fieldType: type, typeOptionData }),
  };
}

function makeBoardState(): HyperDatabaseState {
  const titleField: HyperField = {
    id: 'title',
    name: 'Task',
    type: FieldType.RichText,
    isPrimary: true,
    options: [],
    settings: create(FieldSettingsPBSchema, { fieldId: 'title' }),
    proto: create(FieldPBSchema, { id: 'title', name: 'Task', fieldType: FieldType.RichText, isPrimary: true }),
  };
  const statusField = makeSelectField('status', 'Status', FieldType.SingleSelect, [
    { id: 'todo', name: 'To Do' },
    { id: 'doing', name: 'In Progress' },
  ]);
  const priorityField = makeSelectField('priority', 'Priority', FieldType.SingleSelect, [
    { id: 'low', name: 'Low' },
    { id: 'high', name: 'High' },
  ]);
  const tagsField = makeSelectField('tags', 'Tags', FieldType.MultiSelect, [
    { id: 'ui', name: 'UI' },
    { id: 'backend', name: 'Backend' },
  ]);
  const doneField: HyperField = {
    id: 'done',
    name: 'Approved',
    type: FieldType.Checkbox,
    isPrimary: false,
    options: [],
    settings: create(FieldSettingsPBSchema, { fieldId: 'done' }),
    proto: create(FieldPBSchema, { id: 'done', name: 'Approved', fieldType: FieldType.Checkbox }),
  };
  const dueField: HyperField = {
    id: 'due',
    name: 'Due',
    type: FieldType.DateTime,
    isPrimary: false,
    options: [],
    settings: create(FieldSettingsPBSchema, { fieldId: 'due' }),
    proto: create(FieldPBSchema, { id: 'due', name: 'Due', fieldType: FieldType.DateTime }),
  };

  return {
    status: 'ready',
    error: null,
    databaseId: 'db-1',
    viewId: 'board-1',
    view: create(ViewPBSchema, { id: 'board-1', name: 'Board', layout: ViewLayoutPB.Board, parentViewId: 'proj-1' }),
    views: [],
    fields: [titleField, statusField, priorityField, tagsField, doneField, dueField],
    rowIds: ['row-1', 'row-2'],
    rows: {
      'row-1': { id: 'row-1', icon: null, cover: null, documentId: null, isDocumentEmpty: true, meta: { $typeName: 'RowMetaPB' } as never },
      'row-2': { id: 'row-2', icon: null, cover: null, documentId: null, isDocumentEmpty: true, meta: { $typeName: 'RowMetaPB' } as never },
    },
    cells: {
      'row-1': {
        title: { kind: 'text', text: 'Ship v2', display: 'Ship v2' },
        status: { kind: 'singleSelect', selected: [statusField.options[0]!], options: statusField.options, display: 'To Do' },
        priority: { kind: 'singleSelect', selected: [priorityField.options[0]!], options: priorityField.options, display: 'Low' },
        tags: { kind: 'multiSelect', selected: [], options: tagsField.options, display: '' },
        done: { kind: 'checkbox', checked: false, display: '' },
        due: { kind: 'date', timestamp: null, endTimestamp: null, isRange: false, includeTime: false, reminderId: '', display: '' },
      },
      'row-2': {
        title: { kind: 'text', text: 'Other task', display: 'Other task' },
      },
    },
    groups: [
      { ...create(GroupPBSchema, { fieldId: 'status', groupId: 'todo', isVisible: true }), name: 'To Do' },
      { ...create(GroupPBSchema, { fieldId: 'status', groupId: 'doing', isVisible: true }), name: 'In Progress' },
    ],
    settings: null,
    revision: 1,
    dataRevision: 1,
  };
}

function flush() {
  return act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe('HyperBoard live sync & broadcast semantics (S5, S6)', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let listeners: Set<(event: HyperProjectEvent) => void>;
  let subscribeProject: ReturnType<typeof vi.fn>;
  let unsubscribeProject: ReturnType<typeof vi.fn>;
  let broadcastKanbanUpdate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    listeners = new Set();
    subscribeProject = vi.fn(async () => {});
    unsubscribeProject = vi.fn(async () => {});
    broadcastKanbanUpdate = vi.fn(async () => ({ ok: true as const }));
    useWorkspaceStore.setState({
      currentWorkspace: create(UserWorkspacePBSchema, { workspaceId: 'ws-1', name: 'Workspace' }),
      userProfile: null,
    });
    Object.defineProperty(window, 'hypertask', {
      configurable: true,
      writable: true,
      value: {
        hyperProjects: {
          subscribeProject,
          unsubscribeProject,
          broadcastKanbanUpdate,
          onEvent: (listener: (event: HyperProjectEvent) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
      },
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    vi.restoreAllMocks();
  });

  it('S5: invalidateRow invalidates cached cells for the target row only and reloads them', async () => {
    const controller = new HyperDatabaseController('board-1');
    controller.store.setState(makeBoardState());
    const loadCellSpy = vi.spyOn(controller, 'loadCell').mockResolvedValue(undefined);

    controller.invalidateRow('row-1');
    expect(controller.state.cells['row-1']?.title).toBeUndefined();
    expect(controller.state.cells['row-2']?.title?.display).toBe('Other task');

    await Promise.resolve();
    expect(loadCellSpy).toHaveBeenCalledWith('row-1', 'title', true);
    expect(loadCellSpy).toHaveBeenCalledWith('row-1', 'status', true);
    expect(loadCellSpy).not.toHaveBeenCalledWith('row-2', 'title', true);
    controller.dispose();
  });

  it('subscribes to the project and refreshes the affected board and linked views after a local drag', async () => {
    const state = makeBoardState();
    state.views = [create(ViewPBSchema, { id: 'linked-board', layout: ViewLayoutPB.Board })];
    const controller = new HyperDatabaseController('board-1');
    controller.store.setState(state);
    const invalidateSpy = vi.spyOn(controller, 'invalidateRow').mockImplementation(() => {});
    const refreshSpy = vi.spyOn(controller, 'refresh').mockResolvedValue();
    vi.spyOn(controller, 'moveRowBetweenGroups').mockResolvedValue();
    vi.spyOn(controller, 'loadRows').mockResolvedValue();

    await act(async () => {
      root.render(<HyperBoardView controller={controller} state={state} view={state.view!} />);
    });
    await flush();

    expect(subscribeProject).toHaveBeenCalledWith('ws-1', 'proj-1');

    const commit = vi.mocked(Kanban).mock.lastCall![0].onValueCommit!;
    await act(async () => {
      commit({ todo: [], doing: ['row-1'] }, {
        kind: 'item', activeContainer: 'todo', activeIndex: 0, overContainer: 'doing', overIndex: 0,
        previousValue: { todo: ['row-1'], doing: [] },
        event: {
          active: { id: 'row-1', data: { current: undefined }, rect: { current: { initial: null, translated: null } } },
          over: null, delta: { x: 0, y: 0 }, collisions: null, activatorEvent: new Event('pointerup'),
        },
      });
    });
    expect(broadcastKanbanUpdate).toHaveBeenCalledWith(
      'ws-1', 'proj-1', expect.objectContaining({ kind: 'status_changed', status: 'In Progress' }), 'Launch Roadmap',
    );

    const update: Extract<HyperProjectEvent, { type: 'project_kanban_updated' }> = {
      type: 'project_kanban_updated', workspaceId: 'ws-1', projectId: 'proj-1', roomId: 'room-1',
      viewId: 'board-1', rowId: 'row-1', taskTitle: 'Ship v2', kind: 'assigned',
      assignees: [{ name: 'Jane', email: 'jane@example.com' }],
      actorUserId: 'user-other', updatedAt: new Date().toISOString(),
    };
    await act(async () => {
      for (const listener of listeners) {
        listener(update);
        listener({ ...update, viewId: 'linked-board', kind: 'status_changed', status: 'To Do' });
        listener({ ...update, workspaceId: 'another-workspace' });
        listener({ ...update, viewId: 'other-board', rowId: 'other-row' });
      }
    });
    expect(invalidateSpy.mock.calls).toEqual([['row-1'], ['row-1']]);
    expect(refreshSpy).toHaveBeenCalledTimes(2);

    await act(async () => {
      root.unmount();
    });
    expect(unsubscribeProject).toHaveBeenCalledWith('ws-1', 'proj-1');
    controller.dispose();
    // Recreate empty root so afterEach unmount succeeds cleanly.
    root = createRoot(host);
  });

  it('S6: emits status_changed (postToChat: true) only for grouping field and updated (postToChat: false) for other edits', async () => {
    const state = makeBoardState();
    const controller = new HyperDatabaseController('board-1');
    controller.store.setState(state);
    vi.spyOn(controller, 'loadRows').mockResolvedValue();
    vi.spyOn(controller, 'updateCell').mockResolvedValue();

    await act(async () => {
      root.render(
        <HyperBoardCardDetail
          controller={controller}
          state={state}
          rowId="row-1"
          returnFocus={null}
          onClose={() => {}}
        />,
      );
    });
    await flush();

    // Title edit -> kind: 'updated', postToChat: false
    const titleInput = document.body.querySelector('[aria-label="Card title"]') as HTMLElement;
    expect(titleInput).not.toBeNull();
    await act(async () => {
      titleInput.textContent = 'Ship v2.1';
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      titleInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    await flush();

    expect(broadcastKanbanUpdate).toHaveBeenLastCalledWith(
      'ws-1',
      'proj-1',
      expect.objectContaining({ kind: 'updated', postToChat: false, taskTitle: 'Ship v2.1' }),
      'Launch Roadmap',
    );

    // MultiSelect toggle -> kind: 'updated', postToChat: false
    const uiTagBtn = [...document.body.querySelectorAll('[role="group"][aria-label="Tags"] button')][0] as HTMLButtonElement;
    await act(async () => {
      uiTagBtn.click();
    });
    await flush();
    expect(broadcastKanbanUpdate).toHaveBeenLastCalledWith(
      'ws-1',
      'proj-1',
      expect.objectContaining({ kind: 'updated', postToChat: false }),
      'Launch Roadmap',
    );

    // Checkbox toggle -> kind: 'updated', postToChat: false
    const checkbox = document.body.querySelector('[aria-label="Approved"]') as HTMLElement;
    await act(async () => {
      checkbox.click();
    });
    await flush();
    expect(broadcastKanbanUpdate).toHaveBeenLastCalledWith(
      'ws-1',
      'proj-1',
      expect.objectContaining({ kind: 'updated', postToChat: false }),
      'Launch Roadmap',
    );

    // Date change -> kind: 'updated', postToChat: false
    const dateInput = document.body.querySelector('input[type="date"][aria-label="Due"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(dateInput, '2026-12-25');
      dateInput.dispatchEvent(new Event('input', { bubbles: true }));
      dateInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(broadcastKanbanUpdate).toHaveBeenLastCalledWith(
      'ws-1',
      'proj-1',
      expect.objectContaining({ kind: 'updated', postToChat: false }),
      'Launch Roadmap',
    );

    // Priority (non-grouping SingleSelect) -> kind: 'updated', postToChat: false
    const priorityTrigger = document.body.querySelector('[aria-label="Priority"]') as HTMLButtonElement;
    await act(async () => {
      priorityTrigger.click();
    });
    await flush();
    const highOption = [...document.body.querySelectorAll('[role="option"]')].find((el) =>
      el.textContent?.includes('High'),
    ) as HTMLElement;
    expect(highOption).toBeDefined();
    await act(async () => {
      highOption.click();
    });
    await flush();
    expect(broadcastKanbanUpdate).toHaveBeenLastCalledWith(
      'ws-1',
      'proj-1',
      expect.objectContaining({ kind: 'updated', postToChat: false }),
      'Launch Roadmap',
    );

    // Status (grouping SingleSelect) -> kind: 'status_changed', postToChat: true
    const statusTrigger = document.body.querySelector('[aria-label="Status"]') as HTMLButtonElement;
    await act(async () => {
      statusTrigger.click();
    });
    await flush();
    const doingOption = [...document.body.querySelectorAll('[role="option"]')].find((el) =>
      el.textContent?.includes('In Progress'),
    ) as HTMLElement;
    expect(doingOption).toBeDefined();
    await act(async () => {
      doingOption.click();
    });
    await flush();
    expect(broadcastKanbanUpdate).toHaveBeenLastCalledWith(
      'ws-1',
      'proj-1',
      expect.objectContaining({ kind: 'status_changed', status: 'In Progress', postToChat: true }),
      'Launch Roadmap',
    );

    controller.dispose();
  });

  it('persists a selected project contact before broadcasting the assignment to chat', async () => {
    const state = makeBoardState();
    state.fields.push({
      id: 'people', name: 'Assignees', type: FieldType.RichText, isPrimary: false, options: [],
      settings: create(FieldSettingsPBSchema, { fieldId: 'people' }),
      proto: create(FieldPBSchema, { id: 'people', fieldType: FieldType.RichText, icon: HyperPeopleFieldIcon }),
    });
    state.cells['row-1']!.people = { kind: 'text', text: '', display: '' };
    Object.assign(window.hypertask.hyperProjects, {
      getProjectState: async () => ({
        contacts: [{
          contactId: 'jane', role: 'lead', roleLabel: 'Design', inChargeOf: 'Typography',
          contact: { displayName: 'Jane', email: 'jane@example.com' },
        }],
        members: [],
      }),
    });
    const controller = new HyperDatabaseController('board-1');
    controller.store.setState(state);
    vi.spyOn(controller, 'loadRows').mockResolvedValue();
    let save!: () => void;
    const updateCell = vi.spyOn(controller, 'updateCell').mockReturnValue(new Promise<void>(resolve => { save = resolve; }));
    await act(async () => {
      root.render(<HyperBoardCardDetail controller={controller} state={state} rowId="row-1" returnFocus={null} onClose={() => {}} />);
    });
    await act(async () => { document.body.querySelector<HTMLElement>('[aria-label="Edit Assignees"]')!.click(); });
    const option = document.body.querySelector<HTMLElement>('[role="option"]')!;
    expect(option.textContent).toContain('Typography');
    await act(async () => { option.click(); });
    expect(updateCell).toHaveBeenCalledWith('row-1', 'people', { kind: 'text', text: '@[Jane](mailto:jane@example.com)' });
    expect(broadcastKanbanUpdate).not.toHaveBeenCalled();
    await act(async () => { save(); });
    expect(broadcastKanbanUpdate).toHaveBeenCalledWith(
      'ws-1', 'proj-1', expect.objectContaining({
        kind: 'assigned', viewId: 'board-1', rowId: 'row-1', postToChat: true,
        assignees: [{ name: 'Jane', email: 'jane@example.com' }],
      }), 'Launch Roadmap',
    );
    controller.dispose();
  });

  it.each([[false, 'Checked'], [true, 'Unchecked']])('broadcasts a checkbox group change from %s using its column label', async (checked, status) => {
    const state = makeBoardState();
    state.cells['row-1']!.done = { kind: 'checkbox', checked, display: '' };
    state.groups = [
      { ...create(GroupPBSchema, { fieldId: 'done', groupId: 'No', isVisible: true }), name: 'No' },
      { ...create(GroupPBSchema, { fieldId: 'done', groupId: 'Yes', isVisible: true }), name: 'Yes' },
    ];
    const controller = new HyperDatabaseController('board-1');
    controller.store.setState(state);
    vi.spyOn(controller, 'loadRows').mockResolvedValue();
    vi.spyOn(controller, 'updateCell').mockResolvedValue();

    await act(async () => {
      root.render(
        <HyperBoardCardDetail
          controller={controller}
          state={state}
          rowId="row-1"
          returnFocus={null}
          onClose={() => {}}
        />,
      );
    });
    await flush();

    const checkbox = document.body.querySelector('[aria-label="Approved"]') as HTMLElement;
    await act(async () => {
      checkbox.click();
    });
    await flush();

    expect(broadcastKanbanUpdate).toHaveBeenLastCalledWith(
      'ws-1',
      'proj-1',
      expect.objectContaining({ kind: 'status_changed', status, postToChat: true }),
      'Launch Roadmap',
    );

    controller.dispose();
  });
});
