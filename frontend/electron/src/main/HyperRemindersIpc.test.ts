import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { create, toBinary } from '@bufbuild/protobuf';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import type { HyperReminderInput } from '@shared/HyperReminders';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import { registerHyperRemindersIpc } from './HyperRemindersIpc';

vi.mock('electron', () => ({
  app: { isPackaged: true },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  Notification: class { static isSupported() { return false; } },
  powerMonitor: { on: vi.fn(), off: vi.fn() },
}));

const WORKSPACE = '28c261bb-78f1-4156-9aa4-96b8e4d12050';
const profiles = {
  a: create(UserProfilePBSchema, { id: 1n, email: 'a@example.com', name: 'A', userAuthType: AuthTypePB.Local }),
  b: create(UserProfilePBSchema, { id: 2n, email: 'b@example.com', name: 'B', userAuthType: AuthTypePB.Local }),
};
const input = (title: string): HyperReminderInput => ({ kind: 'message', title, dueAt: new Date(Date.now() + 3600_000).toISOString(), timeZone: 'UTC', email: false, target: null });

const directories: string[] = [];
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

async function fixture() {
  const state = { account: 'a' as keyof typeof profiles, held: null as null | ((release: () => void) => void) };
  const request = async (event: string) => {
    if (event === 'GetUserProfile') {
      // The reply carries the account that was signed in when the core answered.
      const reply = { status: 0, payload: toBinary(UserProfilePBSchema, profiles[state.account]) };
      const hold = state.held;
      if (hold) { state.held = null; await new Promise<void>(resolve => hold(resolve)); }
      return reply;
    }
    if (event === 'GetCurrentWorkspaceSetting') return { status: 0, payload: toBinary(WorkspaceLatestPBSchema, create(WorkspaceLatestPBSchema, { workspaceId: WORKSPACE })) };
    throw new Error(`Unexpected event ${event}`);
  };
  const keyOf = async (account: keyof typeof profiles) => (await hyperBotsReadIdentity(async () => ({ status: 0, payload: toBinary(UserProfilePBSchema, profiles[account]) })))!.key;
  const directory = mkdtempSync(join(tmpdir(), 'hypertask-reminders-ipc-'));
  directories.push(directory);
  const registered = registerHyperRemindersIpc({ directory, window: () => null, focus: () => {}, request });
  stops.push(registered.stop);
  return { state, registered, a: await keyOf('a'), b: await keyOf('b') };
}

/** Holds the next identity reply until the returned function is called. */
function holdIdentity(state: { held: null | ((release: () => void) => void) }) {
  let release!: () => void;
  const held = new Promise<void>(resolve => { state.held = done => { release = done; resolve(); }; });
  return { held, release: () => release() };
}

describe('Hyper-Bot reminders bridge', () => {
  it('never returns another account’s reminders when the account switches during the identity check', async () => {
    const t = await fixture();
    // Account B has a reminder.
    t.state.account = 'b';
    expect(await t.registered.bots.act(t.b, WORKSPACE, { type: 'save', input: input('B’s private reminder') })).toMatchObject({ ok: true });
    t.state.account = 'a';
    t.registered.beginTransition()();

    // A's bot asks; A's identity reply is delayed while the window switches to B, then released.
    const gate = holdIdentity(t.state);
    const listed = t.registered.bots.list(t.a, WORKSPACE);
    await gate.held;
    const end = t.registered.beginTransition();
    t.state.account = 'b';
    end();
    gate.release();
    expect(await listed).toEqual({ ok: false, code: 'unavailable' });

    // The same with a write: nothing is written to B's store.
    const write = holdIdentity(t.state);
    t.state.account = 'a';
    const acted = t.registered.bots.act(t.a, WORKSPACE, { type: 'save', input: input('A’s reminder') });
    await write.held;
    const switching = t.registered.beginTransition();
    t.state.account = 'b';
    switching();
    write.release();
    expect(await acted).toEqual({ ok: false, code: 'unavailable' });
    const mine = await t.registered.bots.list(t.b, WORKSPACE);
    expect(mine.ok && mine.value.reminders.map(reminder => reminder.input.title)).toEqual(['B’s private reminder']);
  });

  it('answers only the account that was checked, even without a transition signal', async () => {
    const t = await fixture();
    t.state.account = 'b';
    await t.registered.bots.act(t.b, WORKSPACE, { type: 'save', input: input('B’s private reminder') });
    // A's bot while B is signed in: refused.
    expect(await t.registered.bots.list(t.a, WORKSPACE)).toEqual({ ok: false, code: 'unavailable' });
    // A's (delayed) identity is the one checked and the store activated for it: A sees only A's reminders.
    t.state.account = 'a';
    const gate = holdIdentity(t.state);
    const listed = t.registered.bots.list(t.a, WORKSPACE);
    await gate.held;
    t.state.account = 'b';
    gate.release();
    const result = await listed;
    expect(result.ok && result.value.reminders).toEqual([]);
  });
});
