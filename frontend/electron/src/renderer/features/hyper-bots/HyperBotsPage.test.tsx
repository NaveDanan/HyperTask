// @vitest-environment happy-dom
import { act, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, type HyperBotsApproval, type HyperBotsMessage, type HyperBotsRunSummary, type HyperBotsSnapshot } from '@shared/HyperBots';
import { HyperBotsOutbox, type HyperBotsViewState } from './HyperBotsController';
import { HyperBotsPage } from './HyperBotsPage';
import { HyperBotsView, type HyperBotActions as HyperBotsActions } from './HyperBotScreen';
import { HyperBotsApprovalCard, HyperBotTurnApproval } from './HyperBotApproval';
import { HyperBotsComposer, HyperBotsComposerBox } from './HyperBotComposer';
import { hyperBotsMentionHint } from './HyperBotChat';
import { hyperBotFailuresByGroup, hyperBotMessageGroups } from './HyperBotTranscript';
import { HyperBotToolsForm } from './HyperBotTools';
import { HyperBotInstructions } from './HyperBotSettingsDialog';
import { HyperBotModelSelect } from './HyperBotEngine';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2026-11-16T10:00:00.000Z';
const message = (n: number, patch: Partial<HyperBotsMessage> = {}): HyperBotsMessage => ({ id: id(n), roomId: 'ops', clientMessageId: id(n + 100), author: { kind: 'user' }, text: `Message ${n}`, model: null, runId: null, hop: 0, createdAt: at, ...patch });
const run = (n: number, patch: Partial<HyperBotsRunSummary> = {}): HyperBotsRunSummary => ({ id: id(n), roomId: 'ops', botId: 'scout', triggerMessageId: id(1), model: 'gpt-x', status: 'running', steps: 0, error: null, createdAt: at, updatedAt: at, ...patch });
const approval = (n: number, patch: Partial<HyperBotsApproval> = {}): HyperBotsApproval => ({
  id: id(n), runId: id(50), roomId: 'ops', botId: 'scribe', toolCallId: 'call_1', tool: 'jira_create_issue', access: 'write', args: { summary: 'Fix login', projectKey: 'OPS' }, card: null, delivery: null,
  summary: 'Create OPS issue "Fix login"', destination: 'Jira project OPS at https://jira.example as nave', status: 'pending', decidedBy: null, result: null, error: null, createdAt: at, updatedAt: at, ...patch,
});
const snapshot = (patch: Partial<HyperBotsSnapshot> = {}): HyperBotsSnapshot => ({
  settings: HYPER_BOTS_DEFAULT_SETTINGS, roomId: 'ops', messages: [message(1)], runs: [], approvals: [],
  connections: { model: { ready: true, detail: 'gpt-x at https://host/v1', defaultModel: 'gpt-x' }, outlook: { ready: false, problem: 'Open classic Outlook on this PC.' }, jira: { ready: false, problem: 'Set up Jira in the Jira tab.' } }, ...patch,
});
const base: HyperBotsViewState = { phase: 'ready', snapshot: snapshot(), models: ['gpt-x', 'gpt-y'], sending: false, saving: false, deciding: [] };
const actions: HyperBotsActions = { select: vi.fn(), reload: vi.fn(), send: vi.fn(), decide: vi.fn(), saveSettings: vi.fn() };
const render = (patch: Partial<HyperBotsViewState> = {}, outbox = new HyperBotsOutbox()) => renderToStaticMarkup(<HyperBotsView state={{ ...base, ...patch }} outbox={outbox} actions={actions} />);
/** Walks a hook-free component's element tree without rendering nested components. */
function all(node: ReactNode, match: (element: ReactElement<any>) => boolean, found: ReactElement<any>[] = []) {
  if (Array.isArray(node)) node.forEach(child => all(child, match, found));
  else if (isValidElement<any>(node)) { if (match(node)) found.push(node); all((node as ReactElement<any>).props.children, match, found); }
  return found;
}
beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.innerWidth = 1280;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});

