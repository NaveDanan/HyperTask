import { describe, expect, it, vi } from 'vitest';

vi.mock('@/i18n', async original => {
  const i18n = await original<typeof import('@/i18n')>();
  return { ...i18n, useTr: () => ({ tr: i18n.tr, plural: i18n.plural }) };
});
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HyperHubTaskView } from '@shared/HyperTaskHub';
import { HyperHubM3Fixture } from '@shared/HyperTaskHub.fixtures';
import {
  HyperTriageOriginContent,
  HyperTriageOriginPopover,
  hyperTriageOriginModel,
} from './HyperTriageOriginPopover';

function findElements(node: ReactNode, predicate: (el: ReactElement<Record<string, unknown>>) => boolean): ReactElement<Record<string, unknown>>[] {
  const found: ReactElement<Record<string, unknown>>[] = [];
  const visit = (current: ReactNode) => {
    if (Array.isArray(current)) {
      current.forEach(visit);
      return;
    }
    if (!isValidElement(current)) return;
    const el = current as ReactElement<Record<string, unknown>>;
    if (predicate(el)) {
      found.push(el);
      return;
    }
    if (el.props.children) visit(el.props.children as ReactNode);
    if (typeof el.type === 'function') {
      try {
        const rendered = (el.type as (props: Record<string, unknown>) => ReactNode)(el.props);
        visit(rendered);
      } catch {
        // Ignore hook-based primitives when walking static subtrees.
      }
    }
  };
  visit(node);
  return found;
}

describe('HyperTriageOriginPopover', () => {
  const nowMs = Date.parse(HyperHubM3Fixture.asOf.iso);
  const zone = HyperHubM3Fixture.settings.zone;
  const hebrewTriage = HyperHubM3Fixture.tasks.find(
    task => task.state === 'review' && /[\u0590-\u05ff]/.test(task.reviewSpan?.originalText ?? ''),
  )!;

  it('extracts original text, metadata, highlight offsets, and openable source', () => {
    const model = hyperTriageOriginModel(hebrewTriage, nowMs, zone);
    expect(model.rawText).toContain(hebrewTriage.reviewSpan!.excerpt);
    expect(model.subject).toBe(hebrewTriage.reviewSpan!.subject);
    expect(model.sender).toBe(hebrewTriage.reviewSpan!.sender);
    expect(model.channelLabel).toBe('Inbox');
    expect(model.highlightRange).not.toBeNull();
    expect(model.rawText.slice(model.highlightRange!.start, model.highlightRange!.end)).toBe(hebrewTriage.reviewSpan!.excerpt);
    expect(model.openableSource).toEqual(hebrewTriage.sources[0]);
  });

  it('renders original Hebrew/English text with dir="auto", highlight mark, scroll area, and source metadata', () => {
    const markup = renderToStaticMarkup(
      <HyperTriageOriginContent task={hebrewTriage} nowMs={nowMs} zone={zone} onOpenSource={vi.fn()} />,
    );
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('data-hyper-triage-origin-content');
    expect(markup).toContain('data-hyper-triage-original-text');
    expect(markup).toContain('dir="auto"');
    expect(markup).toContain('max-h-60 overflow-y-auto');
    expect(markup).toContain(hebrewTriage.reviewSpan!.subject!);
    expect(markup).toContain('Inbox');
    expect(markup).toContain('<mark');
    expect(markup).toContain('Go to source');
  });

  it('shows the task description above the original message, each line in its own direction', () => {
    const description = 'בקשה מאת Noa Tal במייל בנושא "QA handoff":\nנא לשלוח את קובץ ה-QA מחר.\nDue: Mon, Nov 30, 2026';
    const task = { ...hebrewTriage, reviewSpan: { ...hebrewTriage.reviewSpan!, description } };
    expect(hyperTriageOriginModel(task, nowMs, zone).description).toBe(description);
    const markup = renderToStaticMarkup(<HyperTriageOriginContent task={task} nowMs={nowMs} zone={zone} onOpenSource={vi.fn()} />);
    expect(markup).toContain('Task description');
    expect(markup).toContain('data-hyper-triage-description');
    expect(markup).toContain('whitespace-pre-line');
    expect(markup.indexOf('data-hyper-triage-description')).toBeLessThan(markup.indexOf('data-hyper-triage-original-text'));
    expect(renderToStaticMarkup(<HyperTriageOriginContent task={hebrewTriage} nowMs={nowMs} zone={zone} />)).not.toContain('data-hyper-triage-description');
  });

  it('triggers onOpenSource when clicking Go to source inside the popover', () => {
    const onOpenSource = vi.fn();
    const buttons = findElements(
      <HyperTriageOriginContent task={hebrewTriage} nowMs={nowMs} zone={zone} onOpenSource={onOpenSource} />,
      el => 'data-hyper-triage-origin-open' in el.props,
    );
    expect(buttons).toHaveLength(1);
    (buttons[0].props.onClick as () => void)();
    expect(onOpenSource).toHaveBeenCalledWith(hebrewTriage.sources[0]);
  });

  it('gracefully handles triage tasks without reviewSpan or without an openable source', () => {
    const plainTask: HyperHubTaskView = {
      ...hebrewTriage,
      title: 'Confirm RTL examples with Design',
      reviewSpan: undefined,
      sources: [{ ...hebrewTriage.sources[0], openable: false, handle: '' }],
    };
    const model = hyperTriageOriginModel(plainTask, nowMs, zone);
    expect(model.openableSource).toBeUndefined();
    const markup = renderToStaticMarkup(
      <HyperTriageOriginContent task={plainTask} nowMs={nowMs} zone={zone} onOpenSource={vi.fn()} />,
    );
    expect(markup).toContain('Source context');
    expect(markup).toContain('Confirm RTL examples with Design');
    expect(markup).not.toContain('data-hyper-triage-origin-open');
  });

  it('wraps children in a hover/focus trigger marker without remounting or leaking markup', () => {
    const markup = renderToStaticMarkup(
      <HyperTriageOriginPopover task={hebrewTriage} nowMs={nowMs} zone={zone}>
        <span>Card body</span>
      </HyperTriageOriginPopover>,
    );
    expect(markup).toContain('data-hyper-triage-origin-trigger');
    expect(markup).toContain('Card body');
  });
});
