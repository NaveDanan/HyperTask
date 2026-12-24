// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import type { HyperAgentTraceEntry } from '@shared/HyperAgent';
import {
  HYPER_BOTS_DEFAULT_SETTINGS,
  type HyperBotsApproval,
  type HyperBotsEvent,
  type HyperBotsRunSummary,
} from '@shared/HyperBots';
import { HyperBotTurnActivity } from './HyperBotTurnActivity';
import { hyperBotFormatToolRow, hyperBotToolGroupHeadline } from './HyperBotApprovalFormat';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2026-12-23T14:00:00.000Z';

const makeRun = (patch: Partial<HyperBotsRunSummary> = {}): HyperBotsRunSummary => ({
  id: id(90),
  roomId: 'ops',
  botId: 'scout',
  triggerMessageId: id(1),
  model: 'gpt-5',
  status: 'running',
  steps: 1,
  error: null,
  createdAt: at,
  updatedAt: at,
  ...patch,
});

const makeApproval = (n: number, patch: Partial<HyperBotsApproval> = {}): HyperBotsApproval => ({
  id: id(n),
  runId: id(90),
  roomId: 'ops',
  botId: 'scout',
  toolCallId: 'call_' + n,
  tool: 'bot_read_file',
  access: 'read',
  args: { name: 'files/budget.xlsx' },
  card: null,
  delivery: null,
  summary: 'Read a bot file · budget.xlsx',
  destination: 'Scout workspace',
  status: 'done',
  decidedBy: 'policy',
  result: null,
  error: null,
  createdAt: at,
  updatedAt: at,
  ...patch,
});

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

let mounted: { root: Root; container: HTMLElement } | null = null;
let oldHypertask: PropertyDescriptor | undefined;

afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
  if (oldHypertask) {
    Object.defineProperty(window, 'hypertask', oldHypertask);
    oldHypertask = undefined;
  } else {
    Reflect.deleteProperty(window, 'hypertask');
  }
  vi.useRealTimers();
});

function stubEvents() {
  let listener: ((event: HyperBotsEvent) => void) | undefined;
  const off = vi.fn();
  oldHypertask = Object.getOwnPropertyDescriptor(window, 'hypertask');
  Object.defineProperty(window, 'hypertask', {
    configurable: true,
    value: {
      hyperBots: {
        onEvent: (handler: (event: HyperBotsEvent) => void) => {
          listener = handler;
          return off;
        },
        stopRun: vi.fn(),
      },
    },
  });
  return {
    emit: (event: HyperBotsEvent) => act(() => listener?.(event)),
    off,
  };
}

function mountActivity(props: {
  run: HyperBotsRunSummary;
  approvals?: HyperBotsApproval[];
  showBotName?: boolean;
  onDecide?: (approvalId: string, approved: boolean) => void;
}) {
  const container = document.createElement('div');
  container.setAttribute('data-hyper-bot', '');
  document.body.append(container);
  const root = createRoot(container);
  const onDecide = props.onDecide ?? vi.fn();
  const render = (next = props) =>
    act(() =>
      root.render(
        <HyperBotTurnActivity
          run={next.run}
          botName="Scout"
          showBotName={next.showBotName}
          approvals={next.approvals ?? []}
          settings={HYPER_BOTS_DEFAULT_SETTINGS}
          deciding={[]}
          onDecide={onDecide}
        />,
      ),
    );
  render(props);
  mounted = { root, container };
  return { container, render, onDecide };
}

