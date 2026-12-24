// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, type HyperBotsMessage, type HyperBotsSnapshot } from '@shared/HyperBots';
import { HyperMarkdown } from '@/features/hyper-openbot/transcript/HyperMarkdown';
import { HyperTranscript } from '@/features/hyper-openbot/transcript';
import { textIsolatedSpans } from '@/lib/HyperTextDirection';
import { HyperBotThoughtBlock } from './HyperBotThoughtBlock';
import { HyperBotTranscript } from './HyperBotTranscript';

// N11 (docs/HYPER_BOT_FAILURES.md): a correct Hebrew confirmation showed a quoted date with its year and day swapped,
// because "20XX" (English letters) and the next number joined into one left-to-right run. Made-up values.
const bullet = '"12 במרץ 20XX" → "8 ביוני 2027" — 3 פעמים';
const request = 'Replace “12 במרץ 20XX” with “8 ביוני 2027” and “דנה כהן” with “יואב לוי”, then save Report.docx.';

const isolates = (root: ParentNode) => [...root.querySelectorAll('bdi[data-hyper-isolate]')].map(node => [node.textContent, node.getAttribute('dir')]);
const markdown = (content: string) => {
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(<HyperMarkdown content={content} directional />);
  return container;
};

describe('Hyper-Bot quoted values keep their order (N11)', () => {
  it('cuts out quoted values and arrow sides only where Hebrew meets numbers or English, leaving the text unchanged', () => {
    const spans = textIsolatedSpans(bullet);
    expect(spans.map(span => span.text).join('')).toBe(bullet);
    expect(spans.filter(span => span.isolate).map(span => span.text)).toEqual(['"12 במרץ 20XX"', '"8 ביוני 2027"']);
    // Unquoted values beside an arrow, after a list marker and before a dash.
    expect(textIsolatedSpans('- 12 במרץ 20XX → 8 ביוני 2027 — פעם אחת').filter(span => span.isolate).map(span => span.text))
      .toEqual(['12 במרץ 20XX', '8 ביוני 2027']);
    // A gershayim inside an acronym is not a quote mark; a quote after a one-letter prefix is.
    expect(textIsolatedSpans('הדו"ח עולה 40 ש"ח ב"קובץ 2"').filter(span => span.isolate).map(span => span.text)).toEqual(['"קובץ 2"']);
    for (const plain of ['Replace "Draft 1" → "Final 2" in Report.docx.', 'החלף את "דנה כהן" ב"יואב לוי" → "שלום"'])
      expect(textIsolatedSpans(plain)).toEqual([{ text: plain, isolate: false }]);
  });

  it('isolates each quoted value of a Hebrew bot bullet in Markdown, keeping its characters', () => {
    const reply = markdown(`מה הוחלף:\n\n- ${bullet}\n- "דנה כהן" → "יואב לוי"`);
    expect(isolates(reply)).toEqual([['"12 במרץ 20XX"', 'rtl'], ['"8 ביוני 2027"', 'rtl']]);
    expect(reply.querySelector('li')?.textContent).toBe(bullet);
    expect(reply.querySelectorAll('li')[1]?.querySelector('bdi')).toBeNull();
  });

  it('isolates values inside bold text and links but not inside code', () => {
    const reply = markdown('שמרתי **"12 במרץ 20XX"** ב-`"a 1" → "b 2"`.');
    expect(isolates(reply)).toEqual([['"12 במרץ 20XX"', 'rtl']]);
    expect(reply.querySelector('p')?.textContent).toBe('שמרתי "12 במרץ 20XX" ב-"a 1" → "b 2".');
  });

  it('leaves English-only and Hebrew-only replies as they were', () => {
    for (const content of ['- "Draft 1" → "Final 2" — 3 times', '- "דנה כהן" → "יואב לוי" — שלוש פעמים']) {
      const plain = renderToStaticMarkup(<HyperMarkdown content={content} directional />);
      expect(plain).not.toContain('<bdi');
    }
    expect(renderToStaticMarkup(<HyperMarkdown content={`- ${bullet}`} />)).not.toContain('<bdi');
  });

  it('isolates the quoted values of a reasoning block, line by line', () => {
    const thought = { id: 't', step: 1, text: `Replacements:\n- ${bullet}\n**"דנה כהן" → "Dana 2"**`, startedAt: 0, durationMs: 1000, streaming: false };
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(<HyperBotThoughtBlock thought={thought} />);
    const lines = [...container.querySelectorAll('[data-hyper-line]')];
    expect(lines.map(line => [line.textContent, line.getAttribute('dir')])).toEqual([
      ['Replacements:', 'ltr'], [`- ${bullet}`, 'rtl'], ['"דנה כהן" → "Dana 2"', 'rtl'],
    ]);
    expect(isolates(container)).toEqual([['"12 במרץ 20XX"', 'rtl'], ['"8 ביוני 2027"', 'rtl'], ['"דנה כהן"', 'rtl'], ['"Dana 2"', 'ltr']]);
    expect(container.querySelector('strong')?.textContent).toBe('"דנה כהן" → "Dana 2"');
  });

  it('isolates the quoted values of an OpenBot owner message', () => {
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(<HyperTranscript messages={[{ id: 'm1', role: 'user', content: request }]} />);
    expect(isolates(container).map(([text]) => text)).toEqual(['“12 במרץ 20XX”', '“8 ביוני 2027”', '“דנה כהן”', '“יואב לוי”']);
    expect(container.querySelector('[data-hyper-line]')?.textContent).toBe(request);
  });
});

