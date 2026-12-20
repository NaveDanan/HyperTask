import { EventEmitter } from 'node:events';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import {
  sanitizeHyperAvatar,
  type HyperContact,
  type HyperProjectChannel,
  type HyperProjectContact,
  type HyperProjectEvent,
  type HyperProjectMessage,
} from '@shared/HyperProjectCollab';
import {
  AFAccessLevelPB,
  GetSharedViewSectionResponsePBSchema,
  SharedViewSectionPB,
  RemoveUserFromSharedPagePayloadPBSchema,
  RepeatedSharedUserPBSchema,
  RepeatedViewPBSchema,
  SharePageWithUserPayloadPBSchema,
  ViewLayoutPB,
  ViewPBSchema,
} from '@shared/protobuf/hyper-folder/view_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { RepeatedUserWorkspacePBSchema, UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import {
  AFRolePB,
  AuthTypePB,
  RepeatedWorkspaceMemberPBSchema,
  WorkspaceMemberInvitationPBSchema,
  WorkspaceTypePB,
} from '@shared/protobuf/hyper-user/workspace_pb';
import { HyperCloudClient, HyperCloudError } from './HyperCloudClient';
import { HyperProjectCollabService } from './HyperProjectCollabService';
import { resolveLocalThreadRoot } from './HyperProjectCollabStore';
import type { HyperBotsRuntime } from './HyperBotsRuntime';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function makeTempDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hyper-project-collab-'));
  cleanup.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function until(check: () => boolean, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function makeCoreResponder(options: {
  authType: AuthTypePB;
  userId?: bigint;
  email: string;
  workspaceId: string;
  workspaceType: WorkspaceTypePB;
  members?: Array<{ name: string; email: string; role: AFRolePB }>;
  shareStatus?: number;
  inviteStatus?: number;
  unshareStatus?: number;
}) {
  const calls: Array<{ event: string; payload: Uint8Array }> = [];
  const shares = new Map<string, AFAccessLevelPB>();
  const requestCore = async (event: string, payload: Uint8Array) => {
    calls.push({ event, payload });
    if (event === 'GetUserProfile') {
      return {
        status: 0,
        payload: toBinary(
          UserProfilePBSchema,
          create(UserProfilePBSchema, {
            id: options.userId ?? 42n,
            email: options.email,
            userAuthType: options.authType,
          }),
        ),
      };
    }
    if (event === 'GetAllWorkspace') {
      return {
        status: 0,
        payload: toBinary(
          RepeatedUserWorkspacePBSchema,
          create(RepeatedUserWorkspacePBSchema, {
            items: [
              {
                workspaceId: options.workspaceId,
                name: 'Main Workspace',
                workspaceType: options.workspaceType,
              },
            ],
          }),
        ),
      };
    }
    if (event === 'GetWorkspaceMembers') {
      return {
        status: 0,
        payload: toBinary(
          RepeatedWorkspaceMemberPBSchema,
          create(RepeatedWorkspaceMemberPBSchema, {
            items: (options.members ?? []).map((m) => ({
              name: m.name,
              email: m.email,
              role: m.role,
            })),
          }),
        ),
      };
    }
    if (event === 'GetCurrentWorkspaceSetting') {
      return { status: 0, payload: toBinary(WorkspaceLatestPBSchema, create(WorkspaceLatestPBSchema, { workspaceId: options.workspaceId })) };
    }
    if (event === 'GetCloudSharedUsers') {
      return { status: 0, payload: toBinary(RepeatedSharedUserPBSchema, create(RepeatedSharedUserPBSchema, {
        items: [...shares].map(([email, accessLevel]) => ({ email, accessLevel })),
      })) };
    }
    if (event === 'SharePageWithUser') {
      const { emails, accessLevel } = fromBinary(SharePageWithUserPayloadPBSchema, payload);
      if (!options.shareStatus) shares.set(emails[0]!, accessLevel);
      return { status: options.shareStatus ?? 0, payload: new Uint8Array() };
    }
    if (event === 'InviteWorkspaceMember') {
      return { status: options.inviteStatus ?? 0, payload: new Uint8Array() };
    }
    if (event === 'RemoveUserFromSharedPage') {
      if (!options.unshareStatus) shares.delete(fromBinary(RemoveUserFromSharedPagePayloadPBSchema, payload).emails[0]!);
      return { status: options.unshareStatus ?? 0, payload: new Uint8Array() };
    }
    return { status: 1, payload: new Uint8Array() };
  };
  return { requestCore, calls };
}

function makeFakeBotsHub() {
  const events = new EventEmitter();
  const posted: Array<{ roomId: string; clientMessageId: string; text: string }> = [];
  let settings = {
    version: 1 as const,
    bots: [
      { id: 'scout', name: 'Scout', tools: ['outlook_list_events', 'bot_list_files', 'vault_list', 'excel_live_list'] },
      { id: 'scribe', name: 'Scribe', tools: ['jira_search_issues'] },
    ],
    rooms: [
      { id: 'ops', name: 'Ops', kind: 'group' as const, botIds: ['scout', 'scribe'] },
      { id: 'dm-scout', name: 'Scout', kind: 'direct' as const, botIds: ['scout'] },
    ],
  };
  const messages: Array<{ id: string; roomId: string; clientMessageId: string; author: { kind: 'user' } | { kind: 'bot'; botId: string }; text: string; runId: string | null; createdAt: string }> = [];
  const runs: Array<{ id: string; roomId: string; botId: string; triggerMessageId: string; model: string; status: 'queued' | 'done'; steps: number; error: string | null; createdAt: string; updatedAt: string }> = [];

  const runtime = {
    events,
    settings: () => settings,
    saveSettings: (next: typeof settings) => {
      settings = next;
      return settings;
    },
    snapshot: (roomId: string) => ({
      settings,
      roomId,
      messages: messages.filter((m) => m.roomId === roomId),
      runs: runs.filter((r) => r.roomId === roomId),
      approvals: [],
    }),
    post: async (input: { roomId: string; clientMessageId: string; text: string }) => {
      posted.push(input);
      const now = new Date().toISOString();
      const triggerId = randomUUID();
      messages.push({
        id: triggerId,
        roomId: input.roomId,
        clientMessageId: input.clientMessageId,
        author: { kind: 'user' },
        text: input.text,
        runId: null,
        createdAt: now,
      });
      const runId = randomUUID();
      const run = {
        id: runId,
        roomId: input.roomId,
        botId: 'scout',
        triggerMessageId: triggerId,
        model: 'test-model',
        status: 'queued' as const,
        steps: 0,
        error: null,
        createdAt: now,
        updatedAt: now,
      };
      runs.push(run);
      // Emit a bot reply asynchronously right after post returns
      queueMicrotask(() => {
        const replyId = randomUUID();
        messages.push({
          id: replyId,
          roomId: input.roomId,
          clientMessageId: randomUUID(),
          author: { kind: 'bot', botId: 'scout' },
          text: `Echo: ${input.text}`,
          runId,
          createdAt: new Date().toISOString(),
        });
        events.emit('event', { type: 'message', roomId: input.roomId, messageId: replyId });
        runs[runs.indexOf(run)] = { ...run, status: 'done', updatedAt: new Date().toISOString() };
        events.emit('event', { type: 'run', roomId: input.roomId, runId, status: 'done' });
      });
      return { runs: [run] };
    },
  } as unknown as HyperBotsRuntime;

  return {
    hub: {
      current: async () => ({ user: { key: 'a'.repeat(64), userId: '42' }, runtime }),
      onSwitch: () => () => {},
    },
    posted,
    setRoomCountToMax: () => {
      settings = {
        ...settings,
        rooms: [
          ...settings.rooms,
          ...Array.from({ length: 24 - settings.rooms.length }, (_, i) => ({
            id: `filler-${i}`,
            name: `Filler ${i}`,
            kind: 'group' as const,
            botIds: ['scout'],
          })),
        ],
      };
    },
  };
}

describe('sanitizeHyperAvatar', () => {
  test('accepts png/jpeg/webp data URLs under 48KB and https URLs under 512 chars', () => {
    const png = `data:image/png;base64,${'A'.repeat(64)}`;
    const jpeg = `data:image/jpeg;base64,${'B'.repeat(64)}`;
    const webp = `data:image/webp;base64,${'C'.repeat(64)}`;
    const https = 'https://cdn.example.com/avatar.png';
    expect(sanitizeHyperAvatar(png)).toBe(png);
    expect(sanitizeHyperAvatar(jpeg)).toBe(jpeg);
    expect(sanitizeHyperAvatar(webp)).toBe(webp);
    expect(sanitizeHyperAvatar(https)).toBe(https);
    expect(sanitizeHyperAvatar('')).toBe('');
    expect(sanitizeHyperAvatar(undefined)).toBe('');
  });

  test('rejects SVG, javascript:, http:, and oversized >48KB data URLs cleanly', () => {
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`;
    const oversized = `data:image/png;base64,${'A'.repeat(48_001)}`;
    const longHttps = `https://example.com/${'a'.repeat(520)}`;
    expect(sanitizeHyperAvatar(svg)).toBe('');
    expect(sanitizeHyperAvatar(['javascript', ':', 'alert(1)'].join(''))).toBe('');
    expect(sanitizeHyperAvatar('http://example.com/a.png')).toBe('');
    expect(sanitizeHyperAvatar(oversized)).toBe('');
    expect(sanitizeHyperAvatar(longHttps)).toBe('');
  });
});

describe('HyperProjectCollabService local mode', () => {
  test('walks persisted nested replies back to the root even if older messages have been trimmed', () => {
    const nested = [{ seq: 2, replyToSeq: 1 }, { seq: 3, replyToSeq: 2 }, { seq: 4, replyToSeq: 3 }];
    expect(resolveLocalThreadRoot([{ seq: 1 }, ...nested], 4)).toBe(1);
    expect(resolveLocalThreadRoot(nested, 4)).toBe(1);
    expect(resolveLocalThreadRoot([{ seq: 1, replyToSeq: 4 }, ...nested], 4)).toBe(4);
  });

  test('supports full contact CRUD, project membership, bots, messages, replies, reactions, kanban sync idempotency, and bot fallback', async () => {
    const dir = await makeTempDir();
    const workspaceId = randomUUID();
    const projectId = randomUUID();
    const { requestCore } = makeCoreResponder({
      authType: AuthTypePB.Local,
      email: 'owner@example.com',
      workspaceId,
      workspaceType: WorkspaceTypePB.LocalW,
    });
    const fakeBots = makeFakeBotsHub();
    const service = new HyperProjectCollabService({
      directory: dir,
      requestCore,
      botsHub: fakeBots.hub,
    });
    const emitted: HyperProjectEvent[] = [];
    service.onEvent((ev) => emitted.push(ev));
    cleanup.push(() => service.dispose());

    // Contact CRUD
    const created = await service.createContact(workspaceId, {
      displayName: 'Dana Cohen',
      email: 'dana@example.com',
      workPhone: '+972-3-555-0100',
      personalPhone: '+972-50-555-0101',
      company: 'HyperTask',
      jobTitle: 'Tech Lead',
      avatarUrl: `data:image/png;base64,${'A'.repeat(48_050)}`, // oversized -> stripped cleanly
    });
    expect(created.avatarUrl).toBe('');
    expect(created.personalPhone).toBe('+972-50-555-0101');

    const updated = await service.updateContact(workspaceId, created.id, { favorite: true, notes: 'Core contact' });
    expect(updated.favorite).toBe(true);
    expect(updated.notes).toBe('Core contact');
    expect(await service.listContacts(workspaceId, 'dana')).toHaveLength(1);

    // Project state defaults to Main Bot enabled
    const initial = await service.getProjectState(workspaceId, projectId, 'Alpha');
    expect(initial.mode).toBe('local');
    expect(initial.mainBotId).toBe('scout');
    expect(initial.roomBots).toEqual([
      expect.objectContaining({ botId: 'scout', isMainBot: true, isLocal: true, assigned: true }),
    ]);

    // Add/update/remove project contact
    const added = await service.addProjectContact(workspaceId, projectId, {
      contactId: created.id,
      role: 'lead',
      inChargeOf: 'Backend architecture',
    });
    expect(added.shareStatus).toBe('local');
    expect(added.member.role).toBe('lead');

    const editedMember = await service.updateProjectContact(workspaceId, projectId, created.id, {
      role: 'member',
      responsibilities: ['API', 'DB'],
    });
    expect(editedMember.member.role).toBe('member');
    expect(editedMember.member.responsibilities).toEqual(['API', 'DB']);

    // Assign & revoke secondary bot
    const withScribe = await service.assignProjectBot(workspaceId, projectId, 'scribe');
    expect(withScribe.map((b) => b.botId)).toEqual(['scout', 'scribe']);
    const afterRevoke = await service.revokeProjectBot(workspaceId, projectId, 'scribe');
    expect(afterRevoke.map((b) => b.botId)).toEqual(['scout']);

    // Send message (idempotent on clientRequestId) + trigger local bot reply
    fakeBots.setRoomCountToMax(); // verify fallback to dm-scout when room cap reached
    const reqId = randomUUID();
    const sent = await service.sendMessage(workspaceId, projectId, {
      clientRequestId: reqId,
      text: 'Status check?',
      mentionBotId: 'scout',
    });
    expect(sent.message.seq).toBe(1);
    expect(sent.run?.status).toBe('queued');
    expect(sent.run?.botRoomId).toBe('dm-scout');
    expect(fakeBots.posted[0]?.roomId).toBe('dm-scout');
    expect(fakeBots.posted[0]?.clientMessageId).not.toBe(reqId);

    const duplicateSend = await service.sendMessage(workspaceId, projectId, {
      clientRequestId: reqId,
      text: 'Status check?',
      mentionBotId: 'scout',
    });
    expect(duplicateSend.message.seq).toBe(1);
    expect(fakeBots.posted).toHaveLength(1);

    // Wait for local bot reply event to mirror into project chat
    await until(() => emitted.some((e) => e.type === 'message' && e.message.author.kind === 'bot'));
    const second = await service.sendMessage(workspaceId, randomUUID(), {
      clientRequestId: reqId, text: 'Another project', mentionBotId: 'scout',
    });
    expect(second.run?.botRoomId).toBe('dm-scout');
    expect(fakeBots.posted[1]?.clientMessageId).not.toBe(fakeBots.posted[0]?.clientMessageId);
    await until(() => emitted.some(e => e.type === 'run_status' && e.run.id === second.run?.id && e.run.status === 'succeeded'));
    expect((await service.getProjectState(workspaceId, projectId)).runs).toEqual([
      expect.objectContaining({ id: sent.run?.id, botRoomId: 'dm-scout' }),
    ]);
    const reply = await service.sendMessage(workspaceId, projectId, {
      clientRequestId: randomUUID(),
      text: 'Thanks!',
      replyToSeq: sent.message.seq,
    });
    expect(reply.message.replyToSeq).toBe(1);

    // Toggle reaction on/off
    const r1 = await service.toggleReaction(workspaceId, projectId, sent.message.seq, '👍');
    expect(r1.reactions).toEqual([{ emoji: '👍', userIds: ['42'] }]);
    const r2 = await service.toggleReaction(workspaceId, projectId, sent.message.seq, '👍');
    expect(r2.reactions).toEqual([]);

    // Kanban sync idempotency
    const kanbanId = randomUUID();
    const k1 = await service.broadcastKanbanUpdate(workspaceId, projectId, {
      clientRequestId: kanbanId,
      viewId: projectId,
      rowId: 'row-1',
      taskTitle: 'Ship contacts',
      kind: 'assigned',
      assignees: [{ name: 'Dana Cohen', email: 'dana@example.com' }],
    });
    expect(k1.message?.messageKind).toBe('kanban');
    const k2 = await service.broadcastKanbanUpdate(workspaceId, projectId, {
      clientRequestId: kanbanId,
      viewId: projectId,
      rowId: 'row-1',
      taskTitle: 'Ship contacts',
      kind: 'assigned',
      assignees: [{ name: 'Dana Cohen', email: 'dana@example.com' }],
    });
    expect(k2.message?.seq).toBe(k1.message?.seq);
    expect(emitted.filter((e) => e.type === 'project_kanban_updated')).toHaveLength(1);

    expect(await service.revokeProjectBot(workspaceId, projectId, 'scout')).toEqual([]);
    const disabled = await service.sendMessage(workspaceId, projectId, {
      clientRequestId: randomUUID(), text: 'Stale mention', mentionBotId: 'scout',
    });
    expect(disabled.run).toBeNull();
    expect(fakeBots.posted).toHaveLength(2);
    expect(await service.assignProjectBot(workspaceId, projectId, 'scout')).toMatchObject([{ isMainBot: true }]);

    // Deleting a linked contact must fail until removed from every project (S2)
    await expect(service.deleteContact(workspaceId, created.id)).rejects.toMatchObject({
      code: 'contact_linked_to_projects',
    });

    // Remove project contact and delete workspace contact
    const removed = await service.removeProjectContact(workspaceId, projectId, created.id);
    expect(removed.shareStatus).toBe('local');
    await service.deleteContact(workspaceId, created.id);
    expect(await service.listContacts(workspaceId)).toEqual([]);
  });

  test('correlates concurrent local bot dispatches strictly by runId and flattens replies to thread root (S8, S9, S10)', async () => {
    const dir = await makeTempDir();
    const workspaceId = randomUUID();
    const projectId = randomUUID();
    const { requestCore } = makeCoreResponder({
      authType: AuthTypePB.Local,
      email: 'owner@example.com',
      workspaceId,
      workspaceType: WorkspaceTypePB.LocalW,
    });

    const events = new EventEmitter();
    const settings = {
      version: 1 as const,
      bots: [{ id: 'scout', name: 'Scout', tools: ['outlook_list_events'] }],
      rooms: [{ id: 'dm-scout', name: 'Scout', kind: 'direct' as const, botIds: ['scout'] }],
    };
    const runtimeMessages: Array<{
      id: string;
      roomId: string;
      clientMessageId: string;
      author: { kind: 'user' } | { kind: 'bot'; botId: string };
      text: string;
      runId: string | null;
      createdAt: string;
    }> = [];
    const runtimeRuns: Array<{
      id: string;
      roomId: string;
      botId: string;
      triggerMessageId: string;
      model: string;
      status: 'queued' | 'running' | 'done';
      steps: number;
      error: string | null;
      createdAt: string;
      updatedAt: string;
    }> = [];
    const resolvers: Array<() => void> = [];

    const runtime = {
      events,
      settings: () => settings,
      saveSettings: () => settings,
      snapshot: (roomId: string) => ({
        settings,
        roomId,
        messages: runtimeMessages.filter((m) => m.roomId === roomId),
        runs: runtimeRuns.filter((r) => r.roomId === roomId),
        approvals: [],
      }),
      post: async (input: { roomId: string; clientMessageId: string; text: string }) => {
        const now = new Date().toISOString();
        const triggerId = randomUUID();
        const runId = randomUUID();
        runtimeMessages.push({
          id: triggerId,
          roomId: input.roomId,
          clientMessageId: input.clientMessageId,
          author: { kind: 'user' },
          text: input.text,
          runId: null,
          createdAt: now,
        });
        const run = {
          id: runId,
          roomId: input.roomId,
          botId: 'scout',
          triggerMessageId: triggerId,
          model: 'test-model',
          status: 'queued' as const,
          steps: 0,
          error: null,
          createdAt: now,
          updatedAt: now,
        };
        runtimeRuns.push(run);
        resolvers.push(() => {
          const replyId = randomUUID();
          runtimeMessages.push({
            id: replyId,
            roomId: input.roomId,
            clientMessageId: randomUUID(),
            author: { kind: 'bot', botId: 'scout' },
            text: `Reply to ${input.text}`,
            runId,
            createdAt: new Date().toISOString(),
          });
          events.emit('event', { type: 'message', roomId: input.roomId, messageId: replyId });
          const idx = runtimeRuns.findIndex((r) => r.id === runId);
          if (idx >= 0) {
            runtimeRuns[idx] = { ...runtimeRuns[idx]!, status: 'done', updatedAt: new Date().toISOString() };
          }
          events.emit('event', { type: 'run', roomId: input.roomId, runId, status: 'done' });
        });
        return { runs: [run] };
      },
    } as unknown as HyperBotsRuntime;

    const service = new HyperProjectCollabService({
      directory: dir,
      requestCore,
      botsHub: {
        current: async () => ({ user: { key: 'b'.repeat(64), userId: '42' }, runtime }),
        onSwitch: () => () => {},
      },
    });
    const emitted: HyperProjectEvent[] = [];
    service.onEvent((ev) => emitted.push(ev));
    cleanup.push(() => service.dispose());

    const init = await service.getProjectState(workspaceId, projectId, 'Thread Test');
    expect(init.channel.localBotRoomId).toBeNull();

    // Thread root message (seq 1)
    const root = await service.sendMessage(workspaceId, projectId, {
      clientRequestId: randomUUID(),
      text: 'Root discussion',
    });
    // Nested reply to root (seq 2, replyToSeq 1)
    const nested = await service.sendMessage(workspaceId, projectId, {
      clientRequestId: randomUUID(),
      text: 'Nested follow-up',
      replyToSeq: root.message.seq,
    });
    // Reply targeting nested reply (seq 3) -> must flatten to root (replyToSeq 1) and dispatch bot
    const threadBotPrompt = await service.sendMessage(workspaceId, projectId, {
      clientRequestId: randomUUID(),
      text: 'Summarize thread',
      replyToSeq: nested.message.seq,
      mentionBotId: 'scout',
    });
    expect(threadBotPrompt.message.replyToSeq).toBe(root.message.seq);

    // Concurrent channel-root bot prompt (seq 4, replyToSeq null)
    const channelBotPrompt = await service.sendMessage(workspaceId, projectId, {
      clientRequestId: randomUUID(),
      text: 'Quick root question',
      mentionBotId: 'scout',
    });
    expect(channelBotPrompt.message.replyToSeq).toBeNull();

    // Complete second (channel-root) run FIRST, then first (threaded) run!
    expect(resolvers).toHaveLength(2);
    resolvers[1]!();
    resolvers[0]!();

    await until(() => emitted.filter((e) => e.type === 'message' && e.message.author.kind === 'bot').length === 2);
    const botReplies = emitted
      .filter((e): e is Extract<HyperProjectEvent, { type: 'message' }> => e.type === 'message' && e.message.author.kind === 'bot')
      .map((e) => e.message);

    const threadReply = botReplies.find((m) => m.text.includes('Summarize thread'))!;
    const rootReply = botReplies.find((m) => m.text.includes('Quick root question'))!;
    expect(threadReply.runId).toBe(threadBotPrompt.run?.id);
    expect(threadReply.replyToSeq).toBe(root.message.seq);
    expect(rootReply.runId).toBe(channelBotPrompt.run?.id);
    expect(rootReply.replyToSeq).toBeNull();
  });
});

describe('HyperProjectCollabService searchDirectory', () => {
  test('merges Outlook/AD + workspace members + existing contacts with dedupe and falls back when Outlook errors', async () => {
    const dir = await makeTempDir();
    const workspaceId = randomUUID();
    const { requestCore } = makeCoreResponder({
      authType: AuthTypePB.Local,
      email: 'owner@example.com',
      workspaceId,
      workspaceType: WorkspaceTypePB.LocalW,
    });
    const fakeCloud = {
      identity: () => null,
      context: () => ({ status: 'unavailable' as const, userId: null, workspaces: [] }),
      restJson: vi.fn(),
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
      sendTyping: vi.fn(),
      onEvent: () => () => {},
      onRawEvent: () => () => {},
    };
    const outlook = {
      request: vi.fn().mockResolvedValue([
        {
          name: 'Alice AD',
          email: 'alice@company.com',
          title: 'Principal Engineer',
          department: 'Platform',
          phone: '100-200',
          personalPhone: '555-0199',
          office: 'TLV-3',
          company: 'Acme',
          website: 'https://alice.example.com',
          photo: `data:image/png;base64,${'Z'.repeat(50_000)}`, // oversized -> omitted
          source: 'ad' as const,
        },
      ]),
    };

    const service = new HyperProjectCollabService({
      directory: dir,
      cloud: fakeCloud,
      requestCore,
      outlook,
    });
    cleanup.push(() => service.dispose());

    const saved = await service.createContact(workspaceId, {
      displayName: 'Alice Local',
      email: 'ALICE@company.com',
      notes: 'Saved earlier',
    });

    const merged = await service.searchDirectory(workspaceId, 'alice');
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      email: 'alice@company.com',
      jobTitle: 'Principal Engineer',
      website: 'https://alice.example.com',
      source: 'ad',
      existingContactId: saved.id,
    });
    expect(merged[0]?.photo).toBeUndefined();
    expect(merged[0]?.personalPhone).toBeUndefined();

    // Outlook throws -> saved contact still returned
    outlook.request.mockRejectedValueOnce(new Error('Outlook unavailable'));
    const fallback = await service.searchDirectory(workspaceId, 'alice');
    expect(fallback).toHaveLength(1);
    expect(fallback[0]?.existingContactId).toBe(saved.id);
  });

  test('filters non-matching cloud contacts client-side when the server ignores ?query', async () => {
    const dir = await makeTempDir();
    const workspaceId = randomUUID();
    const cloudUserId = randomUUID();
    const now = new Date().toISOString();
    const { requestCore } = makeCoreResponder({
      authType: AuthTypePB.Server,
      email: 'owner@example.com',
      workspaceId,
      workspaceType: WorkspaceTypePB.ServerW,
    });

    const baseContact = (id: string, displayName: string, email: string, department = ''): HyperContact => ({
      id,
      workspaceId,
      userId: null,
      displayName,
      email,
      personalEmail: '',
      workPhone: '',
      personalPhone: '',
      company: 'Acme',
      jobTitle: '',
      department,
      office: '',
      birthday: '',
      links: [],
      tags: [],
      avatarUrl: '',
      source: 'manual',
      favorite: false,
      notes: '',
      createdBy: cloudUserId,
      createdAt: now,
      updatedAt: now,
      projectIds: [],
    });

    const matching = baseContact(randomUUID(), 'Alice Matching', 'alice@acme.com', 'Platform');
    const unrelated = baseContact(randomUUID(), 'Zack Unrelated', 'zack@other.com', 'Sales');

    const cloud = {
      identity: () => ({ origin: 'https://cloud.example.com', userId: cloudUserId, accountId: '42' }),
      context: () => ({ status: 'connected' as const, userId: cloudUserId, workspaces: [{ id: workspaceId, name: 'Main' }] }),
      subscribe: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
      sendTyping: vi.fn(),
      onEvent: () => () => {},
      onRawEvent: () => () => {},
      restJson: vi.fn(async (_ws: string, reqPath: string, schema: { parse(data: unknown): unknown } | null) => {
        if (reqPath.startsWith('/contacts')) return schema ? schema.parse([matching, unrelated]) : undefined;
        if (reqPath === '/members') return schema ? schema.parse([]) : undefined;
        return undefined;
      }),
    };

    const service = new HyperProjectCollabService({
      directory: dir,
      cloud: cloud as unknown as HyperCloudClient,
      requestCore,
    });
    cleanup.push(() => service.dispose());

    const listed = await service.listContacts(workspaceId, 'alice');
    expect(listed.map((c) => c.id)).toEqual([matching.id]);

    const searched = await service.searchDirectory(workspaceId, 'platform');
    expect(searched).toHaveLength(1);
    expect(searched[0]).toMatchObject({ email: 'alice@acme.com', existingContactId: matching.id });
  });
});

