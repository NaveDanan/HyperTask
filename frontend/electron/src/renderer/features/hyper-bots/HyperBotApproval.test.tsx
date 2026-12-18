// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HYPER_BOTS_DEFAULT_SETTINGS, type HyperBotsApproval } from '@shared/HyperBots';
import { HyperBotsApprovalCard, HyperBotTurnApproval } from './HyperBotApproval';
import { hyperBotApprovalButtons, hyperBotApprovalHeadlineAction, hyperBotApprovalRisk, hyperBotFormatApprovalSummary, hyperBotTurnHeadlineAction } from './HyperBotApprovalFormat';
import { HyperBotMenu } from './HyperBotMenu';
import { HyperCloudBots } from './HyperCloudBots';

const css = readFileSync('src/renderer/features/hyper-bots/HyperBot.css', 'utf8');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2026-12-06T12:00:00.000Z';

const makeApproval = (n: number, patch: Partial<HyperBotsApproval> = {}): HyperBotsApproval => ({
  id: id(n),
  runId: id(50),
  roomId: 'ops',
  botId: 'scribe',
  toolCallId: 'call_' + n,
  tool: 'outlook_list_messages',
  access: 'read',
  args: { folder: 'inbox', since: '2026-11-06T12:02:00.000Z', before: '2026-12-06T12:03:00.000Z', max: 50 },
  card: null,
  delivery: null,
  summary: 'List Outlook inbox since 2026-11-06T12:02 UTC before 2026-12-06T12:03 UTC (up to 50)',
  destination: 'Outlook mail on this PC',
  status: 'pending',
  decidedBy: null,
  result: null,
  error: null,
  createdAt: at,
  updatedAt: at,
  ...patch,
});

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount());
  mounted?.container.remove();
  mounted = null;
});

function mount(element: React.ReactElement) {
  const container = document.createElement('div');
  container.setAttribute('data-hyper-bot', '');
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(element));
  mounted = { root, container };
  return container;
}

it('keeps the latest cloud card when an older requester lookup finishes last', async () => {
  let finish!: (cards: HyperBotsApproval[]) => void;
  const slow = new Promise<HyperBotsApproval[]>(resolve => { finish = resolve; });
  let refresh!: () => void;
  vi.stubGlobal('hypertask', {
    hyperBots: { open: async () => ({ ok: false }), onEvent: () => () => {} },
    hyperCloud: {
      act: async () => ({ userId: 'owner', workspaces: [], status: 'connected' }),
      onEvent: (notify: (event: { type: string }) => void) => { refresh = () => notify({ type: 'approvals_changed' }); return () => {}; },
      approvals: vi.fn().mockReturnValueOnce(slow).mockResolvedValue([makeApproval(2, { destination: 'Current folder' })]),
    },
  });
  try {
    const view = mount(<HyperCloudBots>Private</HyperCloudBots>);
    await act(async () => refresh());
    expect(view.textContent).toContain('Current folder');
    await act(async () => finish([makeApproval(1, { destination: 'Old folder' })]));
    expect(view.textContent).toContain('Current folder');
    expect(view.textContent).not.toContain('Old folder');
  } finally { vi.unstubAllGlobals(); }
});

it('distinguishes starting a shared run from posting the full plain-text answer', () => {
  const onDecide = vi.fn();
  const summary = 'Review <details>\n' + 'long content '.repeat(300) + 'end';
  const request = makeApproval(1, { tool: 'hypercloud_run' });
  const reply = makeApproval(2, { tool: 'hypercloud_reply', summary, access: 'write' });
  const view = mount(<>
    <HyperBotsApprovalCard approval={request} botName="Scout" busy={false} onDecide={onDecide} />
    <HyperBotsApprovalCard approval={reply} botName="Scout" busy={false} onDecide={onDecide} />
  </>);
  expect(view.querySelectorAll('.hb-approval__summary')[1]?.textContent).toBe(summary);
  expect(view.textContent).toContain('Start request');
  const post = [...view.querySelectorAll('button')].find(button => button.textContent === 'Post reply');
  act(() => post!.click());
  expect(onDecide).toHaveBeenCalledWith(reply.id, true);
});

