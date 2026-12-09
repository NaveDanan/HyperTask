import { describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HyperHubSourceKind, HyperHubTaskView } from '@shared/HyperTaskHub';
import { HyperHubM3Fixture } from '@shared/HyperTaskHub.fixtures';
import { hyperSummarizeTriageDescription } from '@shared/HyperTriageSummary';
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

  it('shows the to-do description under the title in place of the bare quote, one bidi paragraph per line', () => {
    const target = triage.find(task => /[֐-׿]/.test(task.reviewSpan?.excerpt ?? ''))!;
    const span = target.reviewSpan!;
    const description = hyperSummarizeTriageDescription({ excerpt: span.excerpt, originalText: span.originalText, subject: span.subject,
      sender: span.sender, rule: span.rule, aliases: ['Yael', 'יעל'], cohort: span.cohort, resolvedDate: span.resolvedDate });
    const snapshot = { ...HyperHubM3Fixture, tasks: HyperHubM3Fixture.tasks.map(task => task.id === target.id ? { ...task, reviewSpan: { ...span, description } } : task) };
    const markup = renderToStaticMarkup(<HyperTaskHubView snapshot={snapshot} loading={false} error={null} refreshing={false}
      nowMs={Date.parse(HyperHubM3Fixture.asOf.iso)} view="board" onViewChange={noop} onRefresh={noop} onRetry={noop} onFeedback={noop} onOpenSource={noop} onSetup={noop} />);
    expect(description.split('\n')[0]).toBe('נא לשלוח את קובץ ה-QA מחר. חשוב שנסיים לפני הבדיקה הסופית.');
    expect(description.split('\n').at(-1)).toBe('בקשה מאת Noa Tal <noa@example.org> במייל בנושא "QA handoff"');
    expect(markup).toContain('data-hyper-hub-description');
    expect(markup).toContain('[unicode-bidi:plaintext]');
    expect(markup).toContain('בקשה מאת Noa Tal &lt;noa@example.org&gt; במייל בנושא');
    expect(markup.split('<blockquote').length).toBe(html().split('<blockquote').length - 1);
  });

  it.each([
    ['English', 'Please send the Q4 budget by Thursday.', 'Dana Levi-Montalcini, Finance and Strategic Planning <dana.levi-montalcini@finance.example.com>',
      'RE: FW: Quarterly budget planning for the research and development group, all regions, including the revised headcount plan',
      'Following our long discussion with the finance team and the regional controllers, the board asked for the revised headcount numbers as well.'],
    ['Hebrew', 'נא לשלוח את התקציב הרבעוני עד יום חמישי.', 'דנה לוי-מונטלצ\'יני, אגף כספים ותכנון אסטרטגי <dana.levi@finance.example.co.il>',
      'תשובה: תכנון התקציב הרבעוני של קבוצת המחקר והפיתוח בכל האזורים, כולל תוכנית כוח האדם המעודכנת לשנה הבאה',
      'בהמשך לדיון הארוך עם צוות הכספים והבקרים האזוריים, ההנהלה ביקשה לקבל גם את מספרי כוח האדם המעודכנים לשנה הבאה.'],
  ])('leads the clamped %s card description with the request, however long the sender, subject and earlier context are', (_language, excerpt, sender, subject, earlier) => {
    const target = triage[0];
    const originalText = `${earlier}\n${excerpt}`;
    const description = hyperSummarizeTriageDescription({ excerpt, originalText, subject, sender, rule: 'Request addressed to you', aliases: ['Yael', 'יעל'] });
    const reviewSpan = { ...target.reviewSpan!, excerpt, start: 0, end: excerpt.length, originalText, subject, sender, description };
    const snapshot = { ...HyperHubM3Fixture, tasks: HyperHubM3Fixture.tasks.map(task => task.id === target.id ? { ...task, reviewSpan } : task) };
    const markup = renderToStaticMarkup(<HyperTaskHubView snapshot={snapshot} loading={false} error={null} refreshing={false}
      nowMs={Date.parse(HyperHubM3Fixture.asOf.iso)} view="board" onViewChange={noop} onRefresh={noop} onRetry={noop} onFeedback={noop} onOpenSource={noop} onSetup={noop} />);
    const shown = markup.match(/<p [^>]*data-hyper-hub-description[^>]*class="([^"]*)"[^>]*>([^<]*)<\/p>/u);
    expect(shown?.[1]).toContain('line-clamp-3');
    // The clamp shows the first lines: the request first, then the earlier sentence, and the long "from … in the email …" line last.
    const lines = shown![2].replace(/&quot;/g, '"').replace(/&#x27;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').split('\n');
    expect(lines.slice(0, 2)).toEqual([excerpt, earlier]);
    expect(lines.at(-1)).toContain(sender.slice(0, 20));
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
