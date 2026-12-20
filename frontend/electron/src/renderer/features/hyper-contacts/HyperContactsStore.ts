import { create } from 'zustand';
import type {
  HyperContact,
  HyperContactInput,
  HyperContactPatch,
  HyperDirectoryEntry,
  HyperProjectChannel,
  HyperProjectContact,
  HyperProjectContactInput,
  HyperProjectContactPatch,
  HyperProjectEvent,
  HyperProjectShareStatus,
  HyperProjectsApi,
} from '@shared/HyperProjectCollab';

export interface ProjectContactsSlice {
  workspaceId: string;
  projectId: string;
  projectName?: string;
  contacts: HyperProjectContact[];
  channel: HyperProjectChannel | null;
  canInviteToWorkspace?: boolean;
  canShareProject?: boolean;
  workspaceEmails?: ReadonlySet<string>;
  mode: 'cloud' | 'local';
  loading: boolean;
  loaded: boolean;
  error: string | null;
}

export interface HyperContactsStoreState {
  workspaceContactsById: Record<string, HyperContact[]>;
  workspaceLoading: Record<string, boolean>;
  workspaceLoaded: Record<string, boolean>;
  workspaceError: Record<string, string | null>;
  projects: Record<string, ProjectContactsSlice>;
  connectionStatus: 'cloud' | 'local' | 'offline' | null;
  loadContacts: (workspaceId: string, query?: string) => Promise<HyperContact[]>;
  loadProjectContacts: (
    workspaceId: string,
    projectId: string,
    projectName?: string,
  ) => Promise<HyperProjectContact[]>;
  createContact: (workspaceId: string, input: HyperContactInput) => Promise<HyperContact>;
  updateContact: (
    workspaceId: string,
    contactId: string,
    patch: HyperContactPatch,
  ) => Promise<HyperContact>;
  deleteContact: (workspaceId: string, contactId: string) => Promise<void>;
  addProjectContact: (
    workspaceId: string,
    projectId: string,
    input: HyperProjectContactInput,
    projectName?: string,
  ) => Promise<{ member: HyperProjectContact; shareStatus: HyperProjectShareStatus; shareNote?: string }>;
  updateProjectContact: (
    workspaceId: string,
    projectId: string,
    contactId: string,
    patch: HyperProjectContactPatch,
  ) => Promise<{ member: HyperProjectContact; shareStatus: HyperProjectShareStatus; shareNote?: string }>;
  removeProjectContact: (
    workspaceId: string,
    projectId: string,
    contactId: string,
  ) => Promise<{ shareStatus: HyperProjectShareStatus; shareNote?: string }>;
  searchDirectory: (workspaceId: string, query: string) => Promise<HyperDirectoryEntry[]>;
  retain: (workspaceId: string, projectId?: string, projectName?: string) => () => void;
}

export function hyperProjectContactsKey(workspaceId: string, projectId: string): string {
  return `${workspaceId}::${projectId}`;
}

function getApi(): HyperProjectsApi | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.hypertask?.hyperProjects;
}

function requireApi(): HyperProjectsApi {
  const api = getApi();
  if (!api) {
    throw new Error('hyperContacts.list.unavailableDescription');
  }
  return api;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return 'hyperContacts.errors.actionFailed';
}

function sortContacts(contacts: HyperContact[]): HyperContact[] {
  return [...contacts].sort((a, b) =>
    a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }),
  );
}

function sortProjectContacts(contacts: HyperProjectContact[]): HyperProjectContact[] {
  return [...contacts].sort((a, b) =>
    a.contact.displayName.localeCompare(b.contact.displayName, undefined, { sensitivity: 'base' }),
  );
}

// Single ref-counted event subscription shared across all mounted HyperContactsView instances.
let eventRefCount = 0;
let stopEvents: (() => void) | null = null;
const workspaceRefs = new Map<string, number>();
const projectRefs = new Map<string, { workspaceId: string; projectId: string; projectName?: string; count: number }>();
const workspaceSeq = new Map<string, number>();
const projectSeq = new Map<string, number>();