describe('hyperBotFormatApprovalSummary', () => {
  const list = (args: Record<string, unknown>, summary: string) => ({ tool: 'outlook_list_messages', access: 'read' as const, args, summary });
  // Intl puts narrow and thin no-break spaces around times and range dashes.
  const spaced = (text: string) => text.split(/[   ]/).join(' ');

  it('formats only the structured since/before filters, keeping the exact cutoff time and zone', () => {
    const formatted = hyperBotFormatApprovalSummary(
      list({ folder: 'inbox', since: '2026-11-06T12:02:00.000Z', before: '2026-12-06T12:03:00.000Z', max: 50 },
        'List Outlook inbox since 2026-11-06T12:02 UTC before 2026-12-06T12:03 UTC (up to 50)'),
      'en-US',
      'UTC',
    );
    expect(formatted).not.toContain('2026-11-06T12:02');
    expect(spaced(formatted)).toBe('List Outlook inbox since Nov 6, 2026, 12:02 PM UTC before Dec 6, 2026, 12:03 PM UTC (up to 50)');
    // Another zone shows that zone's time, to the second, and its name, never just a date.
    expect(spaced(hyperBotFormatApprovalSummary(list({ since: '2026-11-06T12:02:30.000Z' }, 'List Outlook inbox since 2026-11-06T12:02:30 UTC (up to 10)'), 'en-US', 'Asia/Jerusalem')))
      .toBe('List Outlook inbox since Nov 6, 2026, 2:02:30 PM GMT+2 (up to 10)');
  });

  it('keeps both times of a calendar range that crosses days', () => {
    const multiDay = hyperBotFormatApprovalSummary(
      { tool: 'outlook_list_events', access: 'read', args: { start: '2026-11-17T08:00:00.000Z', end: '2026-11-24T17:30:00.000Z', max: 20 }, summary: 'Read Outlook calendar 2026-11-17T08:00 to 2026-11-24T17:30 UTC (up to 20)' },
      'en-US',
      'UTC',
    );
    expect(multiDay).not.toContain('2026-11-17T08:00');
    expect(spaced(multiDay)).toBe('Read Outlook calendar Nov 17, 2026, 8:00 AM UTC – Nov 24, 2026, 5:30 PM UTC (up to 20)');
  });

  it('leaves a quoted subject or sender exactly as typed, timestamps included, and other summaries untouched', () => {
    const typed = 'List Outlook inbox about "report since 2026-11-06T12:02 UTC" (up to 10)';
    expect(hyperBotFormatApprovalSummary(list({ subject: 'report since 2026-11-06T12:02 UTC' }, typed), 'en-US', 'UTC')).toBe(typed);
    const both = hyperBotFormatApprovalSummary(
      list({ subject: 'before 2026-11-07T09:00 UTC', since: '2026-11-07T09:00:00.000Z' }, 'List Outlook inbox about "before 2026-11-07T09:00 UTC" since 2026-11-07T09:00 UTC (up to 10)'),
      'en-US', 'UTC');
    expect(spaced(both)).toBe('List Outlook inbox about "before 2026-11-07T09:00 UTC" since Nov 7, 2026, 9:00 AM UTC (up to 10)');
    expect(hyperBotFormatApprovalSummary({ tool: 'outlook_create_mail_folder', access: 'write', args: {}, summary: 'Create Outlook mail folder "התראות GitHub" 2026-11-06T12:02 UTC' }, 'en-US', 'UTC'))
      .toBe('Create Outlook mail folder "התראות GitHub" 2026-11-06T12:02 UTC');
  });
});

