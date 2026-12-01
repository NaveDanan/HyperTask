import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { create } from '@bufbuild/protobuf';
import { FieldPBSchema, FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldSettingsPBSchema } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import { GroupPBSchema } from '@shared/protobuf/hyper-database2/group_pb';
import { ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { TooltipProvider } from '@/components/ui/tooltip';
import { HyperDatabaseController } from '../../HyperDatabaseController';
import type { HyperDatabaseState, HyperField, HyperGroup } from '../../HyperDatabaseTypes';
import { HyperBoardView } from '../HyperBoardView';
import { HyperBoardToolbar } from './HyperBoardToolbar';
import { HyperEmbeddedTitleButton, HyperExpandableDropdown, HyperExpandablePopover, HyperExpandableSearch } from './HyperToolbarControls';

const makeField = (id: string, name: string, type: FieldType, isPrimary = false): HyperField => ({
  id,
  name,
  type,
  isPrimary,
  options: [],
  settings: create(FieldSettingsPBSchema),
  proto: create(FieldPBSchema, { id, name, fieldType: type, isPrimary }),
});

const makeGroup = (groupId: string, name: string, isDefault = false): HyperGroup => ({
  ...create(GroupPBSchema, { fieldId: 'status', groupId, isDefault, isVisible: true }),
  name,
});

describe('HyperBoardToolbar', () => {
  const fields = [
    makeField('title', 'Task', FieldType.RichText, true),
    makeField('status', 'Status', FieldType.SingleSelect),
    makeField('priority', 'Priority', FieldType.SingleSelect),
  ];
  const groups = [makeGroup('none', 'No status', true), makeGroup('todo', 'To do')];

  const baseProps = {
    fields,
    groupField: fields[1],
    groups,
    visibleFields: fields,
    search: '',
    onSearch: vi.fn(),
    excluded: new Set<string>(),
    onExcluded: vi.fn(),
    hideEmpty: false,
    onHideEmpty: vi.fn(),
    onGroupField: vi.fn(),
    onFieldVisibility: vi.fn(),
    onNew: vi.fn(),
  };

  it('renders standalone board toolbar with right-side icon-only collapsed controls and no embedded title', () => {
    const html = renderToStaticMarkup(<HyperBoardToolbar {...baseProps} />);
    expect(html).not.toContain('data-hyper-embedded-title="true"');
    expect(html).toContain('aria-label="Group by"');
    expect(html).toContain('aria-label="Filter"');
    expect(html).toContain('aria-label="Search cards"');
    expect(html).toContain('aria-label="Card fields"');
    // Search, Group by, Filter, Card fields all start collapsed.
    expect(html.match(/data-expanded="false"/g)?.length).toBeGreaterThanOrEqual(4);
    expect(html).not.toContain('data-hyper-active-dot="true"');
  });

  it('renders embedded Hyper-Kanban title with glow & Open kanban context and mounts extraToolbarSlot in the same row', () => {
    const onOpen = vi.fn();
    const html = renderToStaticMarkup(
      <HyperBoardToolbar
        {...baseProps}
        embeddedHeader={{
          title: 'Hyper-Kanban',
          icon: <span data-testid="kanban-icon" />,
          openLabel: 'Open kanban',
          onOpen,
        }}
        extraToolbarSlot={<button type="button" data-project-filter="true">Projects</button>}
      />,
    );
    expect(html).toContain('data-hyper-embedded-title="true"');
    expect(html).toContain('data-hyper-open-label="Open kanban"');
    expect(html).toContain('aria-label="Hyper-Kanban — Open kanban"');
    expect(html).toContain('Hyper-Kanban');
    expect(html).toContain('data-project-filter="true"');
  });

  it('shows active dots when filters or non-default grouping are active', () => {
    const html = renderToStaticMarkup(
      <HyperBoardToolbar
        {...baseProps}
        groupField={fields[2]}
        hideEmpty
      />,
    );
    expect(html.match(/data-hyper-active-dot="true"/g)).toHaveLength(2);
  });

  it('expands search input when a search query is active', () => {
    const html = renderToStaticMarkup(<HyperBoardToolbar {...baseProps} search="sprint" />);
    expect(html).toContain('data-hyper-expandable-search="true" data-expanded="true"');
    expect(html).toContain('value="sprint"');
    expect(html).toContain('aria-label="Clear search cards"');
  });
});

describe('HyperToolbarControls expand states', () => {
  it('renders expanded state and label when controlled dropdown or popover is open', () => {
    const dropdownHtml = renderToStaticMarkup(
      <TooltipProvider>
        <HyperExpandableDropdown icon={<span />} label="Group by: Status" ariaLabel="Group by" open>
          <div>Menu items</div>
        </HyperExpandableDropdown>
      </TooltipProvider>,
    );
    expect(dropdownHtml).toContain('data-expanded="true"');
    expect(dropdownHtml).toContain('grid-cols-[1fr]');
    expect(dropdownHtml).toContain('Group by: Status');

    const popoverHtml = renderToStaticMarkup(
      <TooltipProvider>
        <HyperExpandablePopover icon={<span />} label="Filter" ariaLabel="Filter" open active>
          <div>Filter controls</div>
        </HyperExpandablePopover>
      </TooltipProvider>,
    );
    expect(popoverHtml).toContain('data-expanded="true"');
    expect(popoverHtml).toContain('data-active="true"');
    expect(popoverHtml).toContain('Filter');
  });

  it('keeps search collapsed when empty and expands with input when populated', () => {
    const collapsed = renderToStaticMarkup(
      <TooltipProvider>
        <HyperExpandableSearch value="" onChange={vi.fn()} ariaLabel="Search cards" />
      </TooltipProvider>,
    );
    expect(collapsed).toContain('data-hyper-expandable-search="true" data-expanded="false"');
    expect(collapsed).not.toContain('<input');

    const expanded = renderToStaticMarkup(
      <TooltipProvider>
        <HyperExpandableSearch value="hello" onChange={vi.fn()} ariaLabel="Search cards" />
      </TooltipProvider>,
    );
    expect(expanded).toContain('data-hyper-expandable-search="true" data-expanded="true"');
    expect(expanded).toContain('<input');
  });

  it('renders embedded title button with open label and glow hover classes', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <HyperEmbeddedTitleButton
          header={{ title: 'Hyper-Kanban', icon: <span />, openLabel: 'Open kanban', onOpen: vi.fn() }}
        />
      </TooltipProvider>,
    );
    expect(html).toContain('data-hyper-embedded-title="true"');
    expect(html).toContain('data-hyper-open-label="Open kanban"');
    expect(html).toContain('hover:shadow-');
  });
});

