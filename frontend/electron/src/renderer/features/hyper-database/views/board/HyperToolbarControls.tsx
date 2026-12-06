import { tr as translate, useTr } from '@/i18n';
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { ArrowUpRight, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export interface HyperEmbeddedHeader {
  title: string;
  icon: ReactNode;
  openLabel: string;
  onOpen: () => void;
}

/**
 * Interactive embedded section title rendered inside Home's Kanban and Calendar toolbars.
 * Hovering or focusing glows the title and surfaces a contextual "Open kanban" / "Open calendar" hint;
 * clicking opens the full view in a new tab.
 */
export function HyperEmbeddedTitleButton({ header, className }: { header: HyperEmbeddedHeader; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-hyper-embedded-title="true"
            data-hyper-open-label={header.openLabel}
            aria-label={`${header.title} — ${header.openLabel}`}
            onClick={header.onOpen}
            className={cn(
              'group/hyper-title relative -ms-1.5 inline-flex h-8 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-sm font-semibold text-foreground outline-none transition-all duration-200 ease-out',
              'hover:bg-primary/10 hover:text-primary hover:shadow-[0_0_16px_color-mix(in_oklab,var(--primary)_35%,transparent),0_0_0_1px_color-mix(in_oklab,var(--primary)_30%,transparent)]',
              'focus-visible:bg-primary/10 focus-visible:text-primary focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:shadow-[0_0_16px_color-mix(in_oklab,var(--primary)_35%,transparent)]',
              'dark:hover:bg-primary/15 dark:hover:shadow-[0_0_18px_color-mix(in_oklab,var(--primary)_45%,transparent),0_0_0_1px_color-mix(in_oklab,var(--primary)_38%,transparent)]',
              className,
            )}
          />
        }
      >
        <span
          aria-hidden="true"
          className="shrink-0 text-muted-foreground transition-all duration-200 group-hover/hyper-title:text-primary group-hover/hyper-title:drop-shadow-[0_0_6px_color-mix(in_oklab,var(--primary)_55%,transparent)] group-focus-visible/hyper-title:text-primary [&>svg]:size-4"
        >
          {header.icon}
        </span>
        <span className="truncate">{header.title}</span>
        <ArrowUpRight
          aria-hidden="true"
          className="size-3.5 shrink-0 translate-x-[calc(-0.125rem*var(--hyper-inline-sign))] text-primary/0 transition-all duration-200 group-hover/hyper-title:translate-x-0 group-hover/hyper-title:text-primary group-focus-visible/hyper-title:translate-x-0 group-focus-visible/hyper-title:text-primary"
        />
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" sideOffset={6} className="gap-1 font-medium">
        <span>{header.openLabel}</span>
        <ArrowUpRight aria-hidden="true" className="size-3" />
      </TooltipContent>
    </Tooltip>
  );
}

export interface HyperExpandableButtonVisualProps {
  icon: ReactNode;
  label: ReactNode;
  expanded: boolean;
  active?: boolean;
  badge?: ReactNode;
  trailing?: ReactNode;
}

export function hyperExpandableButtonClass(expanded: boolean, active?: boolean, className?: string) {
  return cn(
    'relative h-7 min-w-7 gap-0 overflow-hidden transition-[padding,background-color,color,box-shadow] duration-200 ease-out',
    expanded ? 'bg-muted px-2.5 text-foreground' : 'px-1.5 text-muted-foreground hover:text-foreground',
    active && !expanded && 'text-foreground',
    className,
  );
}