describe('HyperBotTurnApproval (turn-level read group)', () => {
  it('shows a plain-language headline, explains what approving covers without turn jargon, and groups repeated targets once', () => {
    const onDecide = vi.fn();
    const container = mount(
      <HyperBotTurnApproval
        approvals={[
          makeApproval(1, {
            turnId: 'turn-1',
            tool: 'outlook_list_mail_folders',
            summary: 'List Outlook mail folders',
            destination: 'Outlook mail on this PC',
          }),
          makeApproval(2, {
            turnId: 'turn-1',
            tool: 'outlook_list_messages',
            summary: 'List Outlook inbox since 2026-11-06T12:02 UTC before 2026-12-06T12:03 UTC (up to 50)',
            destination: 'Outlook mail on this PC',
          }),
        ]}
        settings={HYPER_BOTS_DEFAULT_SETTINGS}
        deciding={[]}
        onDecide={onDecide}
      />,
    );

    const section = container.querySelector<HTMLElement>('section.hb-approval')!;
    expect(section.dataset.risk).toBe('read');
    expect(section.querySelector('.hb-approval__title')?.textContent).toBe('Scribe wants to read your Outlook mail');
    expect(section.querySelector('.hb-approval__subtitle')?.textContent)
      .toBe('Lets Scribe run these read-only steps for this request. Anything that changes your data will ask separately.');
    expect(section.textContent?.toLowerCase()).not.toContain('for this turn');

    // Repeated target is shown once for the group.
    const targets = [...section.querySelectorAll('.hb-approval__target')];
    expect(targets).toHaveLength(1);
    expect(targets[0]!.textContent).toBe('Outlook mail on this PC');

    // Friendly date range in visible summary; raw UTC summary kept inside Details.
    const stepSummaries = [...section.querySelectorAll('.hb-approval__step-summary')].map(el => el.textContent);
    expect(stepSummaries[1]).not.toContain('2026-11-06T12:02');
    expect(section.querySelector('.hb-approval__raw-summary')?.textContent)
      .toContain('2026-11-06T12:02 UTC');

    // Effect-based buttons and callbacks.
    const buttons = [...section.querySelectorAll('button')];
    const decline = buttons.find(btn => btn.textContent === "Don't allow")!;
    const approve = buttons.find(btn => btn.textContent === 'Allow reading')!;
    expect(decline).toBeDefined();
    expect(approve).toBeDefined();
    act(() => decline.click());
    act(() => approve.click());
    expect(onDecide.mock.calls).toEqual([[id(1), false], [id(1), true]]);
  });
});

