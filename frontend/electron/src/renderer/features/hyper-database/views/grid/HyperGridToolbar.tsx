import { useTr } from '@/i18n';
import { HyperPeoplePicker } from '@/features/hyper-people/HyperPeoplePicker';
import { hyperIsPeopleField } from '@/features/hyper-people/HyperPeopleProperty';
import { useState } from 'react';
import { ArrowDown, ArrowUp, Copy, GripVertical, Plus, Search, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldVisibility } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import { Button } from '@/components/ui/button';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/reui/badge';
import { useHyperGrid } from './HyperGridContext';
import { HyperGridFieldIcon } from './HyperGridModel';
import { HyperGridAddField } from './HyperGridFieldMenu';
import { HyperGridSelectColor } from './selectColor';

export function HyperGridToolbar(
  {
    personField, personValue, setPersonFilter,
    query,
    setQuery,
    option,
    setOption,
    selected,
    clearSelection,
  }: {
    personField: string; personValue: string; setPersonFilter: (fieldId: string, value: string) => void;
    query: string;
    setQuery: (value: string) => void;
    option: string;
    setOption: (value: string) => void;
    selected: string[];
    clearSelection: () => void;
  },
) {
  const { tr, plural } = useTr();
  const grid = useHyperGrid();
  const [dragged, setDragged] = useState<string | null>(null);
  const firstSelect = grid.fields.find(field => field.type === FieldType.SingleSelect);

  if (selected.length) return (
    <div className='flex min-h-8 flex-wrap items-center gap-2' aria-label={tr('hyperDatabase.selectedRows')}>
      <span className='me-2 text-sm font-medium'>{plural('hyperDatabase.selectedCount', selected.length)}</span>
      <Button
        variant='ghost'
        onClick={() => void grid.run(async () => {
          for (const id of selected)
            await grid.controller.duplicateRow(id);

          clearSelection();
        })}>
        <Copy className='size-4' />{tr('hyperDatabase.duplicate')}</Button>
      <Button variant='destructive' onClick={() => grid.deleteRows(selected)}>
        <Trash2 className='size-4' />{tr('hyperDatabase.delete')}</Button>
      <Button variant='ghost' size='icon-sm' aria-label={tr('hyperDatabase.clearSelection')} onClick={clearSelection}>
        <X className='size-4' />
      </Button>
    </div>
  );

  return (
    <div className='flex min-h-8 flex-wrap items-center gap-2'>
      <InputGroup className='h-8 w-56 bg-background'>
        <InputGroupAddon>
          <Search className='size-4' />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={tr('hyperDatabase.searchRows')}
          placeholder={tr('hyperDatabase.searchRows')}
          value={query}
          onChange={event => setQuery(event.target.value)} />
      </InputGroup>{firstSelect ? <Select value={option} onValueChange={value => setOption(value ?? '')}>
        <SelectTrigger aria-label={tr('hyperDatabase.filterField', { namedArgs: { name: firstSelect.name } })} size='sm' className='min-w-40 bg-background'>
          <SelectValue>{option ? firstSelect.options.find(item => item.id === option)?.name : tr('hyperDatabase.allOfField', { namedArgs: { name: firstSelect.name } })}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value=''>{tr('hyperDatabase.allOfField', { namedArgs: { name: firstSelect.name } })}</SelectItem>{firstSelect.options.map(item => <SelectItem key={item.id} value={item.id}>
            <Badge variant={HyperGridSelectColor(item.color)} size='sm'><bdi>{item.name}</bdi></Badge>
          </SelectItem>)}</SelectContent>
      </Select> : null}{grid.state.fields.some(field => hyperIsPeopleField(field.proto)) && <Popover><PopoverTrigger render={<Button variant="outline" />}><span>{personValue ? tr('hyperDatabase.personFilterActive') : tr('hyperDatabase.containsPerson')}</span></PopoverTrigger><PopoverContent align="start" className="w-72 gap-2 p-3"><p className="text-xs font-medium">{tr('hyperDatabase.containsPerson')}</p><Select value={personField} items={grid.state.fields.filter(field => hyperIsPeopleField(field.proto)).map(field => ({ value: field.id, label: field.name }))} onValueChange={value => setPersonFilter(value ?? '', '')}><SelectTrigger aria-label={tr('hyperDatabase.peopleField')} className="w-full"><SelectValue placeholder={tr('hyperDatabase.choosePeopleField')} /></SelectTrigger><SelectContent>{grid.state.fields.filter(field => hyperIsPeopleField(field.proto)).map(field => <SelectItem key={field.id} value={field.id}><bdi>{field.name}</bdi></SelectItem>)}</SelectContent></Select>{personField && <HyperPeoplePicker value={personValue} single label={tr('hyperDatabase.personFilter')} onChange={value => setPersonFilter(personField, value)} />}{personValue && <Button variant="ghost" onClick={() => setPersonFilter('', '')}>{tr('hyperDatabase.clearPersonFilter')}</Button>}</PopoverContent></Popover>}<Popover>
        <PopoverTrigger render={<Button variant='outline' className='ms-auto bg-background' />}>
          <SlidersHorizontal className='size-4' />{tr('hyperDatabase.viewSettings')}</PopoverTrigger>
        <PopoverContent className='w-72 p-0' align='end'>
          <div className='border-b px-3 py-2 text-xs font-medium text-muted-foreground'>{tr('hyperDatabase.fields')}</div>
          <div className='max-h-80 overflow-y-auto p-2'>{grid.fields.map((field, index) => <div
              key={field.id}
              className='flex min-h-9 items-center gap-2 rounded-md px-1 hover:bg-muted/40'
              onDragOver={event => {
                if (dragged && !field.isPrimary)
                  event.preventDefault();
              }}
              onDrop={event => {
                event.preventDefault();

                if (dragged && dragged !== field.id && !field.isPrimary)
                  void grid.moveField(dragged, field.id);

                setDragged(null);
              }}>
              <button
                type='button'
                aria-label={tr('hyperDatabase.dragField', { namedArgs: { name: field.name } })}
                disabled={field.isPrimary}
                draggable={!field.isPrimary}
                onDragStart={event => {
                  setDragged(field.id);
                  event.dataTransfer.setData('text/plain', field.id);
                }}
                onDragEnd={() => setDragged(null)}
                className='cursor-grab text-muted-foreground disabled:opacity-30'>
                <GripVertical className='size-3.5' />
              </button>
              <HyperGridFieldIcon type={field.type} people={hyperIsPeopleField(field.proto)} />
              <span className='min-w-0 flex-1 truncate text-sm'><bdi>{field.name}</bdi></span>{!field.isPrimary ? <span className='flex'>
                <Button
                  variant='ghost'
                  size='icon-xs'
                  aria-label={tr('hyperDatabase.moveFieldUp', { namedArgs: { name: field.name } })}
                  disabled={index <= 1}
                  onClick={() => void grid.moveField(field.id, grid.fields[index - 1].id)}>
                  <ArrowUp className='size-3' />
                </Button>
                <Button
                  variant='ghost'
                  size='icon-xs'
                  aria-label={tr('hyperDatabase.moveFieldDown', { namedArgs: { name: field.name } })}
                  disabled={index === grid.fields.length - 1}
                  onClick={() => void grid.moveField(field.id, grid.fields[index + 1].id)}>
                  <ArrowDown className='size-3' />
                </Button>
              </span> : null}<Switch
                aria-label={tr('hyperDatabase.showField', { namedArgs: { name: field.name } })}
                disabled={field.isPrimary}
                checked={field.isPrimary || field.settings.visibility !== FieldVisibility.AlwaysHidden}
                onCheckedChange={checked => void grid.run(() => grid.controller.updateFieldSettings(field.id, {
                  visibility: checked ? FieldVisibility.AlwaysShown : FieldVisibility.AlwaysHidden,
                }))} />
            </div>)}</div>
          <div className='flex items-center gap-1 border-t px-3 py-1'>
            <HyperGridAddField>
              <Plus className='size-4' />
            </HyperGridAddField>
            <span className='text-sm'>{tr('hyperDatabase.addField')}</span>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