describe('HyperBotTurnActivity (Antigravity CoT UI)', () => {
  it('streams live thoughts, tools, and plan updates, ticks elapsed seconds, and collapses cleanly on finish', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-23T14:00:00.000Z'));
    const bus = stubEvents();
    const run = makeRun({ startedAt: Date.now() });
    const scope = { kind: 'bot-run' as const, id: run.id, roomId: run.roomId, botId: run.botId };
    const { container } = mountActivity({ run });

    // Start live reasoning
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: { kind: 'thought.started', step: 1, thoughtId: 't1', seq: 1, at: Date.now(), scope },
    });
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: {
        kind: 'thought.delta',
        step: 1,
        thoughtId: 't1',
        text: 'Inspecting Q4 workbook and checking variance rows.',
        seq: 2,
        at: Date.now(),
        scope,
      },
    });

    // Level 0 displays active rotating spinner + shimmering Thinking + elapsed seconds
    const spinner = container.querySelector('svg[data-slot="spinner"]');
    expect(spinner).not.toBeNull();
    expect(spinner?.classList.contains('animate-spin')).toBe(true);
    expect(container.querySelector('.hb-cot-shimmer')?.textContent).toBe('Thinking');
    expect(container.querySelector('.hb-cot-thought__text')?.textContent).toContain('Inspecting Q4 workbook');

    // Advance timer by 4 seconds -> live elapsed seconds updates
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(container.querySelector('.hb-cot-dur')?.textContent).toBe('4s');

    // Emit plan + file read + patch edit
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: {
        kind: 'plan.updated',
        plan: {
          plan: [
            { step: 'Read budget files', status: 'completed' },
            { step: 'Patch summary report', status: 'in_progress' },
          ],
          updatedAt: at,
        },
        seq: 3,
        at: Date.now(),
        scope,
      },
    });
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: {
        kind: 'tool.started',
        step: 1,
        callId: 'c1',
        tool: 'bot_read_file',
        title: 'Read a bot file · Q4_budget.xlsx',
        target: 'files/Q4_budget.xlsx',
        args: { name: 'files/Q4_budget.xlsx' },
        seq: 4,
        at: Date.now(),
        scope,
      },
    });
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: {
        kind: 'tool.completed',
        step: 1,
        callId: 'c1',
        target: 'files/Q4_budget.xlsx',
        ok: true,
        durationMs: 420,
        seq: 5,
        at: Date.now(),
        scope,
      },
    });
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: {
        kind: 'tool.started',
        step: 2,
        callId: 'c2',
        tool: 'bot_apply_patch',
        title: 'Update report.md',
        target: 'report.md',
        args: { files: ['report.md'], addedLines: 14, removedLines: 3 },
        seq: 6,
        at: Date.now(),
        scope,
      },
    });

    // Inline step progress ring + plan checklist visible while active
    expect(container.querySelector('.hb-cot-steps-pill')?.textContent).toContain('1/2 steps');
    expect(container.querySelector('.hyper-agent-plan')).not.toBeNull();

    // Grouped headline combines explore + edit naturally, never shows "(allowed by policy)"
    expect(container.querySelector('.hb-cot-toggle--l1')?.textContent).toBe('Explored files, edited files');
    const rows = [...container.querySelectorAll('.hb-cot-row')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Analyzed');
    expect(rows[0]!.textContent).toContain('Q4_budget.xlsx');
    expect(rows[0]!.textContent).not.toContain('Read a bot file');
    expect(rows[0]!.textContent).not.toContain('allowed by policy');
    expect(rows[1]!.textContent).toContain('Edited');
    expect(rows[1]!.textContent).toContain('report.md');
    expect(rows[1]!.querySelector('.hb-cot-diff--add')?.textContent).toBe('+14');
    expect(rows[1]!.querySelector('.hb-cot-diff--del')?.textContent).toBe('-3');
    // Active edit tool row shows rotating blue spinner
    expect(rows[1]!.querySelector('svg[data-slot="spinner"]')?.classList.contains('animate-spin')).toBe(true);

    // Finish run -> auto-collapses to "Worked for 4s" without active spinners
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: {
        kind: 'tool.completed',
        step: 2,
        callId: 'c2',
        ok: true,
        durationMs: 310,
        seq: 7,
        at: Date.now(),
        scope,
      },
    });
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: { kind: 'run.finished', outcome: 'final', seq: 8, at: Date.now(), scope },
    });

    const l0 = container.querySelector<HTMLButtonElement>('.hb-cot-toggle--l0')!;
    expect(l0.getAttribute('aria-expanded')).toBe('false');
    expect(l0.textContent).toContain('Worked for 4s');
    expect(container.querySelector('svg[data-slot="spinner"]')).toBeNull();
    expect(container.querySelector('.hb-cot-body')).toBeNull();
  });

  it('hydrates persisted run.trace cleanly, expands on click, and opens Level 3 tool detail boxes', () => {
    const trace: HyperAgentTraceEntry[] = [
      {
        kind: 'thought',
        id: 'thought-1',
        step: 1,
        text: 'First I will inspect notes.md and then update summary.md.',
        startedAt: 1_000,
        finishedAt: 3_500,
      },
      {
        kind: 'tool',
        id: 'tool-1',
        step: 1,
        tool: 'bot_read_file',
        title: 'Read a bot file · notes.md',
        target: 'notes.md',
        args: { name: 'notes.md', offset: 1, limit: 40 },
        status: 'done',
        startedAt: 3_600,
        finishedAt: 4_100,
        durationMs: 500,
      },
      {
        kind: 'tool',
        id: 'tool-2',
        step: 2,
        tool: 'bot_apply_patch',
        title: 'Update summary.md',
        target: 'summary.md',
        args: { files: ['summary.md'], addedLines: 9, removedLines: 2 },
        status: 'done',
        startedAt: 4_200,
        finishedAt: 5_000,
        durationMs: 800,
      },
    ];
    const run = makeRun({
      status: 'done',
      startedAt: 1_000,
      finishedAt: 15_000,
      durationMs: 14_000,
      trace,
      workPlan: {
        plan: [
          { step: 'Read notes', status: 'completed' },
          { step: 'Write summary', status: 'completed' },
        ],
        updatedAt: at,
      },
    });
    const { container } = mountActivity({ run });

    // Persisted finished turn starts collapsed with duration & 2/2 steps ring
    const l0 = container.querySelector<HTMLButtonElement>('.hb-cot-toggle--l0')!;
    expect(l0.getAttribute('aria-expanded')).toBe('false');
    expect(l0.textContent).toContain('Worked for 14s');
    expect(container.querySelector('.hb-cot-steps-pill')?.textContent).toContain('2/2 steps');

    // Click Level 0 to expand thoughts & tool cluster
    act(() => l0.click());
    expect(l0.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.hb-cot-thought__text')?.textContent).toContain('inspect notes.md');
    const rows = [...container.querySelectorAll('.hb-cot-row')];
    expect(rows).toHaveLength(2);
    expect(container.querySelector('.hb-cot-row__range')?.textContent).toBe('#L1-41');
    // Edited rows render the Antigravity eye icon without a redundant trailing chevron.
    expect(rows[1]!.querySelector('.hb-cot-row__eye')).not.toBeNull();
    expect(rows[1]!.querySelector('.hb-cot-row__chevron')).toBeNull();

    // Click Level 2 tool row to open Level 3 inline detail card
    const firstRow = container.querySelector<HTMLElement>('.hb-cot-row')!;
    act(() => firstRow.click());
    const detail = container.querySelector('.hb-cot-detail');
    expect(detail).not.toBeNull();
    expect(detail?.textContent).toContain('notes.md');
    expect(detail?.textContent).toContain('Read a bot file');

    // Click steps pill to toggle inline plan checklist
    const stepsBtn = container.querySelector<HTMLButtonElement>('.hb-cot-steps-pill')!;
    act(() => stepsBtn.click());
    expect(container.querySelector('.hyper-agent-plan')).not.toBeNull();
    expect(container.querySelector('.hyper-agent-plan')?.textContent).toContain('Read notes');
  });

  it('keeps pending approval cards always visible and actionable even when work history is collapsed', () => {
    const run = makeRun({ status: 'waiting_approval' });
    const pending = makeApproval(5, {
      tool: 'jira_create_issue',
      access: 'write',
      status: 'pending',
      decidedBy: null,
      summary: 'Create OPS issue "Fix spinner"',
      destination: 'Jira project OPS',
    });
    const { container, onDecide } = mountActivity({ run, approvals: [pending] });

    expect(container.textContent).toContain('Waiting for you');
    expect(container.textContent).toContain('Create OPS issue "Fix spinner"');
    const approveBtn = [...container.querySelectorAll('button')].find(b => b.textContent === 'Create issue')!;
    act(() => approveBtn.click());
    expect(onDecide).toHaveBeenCalledWith(id(5), true);
  });

  it('formats search queries without overwriting them with the file name and renders Hebrew CoT labels', async () => {
    const formatted = hyperBotFormatToolRow({
      tool: 'bot_search_files',
      args: { query: 'variance', name: 'budget.xlsx' },
      status: 'done',
    });
    expect(formatted.verb).toBe('Searched');
    expect(formatted.target).toBe('"variance"');
    expect(formatted.fileName).toBe('budget.xlsx');
    expect(hyperBotToolGroupHeadline(['explore', 'edit'], false)).toBe('Explored files, edited files');

    await withHyperTestLocale('he', () => {
      const run = makeRun({
        status: 'done',
        durationMs: 12_000,
        trace: [
          { kind: 'thought', id: 'th-he', step: 1, text: 'בודק את הקבצים בפרויקט.', startedAt: 0, finishedAt: 12_000 },
        ],
      });
      const { container } = mountActivity({ run });
      expect(container.querySelector('.hb-cot-toggle--l0')?.textContent).toContain('חשב במשך 12s');
      act(() => mounted!.root.unmount());
      mounted?.container.remove();
      mounted = null;
    });
  });

  it('exempts spinners from prefers-reduced-motion in HyperBot.css and uses logical properties in HyperBotCoT.css', () => {
    const botCss = readFileSync('src/renderer/features/hyper-bots/HyperBot.css', 'utf8');
    const cotCss = readFileSync('src/renderer/features/hyper-bots/HyperBotCoT.css', 'utf8');

    expect(botCss).toContain("[data-hyper-bot] *:not(.animate-spin):not([data-slot='spinner']):not(.hb-spinner)");
    expect(botCss).not.toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\[data-hyper-bot\]\s*\*,/);
    expect(cotCss).toContain('@keyframes hyper-cot-spin');
    expect(cotCss).not.toMatch(/(?:^|[;\s])(?:margin|padding|border)-(?:left|right)\s*:/m);
    expect(cotCss).not.toMatch(/text-align:\s*(?:left|right)\b/);
  });

  it('deduplicates a trailing note event that repeats the just-completed thought text', () => {
    const bus = stubEvents();
    const run = makeRun({ startedAt: Date.now() });
    const scope = { kind: 'bot-run' as const, id: run.id, roomId: run.roomId, botId: run.botId };
    const { container } = mountActivity({ run });

    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: {
        kind: 'thought.completed',
        step: 1,
        thoughtId: 't-dup',
        text: 'Checking Staffing!E18 variance before patching.',
        durationMs: 1200,
        seq: 1,
        at: Date.now(),
        scope,
      },
    });
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: {
        kind: 'note',
        text: 'Checking Staffing!E18 variance before patching.',
        seq: 2,
        at: Date.now(),
        scope,
      },
    });

    expect(container.querySelectorAll('.hb-cot-thought')).toHaveLength(1);
    expect(container.querySelector('.hb-cot-thought__text')?.textContent).toBe(
      'Checking Staffing!E18 variance before patching.',
    );
  });

  it('replaces static Working with live status.updated 1-liners (with dir="auto") and clears cleanly on finish', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-23T14:00:00.000Z'));
    const bus = stubEvents();
    const run = makeRun({ startedAt: Date.now() });
    const scope = { kind: 'bot-run' as const, id: run.id, roomId: run.roomId, botId: run.botId };
    const { container } = mountActivity({ run });

    // Bare status bar before any tools/thoughts: receives model-summarised 1-liner
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: {
        kind: 'status.updated',
        text: 'בודק את גיליון התקציב',
        step: 1,
        source: 'model',
        seq: 1,
        at: Date.now(),
        scope,
      },
    });
    const bareText = container.querySelector('.hb-cot-status-text');
    expect(bareText?.textContent).toBe('בודק את גיליון התקציב');
    expect(bareText?.getAttribute('dir')).toBe('auto');
    expect(container.querySelector('svg[data-slot="spinner"]')).not.toBeNull();
    expect(container.querySelector('.hb-cot-dur')?.textContent).toBe('1s');

    // Once tools start, Level 0 disclosure button shows the live 1-liner instead of "Working"
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: {
        kind: 'tool.started',
        step: 1,
        callId: 'c1',
        tool: 'bot_read_file',
        title: 'Read budget.xlsx',
        target: 'budget.xlsx',
        seq: 2,
        at: Date.now(),
        scope,
      },
    });
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: {
        kind: 'status.updated',
        text: 'Inspecting Q4 budget sheet',
        step: 1,
        source: 'model',
        seq: 3,
        at: Date.now(),
        scope,
      },
    });

    const label = container.querySelector('.hb-cot-toggle--l0 .hb-cot-label');
    expect(label?.textContent).toBe('Inspecting Q4 budget sheet');
    expect(label?.getAttribute('dir')).toBe('auto');
    expect(container.querySelector('.hb-cot-toggle--l0')?.textContent).not.toContain('Working');
    expect(container.querySelector('.hb-cot-dur')?.textContent).toBe('3s');

    // Finish clears live status and restores clean "Worked for 3s"
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: { kind: 'tool.completed', step: 1, callId: 'c1', ok: true, durationMs: 250, seq: 4, at: Date.now(), scope },
    });
    bus.emit({
      type: 'agent',
      roomId: run.roomId,
      runId: run.id,
      event: { kind: 'run.finished', outcome: 'final', seq: 5, at: Date.now(), scope },
    });

    const l0 = container.querySelector('.hb-cot-toggle--l0');
    expect(l0?.textContent).toContain('Worked for 3s');
    expect(l0?.textContent).not.toContain('Inspecting Q4 budget sheet');
  });

  it('renders multi-paragraph thinking with bold lead-ins both live and in expanded finished turns', () => {
    const trace: HyperAgentTraceEntry[] = [
      {
        kind: 'thought',
        id: 'thought-mp',
        step: 1,
        text: '**Inspecting workbook**\nChecking Q4 variance rows.\n\n**Drafting summary**\nComparing totals against target.',
        startedAt: 1_000,
        finishedAt: 4_000,
        durationMs: 3_000,
      },
      {
        kind: 'tool',
        id: 'tool-mp',
        step: 1,
        tool: 'bot_read_file',
        title: 'Read budget.xlsx',
        target: 'budget.xlsx',
        status: 'done',
        startedAt: 4_100,
        finishedAt: 4_500,
        durationMs: 400,
      },
    ];
    const run = makeRun({
      status: 'done',
      startedAt: 1_000,
      finishedAt: 5_000,
      durationMs: 4_000,
      trace,
    });
    const { container } = mountActivity({ run });
    const l0 = container.querySelector<HTMLButtonElement>('.hb-cot-toggle--l0')!;
    act(() => l0.click());

    const paragraphs = [...container.querySelectorAll('.hb-cot-thought__text')];
    expect(paragraphs).toHaveLength(2);
    const strongs = [...container.querySelectorAll('.hb-cot-thought__strong')];
    expect(strongs.map(el => el.textContent)).toEqual(['Inspecting workbook', 'Drafting summary']);
    expect(paragraphs[0]!.textContent).toContain('Checking Q4 variance rows.');
    expect(paragraphs[1]!.textContent).toContain('Comparing totals against target.');
    expect(container.querySelector('.hb-cot-row')?.textContent).toContain('budget.xlsx');

    const cotCss = readFileSync('src/renderer/features/hyper-bots/HyperBotCoT.css', 'utf8');
    expect(cotCss).toContain('.hb-cot-label');
    expect(cotCss).toContain('text-overflow: ellipsis');
  });
});

