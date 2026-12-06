import { useTr } from '@/i18n';
import { CalendarX2, Copy, SquareArrowOutUpRight, Trash2, ArrowUp, ArrowDown } from 'lucide-react';
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu';
export function HyperGanttMenu({ open, clear, duplicate, remove, moveUp, moveDown }: {
  open: () => void; clear: () => void; duplicate: () => void; remove: () => void; moveUp?: () => void; moveDown?: () => void;
}) {
  const { tr } = useTr();
  return <>
    <ContextMenuItem onClick={open}>
      <SquareArrowOutUpRight />{tr('hyperDatabase.open')}
    </ContextMenuItem>
    <ContextMenuItem onClick={clear}>
      <CalendarX2 />{tr('hyperDatabase.clearDates')}
    </ContextMenuItem>
    <ContextMenuItem onClick={duplicate}>
      <Copy />{tr('hyperDatabase.duplicate')}
    </ContextMenuItem>
    <ContextMenuItem disabled={!moveUp} onClick={moveUp}>
      <ArrowUp />{tr('hyperDatabase.moveUp')}
    </ContextMenuItem>
    <ContextMenuItem disabled={!moveDown} onClick={moveDown}>
      <ArrowDown />{tr('hyperDatabase.moveDown')}
    </ContextMenuItem>
    <ContextMenuSeparator />
    <ContextMenuItem variant="destructive" onClick={remove}>
      <Trash2 />{tr('hyperDatabase.delete')}
    </ContextMenuItem>

  </>;
}