describe('HyperBotsApprovalCard (single write, delete, send & Hebrew/RTL)', () => {
  it('shows plain-language headline, Create folder / refuse buttons, and dir="auto" on Hebrew values', () => {
    const onDecide = vi.fn();
    const container = mount(
      <HyperBotsApprovalCard
        approval={makeApproval(3, {
          tool: 'outlook_create_mail_folder',
          access: 'write',
          summary: 'Create Outlook mail folder "התראות GitHub"',
          destination: 'Outlook mail as nave@corp.example on this PC',
          args: { name: 'התראות GitHub', parent: 'inbox' },
          card: [
            { label: 'In folder', value: 'Inbox' },
            { label: 'New folder', value: 'התראות GitHub' },
          ],
        })}
        botName="Scribe"
        busy={false}
        onDecide={onDecide}
      />,
    );

    const section = container.querySelector<HTMLElement>('section.hb-approval')!;
    expect(section.dataset.risk).toBe('write');
    expect(section.querySelector('.hb-approval__title')?.textContent).toBe('Scribe wants to create a folder in Outlook');
    expect(section.querySelector('.hb-approval__risk')?.textContent).toBe('Changes data');
    expect(section.querySelector('.hb-approval__summary')?.getAttribute('dir')).toBe('auto');

    // User-provided values in the key/value table carry dir="auto".
    const bdis = [...section.querySelectorAll('dd bdi')];
    expect(bdis).toHaveLength(2);
    expect(bdis[0]!.getAttribute('dir')).toBe('auto');
    expect(bdis[0]!.textContent).toBe('Inbox');
    expect(bdis[1]!.getAttribute('dir')).toBe('auto');
    expect(bdis[1]!.textContent).toBe('התראות GitHub');

    const buttons = [...section.querySelectorAll('button')];
    const cancel = buttons.find(btn => btn.textContent === "Don't allow")!;
    const create = buttons.find(btn => btn.textContent === 'Create folder')!;
    expect(cancel).toBeDefined();
    expect(create).toBeDefined();
    act(() => create.click());
    act(() => cancel.click());
    expect(onDecide.mock.calls).toEqual([[id(3), true], [id(3), false]]);
  });

  it('uses stronger warning risk level for delete and send tools and falls back to generic Allow for unknown tools', () => {
    expect(hyperBotApprovalRisk({ tool: 'outlook_delete_message', access: 'write' })).toMatchObject({ level: 'high', kind: 'delete' });
    expect(hyperBotApprovalRisk({ tool: 'outlook_send_message', access: 'write' })).toMatchObject({ level: 'high', kind: 'send' });
    expect(hyperBotApprovalRisk({ tool: 'outlook_create_mail_folder', access: 'write' })).toMatchObject({ level: 'write', kind: 'write' });
    expect(hyperBotApprovalRisk({ tool: 'outlook_list_messages', access: 'read' })).toMatchObject({ level: 'read', kind: 'read' });

    const onDecide = vi.fn();
    const container = mount(
      <HyperBotsApprovalCard
        approval={makeApproval(4, {
          tool: 'outlook_delete_message',
          access: 'write',
          summary: 'Move an Outlook message to Deleted Items',
        })}
        botName="Scout"
        busy={false}
        onDecide={onDecide}
      />,
    );
    const section = container.querySelector<HTMLElement>('section.hb-approval')!;
    expect(section.dataset.risk).toBe('high');
    const delBtn = [...section.querySelectorAll('button')].find(btn => btn.textContent === 'Delete message')!;
    expect(delBtn.classList.contains('hb-approval__btn--danger')).toBe(true);
    act(() => delBtn.click());
    expect(onDecide).toHaveBeenCalledWith(id(4), true);

    act(() => mounted!.root.render(
      <HyperBotsApprovalCard
        approval={makeApproval(5, { tool: 'custom_unknown_write', access: 'write', summary: 'Run custom step' })}
        botName="Scout"
        busy={false}
        onDecide={onDecide}
      />,
    ));
    expect([...container.querySelectorAll('button')].map(btn => btn.textContent)).toEqual(["Don't allow", 'Allow']);
  });

  it('supports keyboard focus on action buttons and details toggle, and uses logical CSS properties', () => {
    const onDecide = vi.fn();
    const container = mount(
      <HyperBotsApprovalCard
        approval={makeApproval(6, {
          tool: 'outlook_create_mail_folder',
          access: 'write',
          summary: 'Create Outlook mail folder "Archive"',
        })}
        botName="Scribe"
        busy={false}
        onDecide={onDecide}
      />,
    );

    const details = container.querySelector<HTMLDetailsElement>('details.hb-approval__details')!;
    const summary = details.querySelector<HTMLElement>('summary.hb-approval__details-toggle')!;
    expect(details.open).toBe(false);
    act(() => {
      summary.focus();
      summary.click();
    });
    expect(details.open).toBe(true);

    const approve = [...container.querySelectorAll('button')].find(btn => btn.textContent === 'Create folder')!;
    act(() => {
      approve.focus();
      approve.click();
    });
    expect(document.activeElement).toBe(approve);
    expect(onDecide).toHaveBeenCalledWith(id(6), true);

    // Verify logical CSS properties (no hard-coded left/right in .hb-approval rules).
    const approvalCss = css.slice(css.indexOf('/* Approval cards:'));
    expect(approvalCss).toContain('border-inline-start');
    expect(approvalCss).toContain('padding-inline');
    expect(approvalCss).toContain('margin-inline-start');
    expect(approvalCss).toContain('text-align: start');
    expect(approvalCss).not.toMatch(/\b(?:margin|padding|border)-(?:left|right)\b/);
    expect(approvalCss).not.toMatch(/\btext-align:\s*(?:left|right)\b/);
  });
});

