/**
 * Direction-aware icons. Icons whose meaning follows the reading direction mirror in
 * right-to-left locales through the shared `hyper-mirror-icon` utility (HyperDirection.css).
 * It uses the individual CSS `scale` property, so it composes with Tailwind's `rotate-*`
 * state rotations: write the expanded state as `rotate-[calc(90deg*var(--hyper-inline-sign))]`.
 *
 * - In JSX, add `hyper-mirror-icon` to the icon's className.
 * - Where an icon is passed as a component (`icon: List`), pass `hyperMirrorIcon(List)`.
 * - Icons that carry digits or checkmarks keep those glyphs readable and only move them to
 *   the inline start: use HyperListOrderedIcon, HyperListChecksIcon and HyperListTodoIcon.
 *
 * Logos, checkmarks, search, clocks, media controls, charts, file types and other icons
 * whose meaning doesn't depend on direction stay as drawn.
 */
import { forwardRef } from 'react';
import { createLucideIcon, ListChecks, ListOrdered, ListTodo, type LucideIcon, type LucideProps } from 'lucide-react';
import { useHyperDirection } from '@/i18n';
import { cn } from '@/lib/utils';

export const HYPER_MIRROR_ICON_CLASS = 'hyper-mirror-icon';

const mirrored = new WeakMap<LucideIcon, LucideIcon>();

/** The same icon, drawn mirrored in right-to-left locales. */
export function hyperMirrorIcon(Icon: LucideIcon): LucideIcon {
  const cached = mirrored.get(Icon);
  if (cached) return cached;
  const Mirrored = forwardRef<SVGSVGElement, Omit<LucideProps, 'ref'>>(({ className, ...props }, ref) => (
    <Icon ref={ref} {...props} className={cn(HYPER_MIRROR_ICON_CLASS, className)} />
  ));
  Mirrored.displayName = `HyperMirrored(${Icon.displayName ?? 'Icon'})`;
  mirrored.set(Icon, Mirrored);
  return Mirrored;
}

// Lucide's list icons with the markers moved to the right edge (Material's *_rtl variants).
const ListChecksRtl = createLucideIcon('hyper-list-checks-rtl', [
  ['path', { d: 'M3 5h8', key: 'line-1' }],
  ['path', { d: 'M3 12h8', key: 'line-2' }],
  ['path', { d: 'M3 19h8', key: 'line-3' }],
  ['path', { d: 'm15 17 2 2 4-4', key: 'check-2' }],
  ['path', { d: 'm15 7 2 2 4-4', key: 'check-1' }],
]);

const ListTodoRtl = createLucideIcon('hyper-list-todo-rtl', [
  ['path', { d: 'M3 5h8', key: 'line-1' }],
  ['path', { d: 'M3 12h8', key: 'line-2' }],
  ['path', { d: 'M3 19h8', key: 'line-3' }],
  ['path', { d: 'm15 17 2 2 4-4', key: 'check' }],
  ['rect', { x: '15', y: '4', width: '6', height: '6', rx: '1', key: 'box' }],
]);

const ListOrderedRtl = createLucideIcon('hyper-list-ordered-rtl', [
  ['path', { d: 'M3 5h10', key: 'line-1' }],
  ['path', { d: 'M3 12h10', key: 'line-2' }],
  ['path', { d: 'M3 19h10', key: 'line-3' }],
  ['path', { d: 'M18.5 4h1v5', key: 'one' }],
  ['path', { d: 'M18.5 9h2', key: 'one-base' }],
  ['path', { d: 'M21 20h-3.1c0-1 2.6-1.925 2.6-3.5a1.5 1.5 0 0 0-2.6-1.02', key: 'two' }],
]);

function hyperDirectionalIcon(name: string, ltr: LucideIcon, rtl: LucideIcon): LucideIcon {
  const Icon = forwardRef<SVGSVGElement, Omit<LucideProps, 'ref'>>((props, ref) => {
    const Drawn = useHyperDirection() === 'rtl' ? rtl : ltr;
    return <Drawn ref={ref} {...props} />;
  });
  Icon.displayName = name;
  return Icon;
}

export const HyperListChecksIcon = hyperDirectionalIcon('HyperListChecksIcon', ListChecks, ListChecksRtl);
export const HyperListTodoIcon = hyperDirectionalIcon('HyperListTodoIcon', ListTodo, ListTodoRtl);
export const HyperListOrderedIcon = hyperDirectionalIcon('HyperListOrderedIcon', ListOrdered, ListOrderedRtl);
