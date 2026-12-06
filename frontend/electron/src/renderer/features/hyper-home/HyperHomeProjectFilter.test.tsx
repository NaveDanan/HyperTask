import { ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
vi.mock('@/i18n', async original => {
  const i18n = await original<typeof import('@/i18n')>();
  return { ...i18n, useTr: () => ({ tr: i18n.tr, plural: i18n.plural }) };
});

import { create, toBinary } from '@bufbuild/protobuf';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FieldPBSchema, FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldSettingsPBSchema } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import { SelectOptionColorPB, SelectOptionPBSchema, SingleSelectTypeOptionPBSchema } from '@shared/protobuf/hyper-database2/select_option_entities_pb';
import type { HyperHubSnapshot, HyperHubTaskView } from '@shared/HyperTaskHub';
import type { HyperDatabaseState, HyperField } from '@/features/hyper-database/HyperDatabaseTypes';
import { HyperHomeProjectFilter } from './HyperHomeProjectFilter';
import { hyperMatchesProjectName } from './HyperHomeProjectSelection';
import {
  HYPER_HOME_UNASSIGNED_PROJECT_KEY, hyperCollectHomeProjects, hyperFindProjectField,
  hyperMatchesHomeProjectFilter, hyperNormalizeProjectKey, hyperResolveRowProjectCells,
  type HyperHomeProjectOption,
} from './useHyperHomeKanbanSync';

function makeProjectField(names: { id: string; name: string; color: SelectOptionColorPB }[]): HyperField {
  const options = names.map(item => create(SelectOptionPBSchema, item));
  const proto = create(FieldPBSchema, {
    id: 'f-project',
    name: 'Project',
    fieldType: FieldType.SingleSelect,
    typeOptionData: toBinary(SingleSelectTypeOptionPBSchema, create(SingleSelectTypeOptionPBSchema, { options })),
  });
  return {
    id: proto.id,
    name: proto.name,
    type: FieldType.SingleSelect,
    isPrimary: false,
    proto,
    options,
    settings: create(FieldSettingsPBSchema, { fieldId: proto.id, width: 180 }),
  };
}

function makeHubTask(partial: Partial<HyperHubTaskView> & { id: string; title: string; state: HyperHubTaskView['state'] }): HyperHubTaskView {
  const now = { kind: 'instant' as const, iso: '2026-12-01T10:00:00Z' };
  return {
    stateChangedAt: now,
    firstSeenAt: now,
    authoritativeCompletion: 'open',
    sourceStatus: {},
    sources: [],
    effortMinutes: 45,
    effortIsEstimate: true,
    people: [],
    meetingIds: [],
    blocks: [],
    blockedBy: [],
    pinned: false,
    ...partial,
  };
}

function findNode(tree: unknown, predicate: (node: { type: unknown; props?: Record<string, unknown> }) => boolean): { type: unknown; props?: Record<string, unknown> } | null {
  if (!tree || typeof tree !== 'object') return null;
  if (Array.isArray(tree)) {
    for (const item of tree) {
      const found = findNode(item, predicate);
      if (found) return found;
    }
    return null;
  }
  const el = tree as { type: unknown; props?: Record<string, unknown> };
  if (predicate(el)) return el;
  return el.props?.children ? findNode(el.props.children, predicate) : null;
}