// Replays ledger N8: a failed run whose model marked every step done showed "3/3 steps" with a green ring.
describe('HyperBotTurnActivity plan after a failed run', () => {
  const workPlan = {
    updatedAt: at,
    plan: [
      { step: 'Rewrite letter.docx', status: 'completed' as const },
      { step: 'Report blocker', status: 'completed' as const },
      { step: 'Check the result', status: 'in_progress' as const },
    ],
  };

  it('says the run failed instead of showing the plan as done', () => {
    stubEvents();
    const { container } = mountActivity({ run: makeRun({ status: 'failed', error: 'Rewrite rejected', workPlan }) });
    const pill = container.querySelector<HTMLButtonElement>('.hb-cot-steps-pill')!;
    expect(pill.textContent).toBe('Run failed · 2/3 steps');
    expect(container.querySelector('.hb-cot-ring')!.classList.contains('is-failed')).toBe(true);
    act(() => pill.click());
    const card = container.querySelector('.hyper-agent-plan')!;
    expect(card.getAttribute('data-outcome')).toBe('failed');
    expect(card.textContent).toContain('steps marked done may not have happened');
    expect(card.querySelector('[data-slot="spinner"]')).toBeNull();
  });

  it('keeps the plain count for a finished or owner-stopped run', () => {
    stubEvents();
    const { container, render } = mountActivity({ run: makeRun({ status: 'done', workPlan }) });
    expect(container.querySelector('.hb-cot-steps-pill')!.textContent).toBe('2/3 steps');
    render({ run: makeRun({ status: 'failed', error: 'Stopped by the owner.', stopReason: 'owner', workPlan }) });
    expect(container.querySelector('.hb-cot-steps-pill')!.textContent).toBe('2/3 steps');
    expect(container.querySelector('.hb-cot-ring')!.classList.contains('is-failed')).toBe(false);
  });

  it('names the failure in Hebrew', async () => {
    await withHyperTestLocale('he', () => {
      stubEvents();
      const { container } = mountActivity({ run: makeRun({ status: 'failed', error: 'x', workPlan }) });
      expect(container.querySelector('.hb-cot-steps-pill')!.textContent).toBe('ההרצה נכשלה · 2/3 שלבים');
    });
  });
});
