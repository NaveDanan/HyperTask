import { useTr } from '@/i18n';
import type { ReactNode } from 'react';
import { ChevronDown, Columns3, ListFilter, Plus, Settings2 } from 'lucide-react';
import { FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { Button } from '@/components/ui/button';
import { DropdownMenuCheckboxItem, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu';
import { PopoverTitle } from '@/components/ui/popover';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Spinner } from '@/components/ui/spinner';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { HyperField, HyperGroup } from '../../HyperDatabaseTypes';
import { hyperBoardGroupFields, hyperBoardGroupName } from './hyperBoardModel';
import { hyperBoardGroupDot } from './hyperBoardColors';
import {
  HyperEmbeddedTitleButton,
  HyperExpandableDropdown,
  HyperExpandablePopover,
  HyperExpandableSearch,
  type HyperEmbeddedHeader,
} from './HyperToolbarControls';

export interface HyperBoardToolbarProps {
  fields: HyperField[];
  groupField?: HyperField;
  groups: HyperGroup[];
  visibleFields: HyperField[];
  search: string;
  onSearch: (value: string) => void;
  excluded: Set<string>;
  onExcluded: (id: string, excluded: boolean) => void;
  hideEmpty: boolean;
  onHideEmpty: (value: boolean) => void;
  onGroupField: (id: string) => void;
  onFieldVisibility: (id: string, visible: boolean) => void;
  onNew: () => void;
  loading?: boolean;
  disabled?: boolean;
  fieldsBusy?: boolean;
  embeddedHeader?: HyperEmbeddedHeader;
  extraToolbarSlot?: ReactNode;
}

export function HyperBoardToolbar(props: HyperBoardToolbarProps) {
  const { tr } = useTr();
  const {
    fields,
    groupField,
    groups,
    visibleFields,
    search,
    onSearch,
    excluded,
    onExcluded,
    hideEmpty,
    onHideEmpty,
    onGroupField,
    onFieldVisibility,
    onNew,
    loading,
    disabled,
    fieldsBusy,
    embeddedHeader,
    extraToolbarSlot,
  } = props;
  const checkbox = groupField?.type === FieldType.Checkbox;
  const groupFields = hyperBoardGroupFields(fields);
  const nonDefaultGroup = Boolean(groupField && groupFields.length > 1 && groupField.id !== groupFields[0]?.id);
  const filterActive = excluded.size > 0 || hideEmpty;

  return (
    <TooltipProvider delay={100}>
      <div className="flex h-11 shrink-0 flex-nowrap items-center gap-2 border-b border-border px-4" aria-label={tr('hyperDatabase.boardToolbar')}>
        {embeddedHeader ? <HyperEmbeddedTitleButton header={embeddedHeader} /> : null}
        {loading ? <Spinner className="size-4 shrink-0 text-muted-foreground" /> : null}
        <div className="ms-auto flex min-w-0 shrink-0 items-center gap-1">
          <HyperExpandableSearch
            value={search}
            onChange={onSearch}
            placeholder={tr('hyperDatabase.searchCards')}
            ariaLabel={tr('hyperDatabase.searchCards')}
            tooltip={tr('hyperDatabase.searchCards')}
          />
          {extraToolbarSlot}
          <HyperExpandableDropdown
            icon={<Columns3 className="size-4" />}
            label={groupField ? tr('hyperDatabase.groupByField', { namedArgs: { field: (groupField?.name ?? tr('hyperDatabase.none')) } }) : tr('hyperDatabase.groupBy')}
            ariaLabel={tr('hyperDatabase.groupBy')}
            tooltip={tr('hyperDatabase.groupByField', { namedArgs: { field: (groupField?.name ?? tr('hyperDatabase.none')) } })}
            active={nonDefaultGroup}
            disabled={loading}
            trailing={<ChevronDown className="size-3.5 opacity-60" />}
            contentClassName="w-56"
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel>{tr('hyperDatabase.groupBy')}</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={groupField?.id ?? ''} onValueChange={onGroupField}>
                {groupFields.map(field => (
                  <DropdownMenuRadioItem key={field.id} value={field.id}>
                    {field.name}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </HyperExpandableDropdown>
          <HyperExpandablePopover
            icon={<ListFilter className="size-4" />}
            label={tr('hyperDatabase.filter')}
            ariaLabel={tr('hyperDatabase.filter')}
            tooltip={tr('hyperDatabase.filterGroups')}
            active={filterActive}
            contentClassName="w-56 gap-2 p-3"
          >
            <PopoverTitle>{tr('hyperDatabase.showGroups')}</PopoverTitle>
            {groups.filter(group => group.isVisible).map(group => (
              <label key={group.groupId} className="flex items-center gap-2 py-1 text-sm">
                <Checkbox
                  checked={!excluded.has(group.groupId)}
                  onCheckedChange={checked => onExcluded(group.groupId, !checked)}
                />
                <span className={`size-2 shrink-0 rounded-full ${hyperBoardGroupDot(group, checkbox)}`} />
                <span className="truncate">{hyperBoardGroupName(group, checkbox)}</span>
              </label>
            ))}
            <label className="mt-1 flex items-center justify-between gap-3 border-t border-border pt-3 text-sm">
              {tr('hyperDatabase.hideEmptyGroups')}
              <Switch size="sm" checked={hideEmpty} onCheckedChange={onHideEmpty} />
            </label>
          </HyperExpandablePopover>
          <HyperExpandableDropdown
            icon={<Settings2 className="size-4" />}
            label={tr('hyperDatabase.cardFields')}
            ariaLabel={tr('hyperDatabase.cardFields')}
            tooltip={tr('hyperDatabase.cardFields')}
            contentClassName="w-56"
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel>{tr('hyperDatabase.cardFields')}</DropdownMenuLabel>
              {fields.map(field => (
                <DropdownMenuCheckboxItem
                  key={field.id}
                  checked={visibleFields.some(visible => visible.id === field.id)}
                  disabled={field.isPrimary || fieldsBusy}
                  closeOnClick={false}
                  onCheckedChange={checked => onFieldVisibility(field.id, checked)}
                >
                  {field.name}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuGroup>
          </HyperExpandableDropdown>
          <Button size="sm" onClick={onNew} disabled={disabled || loading} className="ms-1">
            <Plus className="size-4" />
            {tr('hyperDatabase.new')}
          </Button>
        </div>
      </div>
    </TooltipProvider>
  );
}