it('renders Hebrew approval actions and dates with isolated names and left-to-right arguments', async () => {
  await withHyperTestLocale('he', () => {
    const container = mount(<HyperBotsApprovalCard
      approval={makeApproval(11, { tool: 'outlook_send_message', access: 'write', card: [
        { label: 'From', value: 'nave@example.com' }, { label: 'Message', value: 'שלום GitHub' },
      ] })}
      botName="Scribe" busy={false} onDecide={vi.fn()}
    />);
    expect(document.documentElement.dir).toBe('rtl');
    expect(container.querySelector('h3')?.textContent).toBe('Scribe מבקש לשלוח הודעת דוא״ל ב-Outlook');
    expect(container.querySelector('h3 bdi')?.textContent).toBe('Scribe');
    expect(container.querySelector('.hb-approval__risk')?.textContent).toBe('שליחה');
    expect([...container.querySelectorAll('button')].map(button => button.textContent)).toEqual(['דחייה', 'שמירה בטיוטות', 'שליחה']);
    expect([...container.querySelectorAll('dt')].map(label => label.textContent)).toEqual(['מאת', 'הודעה']);
    expect(container.querySelector('dd bdi')?.textContent).toBe('nave@example.com');
    expect(container.querySelector('summary')?.textContent).toBe('פרטים');
    expect(container.querySelector('summary svg')?.classList.contains('hyper-mirror-icon')).toBe(true);
    expect(container.querySelector('pre')?.getAttribute('dir')).toBe('ltr');
    act(() => mounted!.root.unmount());
    container.remove();
    mounted = null;
  });
});

