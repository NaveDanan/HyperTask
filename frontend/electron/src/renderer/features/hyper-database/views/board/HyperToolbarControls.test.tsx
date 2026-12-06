import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';

const hooks = vi.hoisted(() => ({ index: 0, values: [] as any[] }));
vi.mock('react', async original => {
  const react = await original<typeof import('react')>();
  return {
    ...react,
    useState: (initial: any) => {
      const i = hooks.index++;
      if (!(i in hooks.values)) hooks.values[i] = typeof initial === 'function' ? initial() : initial;
      return [
        hooks.values[i],
        (next: any) => {
          hooks.values[i] = typeof next === 'function' ? next(hooks.values[i]) : next;
        },
      ];
    },
    useRef: (initial: any) => {
      const i = hooks.index++;
      return (hooks.values[i] ??= { current: initial });
    },
    useEffect: () => {},
  };
});

import {
  HyperEmbeddedTitleButton,
  HyperExpandableDropdown,
  HyperExpandablePopover,
  HyperExpandableSearch,
} from './HyperToolbarControls';

function renderElement<T>(work: () => T): T {
  hooks.index = 0;
  return work();
}

function findNode(tree: any, predicate: (node: any) => boolean): any {
  if (!tree || typeof tree !== 'object') return null;
  if (Array.isArray(tree)) {
    for (const item of tree) {
      const found = findNode(item, predicate);
      if (found) return found;
    }
    return null;
  }
  if (predicate(tree)) return tree;
  const fromRender = tree.props?.render ? findNode(tree.props.render, predicate) : null;
  if (fromRender) return fromRender;
  return findNode(tree.props?.children, predicate);
}

beforeEach(() => {
  hooks.index = 0;
  hooks.values = [];
});

describe('HyperToolbarControls interactions', () => {
  it('expands HyperExpandableDropdown on open, suppresses tooltip flash on focus return, and collapses on close', () => {
    const work = () =>
      HyperExpandableDropdown({
        icon: <span />,
        label: 'Group by: Status',
        ariaLabel: 'Group by',
        tooltip: 'Group by: Status',
        active: true,
        children: <div>Menu</div>,
      });

    let tree = renderElement(work);
    const button = () => findNode(tree, n => n.props?.['aria-label'] === 'Group by');
    const tooltip = () => findNode(tree, n => n.type?.name === 'Tooltip');

    expect(tree.props.open).toBe(false);
    expect(button().props['data-expanded']).toBe('false');

    // Hover opens tooltip while collapsed; focus-return does not.
    tooltip().props.onOpenChange(true, { reason: 'trigger-focus' });
    tree = renderElement(work);
    expect(tooltip().props.open).toBe(false);

    tooltip().props.onOpenChange(true, { reason: 'trigger-hover' });
    tree = renderElement(work);
    expect(tooltip().props.open).toBe(true);

    // Clicking opens menu, expands the button label, and dismisses the tooltip.
    tree.props.onOpenChange(true);
    tree = renderElement(work);
    expect(tree.props.open).toBe(true);
    expect(button().props['data-expanded']).toBe('true');
    expect(tooltip().props.open).toBe(false);

    // Closing collapses back to icon-only.
    tree.props.onOpenChange(false);
    tree = renderElement(work);
    expect(tree.props.open).toBe(false);
    expect(button().props['data-expanded']).toBe('false');
  });

  it('expands HyperExpandablePopover on open and collapses on close', () => {
    const work = () =>
      HyperExpandablePopover({
        icon: <span />,
        label: 'Filter',
        ariaLabel: 'Filter',
        children: <div>Popover body</div>,
      });

    let tree = renderElement(work);
    const button = () => findNode(tree, n => n.props?.['aria-label'] === 'Filter');

    expect(tree.props.open).toBe(false);
    expect(button().props['data-expanded']).toBe('false');

    tree.props.onOpenChange(true);
    tree = renderElement(work);
    expect(tree.props.open).toBe(true);
    expect(button().props['data-expanded']).toBe('true');

    tree.props.onOpenChange(false);
    tree = renderElement(work);
    expect(tree.props.open).toBe(false);
    expect(button().props['data-expanded']).toBe('false');
  });

  it('expands HyperExpandableSearch on click, handles Escape clear/collapse, and collapses on empty blur', () => {
    let query = '';
    const onChange = vi.fn((next: string) => {
      query = next;
    });
    const work = () => HyperExpandableSearch({ value: query, onChange, ariaLabel: 'Search cards' });

    let tree = renderElement(work);
    expect(tree.props['data-expanded']).toBe('false');

    // Click icon button to expand.
    const trigger = findNode(tree, n => n.props?.['aria-label'] === 'Search cards' && n.props?.onClick);
    trigger.props.onClick();
    tree = renderElement(work);
    expect(tree.props['data-expanded']).toBe('true');

    // Type a search query.
    let input = findNode(tree, n => n.type === 'input');
    expect(input.props.dir).toBe('auto');
    input.props.onChange({ target: { value: 'release' } });
    tree = renderElement(work);
    expect(query).toBe('release');

    // Blurring while non-empty keeps search visible.
    tree.props.onBlur({ relatedTarget: null });
    tree = renderElement(work);
    expect(tree.props['data-expanded']).toBe('true');

    // First Escape clears query while staying expanded; second Escape collapses.
    input = findNode(tree, n => n.type === 'input');
    input.props.onFocus();
    tree = renderElement(work);
    input = findNode(tree, n => n.type === 'input');
    input.props.onKeyDown({ key: 'Escape', preventDefault: vi.fn() });
    tree = renderElement(work);
    expect(query).toBe('');
    expect(tree.props['data-expanded']).toBe('true');

    input = findNode(tree, n => n.type === 'input');
    input.props.onKeyDown({ key: 'Escape', preventDefault: vi.fn() });
    tree = renderElement(work);
    expect(tree.props['data-expanded']).toBe('false');

    // Expand again and blur while empty -> collapses immediately.
    findNode(tree, n => n.props?.['aria-label'] === 'Search cards' && n.props?.onClick).props.onClick();
    tree = renderElement(work);
    expect(tree.props['data-expanded']).toBe('true');
    tree.props.onBlur({ relatedTarget: null });
    tree = renderElement(work);
    expect(tree.props['data-expanded']).toBe('false');
  });

  it('invokes header.onOpen when HyperEmbeddedTitleButton is clicked', () => {
    const onOpen = vi.fn();
    const tree = renderElement(() =>
      HyperEmbeddedTitleButton({
        header: { title: 'Hyper-Calendar', icon: <span />, openLabel: 'Open calendar', onOpen },
      }),
    ) as ReactElement;
    const button = findNode(tree, n => n.props?.['data-hyper-embedded-title'] === 'true');
    expect(button.props['data-hyper-open-label']).toBe('Open calendar');
    button.props.onClick();
    expect(onOpen).toHaveBeenCalledOnce();
  });
});

// These tests use a small React harness and call the component or hook directly.
vi.mock('@/i18n', async (importOriginal) => {
  const i18n = await importOriginal<typeof import('@/i18n')>();
  return {
    ...i18n,
    useTr: () => ({ tr: i18n.tr, plural: i18n.plural }),
  };
});