describe('HyperBoardView rowFilter seam', () => {
  it('filters cards via rowFilter while keeping toolbar embedded header and extra slot', () => {
    const fields = [makeField('title', 'Task', FieldType.RichText, true), makeField('status', 'Status', FieldType.SingleSelect)];
    const view = create(ViewPBSchema, { id: 'board', layout: ViewLayoutPB.Board });
    const state: HyperDatabaseState = {
      status: 'ready',
      error: null,
      databaseId: 'db',
      viewId: 'board',
      view,
      views: [],
      settings: null,
      fields,
      rowIds: ['row-a', 'row-b'],
      rows: {},
      cells: {
        'row-a': { title: { kind: 'text', text: 'Alpha', display: 'Alpha' } },
        'row-b': { title: { kind: 'text', text: 'Beta', display: 'Beta' } },
      },
      groups: [
        {
          ...create(GroupPBSchema, { fieldId: 'status', groupId: 'todo', isVisible: true, rows: [{ id: 'row-a' }, { id: 'row-b' }] as any }),
          name: 'To do',
        },
      ],
      revision: 0,
      dataRevision: 0,
    };
    const controller = new HyperDatabaseController('board');
    try {
      const html = renderToStaticMarkup(
        <HyperBoardView
          controller={controller}
          state={state}
          view={view}
          embeddedHeader={{ title: 'Hyper-Kanban', icon: <span />, openLabel: 'Open kanban', onOpen: vi.fn() }}
          extraToolbarSlot={<span data-slot-marker="projects" />}
          rowFilter={rowId => rowId === 'row-a'}
        />,
      );
      expect(html).toContain('Alpha');
      expect(html).not.toContain('Beta');
      expect(html).toContain('>1/2<');
      expect(html).toContain('data-slot-marker="projects"');
      expect(html).toContain('data-hyper-embedded-title="true"');
    } finally {
      controller.dispose();
    }
  });
});