describe('approval cards say plainly what will happen', () => {
  it('offers only Save to Drafts for a draft-only mail request, so nothing can be sent from the card', () => {
    const onDecide = vi.fn();
    const container = mount(<HyperBotsApprovalCard
      approval={makeApproval(20, {
        tool: 'outlook_send_message', access: 'write', summary: 'Email lee@corp.example: "Plan"', destination: 'Outlook mail as nave@corp.example on this PC',
        args: { to: ['lee@corp.example'], cc: [], subject: 'Plan', body: 'Hi', draftOnly: true },
        card: [{ label: 'From', value: 'nave@corp.example' }, { label: 'Delivery', value: 'Save to Drafts' }],
      })}
      botName="Scout" busy={false} onDecide={onDecide}
    />);
    const buttons = [...container.querySelectorAll('button')];
    expect(buttons.map(button => button.textContent)).toEqual(["Don't allow", 'Save to Drafts']);
    expect(container.querySelector('.hb-approval__title')?.textContent).toBe('Scout wants to save an email draft in Outlook');
    expect(container.querySelector('.hb-approval__risk')?.textContent).toBe('Saves a draft');
    act(() => buttons[1]!.click());
    act(() => buttons[0]!.click());
    expect(onDecide.mock.calls).toEqual([[id(20), true, 'draft'], [id(20), false]]);
    expect(hyperBotApprovalButtons({ tool: 'outlook_reply_message', access: 'write', args: { draftOnly: true } })).toMatchObject({ draftOnly: true, approve: 'Save to Drafts' });
    expect(hyperBotApprovalButtons({ tool: 'outlook_reply_message', access: 'write', args: {} }).draftOnly).toBeUndefined();
  });

  it('names a file patch by its operations: two deletes are "Delete 2 files", a mixed patch names each kind', () => {
    const del = makeApproval(21, {
      tool: 'bot_apply_patch', access: 'write', summary: 'Delete a.md, b.md', destination: 'Bot folder', args: { patch: '*** Begin Patch', destination: 'bot' },
      card: [{ id: 'file-delete', label: 'Delete', value: 'files/a.md' }, { id: 'file-delete', label: 'Delete', value: 'files/b.md' }],
    });
    const container = mount(<HyperBotsApprovalCard approval={del} botName="Scout" busy={false} onDecide={vi.fn()} />);
    const section = container.querySelector<HTMLElement>('section.hb-approval')!;
    expect(section.querySelector('.hb-approval__title')?.textContent).toBe('Scout wants to delete 2 files');
    expect(section.dataset.risk).toBe('high');
    expect(section.querySelector('.hb-approval__risk')?.textContent).toBe('Deletes');
    expect([...section.querySelectorAll('dd')].map(value => value.textContent)).toEqual(['files/a.md', 'files/b.md']);
    const approve = [...section.querySelectorAll('button')].at(-1)!;
    expect(approve.textContent).toBe('Delete 2 files');
    expect(approve.classList.contains('hb-approval__btn--danger')).toBe(true);

    const mixed = { ...del, card: [
      { id: 'file-add', label: 'Add', value: 'files/new.md' }, { id: 'file-update', label: 'Update', value: 'files/a.md' },
      { id: 'file-delete', label: 'Delete', value: 'files/b.md' }, { id: 'file-delete', label: 'Delete', value: 'files/c.md' },
    ] };
    expect(hyperBotApprovalHeadlineAction(mixed, 'en-US')).toBe('add 1 file, edit 1 file, and delete 2 files');
    expect(hyperBotApprovalButtons(mixed, 'en-US').approve).toBe('Add 1 file, edit 1 file, and delete 2 files');
    expect(hyperBotApprovalRisk(mixed)).toMatchObject({ level: 'high', kind: 'delete' });
    const edit = { ...del, card: [{ id: 'file-update', label: 'Update', value: 'files/a.md' }] };
    expect(hyperBotApprovalRisk(edit)).toMatchObject({ level: 'write', kind: 'write' });
    expect(hyperBotApprovalButtons(edit, 'en-US').approve).toBe('Edit 1 file');
    const moved = { ...del, card: [{ id: 'file-move-from', label: 'Move from', value: 'files/a.md' }, { id: 'file-move-to', label: 'Move to', value: 'files/b.md' }] };
    expect(hyperBotApprovalHeadlineAction(moved, 'en-US')).toBe('move 1 file');
  });

  it('names a read-only turn by the action it really takes: a people search is not reading mail', () => {
    const container = mount(<HyperBotTurnApproval
      approvals={[makeApproval(22, { turnId: 'turn-2', tool: 'outlook_search_people', summary: 'Search directory & Outlook people for "Dana"', destination: 'Employee & Outlook directory on this PC', args: { query: 'Dana', limit: 10 } })]}
      settings={HYPER_BOTS_DEFAULT_SETTINGS} deciding={[]} onDecide={vi.fn()}
    />);
    expect(container.querySelector('.hb-approval__title')?.textContent).toBe('Scribe wants to search your directory and contacts');
    expect(hyperBotTurnHeadlineAction([{ tool: 'outlook_search_people', access: 'read' }, { tool: 'outlook_list_messages', access: 'read' }]))
      .toBe('read your directory and contacts and your Outlook mail');
    expect(hyperBotTurnHeadlineAction([{ tool: 'outlook_read_message', access: 'read' }])).toBe('read an Outlook message');
  });

  it('shows which message a read opens (subject, sender, folder) and a folded row of every value', () => {
    const container = mount(<HyperBotsApprovalCard
      approval={makeApproval(24, { tool: 'outlook_read_message', summary: 'Read one Outlook message', args: { id: 'AB12', maxChars: 8000 }, card: [
        { id: 'subject', label: 'Subject', value: 'Budget 2027' }, { id: 'from', label: 'From', value: 'Dana <dana@corp.example>' },
        { id: 'received', label: 'Received', value: 'Fri, 4 Dec 2026, 09:12' }, { id: 'folder', label: 'Folder', value: 'Inbox/Finance' },
        { id: 'excel-all-values', label: 'All values', value: '1: "a"\n2: "b"', long: true, folded: true },
      ] })}
      botName="Scout" busy={false} onDecide={vi.fn()}
    />);
    expect([...container.querySelectorAll('dt')].map(label => label.textContent)).toEqual(['Subject', 'From', 'Received', 'Folder', 'All values']);
    expect(container.textContent).toContain('Budget 2027');
    expect(container.textContent).toContain('Inbox/Finance');
    const folded = container.querySelector<HTMLDetailsElement>('details.hb-approval__folded')!;
    expect(folded.open).toBe(false);
    expect(folded.querySelector('summary')?.textContent).toBe('Show all');
    expect(folded.querySelector('.hb-approval__folded-value')?.textContent).toBe('1: "a"\n2: "b"');
  });

  it('keys menu items by their id, not their translated label', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onSelect = vi.fn();
    const container = mount(<HyperBotMenu onClose={vi.fn()} items={[{ id: 'settings', label: 'Same', onSelect }, { id: 'new-group', label: 'Same', onSelect }]} />);
    expect([...container.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Same', 'Same']);
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/);
    errors.mockRestore();
  });
});

