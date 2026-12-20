// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  HyperContact,
  HyperDirectoryEntry,
  HyperProjectChannel,
  HyperProjectContact,
  HyperProjectEvent,
  HyperProjectState,
  HyperProjectsApi,
} from '@shared/HyperProjectCollab';
import enCatalog from '@/i18n/areas/HyperContacts.en-US.json';
import heCatalog from '@/i18n/areas/HyperContacts.he.json';
import { resetHyperContactsStore } from './HyperContactsStore';
import { HyperContactsView } from './HyperContactsView';

const WORKSPACE_ID = 'ws-1';
const PROJECT_ID = 'proj-alpha';
const ROOM_ID = 'room-alpha';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
  if (!window.matchMedia) {
    window.matchMedia = () =>
      ({
        matches: false,
        media: '',
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
  }
});

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
  resetHyperContactsStore();
  vi.useRealTimers();
});

function makeContact(overrides: Partial<HyperContact> & { id: string; displayName: string }): HyperContact {
  return {
    workspaceId: WORKSPACE_ID,
    userId: null,
    email: '',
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
    createdBy: 'u-1',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    projectIds: [PROJECT_ID],
    ...overrides,
  };
}

function makeProjectContact(
  contact: HyperContact,
  overrides: Partial<HyperProjectContact> = {},
): HyperProjectContact {
  return {
    workspaceId: WORKSPACE_ID,
    projectId: PROJECT_ID,
    contactId: contact.id,
    role: 'member',
    roleLabel: '',
    inChargeOf: '',
    responsibilities: [],
    favorite: contact.favorite,
    addedBy: 'u-1',
    addedAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    contact,
    userId: contact.userId,
    online: false,
    workspaceMember: Boolean(contact.userId),
    ...overrides,
  };
}