let mounted: { root: Root; container: HTMLElement } | undefined;
afterEach(() => {
  if (!mounted) return;
  act(() => mounted!.root.unmount());
  mounted.container.remove();
  mounted = undefined;
});

function mount(node: ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const draw = (view: ReactNode) => act(() => root.render(view));
  draw(node);
  return {
    container,
    draw,
    click: (label: string) => act(() => [...container.querySelectorAll('button')].find(button => button.textContent === label)!.click()),
    submit: () => act(() => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }),
    key: (init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
      act(() => { container.querySelector('[data-testid="composer-editor"]')!.dispatchEvent(event); });
      return event;
    },
  };
}
it('asks for sign-in without a user', () => {
  expect(renderToStaticMarkup(<HyperBotsPage userProfile={null} />)).toContain('Sign in to use Hyper-Bot.');
});
it('places the permission level below the chat box in both direct and group rooms', () => {
  const rooms = [
    { id: 'direct', name: 'Scout', kind: 'direct' as const, botIds: ['scout'] },
    { id: 'group', name: 'Ops', kind: 'group' as const, botIds: ['scout', 'scribe'] },
  ];
  for (const { id: roomId } of rooms) {
    const html = render({ snapshot: snapshot({ roomId, settings: { ...HYPER_BOTS_DEFAULT_SETTINGS, rooms } }) });
    expect(html).toMatch(/<form\b[^>]*class="composer-area"[\s\S]*?data-testid="composer-editor"[\s\S]*?class="composer__footer"[\s\S]*?aria-label="Hyper-Bot permissions: Supervised"[\s\S]*?<\/form>/);
    expect(html.match(/aria-label="Hyper-Bot permissions: Supervised"/g)).toHaveLength(1);
  }
});
it('shows the room, one closed Connections dropdown, transcript, run status and composer hint', () => {
  const html = render({ snapshot: snapshot({
    messages: [message(1, { text: 'Plan my day' }), message(2, { author: { kind: 'bot', botId: 'scout' }, model: 'gpt-y', text: 'Line one\nLine two', runId: id(60) })],
    runs: [run(60, { status: 'running' }), run(61, { botId: 'scribe', status: 'waiting_approval' }), run(62, { botId: 'scribe', status: 'failed', error: 'Jira returned 401.' })],
  }) });
  expect(html).toContain('<h1>Hyper-Bot</h1>');
  expect(html).toContain('Ops');
  const footer = html.match(/<div class="sidebar__footer">(.*?)<\/div>/)?.[1];
  expect(footer).toContain('Connections');
  expect(footer).toContain('aria-expanded="false"');
  expect(footer?.match(/<button\b/g)).toHaveLength(1);
  expect(html).toContain('aria-label="You"');
  expect(html).toContain('sender-label');
  expect(html).toContain('gpt-y');
  expect(html).toContain('Line one\nLine two');
  expect(html).toContain('<bdi>Scout</bdi> is working…');
  expect(html).toContain('<bdi>Scribe</bdi> is waiting for your approval');
  expect(html).toContain('<bdi>Scribe</bdi> could not finish: <bdi>Jira returned 401.</bdi>');
  expect(html).toContain('Mention @scout or @scribe to pick a bot; no mention = all bots in the room.');
  expect(html).toContain('aria-label="Refresh"');
  expect(html).toMatch(/<button(?=[^>]*class="hyper-model-trigger")(?=[^>]*aria-label="Model for this message")[^>]*>/);
  expect(html).toMatch(/<span class="hyper-model-trigger-name"[^>]*>Bot default<\/span>/);
  expect(render({ snapshot: null, phase: 'unavailable', syncError: 'Refused.' })).toContain('Bots could not be opened. Refused.');
  expect(render({ error: 'The room did not answer.' })).toContain('The room did not answer.');
});
it('lists pending approvals above the composer with args, and decided ones with their outcome', () => {
  const html = render({ snapshot: snapshot({ approvals: [approval(5), approval(6, { status: 'unknown', error: 'Jira did not answer; the issue may exist.' }), approval(7, { botId: 'scout', tool: 'outlook_list_events', access: 'read', status: 'done', decidedBy: 'policy' })] }) });
  expect(html).toContain('Waiting for you');
  expect(html).toContain('Create Jira issues');
  expect(html).toContain('Create OPS issue &quot;Fix login&quot;');
  expect(html).toContain('&quot;projectKey&quot;: &quot;OPS&quot;');
  expect(html.indexOf('Waiting for you')).toBeLessThan(html.indexOf('aria-label="Message Ops"'));
  expect(html).toContain('unknown');
  expect(html).toContain('Jira did not answer; the issue may exist.');
  expect(html).toContain('done (allowed by policy)');
  expect(hyperBotsMentionHint(snapshot({ settings: { ...HYPER_BOTS_DEFAULT_SETTINGS, rooms: [{ id: 'ops', name: 'Ops', botIds: ['scout'] }] } }))).toBe('Mention @scout to pick a bot; no mention = all bots in the room.');
});
it('shows each tool under the message that triggered it, before the next turn', () => {
  const html = render({ snapshot: snapshot({ messages: [message(1), message(2)], runs: [run(50), run(51, { triggerMessageId: id(2) })],
    approvals: [approval(6, { status: 'done', summary: 'First turn tool' }), approval(7, { runId: id(51), summary: 'Second turn tool' })] }) });
  const positions = ['Message 1', 'First turn tool', 'Message 2', 'Second turn tool'].map(label => html.indexOf(label));
  expect(positions.every(pos => pos >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
});
it('an older run whose request is not loaded shows just before its reply, not under the newest message', () => {
  // A long chat opens on its newest messages: run 50's request (message 1) is not loaded, only its two replies.
  // Run 52 is still running with neither loaded, so it is the only one drawn after everything.
  const reply = (n: number, text: string) => message(n, { author: { kind: 'bot', botId: 'scout' }, runId: id(50), text });
  const html = render({ snapshot: snapshot({
    messages: [message(20, { text: 'Older request' }), reply(21, 'Older reply'), reply(23, 'Older follow-up'), message(22, { text: 'Newest request' })],
    runs: [run(50, { status: 'done' }), run(51, { triggerMessageId: id(22) }), run(52)],
    approvals: [approval(6, { status: 'done' }), approval(7, { runId: id(51) }), approval(8, { runId: id(52) })] }) });
  const runAt = (n: number) => html.indexOf(`data-run-id="${id(n)}"`);
  const positions = [html.indexOf('Older request'), runAt(50), html.indexOf('Older reply'), html.indexOf('Older follow-up'), html.indexOf('Newest request'), runAt(51), runAt(52)];
  expect(positions.every(pos => pos >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(html.split(`data-run-id="${id(50)}"`)).toHaveLength(2);
});
it('approval card emphasizes writes, shows exact args and decides by approval ID', () => {
  const onDecide = vi.fn();
  const card = <HyperBotsApprovalCard approval={approval(5)} botName="Scribe" busy={false} onDecide={onDecide} />;
  const html = renderToStaticMarkup(card);
  expect(html).toContain('data-risk="write"');
  expect(html).toContain('Changes data');
  expect(html).toContain('wants to create a Jira issue');
  expect(html).toContain(JSON.stringify({ summary: 'Fix login', projectKey: 'OPS' }, null, 2).replaceAll('"', '&quot;'));
  const view = mount(card);
  view.click('Create issue');
  view.click("Don't allow");
  expect(onDecide.mock.calls).toEqual([[id(5), true], [id(5), false]]);
  const read = renderToStaticMarkup(<HyperBotsApprovalCard approval={approval(6, { tool: 'outlook_list_events', access: 'read' })} botName="Scout" busy onDecide={onDecide} />);
  expect(read).toContain('Read Outlook calendar');
  expect(read).toContain('Read-only');
  expect(read).toContain('Allow reading');
  expect(read.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
});
it('approval card names where the call goes; recent decisions keep it and explain a skipped call', () => {
  const card = renderToStaticMarkup(<HyperBotsApprovalCard approval={approval(5)} botName="Scribe" busy={false} onDecide={vi.fn()} />);
  expect(card).toContain('Jira project OPS at https://jira.example as nave');
  expect(card.indexOf('Jira project OPS')).toBeLessThan(card.indexOf('Create OPS issue'));
  expect(renderToStaticMarkup(<HyperBotsApprovalCard approval={approval(6, { destination: null })} botName="Scribe" busy={false} onDecide={vi.fn()} />)).not.toContain('hb-approval__target');
  const html = render({ snapshot: snapshot({ approvals: [approval(7, { status: 'skipped', result: '{"error":"This bot no longer has this tool; the call was not made."}' })] }) });
  expect(html).toContain('skipped — the bot no longer has this tool');
  expect(html).toMatch(/>to (?:<!-- -->)?<bdi>Jira project OPS at https:\/\/jira\.example as nave<\/bdi>/);
  expect(html).not.toContain('Waiting for you');
});
it('audit #2: the composer reads the draft from the outbox, so a remount after settings close shows the cleared draft', async () => {
  const outbox = new HyperBotsOutbox();
  outbox.setDraft('ops', 'File OPS-1');
  outbox.setModel('gpt-y');
  const textarea = (html: string) => html.match(/<textarea[^>]*>([^<]*)<\/textarea>/)?.[1];
  const selectedModel = (html: string) => html.match(/<span class="hyper-model-trigger-name"[^>]*>([^<]*)<\/span>/)?.[1];
  const before = render({}, outbox);
  expect(textarea(before)).toBe('File OPS-1');
  expect(selectedModel(before)).toBe('gpt-y');
  // Bot settings opens (the composer unmounts) while the send is in flight, and the send lands meanwhile.
  const entry = outbox.begin('ops', 'File OPS-1', 'gpt-y', () => id(900));
  const box = <HyperBotsComposerBox outbox={outbox} roomId="ops" models={[]} sending={false} hint="" onSend={vi.fn()} />;
  expect(textarea(renderToStaticMarkup(box))).toBe('File OPS-1');
  outbox.end(entry, true);
  // Settings closes: the composer that mounts again reads the store, not a stale copy.
  expect(textarea(render({}, outbox))).toBe('');
  expect(textarea(renderToStaticMarkup(box))).toBe('');
  expect(selectedModel(renderToStaticMarkup(box))).toBe('gpt-y');
});
it('composer sends the text with the selected model, or null for the bot default, on submit and Enter', () => {
  const onSend = vi.fn(), onModel = vi.fn();
  const props = { text: 'File a ticket', model: 'gpt-y', models: ['gpt-x', 'gpt-y'], sending: false, hint: '', onText: vi.fn(), onModel, onSend };
  const view = mount(<HyperBotsComposer {...props} />);
  view.submit();
  expect(onSend).toHaveBeenLastCalledWith('File a ticket', 'gpt-y');
  view.draw(<HyperBotsComposer {...props} model="" />);
  view.key({ shiftKey: true });
  expect(onSend).toHaveBeenCalledTimes(1);
  view.key({});
  expect(onSend).toHaveBeenLastCalledWith('File a ticket', null);
  onSend.mockClear();
  view.draw(<HyperBotsComposer {...props} sending />);
  view.submit();
  view.draw(<HyperBotsComposer {...props} text="  " />);
  view.submit();
  expect(onSend).not.toHaveBeenCalled();
});
it('turns the composer send action into an enabled Stop control while a run is active', () => {
  const onSend = vi.fn(), onStop = vi.fn();
  const view = mount(<HyperBotsComposer text="unsent draft" model="" models={[]} sending hint="" onText={vi.fn()} onModel={vi.fn()} onSend={onSend} onStop={onStop} />);
  const stop = view.container.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!;
  expect(stop.disabled).toBe(false);
  expect(stop.type).toBe('button');
  act(() => stop.click());
  view.submit(); view.key({});
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(onSend).not.toHaveBeenCalled();
  expect(view.container.querySelector('[aria-label="Send message"]')).toBeNull();
});
it('settings edit instructions and model, and update approval switches when permissions change', async () => {
  const onChange = vi.fn(), bot = HYPER_BOTS_DEFAULT_SETTINGS.bots[0]!;
  const form = HyperBotToolsForm({ settings: HYPER_BOTS_DEFAULT_SETTINGS, bot, onChange });
  const html = renderToStaticMarkup(form);
  expect(html).toContain('Supervised'); expect(html).toContain('Elevated'); expect(html).toContain('Full access');
  expect(html).not.toContain('Ask before: Send mail');
  expect(html).toContain('Always ask');
  expect(html).toContain('Enable switches control tool availability. Ask switches control approval.');
  const instructions = <HyperBotInstructions bot={HYPER_BOTS_DEFAULT_SETTINGS.bots[1]!} onChange={onChange} />;
  const view = mount(instructions);
  const input = view.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Instructions of @scribe"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Be brief.');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(onChange.mock.calls[0][0]).toMatchObject({ id: 'scribe', instructions: 'Be brief.' });
  const model = <HyperBotModelSelect id="scout" model="" models={['gpt-y']} defaultModel="gpt-x" onChange={onChange} />;
  expect(renderToStaticMarkup(model)).toContain('title="Endpoint default · gpt-x"');
  view.draw(model);
  const select = view.container.querySelector<HTMLButtonElement>('.hyper-model-trigger')!;
  await act(async () => select.click());
  const option = [...document.querySelectorAll<HTMLElement>('.hyper-model-list [role=option]')].find(el => el.title === 'gpt-y');
  await act(async () => option!.click());
  expect(onChange.mock.calls[1][0]).toBe('gpt-y');
  const tool = all(form, element => element.props.label === 'Ask before: Read Outlook calendar')[0];
  expect(tool.props.on).toBe(true);
  tool.props.onChange(false);
  const changed = onChange.mock.calls[2][0];
  expect(changed.bots[0].tools).toEqual(bot.tools);
  expect(changed.bots[0].toolPolicies).toEqual({ outlook_list_events: 'allow' });
  const edited = HyperBotToolsForm({ settings: changed, bot: changed.bots[0], onChange });
  all(edited, element => Boolean(element.props.selection))[0].props.selection.onChange('elevated');
  const elevated = onChange.mock.calls[3][0];
  expect(elevated.bots[0].toolPolicies).toBeUndefined();
  const next = HyperBotToolsForm({ settings: elevated, bot: elevated.bots[0], onChange });
  expect(all(next, element => element.props.label === 'Ask before: Read Outlook calendar')[0].props.on).toBe(false);
  expect(all(next, element => element.props.label === 'Ask before: Create events and meetings')).toHaveLength(0);
});

it('renders one decision for multiple requests within the same turn', () => {
  const html = render({ snapshot: snapshot({ approvals: [
    approval(5, { turnId: id(1), tool: 'outlook_list_mail_folders', access: 'read', summary: 'List Outlook mail folders' }),
    approval(6, { turnId: id(1), tool: 'outlook_list_messages', access: 'read', summary: 'List Outlook inbox' }),
  ] }) });
  expect(html).toContain('List Outlook mail folders');
  expect(html).toContain('List Outlook inbox');
  expect(html.match(/Allow reading<\/button>/g)).toHaveLength(1);
  expect(html.match(/Don&#x27;t allow<\/button>/g)).toHaveLength(1);
});
it('offers separate read decisions for two bots answering the same message', () => {
  const html = render({ snapshot: snapshot({ approvals: [
    approval(5, { turnId: id(1), tool: 'outlook_list_messages', access: 'read', botId: 'scout', runId: id(51) }),
    approval(6, { turnId: id(1), tool: 'outlook_list_messages', access: 'read', botId: 'scribe', runId: id(52) }),
  ] }) });
  expect(html.match(/Allow reading<\/button>/g)).toHaveLength(2);
  expect(html.match(/Don&#x27;t allow<\/button>/g)).toHaveLength(2);
});
it('mail write card shows the approved lines and offers Send or Save to Drafts', () => {
  const onDecide = vi.fn();
  const mail = approval(7, {
    tool: 'outlook_send_message', botId: 'scout', summary: 'Email lee@corp.example: "Plan"', destination: 'Outlook mail as nave@corp.example on this PC',
    card: [{ label: 'From', value: 'nave@corp.example' }, { label: 'Outside corp.example', value: 'out@vendor.example', tone: 'warning' }, { label: 'Message', value: 'שלום\nHi', long: true }],
  });
  const card = <HyperBotsApprovalCard approval={mail} botName="Scout" busy={false} onDecide={onDecide} />;
  const html = renderToStaticMarkup(card);
  expect(html).toContain('Outlook mail as nave@corp.example on this PC');
  expect(html).toMatch(/bg-warning-surface[^>]*><dt[^>]*><bdi>Outside corp\.example<\/bdi><\/dt>/);
  expect(html).toMatch(/dir="auto"[^>]*>שלום\nHi<\/dd>/);
  expect(html).not.toContain('>Approve<');
  const view = mount(card);
  view.click('Save to Drafts');
  view.click('Send');
  view.click("Don't allow");
  expect(onDecide.mock.calls).toEqual([[id(7), true, 'draft'], [id(7), true, 'send'], [id(7), false]]);
});

it.each(['outlook_send_message', 'outlook_reply_message', 'outlook_forward_message', 'outlook_respond_meeting'])('keeps exact delivery labels/actions for %s', tool => {
  const onDecide = vi.fn();
  const card = <HyperBotsApprovalCard approval={approval(8, { tool })} botName="Scout" busy={false} onDecide={onDecide} />;
  const view = mount(card);
  view.click('Save to Drafts');
  view.click('Send');
  view.click("Don't allow");
  expect(onDecide.mock.calls).toEqual([[id(8), true, 'draft'], [id(8), true, 'send'], [id(8), false]]);
  expect(renderToStaticMarkup(card)).not.toContain('>Approve<');
});
it('keeps an old failure where it happened; only the latest failures sit at the end and announce themselves', () => {
  const messages = [message(1, { createdAt: '2026-11-17T07:37:00.000Z' }), message(2, { author: { kind: 'bot', botId: 'scribe' }, createdAt: '2026-11-17T21:06:00.000Z' })];
  const old = run(60, { status: 'failed', error: 'old', updatedAt: '2026-11-17T07:37:30.000Z' }), latest = run(61, { status: 'failed', error: 'new', updatedAt: '2026-11-17T21:07:00.000Z' });
  const groups = hyperBotMessageGroups(messages), placed = hyperBotFailuresByGroup(groups, [old, latest, run(62, { status: 'done' })]);
  expect(placed.get(groups[0]!.key)).toEqual([old]);
  expect(placed.get('')).toEqual([latest]);
  const html = render({ snapshot: snapshot({ messages, runs: [old, latest] }) });
  expect(html.indexOf('could not finish: <bdi>old</bdi>')).toBeLessThan(html.indexOf('Message 2'));
  expect(html.indexOf('could not finish: <bdi>new</bdi>')).toBeGreaterThan(html.indexOf('Message 2'));
  expect(html).toContain('<p class="notice is-error"><bdi>Scout</bdi> could not finish: <bdi>old</bdi>');
  expect(html).toContain('<p role="alert" class="notice is-error"><bdi>Scout</bdi> could not finish: <bdi>new</bdi>');
});
// N14, N15: HyperTask's own message for a failed run replaces the red notice; the internal error waits behind Details.
it('shows the run-end message with its file and plain cause instead of the internal failure notice', () => {
  const internal = 'Managed Office validation failed; do not bypass the validation gate. {"issues":[{"block":"b1"}]}';
  const failed = run(70, { status: 'failed', error: internal });
  const file = { name: 'Letter-made-up.docx', size: 10, type: 'docx' as const, botId: 'scout', digest: 'a'.repeat(64) };
  const host = message(2, { author: { kind: 'bot', botId: 'scout' }, runId: failed.id, text: 'English fallback', runEnd: { cause: 'rewriteCheck' }, attachments: [file] });
  const html = render({ snapshot: snapshot({ messages: [message(1), host], runs: [failed] }) });
  expect(html).toContain('A rewritten file did not pass the automatic check, so it was not saved. These files were saved before it ended.');
  expect(html).toContain('To try again, send your request again.');
  expect(html).toContain('Letter-made-up.docx');
  expect(html).not.toContain('could not finish');
  expect(html).not.toContain('English fallback');
  expect(html).toMatch(/<details class="hb-run-end__details"><summary>Details<\/summary>.*validation gate/);
  expect(html.indexOf('Letter-made-up.docx')).toBeLessThan(html.indexOf('hb-run-end__details'));
});
it('composer preserves text and avoids submitting during IME composition', () => {
  const onSend = vi.fn(), props = { text: ' שלום ', model: '', models: [], sending: false, hint: '', name: 'Scout', onText: vi.fn(), onModel: vi.fn(), onSend };
  const view = mount(<HyperBotsComposer {...props} />);
  view.key({ isComposing: true });
  expect(onSend).not.toHaveBeenCalled();
  view.submit();
  expect(onSend).toHaveBeenCalledWith(' שלום ', null);
});
it('a turn approval with HyperTask reads says they are covered only in the workspace shown on each card', () => {
  const core = (n: number) => approval(n, { tool: 'hypertask_list_pages', access: 'read', turnId: 'turn-1', destination: 'HyperTask workspace ⁨Product team⁩ · ID ws-1', summary: 'List pages' });
  const html = renderToStaticMarkup(<HyperBotTurnApproval approvals={[core(8), core(9)]} settings={HYPER_BOTS_DEFAULT_SETTINGS} deciding={[]} onDecide={vi.fn()} />);
  expect(html).toContain('HyperTask reads are covered only in the workspace shown; reads in another workspace or account ask again.');
  expect(html).toContain('Product team');
  const other = renderToStaticMarkup(<HyperBotTurnApproval approvals={[approval(10, { tool: 'outlook_list_events', access: 'read', turnId: 'turn-2' }), approval(11, { tool: 'outlook_list_events', access: 'read', turnId: 'turn-2' })]} settings={HYPER_BOTS_DEFAULT_SETTINGS} deciding={[]} onDecide={vi.fn()} />);
  expect(other).not.toContain('HyperTask reads are covered');
});
it('measures the chat, not the loading screen it replaces, so the preview panel and Details follow the window width', () => {
  const observed: Element[] = [];
  const Observer = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { observe(element: Element) { observed.push(element); } unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  try {
    const view = mount(<HyperBotsView state={{ ...base, phase: 'opening', snapshot: null }} outbox={new HyperBotsOutbox()} actions={actions} />);
    view.draw(<HyperBotsView state={base} outbox={new HyperBotsOutbox()} actions={actions} />);
    expect(observed.at(-1)?.isConnected).toBe(true);
    expect(observed.at(-1)?.classList.contains('app')).toBe(true);
  } finally {
    globalThis.ResizeObserver = Observer;
  }
});
