// Tab strip for the preview panel. Behaviour and look follow t3code (apps/web/src/components/RightPanelTabs.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { restrictToFirstScrollableAncestor, restrictToHorizontalAxis } from '@dnd-kit/modifiers';
import { CSS } from '@dnd-kit/utilities';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useTr } from '@/i18n';
import { HyperFileTypeIcon } from '@/components/HyperFileTypeIcon';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { HyperFilePreviewTab } from './HyperFilePreviewStore';

const TAB_DRAG_MODIFIERS = [restrictToHorizontalAxis, restrictToFirstScrollableAncestor];
const EDGE_TOLERANCE = 2;

export interface HyperFilePreviewTabsProps {
  tabs: readonly HyperFilePreviewTab[];
  activeId: string | null;
  direction: 'ltr' | 'rtl';
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onCloseOthers: (id: string) => void;
  onCloseAfter: (id: string) => void;
  onCloseAll: () => void;
  onMove: (id: string, toIndex: number) => void;
}

// Chromium only suppresses the primary-selection paste of a middle click when mouseup is cancelled too.
function preventMiddleDefault(event: ReactMouseEvent) {
  if (event.button === 1) event.preventDefault();
}

function HyperFilePreviewTabItem({ tab, active, props }: { tab: HyperFilePreviewTab; active: boolean; props: HyperFilePreviewTabsProps }) {
  const { tr } = useTr();
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: tab.id });
  const title = tab.target.name;
  const index = props.tabs.findIndex(row => row.id === tab.id);
  return <ContextMenu>
    <ContextMenuTrigger render={<div
      ref={setNodeRef}
      data-active-tab={active}
      data-tab-id={tab.id}
      role="presentation"
      onMouseDown={preventMiddleDefault}
      onMouseUp={preventMiddleDefault}
      onAuxClick={event => {
        if (event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose(tab.id);
      }}
      {...listeners}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn('hfp-tab group/tab', active && 'is-active', isDragging && 'is-dragging')}
    />}>
      <button type="button" className="hfp-tab__close group/close" aria-label={tr('hyperBots.preview.closeNamed', { namedArgs: { name: title } })} onClick={() => props.onClose(tab.id)}>
        <span className="hfp-tab__icon"><HyperFileTypeIcon name={title} size={12} variant="inline" /></span>
        <X className="hfp-tab__x" aria-hidden="true" />
      </button>
      <button type="button" role="tab" aria-selected={active} className="hfp-tab__name" title={title} onClick={() => props.onActivate(tab.id)}>
        <span className="truncate"><bdi dir="auto">{title}</bdi></span>
      </button>
    </ContextMenuTrigger>
    <ContextMenuContent>
      <ContextMenuItem onClick={() => void navigator.clipboard.writeText(title).catch(() => undefined)}>{tr('hyperBots.preview.copyName')}</ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => props.onClose(tab.id)}>{tr('hyperBots.preview.close')}</ContextMenuItem>
      <ContextMenuItem disabled={props.tabs.length <= 1} onClick={() => props.onCloseOthers(tab.id)}>{tr('hyperBots.preview.closeOthers')}</ContextMenuItem>
      <ContextMenuItem disabled={index >= props.tabs.length - 1} onClick={() => props.onCloseAfter(tab.id)}>{tr(props.direction === 'rtl' ? 'hyperBots.preview.closeToLeft' : 'hyperBots.preview.closeToRight')}</ContextMenuItem>
      <ContextMenuItem onClick={props.onCloseAll}>{tr('hyperBots.preview.closeAll')}</ContextMenuItem>
    </ContextMenuContent>
  </ContextMenu>;
}

export function HyperFilePreviewTabs(props: HyperFilePreviewTabsProps) {
  const { tr } = useTr();
  const viewport = useRef<HTMLDivElement>(null);
  const [scrollState, setScrollState] = useState({ overflow: false, back: false, forward: false });
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const rtl = props.direction === 'rtl';
  const update = () => {
    const node = viewport.current;
    if (!node) return;
    // In right-to-left pages scrollLeft runs from 0 to negative values.
    const offset = Math.abs(node.scrollLeft);
    const overflow = node.scrollWidth - node.clientWidth > EDGE_TOLERANCE;
    const back = overflow && offset > EDGE_TOLERANCE;
    const forward = overflow && offset + node.clientWidth < node.scrollWidth - EDGE_TOLERANCE;
    setScrollState(current => current.overflow === overflow && current.back === back && current.forward === forward ? current : { overflow, back, forward });
  };
  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    // Only a vertical wheel is translated; horizontal input scrolls natively.
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      let delta = event.deltaY;
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16;
      if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= node.clientWidth;
      const before = node.scrollLeft;
      node.scrollLeft += rtl ? -delta : delta;
      if (node.scrollLeft === before) return;
      event.preventDefault();
      update();
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(node);
    if (node.firstElementChild) observer?.observe(node.firstElementChild);
    node.addEventListener('scroll', update, { passive: true });
    node.addEventListener('wheel', onWheel, { passive: false });
    update();
    return () => {
      observer?.disconnect();
      node.removeEventListener('scroll', update);
      node.removeEventListener('wheel', onWheel);
    };
  }, [rtl]);
  // A newly active tab can sit outside the scrolled strip.
  useEffect(() => {
    viewport.current?.querySelector<HTMLElement>("[data-active-tab='true']")?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [props.activeId, scrollState.overflow]);
  const scrollBy = (forward: boolean) => {
    const node = viewport.current;
    if (!node) return;
    const step = Math.max(120, node.clientWidth * 0.75) * (forward ? 1 : -1) * (rtl ? -1 : 1);
    node.scrollBy({ left: step, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const toIndex = props.tabs.findIndex(tab => tab.id === over.id);
    if (toIndex >= 0) props.onMove(String(active.id), toIndex);
  };
  return <>
    <div ref={viewport} className={cn('hfp-tabs', scrollState.back && 'fade-start', scrollState.forward && 'fade-end')} role="tablist" aria-label={tr('hyperBots.preview.tabs')}>
      <div className="hfp-tabs__row">
        <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={TAB_DRAG_MODIFIERS} onDragEnd={onDragEnd}>
          <SortableContext items={props.tabs.map(tab => tab.id)} strategy={horizontalListSortingStrategy}>
            {props.tabs.map(tab => <HyperFilePreviewTabItem key={tab.id} tab={tab} active={tab.id === props.activeId} props={props} />)}
          </SortableContext>
        </DndContext>
      </div>
    </div>
    {scrollState.overflow && <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label={tr('hyperBots.preview.scrollTabs')}>
      <Button type="button" size="icon-xs" variant="ghost" aria-label={tr('hyperBots.preview.scrollBack')} disabled={!scrollState.back} onClick={() => scrollBy(false)}><ChevronLeft className="hyper-mirror-icon" /></Button>
      <Button type="button" size="icon-xs" variant="ghost" aria-label={tr('hyperBots.preview.scrollForward')} disabled={!scrollState.forward} onClick={() => scrollBy(true)}><ChevronRight className="hyper-mirror-icon" /></Button>
    </div>}
  </>;
}