const sampleChannel: HyperProjectChannel = {
  workspaceId: WORKSPACE_ID,
  projectId: PROJECT_ID,
  roomId: ROOM_ID,
  projectName: 'Project Alpha',
  mainBotEnabled: true,
  kanbanSyncEnabled: true,
  createdBy: 'u-1',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

let eventListeners: Array<(event: HyperProjectEvent) => void> = [];
let contactsDb: HyperContact[] = [];
let projectContactsDb: HyperProjectContact[] = [];
let directoryResults: HyperDirectoryEntry[] = [];
let apiMock: HyperProjectsApi;

function installApiMock() {
  eventListeners = [];
  apiMock = {
    listContacts: vi.fn(async () => [...contactsDb]),
    createContact: vi.fn(async (_wsId, input) => {
      const created = makeContact({
        id: `c-${contactsDb.length + 1}`,
        displayName: input.displayName,
        email: input.email ?? '',
        personalEmail: input.personalEmail ?? '',
        workPhone: input.workPhone ?? '',
        personalPhone: input.personalPhone ?? '',
        company: input.company ?? '',
        jobTitle: input.jobTitle ?? '',
        department: input.department ?? '',
        office: input.office ?? '',
        birthday: input.birthday ?? '',
        links: input.links ?? [],
        tags: input.tags ?? [],
        avatarUrl: input.avatarUrl ?? '',
        source: input.source ?? 'manual',
        favorite: input.favorite ?? false,
        notes: input.notes ?? '',
      });
      contactsDb = [...contactsDb, created];
      return created;
    }),
    updateContact: vi.fn(async (_wsId, contactId, patch) => {
      const existing = contactsDb.find((c) => c.id === contactId);
      if (!existing) throw new Error('Not found');
      const updated: HyperContact = { ...existing, ...patch, updatedAt: '2026-12-02T10:00:00.000Z' };
      contactsDb = contactsDb.map((c) => (c.id === contactId ? updated : c));
      return updated;
    }),
    deleteContact: vi.fn(async (_wsId, contactId) => {
      contactsDb = contactsDb.filter((c) => c.id !== contactId);
      projectContactsDb = projectContactsDb.filter((pc) => pc.contactId !== contactId);
    }),
    searchDirectory: vi.fn(async () => [...directoryResults]),
    getProjectState: vi.fn(async (): Promise<HyperProjectState> => ({
      mode: 'cloud',
      currentUserId: 'u-1',
      canInviteToWorkspace: true,
      channel: sampleChannel,
      contacts: [...projectContactsDb],
      roomBots: [],
      mainBotId: null,
      messages: [],
      hasMore: false,
      runs: [],
      members: [],
      localBots: [],
    })),
    updateProjectSettings: vi.fn(async () => sampleChannel),
    addProjectContact: vi.fn(async (_wsId, _projId, input) => {
      const contact = input.contact
        ? makeContact({
            id: 'c-new',
            displayName: input.contact.displayName,
            email: input.contact.email ?? '',
            personalEmail: input.contact.personalEmail ?? '',
            workPhone: input.contact.workPhone ?? '',
            personalPhone: input.contact.personalPhone ?? '',
            company: input.contact.company ?? '',
            jobTitle: input.contact.jobTitle ?? '',
            department: input.contact.department ?? '',
            office: input.contact.office ?? '',
            birthday: input.contact.birthday ?? '',
            links: input.contact.links ?? [],
            tags: input.contact.tags ?? [],
            source: input.contact.source ?? 'outlook',
            avatarUrl: input.contact.avatarUrl ?? '',
          })
        : contactsDb.find((c) => c.id === input.contactId) ?? makeContact({ id: input.contactId ?? 'c-x', displayName: 'Linked' });
      const member = makeProjectContact(contact, {
        role: input.role ?? 'member',
        roleLabel: input.roleLabel ?? '',
        inChargeOf: input.inChargeOf ?? '',
        responsibilities: input.responsibilities ?? [],
        favorite: input.favorite ?? false,
        workspaceMember: true,
      });
      projectContactsDb = [...projectContactsDb, member];
      return { member, shareStatus: 'synced' as const };
    }),
    updateProjectContact: vi.fn(async (_wsId, _projId, contactId, patch) => {
      const existing = projectContactsDb.find((pc) => pc.contactId === contactId);
      if (!existing) throw new Error('Not found');
      const updatedContact: HyperContact = patch.contact
        ? { ...existing.contact, ...patch.contact }
        : existing.contact;
      const updated: HyperProjectContact = {
        ...existing,
        role: patch.role ?? existing.role,
        roleLabel: patch.roleLabel ?? existing.roleLabel,
        inChargeOf: patch.inChargeOf ?? existing.inChargeOf,
        responsibilities: patch.responsibilities ?? existing.responsibilities,
        favorite: patch.favorite ?? existing.favorite,
        contact: updatedContact,
      };
      projectContactsDb = projectContactsDb.map((pc) => (pc.contactId === contactId ? updated : pc));
      return { member: updated, shareStatus: 'synced' as const };
    }),
    removeProjectContact: vi.fn(async (_wsId, _projId, contactId) => {
      projectContactsDb = projectContactsDb.filter((pc) => pc.contactId !== contactId);
      return { shareStatus: 'synced' as const };
    }),
    assignProjectBot: vi.fn(async () => []),
    revokeProjectBot: vi.fn(async () => []),
    loadEarlierMessages: vi.fn(async () => ({ messages: [], hasMore: false })),
    sendMessage: vi.fn(async () => {
      throw new Error('unused');
    }),
    toggleReaction: vi.fn(async () => ({ seq: 1, reactions: [] })),
    sendTyping: vi.fn(async () => {}),
    broadcastKanbanUpdate: vi.fn(async () => ({ ok: true as const })),
    subscribeProject: vi.fn(async () => {}),
    unsubscribeProject: vi.fn(async () => {}),
    onEvent: vi.fn((listener: (event: HyperProjectEvent) => void) => {
      eventListeners.push(listener);
      return () => {
        eventListeners = eventListeners.filter((item) => item !== listener);
      };
    }),
  };

  (window as unknown as { hypertask: unknown }).hypertask = {
    hyperProjects: apiMock,
    hyperCloud: { act: vi.fn(async () => []) },
    shell: { openExternal: vi.fn(async () => {}) },
    core: {
      onNotification: vi.fn(() => () => {}),
      invoke: vi.fn(async () => new Uint8Array()),
    },
  };
}

function setNativeInputValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

function collectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const next = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      keys.push(...collectKeys(value as Record<string, unknown>, next));
    } else {
      keys.push(next);
    }
  }
  return keys.sort();
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function mountView(props: Partial<React.ComponentProps<typeof HyperContactsView>> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => {
    root.render(
      <HyperContactsView
        workspaceId={WORKSPACE_ID}
        projectId={PROJECT_ID}
        projectName="Project Alpha"
        {...props}
      />,
    );
  });
  await flush();
  return container;
}