describe('Home Kanban project collection and filtering logic', () => {
  const optEng = { id: 'o-eng', name: 'ENG', color: SelectOptionColorPB.Blue };
  const optWeb = { id: 'o-web', name: 'Website Redesign', color: SelectOptionColorPB.Green };
  const optHe = { id: 'o-he', name: 'תוכנית עבודה', color: SelectOptionColorPB.Purple };
  const projectField = makeProjectField([optEng, optWeb, optHe]);
  const titleField: HyperField = {
    id: 'f-title',
    name: 'Name',
    type: FieldType.RichText,
    isPrimary: true,
    proto: create(FieldPBSchema, { id: 'f-title', name: 'Name', isPrimary: true, fieldType: FieldType.RichText }),
    options: [],
    settings: create(FieldSettingsPBSchema, { fieldId: 'f-title', width: 200 }),
  };

  const state: Pick<HyperDatabaseState, 'databaseId' | 'fields' | 'rowIds' | 'cells'> = {
    databaseId: 'home-db',
    fields: [titleField, projectField],
    rowIds: ['r1', 'r2', 'r3', 'r4'],
    cells: {},
  };

  const scannedCells: HyperDatabaseState['cells'] = {
    r1: { 'f-project': { kind: 'singleSelect', selected: [create(SelectOptionPBSchema, optEng)], options: projectField.options, display: 'ENG' } },
    r2: { 'f-project': { kind: 'singleSelect', selected: [create(SelectOptionPBSchema, optWeb)], options: projectField.options, display: 'Website Redesign' } },
    r3: { 'f-project': { kind: 'singleSelect', selected: [create(SelectOptionPBSchema, optEng)], options: projectField.options, display: 'ENG' } },
    r4: { 'f-project': { kind: 'singleSelect', selected: [], options: projectField.options, display: '' } },
  };

  it('lists projects with no rows or Task Hub setup and assigns the shared project colour', () => {
    const project = create(ViewPBSchema, { id: 'release-project', parentViewId: 'space', name: 'Release project' });
    const general = create(ViewPBSchema, { id: 'general', parentViewId: 'space', name: 'General', oneOfExtra: { case: 'extra', value: '{"hyper_general_project":true}' } });
    const choices = hyperCollectHomeProjects({ databaseId: 'home', fields: [], rowIds: [], cells: {} }, {}, undefined, [project, general]);
    expect(choices).toMatchObject([{ name: 'Release project', key: 'release project', count: 0, color: expect.any(Number) }]);
  });
  it('shares one General filter for long native project names on Kanban and Calendar', () => {
    const clippedName = 'Launch '.repeat(11) + 'Ops';
    const name = clippedName + ' and delivery';
    const project = create(ViewPBSchema, { id: 'release-project', parentViewId: 'space', name });
    const options = [clippedName, name].map((name, index) => ({ id: String(index), name, color: SelectOptionColorPB.Blue }));
    const field = makeProjectField(options);
    const cells = Object.fromEntries(options.map(option => [option.id, {
      [field.id]: { kind: 'singleSelect' as const, selected: [create(SelectOptionPBSchema, option)], options: field.options, display: option.name },
    }]));
    const choices = hyperCollectHomeProjects({ ...state, fields: [field], rowIds: Object.keys(cells) }, cells, undefined, [project]);

    expect(choices.map(({ name, count }) => ({ name, count }))).toEqual([{ name, count: 2 }]);
    const selected = new Set([choices[0]!.key]);
    expect(Object.values(cells).every(row => hyperMatchesHomeProjectFilter(field, row, selected))).toBe(true);
    expect(hyperMatchesProjectName(name, selected)).toBe(true);
  });

  it('excludes General widgets and a renamed marked General page from project choices', () => {
    const field = makeProjectField(['General', 'Hyper-Kanban', 'Hyper-Event', 'Shared work', 'ENG'].map((name, index) => ({ id: String(index), name, color: SelectOptionColorPB.Blue })));
    const general = create(ViewPBSchema, { id: 'general', name: 'Shared work', oneOfExtra: { case: 'extra', value: '{"hyper_general_project":true}' } });
    const projects = hyperCollectHomeProjects({ ...state, fields: [field], rowIds: [] }, {}, undefined, [general]);
    expect(projects.map(project => project.name)).toEqual(['ENG']);
  });
  it('finds Project field (select preferred, RichText fallback) and collects options, row counts, active Task Hub projects, and unassigned cards', () => {
    expect(hyperFindProjectField(state.fields)?.id).toBe('f-project');

    const textProjectField: HyperField = {
      id: 'f-proj-text',
      name: 'Project',
      type: FieldType.RichText,
      isPrimary: false,
      proto: create(FieldPBSchema, { id: 'f-proj-text', name: 'Project', fieldType: FieldType.RichText }),
      options: [],
      settings: create(FieldSettingsPBSchema, { fieldId: 'f-proj-text', width: 180 }),
    };
    expect(hyperFindProjectField([titleField, textProjectField])?.id).toBe('f-proj-text');

    const snapshot = {
      tasks: [
        makeHubTask({
          id: 't1', title: 'Ops task', state: 'ready', projectId: 'OPS',
          sources: [{ evidenceId: 'e1', connectionId: 'jira', kind: 'jira', role: 'origin', label: 'OPS-1', handle: 'h1', openable: true, stale: false }],
        }),
        makeHubTask({
          id: 't2', title: 'Triage suggestion', state: 'review', projectId: 'TRIAGE_ONLY',
          sources: [{ evidenceId: 'e2', connectionId: 'jira', kind: 'jira', role: 'origin', label: 'TRIAGE_ONLY-1', handle: 'h2', openable: true, stale: false }],
        }),
        makeHubTask({
          id: 't3', title: 'Dismissed task', state: 'dismissed', projectId: 'DISMISSED_ONLY',
          sources: [{ evidenceId: 'e3', connectionId: 'jira', kind: 'jira', role: 'origin', label: 'DISMISSED_ONLY-1', handle: 'h3', openable: true, stale: false }],
        }),
      ],
    } as HyperHubSnapshot;

    const projects = hyperCollectHomeProjects(state, scannedCells, snapshot);
    expect(projects.map(p => [p.name, p.count])).toEqual(expect.arrayContaining([
      ['ENG', 2],
      ['OPS', 0],
      ['Website Redesign', 1],
      ['תוכנית עבודה', 0],
      ['No project', 1],
    ]));
    expect(projects).toHaveLength(5);
    expect(projects.find(p => p.name === 'ENG')?.color).toBe(SelectOptionColorPB.Blue);
    expect(projects.at(-1)).toMatchObject({ key: HYPER_HOME_UNASSIGNED_PROJECT_KEY, unassigned: true });
  });

  it('defaults to All projects (empty set) and accurately filters by single, multiple, or unassigned projects', () => {
    const all = new Set<string>();
    expect(state.rowIds.filter(id => hyperMatchesHomeProjectFilter(projectField, scannedCells[id], all))).toEqual(['r1', 'r2', 'r3', 'r4']);

    const onlyEng = new Set([hyperNormalizeProjectKey('ENG')]);
    expect(state.rowIds.filter(id => hyperMatchesHomeProjectFilter(projectField, scannedCells[id], onlyEng))).toEqual(['r1', 'r3']);

    const engAndWeb = new Set([hyperNormalizeProjectKey('ENG'), hyperNormalizeProjectKey('Website Redesign')]);
    expect(state.rowIds.filter(id => hyperMatchesHomeProjectFilter(projectField, scannedCells[id], engAndWeb))).toEqual(['r1', 'r2', 'r3']);

    const onlyUnassigned = new Set([HYPER_HOME_UNASSIGNED_PROJECT_KEY]);
    expect(state.rowIds.filter(id => hyperMatchesHomeProjectFilter(projectField, scannedCells[id], onlyUnassigned))).toEqual(['r4']);
  });

  it('falls back to retained scan cells when HyperBoardView passes a partial cells object missing the Project field', () => {
    const onlyEng = new Set([hyperNormalizeProjectKey('ENG')]);
    const partialBoardCells = { 'f-title': { kind: 'text' as const, text: 'Row beyond viewport', display: 'Row beyond viewport' } };
    const resolved = hyperResolveRowProjectCells(projectField, 'r1', partialBoardCells, scannedCells, {});
    expect(hyperMatchesHomeProjectFilter(projectField, resolved, onlyEng)).toBe(true);

    // Prefer a fresher Project cell in primaryCells over stale scan cells when present.
    const fresherBoardCells = {
      ...partialBoardCells,
      'f-project': { kind: 'singleSelect' as const, selected: [create(SelectOptionPBSchema, optWeb)], options: projectField.options, display: 'Website Redesign' },
    };
    const resolvedFresh = hyperResolveRowProjectCells(projectField, 'r1', fresherBoardCells, scannedCells, {});
    expect(hyperMatchesHomeProjectFilter(projectField, resolvedFresh, onlyEng)).toBe(false);
    expect(hyperMatchesHomeProjectFilter(projectField, resolvedFresh, new Set([hyperNormalizeProjectKey('Website Redesign')]))).toBe(true);
  });
});

