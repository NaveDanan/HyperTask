import { describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HyperHubSourceKind, HyperHubTaskView } from '@shared/HyperTaskHub';
import { HyperHubM3Fixture } from '@shared/HyperTaskHub.fixtures';
import { HyperTaskHubView } from '../HyperTaskHubView';
import { HyperHubCardMenuItems, type HyperHubCardActions } from './HyperHubCard';

vi.mock('@/i18n', async original => {
  const i18n = await original<typeof import('@/i18n')>();
  return { ...i18n, useTr: () => ({ tr: i18n.tr, plural: i18n.plural }) };
});

const noop = () => {};
const html = () => renderToStaticMarkup(<HyperTaskHubView snapshot={HyperHubM3Fixture} loading={false} error={null} refreshing={false}
  nowMs={Date.parse(HyperHubM3Fixture.asOf.iso)} view="board" onViewChange={noop} onRefresh={noop} onRetry={noop} onFeedback={noop} onOpenSource={noop} onSetup={noop} />);

function collectElements(node: ReactNode, predicate: (el: ReactElement<Record<string, unknown>>) => boolean): ReactElement<Record<string, unknown>>[] {
  const result: ReactElement<Record<string, unknown>>[] = [];
  const walk = (current: ReactNode) => {
    if (Array.isArray(current)) {
      current.forEach(walk);
      return;
    }
    if (!isValidElement(current)) return;
    const el = current as ReactElement<Record<string, unknown>>;
    if (predicate(el)) {
      result.push(el);
      return;
    }
    if (el.props.children) walk(el.props.children as ReactNode);
    if (typeof el.type === 'function') {
      try {
        walk((el.type as (props: Record<string, unknown>) => ReactNode)(el.props));
      } catch {
        // Ignore hook-based primitives when walking static subtrees.
      }
    }
  };
  walk(node);
  return result;
}

describe('Triage', () => {
  const triage = HyperHubM3Fixture.tasks.filter(task => task.state === 'review');

  it('shows every mail suggestion in Triage with its concise summarized title, quoted sentence and rule', () => {
    expect(triage.length).toBeGreaterThan(1);
    const markup = html();
    for (const task of triage) {
      expect(markup).toContain(task.title);
      if (task.reviewSpan) {
        expect(markup).toContain(task.reviewSpan.rule);
        expect(task.title).not.toBe(task.reviewSpan.excerpt);
      }
    }
  });

  it('highlights the trigger phrase when the span falls inside the excerpt', () => {
    const marked = triage.find(task => task.reviewSpan?.start !== undefined && task.reviewSpan.end !== undefined && task.reviewSpan.end <= task.reviewSpan.excerpt.length);
    if (!marked?.reviewSpan) return;
    const { excerpt, start, end } = marked.reviewSpan;
    expect(html()).toContain(`<mark class="rounded-sm bg-warning/15 px-0.5 text-foreground">${excerpt.slice(start, end).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</mark>`);
  });

  it('labels suggestions from a cohort still in preview', () => {
    expect(html()).toContain('Suggestion (preview)');
  });

  it('offers Merge or Keep separate for a possible duplicate, never merging silently', () => {
    const suggestion = HyperHubM3Fixture.linkSuggestions?.[0];
    expect(suggestion).toBeDefined();
    const markup = html();
    expect(markup).toContain('Possibly the same as');
    expect(markup).toContain('Keep separate');
  });

  it('keeps bidirectional isolation for Hebrew excerpts and attaches original-text hover triggers to Triage cards', () => {
    expect(triage.some(task => /[֐-׿]/.test(task.reviewSpan?.excerpt ?? ''))).toBe(true);
    const markup = html();
    expect(markup).toContain('<blockquote dir="auto"');
    expect(markup).toContain('data-hyper-triage-origin-trigger');
  });

  it.each([
    ['outlook-mail', 'Mail', 'Re: Release tasks'],
    ['jira', 'Jira', 'ENG-317'],
    ['hypertask', 'HyperTask', 'Design handoff'],
    ['newsletter-task', 'Newsletter Gantt', 'Sunday edition'],
    ['outlook-calendar', 'Meeting', 'Weekly sync'],
  ] as [HyperHubSourceKind, string, string][])(
    'includes a Go to source item in the 3-dot dropdown for openable %s triage sources',
    (kind, sourceName, label) => {
      const openSource = vi.fn();
      const actions: HyperHubCardActions = { feedback: vi.fn(), openSource };
      const source = {
        evidenceId: `ev-${kind}`,
        connectionId: `conn-${kind}`,
        kind,
        role: 'origin' as const,
        label,
        handle: `handle-${kind}`,
        openable: true,
        stale: false,
      };
      const task: HyperHubTaskView = { ...triage[0], sources: [source] };
      const tree = (
        <HyperHubCardMenuItems
          task={task}
          actions={actions}
          nowMs={Date.parse(HyperHubM3Fixture.asOf.iso)}
          zone={HyperHubM3Fixture.settings.zone}
          workdays={HyperHubM3Fixture.settings.workdays}
        />
      );
      const goToSourceItems = collectElements(tree, el => 'data-hyper-go-to-source' in el.props);
      expect(goToSourceItems).toHaveLength(1);
      expect(goToSourceItems[0].props.disabled).toBeFalsy();
      (goToSourceItems[0].props.onClick as () => void)();
      expect(openSource).toHaveBeenCalledWith(source);
      const text = renderToStaticMarkup(<>{goToSourceItems[0].props.children as ReactNode}</>);
      expect(text).toContain('Go to source');
      expect(text).toContain(sourceName);
      expect(text).toContain(label);
    },
  );

  it('gracefully disables Go to source when a triage item has no openable source link', () => {
    const openSource = vi.fn();
    const actions: HyperHubCardActions = { feedback: vi.fn(), openSource };
    const task: HyperHubTaskView = {
      ...triage[0],
      sources: [{ ...triage[0].sources[0], openable: false, handle: '' }],
    };
    const tree = (
      <HyperHubCardMenuItems
        task={task}
        actions={actions}
        nowMs={Date.parse(HyperHubM3Fixture.asOf.iso)}
        zone={HyperHubM3Fixture.settings.zone}
        workdays={HyperHubM3Fixture.settings.workdays}
      />
    );
    const goToSourceItems = collectElements(tree, el => 'data-hyper-go-to-source' in el.props);
    expect(goToSourceItems).toHaveLength(1);
    expect(goToSourceItems[0].props.disabled).toBe(true);
    const text = renderToStaticMarkup(<>{goToSourceItems[0].props.children as ReactNode}</>);
    expect(text).toContain('Go to source');
    expect(text).toContain('Source link unavailable');
  });
});