beforeEach(() => {
  const aaron = makeContact({
    id: 'c-aaron',
    displayName: 'Aaron Phillips',
    email: 'aaronp@activisionblizzard.com',
    personalEmail: 'aaronphillips@gmail.com',
    workPhone: '+1 530-957-6934',
    personalPhone: '+1 415-864-9795',
    company: 'Activision Blizzard',
    jobTitle: 'Gameplay engineer',
    tags: ['Work', 'Core'],
    birthday: 'July 20, 1998',
    links: [{ label: 'Website', url: 'https://example.com' }],
    favorite: true,
    userId: 'u-aaron',
  });
  const ben = makeContact({
    id: 'c-ben',
    displayName: 'Ben Francis',
    email: 'ben@ubisoft.com',
    company: 'Ubisoft',
    jobTitle: 'Programmer',
    tags: ['Friends'],
    favorite: false,
  });
  contactsDb = [aaron, ben];
  projectContactsDb = [
    makeProjectContact(aaron, {
      role: 'lead',
      roleLabel: 'Gameplay Lead',
      inChargeOf: 'Core physics engine',
      responsibilities: ['Physics', 'Networking'],
      favorite: true,
      online: true,
      workspaceMember: true,
    }),
    makeProjectContact(ben, {
      role: 'member',
      inChargeOf: 'Shader pipeline',
      favorite: false,
      workspaceMember: false,
    }),
  ];
  directoryResults = [
    {
      name: 'Corey Daniels',
      email: 'corey@activisionblizzard.com',
      workPhone: '+1 555-010-2030',
      company: 'Activision Blizzard',
      jobTitle: 'Character designer',
      department: 'Art',
      website: 'https://corey.example.com',
      source: 'outlook',
      workspaceMember: false,
      existingContactId: null,
    },
  ];
  installApiMock();
});