it('shows a Hebrew move card in Hebrew: the count row, the summary and the destination come from their templates', async () => {
  await withHyperTestLocale('he', () => {
    const container = mount(<HyperBotsApprovalCard
      approval={makeApproval(23, {
        tool: 'outlook_move_messages', access: 'write', summary: 'Move 12 Outlook messages to another mail folder',
        destination: 'Inbox/Projects in Outlook as nave@corp.example on this PC',
        destinationText: { key: 'outlookFolderAs', values: { account: 'nave@corp.example', folder: 'Inbox/Projects' } },
        args: { ids: Array.from({ length: 12 }, (_, n) => 'AB' + n), folder: 'CD' },
        card: [{ id: 'move-to', label: 'Move to', value: 'Inbox/Projects' }, { id: 'messages', label: 'Messages (12)', value: 'x', long: true, count: 12 }],
      })}
      botName="Scout" busy={false} onDecide={vi.fn()}
    />);
    expect([...container.querySelectorAll('dt')].map(label => label.textContent)).toEqual(['העברה אל', 'הודעות (12)']);
    const summary = container.querySelector('.hb-approval__summary')?.textContent ?? '';
    expect(summary).toContain('העברת 12 הודעות ב-Outlook');
    expect(summary).toContain('Inbox/Projects');
    expect(summary).not.toMatch(/Move|messages/);
    const target = container.querySelector('.hb-approval__target-value')?.textContent ?? '';
    expect(target).toContain('בחשבון');
    expect(target).toContain('nave@corp.example');
    expect(target).not.toContain('on this PC');
    expect([...container.querySelectorAll('button')].map(button => button.textContent)).toEqual(['דחייה', 'העברת דואר']);
    // A Hebrew list keeps its exact cutoff in Hebrew dates.
    expect(hyperBotFormatApprovalSummary({ tool: 'outlook_list_messages', access: 'read', args: { since: '2026-11-06T12:02:00.000Z' }, summary: 'List Outlook inbox since 2026-11-06T12:02 UTC (up to 10)' }, 'he', 'UTC'))
      .toMatch(/since .*(נוב׳|נובמבר).*12:02.*UTC/);
    act(() => mounted!.root.unmount());
    container.remove();
    mounted = null;
  });
});