describe('HyperHomeProjectFilter component', () => {
  const projects: HyperHomeProjectOption[] = [
    { key: 'eng', name: 'ENG', count: 2, color: SelectOptionColorPB.Blue },
    { key: 'website redesign', name: 'Website Redesign', count: 1, color: SelectOptionColorPB.Green },
    { key: 'תוכנית עבודה', name: 'תוכנית עבודה', count: 3, color: SelectOptionColorPB.Purple },
    { key: HYPER_HOME_UNASSIGNED_PROJECT_KEY, name: 'No project', count: 1, unassigned: true },
  ];

  it('renders compact collapsed All projects trigger by default and shows active/badge states when filtered', () => {
    const allHtml = renderToStaticMarkup(
      <HyperHomeProjectFilter
        projects={projects}
        totalCardCount={7}
        selectedProjects={new Set()}
        onToggleProject={() => {}}
        onSelectAllProjects={() => {}}
      />,
    );
    expect(allHtml).toContain('aria-label="Filter by project: All projects"');
    expect(allHtml).toContain('data-expanded="false"');
    expect(allHtml).not.toContain('data-active="true"');

    const singleHtml = renderToStaticMarkup(
      <HyperHomeProjectFilter
        projects={projects}
        totalCardCount={7}
        selectedProjects={new Set(['eng'])}
        onToggleProject={() => {}}
        onSelectAllProjects={() => {}}
      />,
    );
    expect(singleHtml).toContain('aria-label="Filter by project: ENG"');
    expect(singleHtml).toContain('data-active="true"');
    expect(singleHtml).toContain('data-hyper-active-dot="true"');

    const multiHtml = renderToStaticMarkup(
      <HyperHomeProjectFilter
        projects={projects}
        totalCardCount={7}
        selectedProjects={new Set(['eng', 'website redesign'])}
        onToggleProject={() => {}}
        onSelectAllProjects={() => {}}
      />,
    );
    expect(multiHtml).toContain('aria-label="Filter by project: 2 projects"');
    expect(multiHtml).toContain('data-hyper-collapsed-badge="true"');
    expect(multiHtml).toContain('>2<');
  });

  it('wires All projects, per-project toggle (including RTL Hebrew), No project, and Reset callbacks in the popover', () => {
    const onToggleProject = vi.fn();
    const onSelectAllProjects = vi.fn();

    const defaultTree = HyperHomeProjectFilter({
      projects,
      totalCardCount: 7,
      selectedProjects: new Set(),
      onToggleProject,
      onSelectAllProjects,
    });
    const allRow = findNode(defaultTree, n => n.props?.['data-hyper-project-option'] === 'all');
    const allCheckbox = findNode(allRow, n => typeof n.props?.onCheckedChange === 'function');
    expect(allCheckbox?.props?.checked).toBe(true);

    const engRow = findNode(defaultTree, n => n.props?.['data-hyper-project-option'] === 'eng');
    const engCheckbox = findNode(engRow, n => typeof n.props?.onCheckedChange === 'function');
    expect(engCheckbox?.props?.checked).toBe(false);
    (engCheckbox?.props?.onCheckedChange as (checked: boolean) => void)(true);
    expect(onToggleProject).toHaveBeenCalledWith('eng');

    const heRow = findNode(defaultTree, n => n.props?.['data-hyper-project-option'] === 'תוכנית עבודה');
    const heBdi = findNode(heRow, n => n.type === 'bdi');
    expect(heBdi?.props?.dir).toBe('auto');

    const filteredTree = HyperHomeProjectFilter({
      projects,
      totalCardCount: 7,
      selectedProjects: new Set(['eng']),
      onToggleProject,
      onSelectAllProjects,
    });
    const resetButton = findNode(filteredTree, n => n.props?.children === 'Reset' && typeof n.props?.onClick === 'function');
    expect(resetButton).toBeTruthy();
    (resetButton?.props?.onClick as () => void)();
    expect(onSelectAllProjects).toHaveBeenCalledTimes(1);
  });
});