describe('HyperContacts', () => {
  it('renders Master-Detail alphabetical groups, selection highlight, favorite toggle, sort, and filter', async () => {
    const onCountChange = vi.fn();
    const onMessageContact = vi.fn();
    const onScheduleCall = vi.fn();
    const onOpenTask = vi.fn();

    const container = await mountView({
      onCountChange,
      onMessageContact,
      onScheduleCall,
      onOpenTask,
      assignedTasksByEmail: {
        'aaronp@activisionblizzard.com': [
          { viewId: 'board-1', rowId: 'row-42', title: 'Tune jump arc', status: 'In Progress' },
        ],
      },
    });

    expect(onCountChange).toHaveBeenCalledWith(2);
    expect(container.textContent).toContain('Displayed contacts · 2');
    expect(container.textContent).toContain('Aaron Phillips');
    expect(container.textContent).toContain('Ben Francis');
    expect(container.textContent).toContain('Tune jump arc');

    // Alphabetical headers A and B are present.
    const headers = [...container.querySelectorAll('.sticky')].map((el) => el.textContent?.trim());
    expect(headers).toEqual(['A', 'B']);

    // First contact is selected by default.
    const options = [...container.querySelectorAll('[role="option"]')];
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');
    expect(options[0]?.className).toContain('bg-primary');

    // Clicking favorite toggle on Ben calls updateProjectContact with favorite: true.
    const benFavBtn = options[1]?.querySelector('button[aria-label="Add to favorites"]') as HTMLButtonElement;
    expect(benFavBtn).toBeTruthy();
    await act(async () => {
      benFavBtn.click();
    });
    await flush();
    expect(apiMock.updateProjectContact).toHaveBeenCalledWith(WORKSPACE_ID, PROJECT_ID, 'c-ben', {
      favorite: true,
    });

    // Quick action callbacks fire cleanly.
    const msgBtn = container.querySelector('button[aria-label="Message"]') as HTMLButtonElement;
    await act(async () => {
      msgBtn.click();
    });
    expect(onMessageContact).toHaveBeenCalledWith({
      name: 'Aaron Phillips',
      email: 'aaronp@activisionblizzard.com',
      userId: 'u-aaron',
    });

    const scheduleBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Schedule a call'),
    ) as HTMLButtonElement;
    await act(async () => {
      scheduleBtn.click();
    });
    expect(onScheduleCall).toHaveBeenCalledWith({
      name: 'Aaron Phillips',
      email: 'aaronp@activisionblizzard.com',
    });

    // Clicking an assigned Kanban task calls onOpenTask.
    const taskBtn = container.querySelector('button[aria-label="Open task Tune jump arc"]') as HTMLButtonElement;
    await act(async () => {
      taskBtn.click();
    });
    expect(onOpenTask).toHaveBeenCalledWith('board-1', 'row-42');

    // Filtering via search input narrows displayed contacts.
    const searchInput = container.querySelector('input[aria-label="Search"]') as HTMLInputElement;
    await act(async () => {
      setNativeInputValue(searchInput, 'Ubisoft');
    });
    expect(container.textContent).toContain('Displayed contacts · 1');
    expect(container.textContent).toContain('Ben Francis');
    expect(container.textContent).not.toContain('Aaron Phillips');

    // Clearing search restores both.
    const clearBtn = container.querySelector('button[aria-label="Clear search"]') as HTMLButtonElement;
    await act(async () => {
      clearBtn.click();
    });
    expect(container.textContent).toContain('Displayed contacts · 2');

    // Sort Z-A reverses alphabetical group order.
    const sortTrigger = container.querySelector('button[aria-label="Sort contacts"]') as HTMLButtonElement;
    await act(async () => {
      sortTrigger.click();
    });
    await flush();
    const zaOption = [...document.body.querySelectorAll('[role="menuitemradio"]')].find((el) =>
      el.textContent?.includes('Z–A'),
    ) as HTMLElement;
    await act(async () => {
      zaOption.click();
    });
    await flush();
    const reversedHeaders = [...container.querySelectorAll('.sticky')].map((el) => el.textContent?.trim());
    expect(reversedHeaders).toEqual(['B', 'A']);

    // Filter popover toggles Favorites only.
    const filterTrigger = container.querySelector('button[aria-label="Filter contacts"]') as HTMLButtonElement;
    await act(async () => {
      filterTrigger.click();
    });
    await flush();
    const roleChip = [...document.body.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Lead',
    ) as HTMLButtonElement;
    await act(async () => {
      roleChip.click();
    });
    await flush();
    expect(container.textContent).toContain('Displayed contacts · 1');
    expect(container.textContent).toContain('Aaron Phillips');
  });

  it('adds a contact via Outlook/AD directory search with role and in-charge-of fields', async () => {
    const container = await mountView();

    const addBtn = container.querySelector('button[aria-label="Add contact"]') as HTMLButtonElement;
    await act(async () => {
      addBtn.click();
    });
    await flush();

    // Find directory search input inside the open dialog (rendered in portal).
    const dialog = document.body.querySelector('[data-slot="dialog-content"]') as HTMLElement;
    expect(dialog).toBeTruthy();

    vi.useFakeTimers();
    const searchInput = dialog.querySelector('input[placeholder*="Search by name"]') as HTMLInputElement;
    await act(async () => {
      setNativeInputValue(searchInput, 'Corey');
    });
    await act(async () => {
      vi.advanceTimersByTime(260);
    });
    vi.useRealTimers();
    await flush();

    expect(apiMock.searchDirectory).toHaveBeenCalledWith(WORKSPACE_ID, 'Corey');
    const personBtn = [...dialog.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Corey Daniels'),
    ) as HTMLButtonElement;
    expect(personBtn).toBeTruthy();
    await act(async () => {
      personBtn.click();
    });
    await flush();
    expect(dialog.textContent).toContain('Invite to workspace & sync in realtime');

    // Set role to Lead.
    const roleTrigger = dialog.querySelector('#hc-add-role') as HTMLButtonElement;
    await act(async () => {
      roleTrigger.click();
    });
    await flush();
    const leadOption = [...document.body.querySelectorAll('[role="option"]')].find(
      (el) => el.textContent?.trim() === 'Lead',
    ) as HTMLElement;
    await act(async () => {
      leadOption.click();
    });
    await flush();

    // Set "in charge of" and custom role label.
    const roleLabelInput = dialog.querySelector('#hc-add-role-label') as HTMLInputElement;
    const inChargeInput = dialog.querySelector('#hc-add-in-charge') as HTMLTextAreaElement;
    await act(async () => {
      setNativeInputValue(roleLabelInput, 'Character Art Lead');
      setNativeInputValue(inChargeInput, 'Hero character rigs and textures');
    });

    // Submit add to project.
    const external = makeProjectContact(makeContact({
      id: 'c-corey', displayName: 'Corey Daniels', email: 'corey@activisionblizzard.com',
    }), { workspaceMember: false, role: 'lead' });
    vi.mocked(apiMock.addProjectContact).mockResolvedValueOnce({
      member: external, shareStatus: 'needs_workspace_invite',
    });
    const submitBtn = [...dialog.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Add to project'),
    ) as HTMLButtonElement;
    vi.useFakeTimers();
    await act(async () => {
      submitBtn.click();
    });
    await flush();

    expect(apiMock.addProjectContact).toHaveBeenCalledWith(
      WORKSPACE_ID,
      PROJECT_ID,
      expect.objectContaining({
        role: 'lead',
        roleLabel: 'Character Art Lead',
        inChargeOf: 'Hero character rigs and textures',
        contact: expect.objectContaining({
          displayName: 'Corey Daniels',
          email: 'corey@activisionblizzard.com',
          workPhone: '+1 555-010-2030',
          company: 'Activision Blizzard',
          jobTitle: 'Character designer',
          department: 'Art',
          source: 'outlook',
          links: [{ label: 'Website', url: 'https://corey.example.com' }],
        }),
      }),
      'Project Alpha',
    );
    const warning = 'This contact needs a workspace invitation';
    expect(container.textContent).toContain(warning);
    // Joining via a separate workspace invitation emits no project event.
    const roster = vi.mocked(window.hypertask.hyperCloud.act);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(roster).toHaveBeenCalledWith({ type: 'members', workspaceId: WORKSPACE_ID });
    expect(container.textContent).toContain(warning);
    const snapshot = await apiMock.getProjectState(WORKSPACE_ID, PROJECT_ID);
    const members = [{ userId: 'u-corey', name: external.contact.displayName, email: external.contact.email.toUpperCase() }];
    roster.mockResolvedValue(members);
    vi.mocked(apiMock.getProjectState).mockResolvedValue({
      ...snapshot,
      contacts: [...snapshot.contacts, external],
      members,
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    await flush();
    expect(container.textContent).toContain('Share project');
    expect(container.textContent).not.toContain(warning);
    expect(container.textContent).not.toContain('Invite to workspace');
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(roster).toHaveBeenCalledTimes(2);
  });

  it('hides both workspace invitation controls for a project lead without workspace ownership', async () => {
    const state = await apiMock.getProjectState(WORKSPACE_ID, PROJECT_ID);
    vi.mocked(apiMock.getProjectState).mockResolvedValue({
      ...state, currentUserId: 'u-aaron', canInviteToWorkspace: false,
    });
    const container = await mountView();
    await act(async () => {
      container.querySelectorAll('[role="option"]')[1]!.querySelector('button')!.click();
    });
    expect(container.textContent).toContain('Ben Francis');
    expect(container.textContent).not.toContain('Invite to workspace');
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Add contact"]')!.click(); });
    const dialog = document.body.querySelector<HTMLElement>('[data-slot="dialog-content"]')!;
    const manual = [...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(b => b.textContent === 'Create Manually')!;
    await act(async () => { manual.click(); });
    await act(async () => { setNativeInputValue(dialog.querySelector<HTMLInputElement>('#hc-add-work-email')!, 'new@example.com'); });
    expect(dialog.textContent).not.toContain('Invite to workspace');
    expect(dialog.querySelector('#hc-add-role')).toBeTruthy();
    expect(apiMock.addProjectContact).not.toHaveBeenCalled();
  });

  it('offers project sharing without a workspace invitation for a member awaiting access', async () => {
    const state = await apiMock.getProjectState(WORKSPACE_ID, PROJECT_ID);
    vi.mocked(apiMock.getProjectState).mockResolvedValue({
      ...state, members: [{ userId: 'u-ben', name: 'Ben Francis', email: 'BEN@ubisoft.com' }],
    });
    const container = await mountView();
    await act(async () => {
      container.querySelectorAll('[role="option"]')[1]!.querySelector('button')!.click();
    });
    expect(container.textContent).not.toContain('Invite to workspace');
    expect(container.textContent).toContain('Workspace member');
    const share = [...container.querySelectorAll('button')].find(b => b.textContent === 'Share project');
    expect(share).toBeTruthy();
    await act(async () => { share!.click(); });
    expect(apiMock.addProjectContact).toHaveBeenCalledWith(
      WORKSPACE_ID, PROJECT_ID, { contactId: 'c-ben', sendWorkspaceInvite: false }, expect.any(String),
    );
  });

  it('retries a saved contact’s workspace join after a failed project refresh', async () => {
    const snapshot = await apiMock.getProjectState(WORKSPACE_ID, PROJECT_ID);
    const container = await mountView();
    vi.useFakeTimers();
    await act(async () => {
      container.querySelectorAll('[role="option"]')[1]!.querySelector('button')!.click();
    });
    const members = [{ userId: 'u-ben', name: 'Ben Francis', email: 'ben@ubisoft.com' }];
    const roster = vi.mocked(window.hypertask.hyperCloud.act).mockResolvedValue(members);
    vi.mocked(apiMock.getProjectState).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue({ ...snapshot, members });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(container.textContent).toContain('Invite to workspace');
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(roster).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Share project');
    expect(container.textContent).not.toContain('Invite to workspace');
  });

  it('does not restore contacts when a refresh finishes after access is revoked', async () => {
    const container = await mountView();
    expect(container.textContent).toContain('Ben Francis');
    await act(async () => {
      for (const listener of eventListeners) {
        listener({ type: 'project_contacts_changed', workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, roomId: ROOM_ID });
        listener({ type: 'access_revoked', workspaceId: WORKSPACE_ID, roomId: ROOM_ID });
      }
    });
    expect(container.textContent).not.toContain('Ben Francis');
  });

  it('lets a manager who owns the workspace invite a previously saved external contact', async () => {
    const container = await mountView();
    const invite = () => [...container.querySelectorAll('button')].find(
      button => button.textContent?.includes('Invite to workspace'),
    );
    expect(invite()).toBeUndefined();
    await act(async () => {
      container.querySelectorAll('[role="option"]')[1]!.querySelector('button')!.click();
    });
    expect(invite()).toBeTruthy();
    expect(apiMock.addProjectContact).not.toHaveBeenCalled();
    await act(async () => { invite()!.click(); });
    expect(apiMock.addProjectContact).toHaveBeenCalledWith(
      WORKSPACE_ID, PROJECT_ID, { contactId: 'c-ben', sendWorkspaceInvite: true }, expect.any(String),
    );
  });

  it('inline edits role and in-charge-of via updateProjectContact', async () => {
    const container = await mountView();

    // Change role from Lead to Owner.
    const roleTrigger = container.querySelector('#hc-detail-role') as HTMLButtonElement;
    await act(async () => {
      roleTrigger.click();
    });
    await flush();
    const ownerOption = [...document.body.querySelectorAll('[role="option"]')].find(
      (el) => el.textContent?.trim() === 'Owner',
    ) as HTMLElement;
    await act(async () => {
      ownerOption.click();
    });
    await flush();

    expect(apiMock.updateProjectContact).toHaveBeenCalledWith(WORKSPACE_ID, PROJECT_ID, 'c-aaron', {
      role: 'owner',
    });

    // Edit "in charge of" and click Save.
    const inChargeTextarea = container.querySelector('#hc-detail-in-charge') as HTMLTextAreaElement;
    await act(async () => {
      setNativeInputValue(inChargeTextarea, 'Physics and multiplayer replication');
    });
    const saveBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Save',
    ) as HTMLButtonElement;
    expect(saveBtn).toBeTruthy();
    await act(async () => {
      saveBtn.click();
    });
    await flush();

    expect(apiMock.updateProjectContact).toHaveBeenCalledWith(WORKSPACE_ID, PROJECT_ID, 'c-aaron', {
      roleLabel: 'Gameplay Lead',
      inChargeOf: 'Physics and multiplayer replication',
    });
  });

  it('reloads immediately on project_contacts_changed event and updates onCountChange', async () => {
    const onCountChange = vi.fn();
    const container = await mountView({ onCountChange });
    expect(container.textContent).toContain('Displayed contacts · 2');
    expect(onCountChange).toHaveBeenLastCalledWith(2);

    const bobby = makeContact({
      id: 'c-bobby',
      displayName: 'Bobby Nolan',
      email: 'bobby@ubisoft.com',
      company: 'Ubisoft',
      jobTitle: 'Product designer',
    });
    projectContactsDb = [...projectContactsDb, makeProjectContact(bobby, { role: 'member' })];

    await act(async () => {
      for (const listener of eventListeners) {
        listener({
          type: 'project_contacts_changed',
          workspaceId: WORKSPACE_ID,
          projectId: PROJECT_ID,
          roomId: ROOM_ID,
        });
      }
    });
    await flush();

    expect(apiMock.getProjectState).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Bobby Nolan');
    expect(container.textContent).toContain('Displayed contacts · 3');
    expect(onCountChange).toHaveBeenLastCalledWith(3);
  });

  it('shows Already saved in All Contacts scope and Already in project in project scope', async () => {
    directoryResults = [
      {
        name: 'Aaron Phillips',
        email: 'aaronp@activisionblizzard.com',
        company: 'Activision Blizzard',
        jobTitle: 'Gameplay engineer',
        source: 'manual',
        workspaceMember: false,
        existingContactId: 'c-aaron',
      },
    ];

    const workspaceContainer = await mountView({ projectId: undefined, projectName: undefined });
    const openWsAdd = workspaceContainer.querySelector('button[aria-label="Add contact"]') as HTMLButtonElement;
    await act(async () => {
      openWsAdd.click();
    });
    await flush();

    let dialog = document.body.querySelector('[data-slot="dialog-content"]') as HTMLElement;
    vi.useFakeTimers();
    await act(async () => {
      setNativeInputValue(dialog.querySelector('input[placeholder*="Search by name"]') as HTMLInputElement, 'Aaron');
    });
    await act(async () => {
      vi.advanceTimersByTime(260);
    });
    vi.useRealTimers();
    await flush();
    expect(dialog.textContent).toContain('Already saved');
    expect(dialog.textContent).not.toContain('Already in project');

    // Unmount workspace view and verify project scope shows "Already in project".
    act(() => mounted!.root.unmount());
    mounted!.container.remove();
    mounted = null;

    const projectContainer = await mountView({ projectId: PROJECT_ID, projectName: 'Project Alpha' });
    const openProjAdd = projectContainer.querySelector('button[aria-label="Add contact"]') as HTMLButtonElement;
    await act(async () => {
      openProjAdd.click();
    });
    await flush();

    dialog = document.body.querySelector('[data-slot="dialog-content"]') as HTMLElement;
    vi.useFakeTimers();
    await act(async () => {
      setNativeInputValue(dialog.querySelector('input[placeholder*="Search by name"]') as HTMLInputElement, 'Aaron');
    });
    await act(async () => {
      vi.advanceTimersByTime(260);
    });
    vi.useRealTimers();
    await flush();
    expect(dialog.textContent).toContain('Already in project');
    expect(dialog.textContent).not.toContain('Already saved');
  });

  it('blocks deleting linked contacts with a localized message and handles contact_linked_to_projects errors', async () => {
    // 1. Contact linked to a project shows warning and disables confirm delete.
    const projectContainer = await mountView();
    const moreBtn = projectContainer.querySelector('button[aria-label="Contact options"]') as HTMLButtonElement;
    await act(async () => {
      moreBtn.click();
    });
    await flush();
    const deleteMenuItem = [...document.body.querySelectorAll('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('Delete contact'),
    ) as HTMLElement;
    await act(async () => {
      deleteMenuItem.click();
    });
    await flush();

    const alertDialog = document.body.querySelector('[data-slot="alert-dialog-content"]') as HTMLElement;
    expect(alertDialog).toBeTruthy();
    expect(alertDialog.textContent).toContain('Remove this contact from all projects before deleting it.');
    const confirmBtn = [...alertDialog.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Delete',
    ) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    // Unmount and test reactive error handling in global mode with stale empty projectIds.
    act(() => mounted!.root.unmount());
    mounted!.container.remove();
    mounted = null;

    contactsDb = [
      makeContact({
        id: 'c-stale',
        displayName: 'Stale Contact',
        email: 'stale@example.com',
        projectIds: [],
      }),
    ];
    apiMock.deleteContact = vi.fn(async () => {
      throw Object.assign(new Error('contact_linked_to_projects'), { code: 'contact_linked_to_projects' });
    });

    const globalContainer = await mountView({ projectId: undefined, projectName: undefined });
    const globalMoreBtn = globalContainer.querySelector('button[aria-label="Contact options"]') as HTMLButtonElement;
    await act(async () => {
      globalMoreBtn.click();
    });
    await flush();
    const globalDeleteMenuItem = [...document.body.querySelectorAll('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('Delete contact'),
    ) as HTMLElement;
    await act(async () => {
      globalDeleteMenuItem.click();
    });
    await flush();

    const globalAlertDialog = document.body.querySelector('[data-slot="alert-dialog-content"]') as HTMLElement;
    const globalConfirmBtn = [...globalAlertDialog.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Delete',
    ) as HTMLButtonElement;
    expect(globalConfirmBtn.disabled).toBe(false);
    await act(async () => {
      globalConfirmBtn.click();
    });
    await flush();

    expect(apiMock.deleteContact).toHaveBeenCalledWith(WORKSPACE_ID, 'c-stale');
    expect(globalContainer.textContent).toContain('Remove this contact from all projects before deleting it.');
  });

  it('has complete key parity between en-US and he catalogs', () => {
    const enKeys = collectKeys(enCatalog as unknown as Record<string, unknown>);
    const heKeys = collectKeys(heCatalog as unknown as Record<string, unknown>);
    expect(heKeys).toEqual(enKeys);
  });
});