export function HyperExpandableButtonContent({
  icon,
  label,
  expanded,
  active,
  badge,
  trailing,
}: HyperExpandableButtonVisualProps) {
  return (
    <>
      <span className="relative inline-flex shrink-0 items-center justify-center [&>svg]:size-4">
        {icon}
        {active && !expanded && !badge ? (
          <span
            aria-hidden="true"
            data-hyper-active-dot="true"
            className="absolute -top-0.5 -end-0.5 size-1.5 rounded-full bg-primary ring-2 ring-background"
          />
        ) : null}
      </span>
      {badge && !expanded ? (
        <span
          data-hyper-collapsed-badge="true"
          className="ms-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary/15 px-1 text-2xs font-medium text-primary tabular-nums"
        >
          {badge}
        </span>
      ) : null}
      <span
        aria-hidden={!expanded}
        data-hyper-expandable-label="true"
        className={cn(
          'grid overflow-hidden transition-[grid-template-columns,opacity,margin] duration-200 ease-out',
          expanded ? 'ms-1.5 grid-cols-[1fr] opacity-100' : 'ms-0 grid-cols-[0fr] opacity-0',
        )}
      >
        <span className="inline-flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap">
          <span className="max-w-36 truncate">{label}</span>
          {badge ? (
            <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary/15 px-1 text-2xs font-medium text-primary tabular-nums">
              {badge}
            </span>
          ) : active ? (
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
          ) : null}
          {trailing}
        </span>
      </span>
    </>
  );
}

export interface HyperExpandableToolbarButtonProps
  extends HyperExpandableButtonVisualProps,
    Omit<ComponentProps<typeof Button>, 'children' | 'size' | 'variant' | 'className'> {
  ariaLabel: string;
  className?: string;
}

/**
 * Reusable compact icon-only toolbar button that smoothly expands to reveal its label while `expanded` is true.
 * Exported so sibling toolbar slots (e.g. Home Project filter) match Kanban & Calendar controls identically.
 */
export function HyperExpandableToolbarButton({
  icon,
  label,
  ariaLabel,
  expanded,
  active,
  badge,
  trailing,
  className,
  ...props
}: HyperExpandableToolbarButtonProps) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={ariaLabel}
      data-hyper-expandable="true"
      data-expanded={expanded ? 'true' : 'false'}
      data-active={active ? 'true' : undefined}
      className={hyperExpandableButtonClass(expanded, active, className)}
      {...props}
    >
      <HyperExpandableButtonContent
        icon={icon}
        label={label}
        expanded={expanded}
        active={active}
        badge={badge}
        trailing={trailing}
      />
    </Button>
  );
}

export interface HyperExpandableMenuProps {
  icon: ReactNode;
  label: ReactNode;
  ariaLabel: string;
  tooltip?: ReactNode | null;
  active?: boolean;
  badge?: ReactNode;
  trailing?: ReactNode;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  align?: 'start' | 'center' | 'end';
  triggerClassName?: string;
  contentClassName?: string;
  children: ReactNode;
}

/** Compact icon-only dropdown trigger that expands smoothly to show its label while its menu is open. */
export function HyperExpandableDropdown({
  icon,
  label,
  ariaLabel,
  tooltip,
  active,
  badge,
  trailing,
  disabled,
  open: controlledOpen,
  onOpenChange,
  align = 'end',
  triggerClassName,
  contentClassName,
  children,
}: HyperExpandableMenuProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [tipOpen, setTipOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;

  const handleOpenChange = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
    if (next) setTipOpen(false);
  };

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange}>
      <Tooltip
        open={tipOpen && !open}
        onOpenChange={(next, details) => {
          // Hover-only tooltip prevents a flash when focus returns to the trigger on menu close.
          if (next && details?.reason !== 'trigger-hover') return;
          setTipOpen(next);
        }}
      >
        <DropdownMenuTrigger
          disabled={disabled}
          render={
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  aria-label={ariaLabel}
                  data-hyper-expandable="true"
                  data-expanded={open ? 'true' : 'false'}
                  data-active={active ? 'true' : undefined}
                  className={hyperExpandableButtonClass(open, active, triggerClassName)}
                />
              }
            />
          }
        >
          <HyperExpandableButtonContent
            icon={icon}
            label={label}
            expanded={open}
            active={active}
            badge={badge}
            trailing={trailing}
          />
        </DropdownMenuTrigger>
        {tipOpen && !open && tooltip !== null ? (
          <TooltipContent side="bottom">{tooltip ?? label}</TooltipContent>
        ) : null}
      </Tooltip>
      <DropdownMenuContent align={align} className={contentClassName}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Compact icon-only popover trigger that expands smoothly to show its label while its popover is open. */