describe('HyperProjectCollabService cloud mode', () => {
  test('maps roles to AFAccessLevelPB, invites only when owner requests, unshares on removal, strips unsafe bot tools, and forwards kanban-sync', async () => {
    const dir = await makeTempDir();
    const workspaceId = randomUUID();
    const projectId = randomUUID();
    const roomId = randomUUID();
    const cloudUserId = randomUUID();
    const contactId = randomUUID();
    const now = new Date().toISOString();

    let callerRole = AFRolePB.Owner;
    const core = makeCoreResponder({
      authType: AuthTypePB.Server,
      email: 'owner@example.com',
      workspaceId,
      workspaceType: WorkspaceTypePB.ServerW,
      members: [
        { name: 'Owner', email: 'owner@example.com', role: callerRole },
        { name: 'Bob', email: 'bob@example.com', role: AFRolePB.Member },
      ],
    });
    const fakeCore = async (event: string, payload: Uint8Array) => {
      if (event === 'GetWorkspaceMembers') {
        return {
          status: 0,
          payload: toBinary(
            RepeatedWorkspaceMemberPBSchema,
            create(RepeatedWorkspaceMemberPBSchema, {
              items: [
                { name: 'Owner', email: 'owner@example.com', role: callerRole },
                { name: 'Bob', email: 'bob@example.com', role: AFRolePB.Member },
              ],
            }),
          ),
        };
      }
      return core.requestCore(event, payload);
    };

    const channel: HyperProjectChannel = {
      workspaceId,
      projectId,
      roomId,
      projectName: 'Cloud Project',
      mainBotEnabled: true,
      kanbanSyncEnabled: true,
      createdBy: cloudUserId,
      createdAt: now,
      updatedAt: now,
    };
    const makeMember = (email: string, role: HyperProjectContact['role']): HyperProjectContact => {
      const contact: HyperContact = {
        id: contactId,
        workspaceId,
        userId: null,
        displayName: email.split('@')[0]!,
        email,
        personalEmail: '',
        workPhone: '',
        personalPhone: '',
        company: '',
        jobTitle: '',
        department: '',
        office: '',
        birthday: '',
        links: [],
        tags: [],
        avatarUrl: '',
        source: 'manual',
        favorite: false,
        notes: '',
        createdBy: cloudUserId,
        createdAt: now,
        updatedAt: now,
        projectIds: [projectId],
      };
      return {
        workspaceId,
        projectId,
        contactId,
        role,
        roleLabel: '',
        inChargeOf: '',
        responsibilities: [],
        favorite: false,
        addedBy: cloudUserId,
        addedAt: now,
        updatedAt: now,
        contact,
        userId: null,
        online: false,
        workspaceMember: email === 'bob@example.com',
      };
    };

    const restCalls: Array<{ path: string; method: string; body: unknown }> = [];
    const cloud = {
      identity: () => ({ origin: 'https://cloud.example.com', userId: cloudUserId, accountId: '42' }),
      context: () => ({ status: 'connected' as const, userId: cloudUserId, workspaces: [{ id: workspaceId, name: 'Main' }] }),
      subscribe: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
      sendTyping: vi.fn(),
      onEvent: () => () => {},
      onRawEvent: () => () => {},
      restJson: vi.fn(async (_ws: string, reqPath: string, schema: { parse(data: unknown): unknown } | null, method = 'GET', body?: unknown) => {
        restCalls.push({ path: reqPath, method, body });
        let data: unknown = undefined;
        if (reqPath === `/projects/${projectId}` && method === 'GET') {
          data = { project: channel, room: { id: roomId, workspaceId, name: 'Cloud Project', createdAt: now, participants: [], bots: [], currentSeq: 0 } };
        } else if (reqPath.endsWith('/ensure')) {
          data = { project: channel, room: { id: roomId, workspaceId, name: 'Cloud Project', createdAt: now, participants: [], bots: [], currentSeq: 0 } };
        } else if (reqPath === `/projects/${projectId}/contacts` && method === 'POST') {
          const input = body as { contact?: { email?: string }; role?: HyperProjectContact['role'] };
          data = { contact: makeMember(input.contact?.email ?? 'bob@example.com', input.role ?? 'member'), roomId };
        } else if (reqPath === `/projects/${projectId}/contacts` && method === 'GET') {
          data = [makeMember('bob@example.com', 'member')];
        } else if (reqPath === `/projects/${projectId}/contacts/${contactId}` && method === 'PATCH') {
          const patch = body as { role?: HyperProjectContact['role'] };
          data = makeMember('bob@example.com', patch.role ?? 'viewer');
        } else if (reqPath === `/projects/${projectId}/contacts/${contactId}` && method === 'DELETE') {
          return undefined;
        } else if (reqPath === `/rooms/${roomId}/bots` && method === 'POST') {
          const botInput = body as { botId: string; displayName: string; capabilities: string[] };
          data = { id: randomUUID(), ownerId: cloudUserId, botId: botInput.botId, displayName: botInput.displayName, capabilities: botInput.capabilities, available: true };
        } else if (reqPath === `/rooms/${roomId}` && method === 'GET') {
          data = { id: roomId, workspaceId, name: 'Cloud Project', createdAt: now, participants: [], bots: [], currentSeq: 0 };
        } else if (reqPath === `/projects/${projectId}/kanban-sync`) {
          const msg: HyperProjectMessage = {
            roomId,
            seq: 2,
            text: 'Kanban updated',
            createdAt: now,
            author: { kind: 'user', userId: cloudUserId },
            runId: null,
            messageKind: 'kanban',
            metadata: null,
            reactions: [],
          };
          data = { updated: true, roomId, message: msg };
        }
        return schema ? schema.parse(data) : undefined;
      }),
    };

    const fakeBots = makeFakeBotsHub();
    const service = new HyperProjectCollabService({
      directory: dir,
      cloud: cloud as unknown as HyperCloudClient,
      requestCore: fakeCore,
      botsHub: fakeBots.hub,
    });
    cleanup.push(() => service.dispose());

    // 1. Existing member -> lead maps to FullAccess
    const addedLead = await service.addProjectContact(workspaceId, projectId, {
      contact: { displayName: 'Bob', email: 'bob@example.com' },
      role: 'lead',
    });
    expect(addedLead.shareStatus).toBe('shared');
    expect(restCalls.at(-1)?.body).toHaveProperty('accessEmail', 'bob@example.com');
    const lastShare = core.calls.filter((c) => c.event === 'SharePageWithUser').at(-1)!;
    expect(fromBinary(SharePageWithUserPayloadPBSchema, lastShare.payload).accessLevel).toBe(AFAccessLevelPB.FullAccess);

    // 2. Role update -> viewer maps to ReadOnly
    await service.updateProjectContact(workspaceId, projectId, contactId, { role: 'viewer' });
    expect(restCalls.at(-1)?.body).toHaveProperty('accessEmail', 'bob@example.com');
    const viewerShare = core.calls.filter((c) => c.event === 'SharePageWithUser').at(-1)!;
    expect(fromBinary(SharePageWithUserPayloadPBSchema, viewerShare.payload).accessLevel).toBe(AFAccessLevelPB.ReadOnly);

    // 3. Non-member without invite -> needs_workspace_invite
    await expect(service.addProjectContact(workspaceId, projectId, {
      contact: { displayName: 'Phone only', workPhone: '555-0123' },
    })).resolves.toMatchObject({ shareStatus: 'saved' });
    expect(restCalls.at(-1)?.body).not.toHaveProperty('accessEmail');
    const nonMember = await service.addProjectContact(workspaceId, projectId, {
      contact: { displayName: 'External', email: 'ext@other.com' },
      role: 'member',
    });
    expect(nonMember.shareStatus).toBe('needs_workspace_invite');
    expect(restCalls.at(-1)?.body).not.toHaveProperty('accessEmail');

    // 4. Non-member with invite as owner -> InviteWorkspaceMember + SharePageWithUser
    const invited = await service.addProjectContact(workspaceId, projectId, {
      contact: { displayName: 'External', email: 'ext@other.com' },
      role: 'member',
      sendWorkspaceInvite: true,
    });
    expect(invited.shareStatus).toBe('invited');
    expect(restCalls.at(-1)?.body).toHaveProperty('accessEmail', 'ext@other.com');
    const inviteCall = core.calls.filter((c) => c.event === 'InviteWorkspaceMember').at(-1)!;
    expect(fromBinary(WorkspaceMemberInvitationPBSchema, inviteCall.payload).inviteeEmail).toBe('ext@other.com');

    // 5. Non-member with invite as non-owner -> needs_workspace_invite (never invites)
    callerRole = AFRolePB.Member;
    const invitesBefore = core.calls.filter((c) => c.event === 'InviteWorkspaceMember').length;
    const nonOwnerAttempt = await service.addProjectContact(workspaceId, projectId, {
      contact: { displayName: 'External 2', email: 'ext2@other.com' },
      role: 'member',
      sendWorkspaceInvite: true,
    });
    expect(nonOwnerAttempt.shareStatus).toBe('needs_workspace_invite');
    expect(core.calls.filter((c) => c.event === 'InviteWorkspaceMember')).toHaveLength(invitesBefore);

    // 6. Remove project contact -> RemoveUserFromSharedPage
    const removed = await service.removeProjectContact(workspaceId, projectId, contactId);
    expect(removed.shareStatus).toBe('synced');
    const unshareCall = core.calls.filter((c) => c.event === 'RemoveUserFromSharedPage').at(-1)!;
    expect(fromBinary(RemoveUserFromSharedPagePayloadPBSchema, unshareCall.payload).emails).toEqual(['bob@example.com']);

    // 7. assignProjectBot strips file/vault/liveExcel/core tools
    await service.assignProjectBot(workspaceId, projectId, 'scout', 'Scout');
    const botCall = restCalls.find((c) => c.path === `/rooms/${roomId}/bots`)!;
    expect((botCall.body as { capabilities: string[] }).capabilities).toEqual(['outlook_list_events']);
    expect(botCall.body).toMatchObject({ isMainBot: true });
    await service.assignProjectBot(workspaceId, projectId, 'scribe');
    expect(restCalls.filter(c => c.path === `/rooms/${roomId}/bots`).at(-1)?.body).toMatchObject({ isMainBot: false });

    // 8. broadcastKanbanUpdate posts to /kanban-sync
    const synced = await service.broadcastKanbanUpdate(workspaceId, projectId, {
      clientRequestId: randomUUID(),
      viewId: projectId,
      rowId: 'r1',
      taskTitle: 'Cloud Task',
      kind: 'status_changed',
      status: 'Done',
      assignees: [{ name: 'Bob', email: 'bob@example.com' }],
    });
    expect(synced.ok).toBe(true);
    expect(synced.message?.messageKind).toBe('kanban');
  });

  test('skips /ensure for read-only viewer on 404 (S1), enforces Core-first share/unshare (S4), and syncs mainBotEnabled (S7)', async () => {
    const dir = await makeTempDir();
    const workspaceId = randomUUID();
    const projectId = randomUUID();
    const roomId = randomUUID();
    const cloudUserId = randomUUID();
    const contactId = randomUUID();
    const mainContributionId = randomUUID();
    const now = new Date().toISOString();

    let callerRole = AFRolePB.Guest;
    let shareStatus = 0;
    let unshareStatus = 0;
    let currentAccess: AFAccessLevelPB | null = null;
    let shareLookupFails = false;
    let unsupportedSection: SharedViewSectionPB | undefined;
    const rootId = randomUUID();
    let publicRoot = false;
    let nested = false;
    let createdAt = 0n;
    let registrationPending = false;
    let rejectCloudWrite = false;
    let otherOwner = false;
    let projectLead = false;
    let membersUnavailable = false;
    let activeWorkspace = workspaceId;
    let concurrentChange = false;
    const order: string[] = [];

    const requestCore = async (event: string, payload: Uint8Array) => {
      if (event === 'GetUserProfile') {
        return {
          status: 0,
          payload: toBinary(
            UserProfilePBSchema,
            create(UserProfilePBSchema, { id: 42n, email: 'caller@example.com', userAuthType: AuthTypePB.Server }),
          ),
        };
      }
      if (event === 'GetAllWorkspace') {
        return {
          status: 0,
          payload: toBinary(
            RepeatedUserWorkspacePBSchema,
            create(RepeatedUserWorkspacePBSchema, {
              items: [{ workspaceId, name: 'Main', workspaceType: WorkspaceTypePB.ServerW }],
            }),
          ),
        };
      }
      if (event === 'GetWorkspaceMembers') {
        if (membersUnavailable) return { status: 1, payload: new Uint8Array() };
        return {
          status: 0,
          payload: toBinary(
            RepeatedWorkspaceMemberPBSchema,
            create(RepeatedWorkspaceMemberPBSchema, {
              items: [
                { name: 'Caller', email: 'caller@example.com', role: callerRole },
                { name: 'Bob', email: 'bob@example.com', role: AFRolePB.Member },
              ],
            }),
          ),
        };
      }
      if (event === 'GetCurrentWorkspaceSetting') {
        return { status: 0, payload: toBinary(WorkspaceLatestPBSchema, create(WorkspaceLatestPBSchema, { workspaceId: activeWorkspace })) };
      }
      if (event === 'GetView' && createdAt) {
        const view = create(ViewPBSchema, {
          id: projectId, layout: ViewLayoutPB.Document, createTime: createdAt,
          oneOfCreatedBy: { case: 'createdBy', value: 42n },
        });
        return { status: 0, payload: toBinary(ViewPBSchema, view) };
      }
      if (event === 'GetViewAncestors' || event === 'ReadWorkspaceViews') {
        const root = { id: nested ? rootId : projectId, parentViewId: workspaceId };
        const items = event === 'ReadWorkspaceViews'
          ? (publicRoot ? [root] : [])
          : nested ? [root, { id: projectId, parentViewId: rootId }] : [root];
        return { status: 0, payload: toBinary(RepeatedViewPBSchema, create(RepeatedViewPBSchema, { items })) };
      }
      if (event === 'GetSharedViewSection' && unsupportedSection !== undefined) {
        const section = create(GetSharedViewSectionResponsePBSchema, { section: unsupportedSection });
        return { status: 0, payload: toBinary(GetSharedViewSectionResponsePBSchema, section) };
      }
      if (event === 'GetCloudSharedUsers') {
        if (unsupportedSection !== undefined) {
          const error = create(HyperErrorSchema, { msg: 'this version of appflowy cloud server does not support guest editors' });
          return { status: 1, payload: toBinary(HyperErrorSchema, error) };
        }
        return {
          status: shareLookupFails ? 1 : 0,
          payload: toBinary(RepeatedSharedUserPBSchema, create(RepeatedSharedUserPBSchema, {
            items: currentAccess === null ? [] : [{ email: 'bob@example.com', accessLevel: currentAccess }],
          })),
        };
      }
      if (event === 'SharePageWithUser') {
        order.push('core:share');
        if (!shareStatus) currentAccess = fromBinary(SharePageWithUserPayloadPBSchema, payload).accessLevel;
        return { status: shareStatus, payload: new Uint8Array() };
      }
      if (event === 'RemoveUserFromSharedPage') {
        order.push('core:unshare');
        if (!unshareStatus) currentAccess = null;
        return { status: unshareStatus, payload: new Uint8Array() };
      }
      void payload;
      return { status: 1, payload: new Uint8Array() };
    };

    const channel: HyperProjectChannel = {
      workspaceId,
      projectId,
      roomId,
      projectName: 'Cloud Project',
      mainBotEnabled: true,
      kanbanSyncEnabled: true,
      createdBy: cloudUserId,
      createdAt: now,
      updatedAt: now,
    };
    let roomBots: Array<{ id: string; ownerId: string; botId: string; displayName: string; capabilities: string[]; available: boolean }> = [];
    let projectExists = false;

    const bobContact: HyperProjectContact = {
      workspaceId,
      projectId,
      contactId,
      role: 'member',
      roleLabel: '',
      inChargeOf: '',
      responsibilities: [],
      favorite: false,
      addedBy: cloudUserId,
      addedAt: now,
      updatedAt: now,
      userId: randomUUID(),
      online: false,
      workspaceMember: true,
      contact: {
        id: contactId,
        workspaceId,
        userId: randomUUID(),
        displayName: 'Bob',
        email: 'bob@example.com',
        personalEmail: '',
        workPhone: '',
        personalPhone: '',
        company: '',
        jobTitle: '',
        department: '',
        office: '',
        birthday: '',
        links: [],
        tags: [],
        avatarUrl: '',
        source: 'workspace',
        favorite: false,
        notes: '',
        createdBy: cloudUserId,
        createdAt: now,
        updatedAt: now,
        projectIds: [projectId],
      },
    };

    const restCalls: Array<{ path: string; method: string }> = [];
    const cloud = {
      identity: () => ({ origin: 'https://cloud.example.com', userId: cloudUserId, accountId: '42' }),
      context: () => ({ status: 'connected' as const, userId: cloudUserId, workspaces: [{ id: workspaceId, name: 'Main' }] }),
      subscribe: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
      sendTyping: vi.fn(),
      onEvent: () => () => {},
      onRawEvent: () => () => {},
      restJson: vi.fn(async (_ws: string, reqPath: string, schema: { parse(data: unknown): unknown } | null, method = 'GET', body?: unknown) => {
        restCalls.push({ path: reqPath, method });
        let data: unknown;
        if (reqPath === `/projects/${projectId}` && method === 'GET') {
          if (!projectExists) throw new HyperCloudError('not_found', 404);
          const participants = [{ userId: otherOwner ? randomUUID() : cloudUserId, role: 'owner' }];
          data = { project: channel, room: { id: roomId, workspaceId, name: 'Cloud Project', createdAt: now, participants, bots: roomBots, currentSeq: 0 } };
        } else if (reqPath === `/projects/${projectId}/reconcile` && method === 'POST') {
          data = { project: channel, room: { id: roomId, workspaceId, name: 'Cloud Project', createdAt: now, participants: [], bots: roomBots, currentSeq: 0 } };
        } else if (reqPath === `/projects/${projectId}/ensure` && method === 'POST') {
          if (registrationPending) {
            registrationPending = false;
            throw new HyperCloudError('forbidden', 403);
          }
          projectExists = true;
          data = { project: channel, room: { id: roomId, workspaceId, name: 'Cloud Project', createdAt: now, participants: [], bots: roomBots, currentSeq: 0 } };
        } else if (reqPath === `/projects/${projectId}` && method === 'PATCH') {
          const patch = body as { mainBotEnabled?: boolean };
          data = { ...channel, ...(patch.mainBotEnabled !== undefined ? { mainBotEnabled: patch.mainBotEnabled } : {}) };
        } else if (reqPath === `/projects/${projectId}/contacts` && method === 'GET') {
          data = projectLead ? [{ ...bobContact, userId: cloudUserId, role: 'lead' }] : [bobContact];
        } else if (reqPath === `/projects/${projectId}/contacts` && method === 'POST') {
          order.push('cloud:add');
          if (rejectCloudWrite) throw new HyperCloudError('forbidden', 403);
          data = { contact: bobContact, roomId };
        } else if (reqPath === `/projects/${projectId}/contacts/${contactId}` && method === 'PATCH') {
          order.push('cloud:patch');
          if (concurrentChange) currentAccess = AFAccessLevelPB.ReadOnly;
          if (rejectCloudWrite) throw new HyperCloudError('forbidden', 403);
          const patch = body as { role?: HyperProjectContact['role'] };
          data = { ...bobContact, role: patch.role ?? bobContact.role };
        } else if (reqPath === `/projects/${projectId}/contacts/${contactId}` && method === 'DELETE') {
          order.push('cloud:delete');
          if (rejectCloudWrite) throw new HyperCloudError('forbidden', 403);
          return undefined;
        } else if (reqPath === `/rooms/${roomId}` && method === 'GET') {
          data = { id: roomId, workspaceId, name: 'Cloud Project', createdAt: now, participants: [], bots: roomBots, currentSeq: 0 };
        } else if (reqPath === `/rooms/${roomId}/bots` && method === 'POST') {
          const b = body as { botId: string; displayName: string; capabilities: string[]; isMainBot: boolean };
          const c = { id: mainContributionId, ownerId: cloudUserId, ...b, available: true };
          roomBots = [c];
          data = c;
        } else if (reqPath === `/rooms/${roomId}/bots/${mainContributionId}` && method === 'DELETE') {
          roomBots = [];
          return undefined;
        } else if (reqPath.startsWith(`/rooms/${roomId}/messages`)) {
          data = { messages: [], hasMore: false };
        } else if (reqPath === `/rooms/${roomId}/runs`) {
          data = [];
        } else if (reqPath === '/members') {
          data = [];
        }
        return schema ? schema.parse(data) : undefined;
      }),
    };

    const fakeBots = makeFakeBotsHub();
    const service = new HyperProjectCollabService({
      directory: dir,
      cloud: cloud as unknown as HyperCloudClient,
      requestCore,
      botsHub: fakeBots.hub,
    });
    cleanup.push(() => service.dispose());

    // S1: Guest gets 404 -> returns uninitialized read-only state without calling /ensure
    const guestState = await service.getProjectState(workspaceId, projectId, 'ReadOnly');
    expect(guestState.channel.roomId).toBe('');
    expect(guestState.contacts).toEqual([]);
    expect(restCalls.some((c) => c.path.endsWith('/ensure'))).toBe(false);

    // S1 + S7: Owner initializes brand-new channel -> calls /ensure and auto-contributes Main Bot
    callerRole = AFRolePB.Owner;
    createdAt = BigInt(Math.floor(Date.now() / 1000) - 3600);
    registrationPending = true;
    await expect(service.getProjectState(workspaceId, projectId)).rejects.toMatchObject({ status: 403 });
    expect(restCalls.filter(c => c.path.endsWith('/ensure'))).toHaveLength(1);
    createdAt = BigInt(Math.floor(Date.now() / 1000));
    registrationPending = true;
    const ownerState = await service.getProjectState(workspaceId, projectId, 'Cloud Project');
    expect(restCalls.filter(c => c.path.endsWith('/ensure'))).toHaveLength(3);
    expect(ownerState.channel.roomId).toBe(roomId);
    expect(ownerState.roomBots.some((b) => b.botId === 'scout' && b.isMainBot)).toBe(true);
    expect(roomBots).toMatchObject([{ botId: 'scout', isMainBot: true }]);
    expect((await service.getProjectState(workspaceId, projectId)).canInviteToWorkspace).toBe(true);
    otherOwner = true;
    expect((await service.getProjectState(workspaceId, projectId)).canInviteToWorkspace).toBe(false);
    expect(restCalls.filter(c => c.path.endsWith('/reconcile'))).toHaveLength(1);
    // Project management and workspace invitation authority are independent.
    projectLead = true;
    callerRole = AFRolePB.Member;
    expect((await service.getProjectState(workspaceId, projectId)).canInviteToWorkspace).toBe(false);
    callerRole = AFRolePB.Owner;
    expect((await service.getProjectState(workspaceId, projectId)).canInviteToWorkspace).toBe(true);
    membersUnavailable = true;
    expect((await service.getProjectState(workspaceId, projectId)).canInviteToWorkspace).toBe(false);
    membersUnavailable = false;
    activeWorkspace = randomUUID();
    expect((await service.getProjectState(workspaceId, projectId)).canInviteToWorkspace).toBe(false);
    activeWorkspace = workspaceId;
    projectLead = false;
    otherOwner = false;

    // S7: Disable then re-enable mainBotEnabled revokes and re-contributes Main Bot
    await service.updateProjectSettings(workspaceId, projectId, { mainBotEnabled: false });
    expect(roomBots).toEqual([]);
    await service.updateProjectSettings(workspaceId, projectId, { mainBotEnabled: true });
    expect(roomBots.some((b) => b.botId === 'scout')).toBe(true);

    // S4: Core share failure aborts Cloud POST
    shareStatus = 1;
    order.length = 0;
    await expect(
      service.addProjectContact(workspaceId, projectId, { contact: { displayName: 'Bob', email: 'bob@example.com' }, role: 'member' }),
    ).rejects.toMatchObject({ code: 'share_failed' });
    expect(order).toEqual(['core:share']);

    // S4: Core share runs BEFORE Cloud POST on success
    shareStatus = 0;
    order.length = 0;
    await service.addProjectContact(workspaceId, projectId, { contact: { displayName: 'Bob', email: 'bob@example.com' }, role: 'member' });
    expect(order).toEqual(['core:share', 'cloud:add']);

    // S4: Core share failure aborts Cloud PATCH on role change
    shareStatus = 1;
    order.length = 0;
    await expect(
      service.updateProjectContact(workspaceId, projectId, contactId, { role: 'lead' }),
    ).rejects.toMatchObject({ code: 'share_failed' });
    expect(order).toEqual(['core:share']);

    // S4: Core unshare failure aborts Cloud DELETE (keeps contact for retry)
    unshareStatus = 1;
    order.length = 0;
    await expect(service.removeProjectContact(workspaceId, projectId, contactId)).rejects.toMatchObject({
      code: 'unshare_failed',
    });
    expect(order).toEqual(['core:unshare']);

    // S4: Core unshare runs BEFORE Cloud DELETE on success
    unshareStatus = 0;
    order.length = 0;
    await service.removeProjectContact(workspaceId, projectId, contactId);
    expect(order).toEqual(['core:unshare', 'cloud:delete']);

    // Reject stale, unauthorized, and invalid requests before Core grants any access.
    order.length = 0;
    shareStatus = 0;
    const add = { contact: { displayName: 'Bob', email: 'bob@example.com' }, role: 'lead' as const };
    await expect(service.addProjectContact(workspaceId, projectId, { ...add, inChargeOf: 'x'.repeat(241) }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    await expect(service.updateProjectContact(workspaceId, projectId, randomUUID(), { role: 'lead' }))
      .rejects.toMatchObject({ code: 'not_found' });
    otherOwner = true;
    await expect(service.addProjectContact(workspaceId, projectId, add)).rejects.toMatchObject({ code: 'forbidden' });
    otherOwner = false;
    shareLookupFails = true;
    await expect(service.addProjectContact(workspaceId, projectId, add)).rejects.toMatchObject({ code: 'share_failed' });
    shareLookupFails = false;
    expect(order).toEqual([]);

    unsupportedSection = SharedViewSectionPB.PrivateSection;
    await expect(service.addProjectContact(workspaceId, projectId, add)).rejects.toMatchObject({ code: 'share_failed' });
    unsupportedSection = SharedViewSectionPB.PublicSection;
    // Core can return PublicSection for ordinary pages in the private section.
    await expect(service.addProjectContact(workspaceId, projectId, add)).rejects.toMatchObject({ code: 'share_failed' });
    nested = true;
    await expect(service.addProjectContact(workspaceId, projectId, add)).rejects.toMatchObject({ code: 'share_failed' });
    expect(order).toEqual([]);
    publicRoot = true;
    bobContact.workspaceMember = false;
    await expect(service.addProjectContact(workspaceId, projectId, add)).resolves.toMatchObject({ shareStatus: 'pending' });
    bobContact.workspaceMember = true;
    await expect(service.addProjectContact(workspaceId, projectId, add)).resolves.toMatchObject({ shareStatus: 'synced' });
    await service.removeProjectContact(workspaceId, projectId, contactId);
    expect(order).toEqual(['cloud:add', 'cloud:add', 'cloud:delete']);
    order.length = 0;
    unsupportedSection = undefined;

    rejectCloudWrite = true;
    await expect(service.addProjectContact(workspaceId, projectId, add)).rejects.toMatchObject({ code: 'forbidden' });
    expect(order).toEqual(['core:share', 'cloud:add', 'core:unshare']);
    expect(currentAccess).toBeNull();
    // The previous Core access is independent of this contact's project role.
    currentAccess = AFAccessLevelPB.ReadAndComment;
    order.length = 0;
    await expect(service.updateProjectContact(workspaceId, projectId, contactId, { role: 'lead' }))
      .rejects.toMatchObject({ code: 'forbidden' });
    expect(order).toEqual(['core:share', 'cloud:patch', 'core:share']);
    expect(currentAccess).toBe(AFAccessLevelPB.ReadAndComment);
    order.length = 0;
    await expect(service.removeProjectContact(workspaceId, projectId, contactId)).rejects.toMatchObject({ code: 'forbidden' });
    expect(order).toEqual(['core:unshare', 'cloud:delete', 'core:share']);
    expect(currentAccess).toBe(AFAccessLevelPB.ReadAndComment);
    concurrentChange = true;
    order.length = 0;
    await expect(service.updateProjectContact(workspaceId, projectId, contactId, { role: 'lead' }))
      .rejects.toMatchObject({ code: 'share_rollback_failed' });
    expect(order).toEqual(['core:share', 'cloud:patch']);
    expect(currentAccess).toBe(AFAccessLevelPB.ReadOnly);
    shareStatus = 1;
    await expect(service.removeProjectContact(workspaceId, projectId, contactId))
      .rejects.toMatchObject({ code: 'share_rollback_failed' });
  });
});

test('a mounted board joins a channel created later, shares the live feed and rejoins after revocation', async () => {
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const roomId = randomUUID();
  const userId = randomUUID();
  const { requestCore } = makeCoreResponder({
    authType: AuthTypePB.Server, email: 'alice@example.com', workspaceId, workspaceType: WorkspaceTypePB.ServerW,
  });
  const events = new EventEmitter();
  let visible = false;
  const cloud = {
    identity: () => ({ origin: 'https://cloud.example.com', userId, accountId: '42' }),
    context: () => ({ status: 'connected' as const, userId, workspaces: [] }),
    onEvent: (fn: () => void) => { events.on('typed', fn); return () => events.off('typed', fn); },
    onRawEvent: (fn: () => void) => { events.on('raw', fn); return () => events.off('raw', fn); },
    subscribe: vi.fn(async () => {}),
    unsubscribe: vi.fn(async () => {}),
    restJson: vi.fn(async (_ws: string, endpoint: string) => {
      expect(endpoint).toBe('/projects/' + projectId);
      if (!visible) throw new HyperCloudError('not_found', 404);
      return { project: { roomId }, room: { currentSeq: 12 } };
    }),
  };
  const service = new HyperProjectCollabService({
    directory: await makeTempDir(), cloud: cloud as unknown as HyperCloudClient, requestCore,
  });
  cleanup.push(() => service.dispose());
  const args = [workspaceId, projectId] as const;
  await service.subscribeProject(...args);
  expect(cloud.subscribe).not.toHaveBeenCalled();
  visible = true;
  events.emit('raw', { type: 'project_membership_changed', workspaceId, projectId, roomId, projectName: 'Launch', action: 'added' });
  await until(() => cloud.subscribe.mock.calls.length > 0);
  expect(cloud.subscribe).toHaveBeenCalledWith({ workspaceId, roomId, afterSeq: 12 });
  await service.subscribeProject(...args);
  await service.unsubscribeProject(...args);
  expect(cloud.subscribe).toHaveBeenCalledTimes(1);
  expect(cloud.unsubscribe).not.toHaveBeenCalled();
  events.emit('typed', { type: 'access_revoked', workspaceId, roomId });
  events.emit('typed', { type: 'rooms_changed', workspaceId });
  await until(() => cloud.subscribe.mock.calls.length === 2);
  await service.unsubscribeProject(...args);
  expect(cloud.unsubscribe).toHaveBeenCalledTimes(1);
  events.emit('typed', { type: 'connection' });
  await service.subscribeProject(...args).then(() => service.unsubscribeProject(...args));
  expect(cloud.subscribe).toHaveBeenCalledTimes(3);
  expect(cloud.unsubscribe).toHaveBeenCalledTimes(2);
});

describe('HyperCloudClient multi-room subscriptions, raw events, typing, and restJson', () => {
  test('ref-counts subscriptions across multiple rooms, forwards raw events, sends typing, and enforces 72KiB restJson limit', async () => {
    const userId = randomUUID();
    const workspaceId = randomUUID();
    const roomA = randomUUID();
    const roomB = randomUUID();
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    const receivedFrames: Array<Record<string, unknown>> = [];
    let activeSocket: WebSocket | undefined;

    server.on('connection', (socket) => {
      activeSocket = socket;
      socket.on('message', (raw) => {
        const frame = JSON.parse(raw.toString()) as Record<string, unknown>;
        receivedFrames.push(frame);
        const reply = (value: object) => socket.send(JSON.stringify(value));
        if (frame.type === 'auth') reply({ type: 'authenticated', userId, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
        if (frame.type === 'register_worker') reply({ type: 'worker_registered', requestId: frame.requestId, workerId: frame.workerId });
        if (frame.type === 'subscribe') reply({ type: 'subscribed', requestId: frame.requestId, currentSeq: 0 });
        if (frame.type === 'unsubscribe') reply({ type: 'unsubscribed', requestId: frame.requestId });
      });
    });
    await new Promise((resolve) => server.once('listening', resolve));

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const client = new HyperCloudClient({
      readSession: async () => ({ userId, accountId: '1', token: 'tok', expiresAt: Date.now() + 3_600_000 }),
      readWorkspaces: async () => [],
      fetch: fetchMock as unknown as typeof fetch,
      workerId: randomUUID(),
    });
    const rawEvents: Array<Record<string, unknown>> = [];
    client.onRawEvent((ev) => rawEvents.push(ev));
    cleanup.push(() => {
      client.stop();
      server.close();
    });

    client.setServer(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    await until(() => client.context().status === 'connected');

    // Subscribe twice to roomA (refCount = 2) and once to roomB
    await client.subscribe({ workspaceId, roomId: roomA, afterSeq: 0 });
    await client.subscribe({ workspaceId, roomId: roomA, afterSeq: 0 });
    await client.subscribe({ workspaceId, roomId: roomB, afterSeq: 0 });
    expect(receivedFrames.filter((f) => f.type === 'subscribe')).toHaveLength(2);

    // First unsubscribe from roomA only decrements refCount
    await client.unsubscribe({ workspaceId, roomId: roomA });
    expect(receivedFrames.filter((f) => f.type === 'unsubscribe')).toHaveLength(0);

    // Second unsubscribe actually sends WS unsubscribe
    await client.unsubscribe({ workspaceId, roomId: roomA });
    expect(receivedFrames.filter((f) => f.type === 'unsubscribe')).toHaveLength(1);

    // Typing frame
    client.sendTyping(workspaceId, roomB, true);
    await until(() => receivedFrames.some((f) => f.type === 'typing' && f.roomId === roomB && f.typing === true));

    // Raw new WS event forwarded without disconnecting socket
    activeSocket!.send(JSON.stringify({ type: 'project_contacts_changed', workspaceId, projectId: roomB, roomId: roomB }));
    await until(() => rawEvents.some((e) => e.type === 'project_contacts_changed'));
    expect(client.context().status).toBe('connected');

    // restJson happy path and 72KiB limit
    const ok = await client.restJson(workspaceId, '/contacts', z.object({ ok: z.boolean() }), 'POST', { name: 'A' });
    expect(ok).toEqual({ ok: true });
    await expect(
      client.restJson(workspaceId, '/contacts', z.object({ ok: z.boolean() }), 'POST', { blob: 'x'.repeat(73 * 1024) }),
    ).rejects.toMatchObject({ code: 'payload_too_large' });
  });
});