describe('Hyper-Bot owner message with quoted values (N11)', () => {
  let mounted: { root: Root; container: HTMLElement } | null = null;
  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  });
  afterEach(() => {
    if (mounted) act(() => mounted!.root.unmount());
    mounted?.container.remove();
    mounted = null;
  });

  it('isolates each quoted value in the owner bubble and the bot reply, with mentions still drawn', () => {
    const at = '2026-12-06T10:00:00.000Z';
    const message = (n: number, patch: Partial<HyperBotsMessage>): HyperBotsMessage => ({ id: `00000000-0000-4000-8000-00000000000${n}`, roomId: 'ops', clientMessageId: `00000000-0000-4000-8000-00000000010${n}`, author: { kind: 'user' }, text: '', model: null, runId: null, hop: 0, createdAt: at, ...patch });
    const owner = `${request} @[Dana Levi](mailto:dana@example.com)`;
    const snapshot: HyperBotsSnapshot = {
      settings: HYPER_BOTS_DEFAULT_SETTINGS, roomId: 'ops', runs: [], approvals: [],
      messages: [message(1, { text: owner }), message(2, { author: { kind: 'bot', botId: 'scout' }, text: `- ${bullet}` })],
      connections: { model: { ready: true, detail: 'gpt-x' }, outlook: { ready: false, problem: 'x' }, jira: { ready: false, problem: 'x' } },
    };
    const container = document.createElement('div');
    container.setAttribute('data-hyper-bot', '');
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<HyperBotTranscript snapshot={snapshot} name="Scout" members={[]} deciding={[]} onDecide={() => {}} />));
    mounted = { root, container };
    const [ownerBubble, botBubble] = [...container.querySelectorAll('.bubble')];
    expect(isolates(ownerBubble!)).toEqual([['“12 במרץ 20XX”', 'rtl'], ['“8 ביוני 2027”', 'rtl'], ['“דנה כהן”', 'rtl'], ['“יואב לוי”', 'rtl']]);
    expect(ownerBubble!.querySelector('.hb-mention-chip')?.textContent).toBe('@Dana Levi');
    expect(isolates(botBubble!)).toEqual([['"12 במרץ 20XX"', 'rtl'], ['"8 ביוני 2027"', 'rtl']]);
    expect(botBubble!.querySelector('li')?.textContent).toBe(bullet);
  });
});