function bumpMap(map: Map<string, number>, key: string): number {
  const next = (map.get(key) ?? 0) + 1;
  map.set(key, next);
  return next;
}

function handleHyperProjectEvent(event: HyperProjectEvent): void {
  const store = useHyperContactsStore.getState();

  switch (event.type) {
    case 'contacts_changed': {
      if (workspaceRefs.has(event.workspaceId)) {
        void store.loadContacts(event.workspaceId).catch(() => {});
      }
      for (const entry of projectRefs.values()) {
        if (entry.workspaceId === event.workspaceId) {
          void store.loadProjectContacts(entry.workspaceId, entry.projectId, entry.projectName).catch(() => {});
        }
      }
      break;
    }
    case 'project_contacts_changed':
    case 'project_membership_changed':
    case 'project_channel_changed': {
      const key = hyperProjectContactsKey(event.workspaceId, event.projectId);
      const entry = projectRefs.get(key);
      if (entry) {
        void store.loadProjectContacts(entry.workspaceId, entry.projectId, entry.projectName).catch(() => {});
      }
      if (workspaceRefs.has(event.workspaceId) && event.type !== 'project_channel_changed') {
        void store.loadContacts(event.workspaceId).catch(() => {});
      }
      break;
    }
    case 'presence': {
      const slices = useHyperContactsStore.getState().projects;
      for (const entry of projectRefs.values()) {
        const key = hyperProjectContactsKey(entry.workspaceId, entry.projectId);
        if (entry.workspaceId === event.workspaceId && slices[key]?.channel?.roomId === event.roomId) {
          void store.loadProjectContacts(entry.workspaceId, entry.projectId, entry.projectName).catch(() => {});
        }
      }
      break;
    }
    case 'connection': {
      useHyperContactsStore.setState({ connectionStatus: event.status });
      if (event.status === 'cloud' || event.status === 'local') {
        for (const wsId of workspaceRefs.keys()) {
          void store.loadContacts(wsId).catch(() => {});
        }
        for (const entry of projectRefs.values()) {
          void store.loadProjectContacts(entry.workspaceId, entry.projectId, entry.projectName).catch(() => {});
        }
      }
      break;
    }
    case 'access_revoked': {
      const current = useHyperContactsStore.getState().projects;
      const nextProjects = { ...current };
      let changed = false;
      for (const [key, slice] of Object.entries(current)) {
        if (slice.workspaceId === event.workspaceId && slice.channel?.roomId === event.roomId) {
          nextProjects[key] = {
            ...slice,
            contacts: [],
            channel: null,
            canInviteToWorkspace: false,
            error: 'hyperContacts.errors.loadFailed',
          };
          changed = true;
        }
      }
      if (changed) useHyperContactsStore.setState({ projects: nextProjects });
      break;
    }
    default:
      break;
  }
}

function retainEventListener(): void {
  eventRefCount += 1;
  if (eventRefCount === 1 && !stopEvents) {
    const api = getApi();
    if (api?.onEvent) {
      stopEvents = api.onEvent(handleHyperProjectEvent);
    }
  }
}

function releaseEventListener(): void {
  eventRefCount = Math.max(0, eventRefCount - 1);
  if (eventRefCount === 0 && stopEvents) {
    stopEvents();
    stopEvents = null;
  }
}

function upsertWorkspaceContact(list: HyperContact[] | undefined, contact: HyperContact): HyperContact[] {
  const existing = list ?? [];
  const next = existing.some((item) => item.id === contact.id)
    ? existing.map((item) => (item.id === contact.id ? contact : item))
    : [...existing, contact];
  return sortContacts(next);
}