export function HyperExpandablePopover({
  icon,
  label,
  ariaLabel,
  tooltip,
  active,
  badge,
  trailing,
  disabled,
  open: controlledOpen,
  onOpenChange,
  align = 'end',
  triggerClassName,
  contentClassName,
  children,
}: HyperExpandableMenuProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [tipOpen, setTipOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;

  const handleOpenChange = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
    if (next) setTipOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <Tooltip
        open={tipOpen && !open}
        onOpenChange={(next, details) => {
          if (next && details?.reason !== 'trigger-hover') return;
          setTipOpen(next);
        }}
      >
        <PopoverTrigger
          disabled={disabled}
          render={
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  aria-label={ariaLabel}
                  data-hyper-expandable="true"
                  data-expanded={open ? 'true' : 'false'}
                  data-active={active ? 'true' : undefined}
                  className={hyperExpandableButtonClass(open, active, triggerClassName)}
                />
              }
            />
          }
        >
          <HyperExpandableButtonContent
            icon={icon}
            label={label}
            expanded={open}
            active={active}
            badge={badge}
            trailing={trailing}
          />
        </PopoverTrigger>
        {tipOpen && !open && tooltip !== null ? (
          <TooltipContent side="bottom">{tooltip ?? label}</TooltipContent>
        ) : null}
      </Tooltip>
      <PopoverContent align={align} className={contentClassName}>
        {children}
      </PopoverContent>
    </Popover>
  );
}

export interface HyperExpandableSearchProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  tooltip?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Icon-only search button that expands smoothly into a focused search field on click
 * and collapses back when blurred (or dismissed with Escape) while empty.
 */
export function HyperExpandableSearch({
  value,
  onChange,
  placeholder = translate('hyperDatabase.search'),
  ariaLabel = translate('hyperDatabase.search'),
  tooltip,
  disabled,
  className,
}: HyperExpandableSearchProps) {
  const { tr } = useTr();
  const [open, setOpen] = useState(false);
  const expanded = open || value.length > 0;
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  return (
    <div
      ref={containerRef}
      data-hyper-expandable-search="true"
      data-expanded={expanded ? 'true' : 'false'}
      onBlur={event => {
        if (containerRef.current?.contains(event.relatedTarget as Node | null)) return;
        setOpen(false);
      }}
      className={cn(
        'relative flex h-7 shrink-0 items-center overflow-hidden rounded-lg transition-[width,background-color,border-color,box-shadow] duration-200 ease-out',
        expanded
          ? 'w-44 border border-input bg-background px-2 shadow-xs focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30'
          : 'w-7 border border-transparent bg-transparent',
        className,
      )}
    >
      {expanded ? (
        <>
          <Search aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            dir="auto"
            value={value}
            disabled={disabled}
            aria-label={ariaLabel}
            placeholder={placeholder}
            onFocus={() => setOpen(true)}
            onChange={event => onChange(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              if (value) {
                onChange('');
              } else {
                setOpen(false);
                if (typeof requestAnimationFrame === 'function') {
                  requestAnimationFrame(() => triggerRef.current?.focus());
                }
              }
            }}
            className="ms-1.5 min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
          {value ? (
            <button
              type="button"
              aria-label={tr('hyperDatabase.clearSearchLabel', { namedArgs: { label: ariaLabel.toLocaleLowerCase() } })}
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                onChange('');
                if (open) inputRef.current?.focus();
              }}
              className="ms-1 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </>
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                ref={triggerRef}
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={disabled}
                aria-label={ariaLabel}
                aria-expanded={false}
                data-hyper-expandable="true"
                data-expanded="false"
                onClick={() => setOpen(true)}
                className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
              />
            }
          >
            <Search className="size-4" />
          </TooltipTrigger>
          <TooltipContent side="bottom">{tooltip ?? ariaLabel}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}
