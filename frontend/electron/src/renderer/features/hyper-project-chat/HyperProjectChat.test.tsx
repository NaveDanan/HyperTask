// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  HyperProjectEvent,
  HyperProjectMessage,
  HyperProjectRun,
  HyperProjectState,
  HyperProjectsApi,
} from '@shared/HyperProjectCollab';
import enCatalog from '@/i18n/areas/HyperProjectChat.en-US.json';
import heCatalog from '@/i18n/areas/HyperProjectChat.he.json';
import { useHyperProjectChatStore } from './HyperProjectChatStore';
import { HyperProjectChatView } from './HyperProjectChatView';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

function flattenKeys(obj: unknown, prefix = ''): string[] {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) keys.push(...flattenKeys(v, path));
    else keys.push(path);
  }
  return keys.sort();
}

function makeFixtureState(overrides: Partial<HyperProjectState> = {}): HyperProjectState {
  const now = new Date().toISOString();
  return {
    mode: 'local',
    currentUserId: 'user-me',
    channel: {
      workspaceId: 'ws-1',
      projectId: 'proj-1',
      roomId: 'room-1',
      projectName: 'Launch Roadmap',
      mainBotEnabled: true,
      kanbanSyncEnabled: true,
      createdBy: 'user-me',
      createdAt: now,
      updatedAt: now,
      assignedLocalBotIds: ['bot-scout'],
    },
    contacts: [
      {
        workspaceId: 'ws-1',
        projectId: 'proj-1',
        contactId: 'c-aaron',
        role: 'lead',
        roleLabel: 'Gameplay Lead',
        inChargeOf: 'Combat & movement',
        responsibilities: ['Hit stop'],
        favorite: true,
        addedBy: 'user-me',
        addedAt: now,
        updatedAt: now,
        userId: 'user-aaron',
        online: true,
        workspaceMember: true,
        contact: {
          id: 'c-aaron',
          workspaceId: 'ws-1',
          userId: 'user-aaron',
          displayName: 'Aaron Phillips',
          email: 'aaron@studio.example',
          personalEmail: '',
          workPhone: '+1-555-0100',
          personalPhone: '',
          company: 'Activision Blizzard',
          jobTitle: 'Gameplay Engineer',
          department: 'Core',
          office: 'LA',
          birthday: '',
          links: [],
          tags: [],
          avatarUrl: '',
          source: 'outlook',
          favorite: true,
          notes: '',
          createdBy: 'user-me',
          createdAt: now,
          updatedAt: now,
          projectIds: ['proj-1'],
        },
      },
    ],
    roomBots: [
      {
        botId: 'bot-scout',
        displayName: 'Scout',
        ownerId: 'user-me',
        contributionId: 'contrib-scout',
        isMainBot: true,
        available: true,
        isLocal: true,
        assigned: true,
      },
    ],
    mainBotId: 'bot-scout',
    messages: [
      {
        roomId: 'room-1',
        seq: 1,
        text: 'Hello team!',
        createdAt: now,
        author: { kind: 'user', userId: 'user-aaron' },
        runId: null,
        messageKind: 'chat',
        reactions: [{ emoji: '👍', userIds: ['user-aaron'] }],
      },
      {
        roomId: 'room-1',
        seq: 2,
        text: 'Moved task to In Progress',
        createdAt: now,
        author: { kind: 'user', userId: 'user-aaron' },
        runId: null,
        messageKind: 'kanban',
        metadata: {
          viewId: 'board-1',
          rowId: 'row-42',
          taskTitle: 'Finalize hit-stop timing',
          kind: 'status_changed',
          status: 'In Progress',
          assignees: [{ name: 'Aaron Phillips', email: 'aaron@studio.example' }],
        },
        reactions: [],
      },
    ],
    hasMore: false,
    runs: [],
    members: [
      { userId: 'user-me', name: 'You', email: 'me@studio.example' },
      { userId: 'user-aaron', name: 'Aaron Phillips', email: 'aaron@studio.example' },
    ],
    localBots: [
      { id: 'bot-scout', name: 'Scout', isMainBot: true },
      { id: 'bot-scribe', name: 'Scribe', isMainBot: false },
    ],
    ...overrides,
  };
}

function setInputValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function flush() {
  return act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe('HyperProjectChatView & Store', () => {
  let listeners: Set<(event: HyperProjectEvent) => void>;
  let api: HyperProjectsApi;
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let fixture: HyperProjectState;

  beforeEach(() => {
    useHyperProjectChatStore.getState().resetForTest();
    listeners = new Set();
    fixture = makeFixtureState();
    api = {
      listContacts: vi.fn(async () => []),
      createContact: vi.fn(),
      updateContact: vi.fn(),
      deleteContact: vi.fn(),
      searchDirectory: vi.fn(async () => []),
      getProjectState: vi.fn(async () => structuredClone(fixture)),
      updateProjectSettings: vi.fn(async (_ws, _proj, patch) => {
        fixture = { ...fixture, channel: { ...fixture.channel, ...patch } };
        return structuredClone(fixture.channel);
      }),
      addProjectContact: vi.fn(),
      updateProjectContact: vi.fn(),
      removeProjectContact: vi.fn(),
      assignProjectBot: vi.fn(async (_ws, _proj, botId, displayName) => {
        const added = {
          botId,
          displayName: displayName ?? botId,
          ownerId: 'user-me',
          contributionId: `contrib-${botId}`,
          isMainBot: false,
          available: true,
          isLocal: true,
          assigned: true,
        };
        fixture = { ...fixture, roomBots: [...fixture.roomBots, added] };
        return structuredClone(fixture.roomBots);
      }),
      revokeProjectBot: vi.fn(async (_ws, _proj, id) => {
        fixture = {
          ...fixture,
          roomBots: fixture.roomBots.filter((b) => b.botId !== id && b.contributionId !== id),
        };
        return structuredClone(fixture.roomBots);
      }),
      loadEarlierMessages: vi.fn(async () => ({ messages: [], hasMore: false })),
      sendMessage: vi.fn(async (_ws, _proj, input) => {
        const message: HyperProjectMessage = {
          roomId: 'room-1',
          seq: fixture.messages.length + 1,
          text: input.text,
          createdAt: new Date().toISOString(),
          author: { kind: 'user', userId: 'user-me' },
          runId: input.mentionBotId ? 'run-99' : null,
          clientRequestId: input.clientRequestId,
          replyToSeq: input.replyToSeq ?? null,
          messageKind: 'chat',
          reactions: [],
        };
        fixture.messages.push(message);
        const run: HyperProjectRun | null = input.mentionBotId
          ? {
              id: 'run-99',
              workspaceId: 'ws-1',
              roomId: 'room-1',
              ownerId: 'user-me',
              requestedBy: 'user-me',
              botId: input.mentionBotId,
              displayName: 'Scout',
              triggerSeq: message.seq,
              status: 'running',
              progress: 45,
              createdAt: message.createdAt,
              updatedAt: message.createdAt,
            }
          : null;
        if (run) fixture.runs.push(run);
        return { message, run };
      }),
      toggleReaction: vi.fn(async (_ws, _proj, seq, emoji) => {
        const msg = fixture.messages.find((m) => m.seq === seq)!;
        const existing = msg.reactions.find((r) => r.emoji === emoji);
        if (existing) {
          if (existing.userIds.includes('user-me')) {
            existing.userIds = existing.userIds.filter((id) => id !== 'user-me');
          } else {
            existing.userIds.push('user-me');
          }
          msg.reactions = msg.reactions.filter((r) => r.userIds.length > 0);
        } else {
          msg.reactions.push({ emoji, userIds: ['user-me'] });
        }
        return { seq, reactions: structuredClone(msg.reactions) };
      }),
      sendTyping: vi.fn(async () => {}),
      broadcastKanbanUpdate: vi.fn(async () => ({ ok: true as const })),
      subscribeProject: vi.fn(async () => {}),
      unsubscribeProject: vi.fn(async () => {}),
      onEvent: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    Object.defineProperty(window, 'hypertask', {
      configurable: true,
      writable: true,
      value: { hyperProjects: api },
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    useHyperProjectChatStore.getState().resetForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('has identical key sets between en-US and he catalogs', () => {
    expect(flattenKeys(heCatalog)).toEqual(flattenKeys(enCatalog));
  });

  it('sends human messages without triggering a bot and triggers Scout when @mentioned', async () => {
    await act(async () => {
      root.render(
        <HyperProjectChatView workspaceId="ws-1" projectId="proj-1" projectName="Launch Roadmap" />,
      );
    });
    await flush();

    const textarea = host.querySelector('textarea')!;
    expect(textarea).not.toBeNull();

    await act(async () => {
      setInputValue(textarea, 'Quick sync with everyone at 2pm');
    });
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush();

    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    const firstCall = (api.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(firstCall[2].text).toBe('Quick sync with everyone at 2pm');
    expect(firstCall[2].mentionBotId).toBeUndefined();
    expect(firstCall[2].mentionContributionId).toBeUndefined();

    // Now mention Main Bot @Scout
    await act(async () => {
      setInputValue(textarea, '@Scout summarize blockers');
    });
    expect(host.textContent).toContain('Will notify @Scout (Main Bot)');
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush();

    expect(api.sendMessage).toHaveBeenCalledTimes(2);
    const secondCall = (api.sendMessage as ReturnType<typeof vi.fn>).mock.calls[1]!;
    expect(secondCall[2].mentionBotId).toBe('bot-scout');
    expect(secondCall[2].mentionContributionId).toBe('contrib-scout');
    expect(host.querySelector('[data-run-status="running"]')).not.toBeNull();
    expect(host.textContent).toContain('Running');
  });

  it('lists both bots (Main Bot first) and project contacts in unified @ picker', async () => {
    await act(async () => {
      root.render(
        <HyperProjectChatView workspaceId="ws-1" projectId="proj-1" projectName="Launch Roadmap" />,
      );
    });
    await flush();

    const mentionBtn = host.querySelector('[aria-label="Mention a person or bot"]') as HTMLButtonElement;
    await act(async () => {
      mentionBtn.click();
    });

    const listbox = host.querySelector('[role="listbox"]')!;
    expect(listbox).not.toBeNull();
    const options = [...listbox.querySelectorAll('[role="option"]')].map((el) => el.textContent ?? '');
    expect(options.length).toBe(2);
    expect(options[0]).toContain('Scout');
    expect(options[0]).toContain('Main Bot');
    expect(options[1]).toContain('Aaron Phillips');
    expect(options[1]).toContain('Combat & movement');

    await act(async () => { listbox.querySelector<HTMLElement>('[role="option"]')!.click(); });
    expect(host.textContent).toContain('Will notify @Scout');
    await act(async () => {
      listeners.forEach(listener => listener({ type: 'presence', workspaceId: 'ws-1', roomId: 'room-1', bots: [] }));
    });
    expect(host.textContent).not.toContain('Will notify @Scout');
  });

  it('supports assigning/revoking a bot and toggling Main Bot & Kanban sync settings', async () => {
    await act(async () => {
      root.render(
        <HyperProjectChatView workspaceId="ws-1" projectId="proj-1" projectName="Launch Roadmap" />,
      );
    });
    await flush();

    await act(async () => {
      await useHyperProjectChatStore.getState().updateSettings('ws-1', 'proj-1', { mainBotEnabled: false });
      await useHyperProjectChatStore.getState().updateSettings('ws-1', 'proj-1', { kanbanSyncEnabled: false });
      await useHyperProjectChatStore.getState().assignBot('ws-1', 'proj-1', 'bot-scribe', 'Scribe');
    });
    expect(api.updateProjectSettings).toHaveBeenCalledWith('ws-1', 'proj-1', { mainBotEnabled: false });
    expect(api.updateProjectSettings).toHaveBeenCalledWith('ws-1', 'proj-1', { kanbanSyncEnabled: false });
    expect(api.assignProjectBot).toHaveBeenCalledWith('ws-1', 'proj-1', 'bot-scribe', 'Scribe', undefined);
    expect(host.textContent).toContain('Scribe');

    await act(async () => {
      await useHyperProjectChatStore.getState().revokeBot('ws-1', 'proj-1', 'contrib-bot-scribe');
    });
    expect(api.revokeProjectBot).toHaveBeenCalledWith('ws-1', 'proj-1', 'contrib-bot-scribe');
  });

  it('distinguishes contributors with the same bot ID in messages and assignment controls', async () => {
    fixture.mode = 'cloud';
    const own = fixture.roomBots[0]!;
    const remote = { ...own, ownerId: 'user-aaron', displayName: 'Guide', isLocal: false, isMainBot: false, contributionId: 'remote' };
    fixture.roomBots = [remote, own];
    fixture.messages = fixture.roomBots.map((bot, index) => ({
      roomId: 'room-1', seq: index + 1, text: 'Hello', createdAt: new Date().toISOString(),
      author: { kind: 'bot', ownerId: bot.ownerId!, botId: bot.botId, displayName: bot.displayName },
      runId: null, messageKind: 'chat', reactions: [],
    }));
    await act(async () => {
      root.render(<HyperProjectChatView workspaceId="ws-1" projectId="proj-1" projectName="Launch Roadmap" />);
    });
    expect(host.querySelector('[data-message-seq="1"]')!.textContent).toContain('GuideProject Bot');
    expect(host.querySelector('[data-message-seq="2"]')!.textContent).toContain('ScoutMain Bot');
    const assignButton = [...host.querySelectorAll('button')].find(button => button.textContent === 'Assign Bot')!;
    await act(async () => { assignButton.click(); });
    const toggle = () => [...document.body.querySelectorAll('li')].find(item => item.textContent?.startsWith('Scout'))!.querySelector('button')!;
    await act(async () => { toggle().click(); });
    expect(api.revokeProjectBot).toHaveBeenCalledWith('ws-1', 'proj-1', own.contributionId);
    expect(toggle().textContent).toBe('Assign');
    await act(async () => { toggle().click(); });
    expect(api.assignProjectBot).toHaveBeenCalledWith('ws-1', 'proj-1', own.botId, own.displayName, undefined);
  });

  it('opens thread drawer, posts threaded reply, and updates reply count', async () => {
    await act(async () => {
      root.render(
        <HyperProjectChatView workspaceId="ws-1" projectId="proj-1" projectName="Launch Roadmap" />,
      );
    });
    await flush();

    const replyBtns = host.querySelectorAll('[aria-label="Reply in thread"]');
    await act(async () => {
      (replyBtns[0] as HTMLButtonElement).click();
    });
    const drawer = host.querySelector('[data-slot="hyper-project-chat-drawer"]')!;
    expect(drawer).not.toBeNull();
    expect(drawer.textContent).toContain('Thread');

    const threadInput = drawer.querySelector('textarea')!;
    await act(async () => {
      setInputValue(threadInput, 'On it!');
    });
    await act(async () => {
      threadInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush();

    expect(api.sendMessage).toHaveBeenCalledWith(
      'ws-1',
      'proj-1',
      expect.objectContaining({ text: 'On it!', replyToSeq: 1 }),
    );
    expect(host.textContent).toContain('1 reply');
  });

  it('shows nested legacy replies once in the root thread and ignores malformed cycles', async () => {
    const rootMessage = fixture.messages[0]!;
    fixture.messages = [
      rootMessage,
      { ...rootMessage, seq: 2, text: 'First reply', replyToSeq: 1 },
      { ...rootMessage, seq: 3, text: 'Nested reply', replyToSeq: 2 },
      {
        ...rootMessage, seq: 4, text: 'Nested bot answer', replyToSeq: 3,
        author: { kind: 'bot', ownerId: 'user-me', botId: 'bot-scout', displayName: 'Scout' },
      },
      { ...rootMessage, seq: 5, text: 'Cycle A', replyToSeq: 6 },
      { ...rootMessage, seq: 6, text: 'Cycle B', replyToSeq: 5 },
    ];
    await act(async () => {
      root.render(<HyperProjectChatView workspaceId="ws-1" projectId="proj-1" projectName="Launch Roadmap" />);
    });
    expect(host.textContent).toContain('3 replies');
    await act(async () => { host.querySelector<HTMLElement>('[aria-label="Reply in thread"]')!.click(); });
    const drawer = host.querySelector('[data-slot="hyper-project-chat-drawer"]')!;
    expect([...drawer.querySelectorAll('[data-message-seq]')].map(el => el.getAttribute('data-message-seq')))
      .toEqual(['1', '2', '3', '4']);
    expect(drawer.textContent).toContain('Nested bot answer');
  });

  it('toggles reactions and renders Kanban sync activity card with Open task callback', async () => {
    const onOpenTask = vi.fn();
    await act(async () => {
      root.render(
        <HyperProjectChatView
          workspaceId="ws-1"
          projectId="proj-1"
          projectName="Launch Roadmap"
          onOpenTask={onOpenTask}
        />,
      );
    });
    await flush();

    const kanbanCard = host.querySelector('[data-message-kind="kanban"]')!;
    expect(kanbanCard).not.toBeNull();
    expect(kanbanCard.textContent).toContain('Finalize hit-stop timing');
    expect(kanbanCard.textContent).toContain('In Progress');
    expect(kanbanCard.textContent).toContain('Aaron Phillips');

    const openTaskBtn = [...kanbanCard.querySelectorAll('button')].find((b) => b.textContent?.includes('Open task'))!;
    await act(async () => {
      openTaskBtn.click();
    });
    expect(onOpenTask).toHaveBeenCalledWith({ viewId: 'board-1', rowId: 'row-42' });

    const reactionPill = [...host.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-pressed') !== null && b.textContent?.includes('👍'),
    )!;
    expect(reactionPill.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      reactionPill.click();
    });
    await flush();
    expect(api.toggleReaction).toHaveBeenCalledWith('ws-1', 'proj-1', 1, '👍');
    expect(reactionPill.getAttribute('aria-pressed')).toBe('true');
    expect(reactionPill.textContent).toContain('2');
  });

  it('applies live WS messages, reactions, and typing indicators without refresh', async () => {
    vi.useFakeTimers();
    await act(async () => {
      root.render(
        <HyperProjectChatView workspaceId="ws-1" projectId="proj-1" projectName="Launch Roadmap" />,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      listeners.forEach((l) =>
        l({
          type: 'message',
          workspaceId: 'ws-1',
          projectId: 'proj-1',
          roomId: 'room-1',
          message: {
            roomId: 'room-1',
            seq: 10,
            text: 'Live message arrived!',
            createdAt: new Date().toISOString(),
            author: { kind: 'user', userId: 'user-aaron' },
            runId: null,
            messageKind: 'chat',
            reactions: [],
          },
        }),
      );
    });
    expect(host.textContent).toContain('Live message arrived!');

    await act(async () => {
      listeners.forEach((l) =>
        l({
          type: 'message_reaction_changed',
          workspaceId: 'ws-1',
          roomId: 'room-1',
          seq: 10,
          reactions: [{ emoji: '🚀', userIds: ['user-aaron', 'user-me'] }],
        }),
      );
    });
    expect(host.textContent).toContain('🚀');

    await act(async () => {
      listeners.forEach((l) =>
        l({
          type: 'typing',
          workspaceId: 'ws-1',
          roomId: 'room-1',
          userId: 'user-aaron',
          typing: true,
        }),
      );
    });
    expect(host.textContent).toContain('Aaron Phillips is typing...');

    await act(async () => {
      vi.advanceTimersByTime(5100);
    });
    expect(host.textContent).not.toContain('Aaron Phillips is typing...');
  });

  it('clears stale state when removed and resumes live chat when the project is shared again', async () => {
    fixture.mode = 'cloud';
    await act(async () => {
      root.render(<HyperProjectChatView workspaceId="ws-1" projectId="proj-1" projectName="Launch Roadmap" />);
    });
    expect(host.textContent).toContain('Hello team!');

    let resolveLoad!: (snapshot: HyperProjectState) => void;
    vi.mocked(api.getProjectState).mockReturnValueOnce(new Promise(resolve => { resolveLoad = resolve; }));
    const membership = {
      type: 'project_membership_changed' as const, workspaceId: 'ws-1', projectId: 'proj-1',
      roomId: 'room-1', projectName: 'Launch Roadmap',
    };
    await act(async () => {
      void useHyperProjectChatStore.getState().loadProjectState('ws-1', 'proj-1');
      listeners.forEach(listener => listener({ ...membership, action: 'removed' }));
      resolveLoad(structuredClone(fixture));
    });
    expect(host.textContent).toContain('Your access to this project channel has been revoked.');
    expect(host.textContent).not.toContain('Hello team!');
    expect(useHyperProjectChatStore.getState().projects['ws-1:proj-1']!.contacts).toEqual([]);

    const live = { ...fixture.messages[0]!, seq: 3, text: 'Sent while rejoining' };
    await act(async () => {
      for (const listener of listeners) {
        listener({ ...membership, action: 'added' });
        listener({ type: 'message', workspaceId: 'ws-1', projectId: 'proj-1', roomId: 'room-1', message: live });
        listener({ type: 'message', workspaceId: 'ws-1', projectId: 'proj-1', roomId: 'room-1', message: live });
      }
    });
    expect(host.textContent).toContain('Hello team!');
    expect(host.querySelectorAll('[data-message-seq="3"]')).toHaveLength(1);
    expect(api.subscribeProject).toHaveBeenCalledTimes(1);
  });

  it.each([
    { room: 'bot-room-proj-1', dedicated: true, legacy: false },
    { room: 'shared-inbox', dedicated: false, legacy: false },
    { room: 'dm-bot-scout', dedicated: false, legacy: true },
  ])('shows and decides only project approvals in local room $room', async ({ room, dedicated, legacy }) => {
    const botListeners = new Set<(event: { type: string; roomId: string; approvalId?: string; runId?: string; status?: string }) => void>();
    let approvalList = [
      {
        id: 'appr-local-1',
        runId: 'run-local-1',
        roomId: room,
        botId: 'bot-scout',
        toolCallId: 'tc-1',
        tool: 'jira_create_issue',
        access: 'write' as const,
        summary: 'Create bug ticket in Jira',
        args: { project: 'HT', title: 'Fix sync race' },
        status: 'pending' as const,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    approvalList.push({ ...approvalList[0]!, id: 'private-approval', runId: 'another-run', summary: 'Unrelated bot approval' });
    fixture = makeFixtureState({
      mode: 'local',
      channel: {
        ...makeFixtureState().channel,
        localBotRoomId: dedicated ? room : null,
      },
      runs: [
        {
          id: 'run-local-1',
          botRoomId: legacy ? undefined : room,
          workspaceId: 'ws-1',
          roomId: 'room-1',
          ownerId: 'user-me',
          requestedBy: 'user-me',
          botId: 'bot-scout',
          displayName: 'Scout',
          triggerSeq: 1,
          status: 'awaiting_owner_approval',
          progress: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    const openSpy = vi.fn(async ({ roomId }: { roomId?: string }) => ({
      ok: true as const,
      value: {
        settings: { bots: [] },
        connections: {},
        roomId: roomId ?? room,
        messages: [],
        runs: [],
        approvals: structuredClone(approvalList),
      },
    }));
    const decideSpy = vi.fn(async ({ approvalId }: { approvalId: string; approved: boolean }) => {
      approvalList = approvalList.filter((a) => a.id !== approvalId);
      return { ok: true as const, value: null };
    });

    Object.defineProperty(window, 'hypertask', {
      configurable: true,
      writable: true,
      value: {
        hyperProjects: api,
        hyperBots: {
          open: openSpy,
          decide: decideSpy,
          onEvent: (listener: (event: { type: string; roomId: string }) => void) => {
            botListeners.add(listener);
            return () => botListeners.delete(listener);
          },
        },
      },
    });

    await act(async () => {
      root.render(
        <HyperProjectChatView workspaceId="ws-1" projectId="proj-1" projectName="Launch Roadmap" />,
      );
    });
    await flush();
    await flush();

    expect(openSpy).toHaveBeenCalledWith({ roomId: room });
    expect(host.textContent).not.toContain('Unrelated bot approval');
    expect(host.textContent).toContain('Owner approval needed');
    expect(host.textContent).toContain('Create bug ticket in Jira');

    const actionButtons = host.querySelectorAll('section.approval-card .hb-approval__actions button');
    const approveBtn = actionButtons[actionButtons.length - 1] as HTMLButtonElement | undefined;
    expect(approveBtn).toBeDefined();

    await act(async () => {
      approveBtn!.click();
    });
    await flush();
    await flush();

    expect(decideSpy).toHaveBeenCalledWith({ approvalId: 'appr-local-1', approved: true, delivery: undefined });
    expect(host.textContent).not.toContain('Create bug ticket in Jira');

    // Emit hyperBots approval event to confirm live refresh re-fetches approvals.
    approvalList = [
      {
        id: 'appr-local-2',
        runId: 'run-local-1',
        roomId: room,
        botId: 'bot-scout',
        toolCallId: 'tc-2',
        tool: 'jira_create_issue',
        access: 'write' as const,
        summary: 'Follow-up Jira update',
        args: { project: 'HT', title: 'Follow-up Jira update' },
        status: 'pending' as const,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    await act(async () => {
      botListeners.forEach((l) =>
        l({ type: 'approval', roomId: room, approvalId: 'appr-local-2', status: 'pending' }),
      );
    });
    await flush();
    await flush();

    expect(host.textContent).toContain('Follow-up Jira update');
  });
});
