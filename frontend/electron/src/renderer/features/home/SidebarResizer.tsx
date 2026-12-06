import { useState } from 'react';
import { cn } from '@/lib/utils';
import { useHyperDirection, useTr } from '@/i18n';
import { homeSettingActions, MINIMUM_SIDEBAR_WIDTH } from './home-setting-store';

/** SidebarResizer (workspace/presentation/widgets/sidebar_resizer.dart): an 8px hit area with a 2px ring line on hover/drag. */
export function SidebarResizer({ left }: { left: number }) {
  const { tr } = useTr();
  const resizeSign = useHyperDirection() === 'rtl' ? -1 : 1;
  const [active, setActive] = useState(false);
  const [dragging, setDragging] = useState(false);

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={tr('hyperWorkspace.sidebar.resize')}
      aria-orientation="vertical"
      aria-valuemin={MINIMUM_SIDEBAR_WIDTH}
      aria-valuemax={MINIMUM_SIDEBAR_WIDTH + 200}
      aria-valuenow={left}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        homeSettingActions.resizeStart();
        homeSettingActions.resized((event.key === 'ArrowRight' ? 8 : -8) * resizeSign);
        homeSettingActions.resizeEnd();
      }}
      onMouseEnter={() => setActive(true)}
      onMouseLeave={() => setActive(false)}
      onMouseDown={(event) => {
        event.preventDefault();
        const startX = event.clientX;
        setDragging(true);
        homeSettingActions.resizeStart();
        const move = (e: MouseEvent) => homeSettingActions.resized((e.clientX - startX) * resizeSign);
        const up = () => {
          setDragging(false);
          homeSettingActions.resizeEnd();
          window.removeEventListener('mousemove', move);
          window.removeEventListener('mouseup', up);
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
      }}
      className="absolute inset-y-0 z-3 flex w-2 translate-x-[calc(-50%*var(--hyper-inline-sign))] cursor-col-resize justify-center focus-visible:outline focus-visible:outline-ring"
      style={{ insetInlineStart: left }}
    >
      <div className={cn("h-full w-0.5 rounded-full transition-colors", active || dragging ? "bg-ring/60" : "bg-transparent")} />
    </div>
  );
}