function syncProjectContactsWithContact(
  projects: Record<string, ProjectContactsSlice>,
  workspaceId: string,
  contact: HyperContact,
): Record<string, ProjectContactsSlice> {
  let changed = false;
  const next = { ...projects };
  for (const [key, slice] of Object.entries(projects)) {
    if (slice.workspaceId !== workspaceId) continue;
    if (!slice.contacts.some((item) => item.contactId === contact.id)) continue;
    changed = true;
    next[key] = {
      ...slice,
      contacts: sortProjectContacts(
        slice.contacts.map((item) =>
          item.contactId === contact.id ? { ...item, contact, favorite: item.favorite } : item,
        ),
      ),
    };
  }
  return changed ? next : projects;
}

export const useHyperContactsStore = create<HyperContactsStoreState>((set, get) => ({
  workspaceContactsById: {},
  workspaceLoading: {},
  workspaceLoaded: {},
  workspaceError: {},
  projects: {},
  connectionStatus: null,

  async loadContacts(workspaceId: string, query?: string) {
    const api = requireApi();
    const seq = bumpMap(workspaceSeq, workspaceId);
    const alreadyLoaded = Boolean(get().workspaceLoaded[workspaceId]);
    set((state) => ({
      workspaceLoading: { ...state.workspaceLoading, [workspaceId]: !alreadyLoaded },
      workspaceError: { ...state.workspaceError, [workspaceId]: null },
    }));
    try {
      const contacts = sortContacts(await api.listContacts(workspaceId, query));
      if (workspaceSeq.get(workspaceId) === seq && !query) {
        set((state) => ({
          workspaceContactsById: { ...state.workspaceContactsById, [workspaceId]: contacts },
          workspaceLoading: { ...state.workspaceLoading, [workspaceId]: false },
          workspaceLoaded: { ...state.workspaceLoaded, [workspaceId]: true },
          workspaceError: { ...state.workspaceError, [workspaceId]: null },
        }));
      }
      return contacts;
    } catch (err) {
      if (workspaceSeq.get(workspaceId) === seq && !query) {
        set((state) => ({
          workspaceLoading: { ...state.workspaceLoading, [workspaceId]: false },
          workspaceError: { ...state.workspaceError, [workspaceId]: errorMessage(err) },
        }));
      }
      throw err;
    }
  },

  async loadProjectContacts(workspaceId: string, projectId: string, projectName?: string) {
    const api = requireApi();
    const key = hyperProjectContactsKey(workspaceId, projectId);
    const seq = bumpMap(projectSeq, key);
    const prev = get().projects[key];
    set((state) => ({
      projects: {
        ...state.projects,
        [key]: {
          workspaceId,
          projectId,
          projectName: projectName ?? prev?.projectName,
          contacts: prev?.contacts ?? [],
          channel: prev?.channel ?? null,
          workspaceEmails: prev?.workspaceEmails,
          mode: prev?.mode ?? 'local',
          loading: !prev?.loaded,
          loaded: prev?.loaded ?? false,
          error: null,
        },
      },
    }));
    try {
      const state = await api.getProjectState(workspaceId, projectId, projectName);
      if (projectSeq.get(key) === seq) {
        const contacts = sortProjectContacts(state.contacts);
        set((current) => ({
          projects: {
            ...current.projects,
            [key]: {
              workspaceId,
              projectId,
              projectName: projectName ?? state.channel.projectName,
              contacts,
              channel: state.channel,
              canInviteToWorkspace: state.mode === 'cloud' && state.canInviteToWorkspace === true,
              canShareProject: state.mode === 'cloud' && (state.channel.createdBy === state.currentUserId ||
                contacts.some(c => c.userId === state.currentUserId && (c.role === 'owner' || c.role === 'lead'))),
              workspaceEmails: new Set(state.members.map(m => m.email.trim().toLowerCase()).filter(Boolean)),
              mode: state.mode,
              loading: false,
              loaded: true,
              error: null,
            },
          },
        }));
        return contacts;
      }
      return get().projects[key]?.contacts ?? [];
    } catch (err) {
      if (projectSeq.get(key) === seq) {
        set((current) => ({
          projects: {
            ...current.projects,
            [key]: {
              workspaceId,
              projectId,
              projectName: projectName ?? prev?.projectName,
              contacts: prev?.contacts ?? [],
              channel: prev?.channel ?? null,
              workspaceEmails: prev?.workspaceEmails,
              mode: prev?.mode ?? 'local',
              loading: false,
              loaded: prev?.loaded ?? false,
              error: errorMessage(err),
            },
          },
        }));
      }
      throw err;
    }
  },

  async createContact(workspaceId: string, input: HyperContactInput) {
    const api = requireApi();
    const contact = await api.createContact(workspaceId, input);
    set((state) => ({
      workspaceContactsById: {
        ...state.workspaceContactsById,
        [workspaceId]: upsertWorkspaceContact(state.workspaceContactsById[workspaceId], contact),
      },
      workspaceLoaded: { ...state.workspaceLoaded, [workspaceId]: true },
    }));
    return contact;
  },

  async updateContact(workspaceId: string, contactId: string, patch: HyperContactPatch) {
    const api = requireApi();
    const contact = await api.updateContact(workspaceId, contactId, patch);
    set((state) => ({
      workspaceContactsById: {
        ...state.workspaceContactsById,
        [workspaceId]: upsertWorkspaceContact(state.workspaceContactsById[workspaceId], contact),
      },
      projects: syncProjectContactsWithContact(state.projects, workspaceId, contact),
    }));
    return contact;
  },

  async deleteContact(workspaceId: string, contactId: string) {
    const api = requireApi();
    await api.deleteContact(workspaceId, contactId);
    set((state) => {
      const nextProjects = { ...state.projects };
      for (const [key, slice] of Object.entries(state.projects)) {
        if (slice.workspaceId !== workspaceId) continue;
        if (!slice.contacts.some((item) => item.contactId === contactId)) continue;
        nextProjects[key] = {
          ...slice,
          contacts: slice.contacts.filter((item) => item.contactId !== contactId),
        };
      }
      return {
        workspaceContactsById: {
          ...state.workspaceContactsById,
          [workspaceId]: (state.workspaceContactsById[workspaceId] ?? []).filter((c) => c.id !== contactId),
        },
        projects: nextProjects,
      };
    });
  },

  async addProjectContact(
    workspaceId: string,
    projectId: string,
    input: HyperProjectContactInput,
    projectName?: string,
  ) {
    const api = requireApi();
    const result = await api.addProjectContact(workspaceId, projectId, input, projectName);
    const key = hyperProjectContactsKey(workspaceId, projectId);
    set((state) => {
      const slice = state.projects[key];
      const existing = slice?.contacts ?? [];
      const nextMembers = existing.some((item) => item.contactId === result.member.contactId)
        ? existing.map((item) => (item.contactId === result.member.contactId ? result.member : item))
        : [...existing, result.member];

      const contactWithProject: HyperContact = result.member.contact.projectIds.includes(projectId)
        ? result.member.contact
        : { ...result.member.contact, projectIds: [...result.member.contact.projectIds, projectId] };

      return {
        projects: {
          ...state.projects,
          [key]: {
            workspaceId,
            projectId,
            projectName: projectName ?? slice?.projectName,
            contacts: sortProjectContacts(nextMembers),
            channel: slice?.channel ?? null,
            canInviteToWorkspace: slice?.canInviteToWorkspace,
            canShareProject: slice?.canShareProject,
            workspaceEmails: slice?.workspaceEmails,
            mode: slice?.mode ?? 'local',
            loading: false,
            loaded: true,
            error: null,
          },
        },
        workspaceContactsById: {
          ...state.workspaceContactsById,
          ...(state.workspaceLoaded[workspaceId]
            ? {
                [workspaceId]: upsertWorkspaceContact(
                  state.workspaceContactsById[workspaceId],
                  contactWithProject,
                ),
              }
            : {}),
        },
      };
    });
    return result;
  },

  async updateProjectContact(
    workspaceId: string,
    projectId: string,
    contactId: string,
    patch: HyperProjectContactPatch,
  ) {
    const api = requireApi();
    const result = await api.updateProjectContact(workspaceId, projectId, contactId, patch);
    const key = hyperProjectContactsKey(workspaceId, projectId);
    set((state) => {
      const slice = state.projects[key];
      const nextProjects = slice
        ? {
            ...state.projects,
            [key]: {
              ...slice,
              contacts: sortProjectContacts(
                slice.contacts.map((item) =>
                  item.contactId === contactId ? result.member : item,
                ),
              ),
            },
          }
        : state.projects;
      const syncedProjects = syncProjectContactsWithContact(nextProjects, workspaceId, result.member.contact);
      return {
        projects: syncedProjects,
        workspaceContactsById: {
          ...state.workspaceContactsById,
          ...(state.workspaceLoaded[workspaceId]
            ? {
                [workspaceId]: upsertWorkspaceContact(
                  state.workspaceContactsById[workspaceId],
                  result.member.contact,
                ),
              }
            : {}),
        },
      };
    });
    return result;
  },

  async removeProjectContact(workspaceId: string, projectId: string, contactId: string) {
    const api = requireApi();
    const result = await api.removeProjectContact(workspaceId, projectId, contactId);
    const key = hyperProjectContactsKey(workspaceId, projectId);
    set((state) => {
      const slice = state.projects[key];
      const nextProjects = slice
        ? {
            ...state.projects,
            [key]: {
              ...slice,
              contacts: slice.contacts.filter((item) => item.contactId !== contactId),
            },
          }
        : state.projects;

      const wsList = state.workspaceContactsById[workspaceId];
      const nextWs = wsList
        ? wsList.map((contact) =>
            contact.id === contactId
              ? { ...contact, projectIds: contact.projectIds.filter((id) => id !== projectId) }
              : contact,
          )
        : undefined;

      return {
        projects: nextProjects,
        ...(nextWs
          ? { workspaceContactsById: { ...state.workspaceContactsById, [workspaceId]: nextWs } }
          : {}),
      };
    });
    return result;
  },

  async searchDirectory(workspaceId: string, query: string) {
    const api = requireApi();
    return api.searchDirectory(workspaceId, query);
  },

  retain(workspaceId: string, projectId?: string, projectName?: string) {
    if (!workspaceId) return () => {};
    retainEventListener();

    if (projectId) {
      const key = hyperProjectContactsKey(workspaceId, projectId);
      const existing = projectRefs.get(key);
      if (existing) {
        existing.count += 1;
        if (projectName) existing.projectName = projectName;
      } else {
        projectRefs.set(key, { workspaceId, projectId, projectName, count: 1 });
        const api = getApi();
        void api?.subscribeProject?.(workspaceId, projectId)?.catch(() => {});
      }
      return () => {
        const entry = projectRefs.get(key);
        if (entry) {
          entry.count -= 1;
          if (entry.count <= 0) {
            projectRefs.delete(key);
            const api = getApi();
            void api?.unsubscribeProject?.(workspaceId, projectId)?.catch(() => {});
          }
        }
        releaseEventListener();
      };
    }

    workspaceRefs.set(workspaceId, (workspaceRefs.get(workspaceId) ?? 0) + 1);
    return () => {
      const next = (workspaceRefs.get(workspaceId) ?? 1) - 1;
      if (next <= 0) workspaceRefs.delete(workspaceId);
      else workspaceRefs.set(workspaceId, next);
      releaseEventListener();
    };
  },
}));

/** Clears in-memory store caches and active listener state for isolated unit tests. */
export function resetHyperContactsStore(): void {
  if (stopEvents) {
    stopEvents();
    stopEvents = null;
  }
  eventRefCount = 0;
  workspaceRefs.clear();
  projectRefs.clear();
  workspaceSeq.clear();
  projectSeq.clear();
  useHyperContactsStore.setState({
    workspaceContactsById: {},
    workspaceLoading: {},
    workspaceLoaded: {},
    workspaceError: {},
    projects: {},
    connectionStatus: null,
  });
}
