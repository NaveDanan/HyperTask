import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import type { HyperCloudDesktopEvent } from '@shared/HyperCloud';
import { HyperCloudWorker } from './HyperCloudWorker';

it('refreshes the restored approval after reconnect without publishing the pending answer', async () => {
  const events = new EventEmitter();
  const run = { id: 'run', workspaceId: 'space', roomId: 'room', ownerId: 'owner', requestedBy: 'member',
    botId: 'bot', displayName: 'Scout', status: 'awaiting_owner_approval' };
  const approval = { id: 'approval', tool: 'hypercloud_reply', roomId: 'hypercloud:run', summary: 'Private draft' };
  const mail = { id: 'mail', tool: 'outlook_send_message', roomId: 'hypercloud:run', summary: 'Send an update',
    destination: 'Outlook as owner@example.com', destinationText: { key: 'outlook', values: { email: 'owner@example.com' } },
    card: [{ label: 'To', value: 'client@example.com' }] };
  let lookups = true;
  let lookupDelay: Promise<void> | undefined;
  const pending = [mail, approval];
  const grant = { run, prompt: 'Summarize', leaseToken: 'lease', started: true, leaseUntil: new Date(Date.now() + 60_000).toISOString() };
  const client = {
    identity: () => ({ userId: 'owner', accountId: 'account' }),
    context: () => ({ status: 'connected' }),
    onEvent: (fn: (event: HyperCloudDesktopEvent) => void) => { events.on('change', fn); return () => events.off('change', fn); },
    emit: (event: HyperCloudDesktopEvent) => events.emit('change', event),
    loadWorkspaces: async () => [{ id: 'space' }],
    ask: vi.fn(async ({ type }) => type === 'list_runs' ? { runs: [run] } : { grant }),
    rest: async (_space: string, _path: string, type: string) => {
      await lookupDelay;
      if (!lookups) throw new Error('Offline');
      return type === 'room' ? { name: 'Project\n' } : [{ userId: 'member', name: '\u202eAlex', email: 'alex@example.com' }];
    },
  };
  let approve = false;
  let finish!: () => void;
  const prepared = new Promise<void>(resolve => { finish = resolve; });
  const runtime = {
    settings: () => ({ bots: [{ id: 'bot' }] }), events: new EventEmitter(),
    cloudApprovals: () => approve ? [] : pending, prepareCloudRun: vi.fn(() => prepared),
    cloudRunState: () => approve ? { status: 'succeeded', result: approval.summary } : { status: 'awaiting_owner_approval' },
    discardCloudApprovals: vi.fn(),
  };
  const hub = { current: async () => ({ user: { userId: 'account' }, runtime }) };
  const worker = new HyperCloudWorker(client as never, hub as never, { read: () => 'lease', save: () => {}, remove: () => {} } as never);
  try {
    let visible: unknown[] = [];
    client.onEvent(event => {
      if (event.type === 'approvals_changed' || event.type === 'connection') void worker.approvals().then(cards => { visible = cards; });
    });
    client.emit({ type: 'connection' });
    await vi.waitFor(() => expect(runtime.prepareCloudRun).toHaveBeenCalled());
    expect(await worker.approvals()).toEqual([]);
    finish();
    await vi.waitFor(() => expect(visible).toMatchObject([
      { ...mail, card: [
        { label: 'Shared room', value: 'Project' },
        { label: 'Requested by', value: 'Alex <alex@example.com>' },
        { label: 'Shared as', value: 'Scout' },
        ...mail.card,
      ] },
      { ...approval, destination: expect.stringContaining('Project') },
    ]));
    expect(mail.card).toHaveLength(1);
    let release!: () => void;
    lookupDelay = new Promise(resolve => { release = resolve; });
    const slow = worker.approvals();
    await Promise.resolve();
    pending[0] = { ...mail, id: 'reopened' };
    release();
    expect((await slow).some(row => row.id === mail.id)).toBe(false);
    lookups = false;
    expect((await worker.approvals())[0]?.card?.map(row => row.value)).toEqual(['room', 'member', 'Scout', 'client@example.com']);
    expect(client.ask.mock.calls.map(([frame]) => frame.type)).toEqual(['list_runs', 'claim_run']);
    approve = true;
    runtime.events.emit('event', { type: 'approval', roomId: approval.roomId });
    await vi.waitFor(() => expect(client.ask).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'report_run', status: 'succeeded', result: approval.summary }), 'run_reported',
    ));
  } finally { worker.stop(); }
});
