import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import type { HyperCloudDesktopEvent } from '@shared/HyperCloud';
import { HyperCloudWorker } from './HyperCloudWorker';

it('refreshes the restored approval after reconnect without publishing the pending answer', async () => {
  const events = new EventEmitter();
  const run = { id: 'run', workspaceId: 'space', roomId: 'room', ownerId: 'owner', requestedBy: 'member',
    botId: 'bot', displayName: 'Scout', status: 'awaiting_owner_approval' };
  const approval = { id: 'approval', tool: 'hypercloud_reply', roomId: 'hypercloud:run', summary: 'Private draft' };
  const grant = { run, prompt: 'Summarize', leaseToken: 'lease', started: true, leaseUntil: new Date(Date.now() + 60_000).toISOString() };
  const client = {
    identity: () => ({ userId: 'owner', accountId: 'account' }),
    context: () => ({ status: 'connected' }),
    onEvent: (fn: (event: HyperCloudDesktopEvent) => void) => { events.on('change', fn); return () => events.off('change', fn); },
    emit: (event: HyperCloudDesktopEvent) => events.emit('change', event),
    loadWorkspaces: async () => [{ id: 'space' }],
    ask: vi.fn(async ({ type }) => type === 'list_runs' ? { runs: [run] } : { grant }),
    rest: async (_space: string, _path: string, type: string) => type === 'room' ? { name: 'Project' } : [],
  };
  let approve = false;
  let finish!: () => void;
  const prepared = new Promise<void>(resolve => { finish = resolve; });
  const runtime = {
    settings: () => ({ bots: [{ id: 'bot' }] }), events: new EventEmitter(),
    cloudApprovals: () => approve ? [] : [approval], prepareCloudRun: vi.fn(() => prepared),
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
    await vi.waitFor(() => expect(visible).toMatchObject([{ ...approval, destination: expect.stringContaining('Project') }]));
    expect(client.ask.mock.calls.map(([frame]) => frame.type)).toEqual(['list_runs', 'claim_run']);
    approve = true;
    runtime.events.emit('event', { type: 'approval', roomId: approval.roomId });
    await vi.waitFor(() => expect(client.ask).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'report_run', status: 'succeeded', result: approval.summary }), 'run_reported',
    ));
  } finally { worker.stop(); }
});
