// window.hypertask for a normal browser, bridged to scripts/web-harness/server.cjs.
(() => {
  Object.defineProperty(window, '__HYPER_HARNESS__', { value: true });
  const encode = (value) =>
    JSON.stringify(value, (_k, v) => {
      if (typeof v === 'bigint') return { __bigint: v.toString() };
      if (v instanceof Uint8Array) {
        let binary = '';
        for (let i = 0; i < v.length; i++) binary += String.fromCharCode(v[i]);
        return { __bytes: btoa(binary) };
      }
      return v;
    });
  const decode = (text) =>
    JSON.parse(text, (_k, v) => {
      if (v && typeof v === 'object' && '__bigint' in v) return BigInt(v.__bigint);
      if (v && typeof v === 'object' && '__bytes' in v) {
        const binary = atob(v.__bytes);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
      }
      return v;
    });

  const rpc = async (method, ...args) => {
    const response = await fetch('/__harness/rpc', { method: 'POST', body: encode({ method, args }) });
    const reply = decode(await response.text());
    if (!reply.ok) throw new Error(reply.error);
    return reply.result;
  };

  const listeners = { notification: new Set(), port: new Set(), coreExit: new Set(), maximized: new Set() };
  const events = new EventSource('/__harness/events');
  events.onmessage = (message) => {
    const event = decode(message.data);
    if (event.type === 'notification') listeners.notification.forEach((l) => l(event.payload));
    if (event.type === 'port') listeners.port.forEach((l) => l(event.port, event.value));
    if (event.type === 'coreExit') listeners.coreExit.forEach((l) => l(event.code));
  };
  const on = (set, listener) => {
    set.add(listener);
    return () => set.delete(listener);
  };

  // Calls the harness does not implement resolve to null (or do nothing).
  const fallback = (namespace) =>
    new Proxy({}, { get: (_t, name) => (...args) => rpc(`${namespace}.${String(name)}`, ...args).catch(() => null) });

  const projectListeners = new Set();
  const emitProjectEvent = (event) => {
    projectListeners.forEach((listener) => {
      try { listener(event); } catch { /* ignore listener errors */ }
    });
  };

  const nowIso = (offsetMin = 0) => new Date(Date.now() + offsetMin * 60_000).toISOString();
  const harnessUserId = 'user-me';
  const harnessLocalBots = [
    { id: 'bot-scout', name: 'Scout', isMainBot: true },
    { id: 'bot-scribe', name: 'Scribe', isMainBot: false },
  ];

  const harnessDirectory = [
    {
      name: 'Aaron Phillips',
      email: 'aaron.phillips@activision.example',
      personalEmail: 'aaron.p@personal.example',
      workPhone: '+1-310-555-0142',
      personalPhone: '+1-310-555-0199',
      company: 'Activision Blizzard',
      jobTitle: 'Gameplay Engineer',
      department: 'Core Gameplay',
      office: 'Santa Monica HQ',
      birthday: '1991-06-14',
      website: 'https://example.com/aaron',
      source: 'outlook',
      userId: 'user-aaron',
      workspaceMember: true,
    },
    {
      name: 'Alex Schleifer',
      email: 'alex.schleifer@studio.example',
      workPhone: '+1-415-555-0118',
      company: 'Design Systems',
      jobTitle: 'Design Director',
      department: 'Product Design',
      office: 'San Francisco',
      birthday: '1988-02-23',
      source: 'ad',
      userId: 'user-alex',
      workspaceMember: true,
    },
    {
      name: 'Ben Francis',
      email: 'ben.francis@studio.example',
      workPhone: '+44-20-7946-0112',
      company: 'Platform Ops',
      jobTitle: 'Release Manager',
      department: 'Engineering',
      office: 'London',
      source: 'ad',
      userId: 'user-ben',
      workspaceMember: true,
    },
    {
      name: 'Bobby Nolan',
      email: 'bobby.nolan@studio.example',
      workPhone: '+1-212-555-0164',
      company: 'Audio Lab',
      jobTitle: 'Sound Designer',
      department: 'Creative',
      office: 'New York',
      source: 'outlook',
      userId: null,
      workspaceMember: false,
    },
    {
      name: 'Bradley Workman',
      email: 'bradley.workman@studio.example',
      workPhone: '+1-206-555-0181',
      company: 'Cloud Infra',
      jobTitle: 'Staff SRE',
      department: 'Infrastructure',
      office: 'Seattle',
      source: 'ad',
      userId: 'user-bradley',
      workspaceMember: true,
    },
    {
      name: 'Corey Daniels',
      email: 'corey.daniels@studio.example',
      workPhone: '+1-512-555-0127',
      company: 'QA Guild',
      jobTitle: 'QA Lead',
      department: 'Quality',
      office: 'Austin',
      source: 'manual',
      userId: 'user-corey',
      workspaceMember: true,
    },
  ];

  const harnessContactsByWs = new Map();
  const harnessProjectsState = new Map();
  const ensureWsContacts = (wsId) => {
    if (!harnessContactsByWs.has(wsId)) {
      const seeded = harnessDirectory.map((entry, idx) => ({
        id: `contact-${idx + 1}`,
        workspaceId: wsId,
        userId: entry.userId ?? null,
        displayName: entry.name,
        email: entry.email,
        personalEmail: entry.personalEmail ?? '',
        workPhone: entry.workPhone ?? '',
        personalPhone: entry.personalPhone ?? '',
        company: entry.company ?? '',
        jobTitle: entry.jobTitle ?? '',
        department: entry.department ?? '',
        office: entry.office ?? '',
        birthday: entry.birthday ?? '',
        links: entry.website ? [{ label: 'Portfolio', url: entry.website }] : [],
        tags: idx === 0 ? ['Gameplay', 'Combat'] : idx === 1 ? ['UI', 'UX'] : ['Launch'],
        avatarUrl: '',
        source: entry.source,
        favorite: idx < 2,
        notes: idx === 0 ? 'Primary contact for physics and combat tuning.' : '',
        createdBy: harnessUserId,
        createdAt: nowIso(-1200),
        updatedAt: nowIso(-60),
        projectIds: [],
      }));
      harnessContactsByWs.set(wsId, seeded);
    }
    return harnessContactsByWs.get(wsId);
  };

  const ensureProjectState = (wsId, projectId, projectName = 'Launch Roadmap') => {
    const key = `${wsId}:${projectId}`;
    if (!harnessProjectsState.has(key)) {
      const contacts = ensureWsContacts(wsId);
      const roles = [
        { contact: contacts[0], role: 'lead', roleLabel: 'Gameplay Lead', inChargeOf: 'Combat & movement feel', responsibilities: ['Hit feedback', 'Frame pacing'], online: true },
        { contact: contacts[1], role: 'owner', roleLabel: 'Design Owner', inChargeOf: 'HUD & design system', responsibilities: ['Navigation shell', 'Accessibility'], online: true },
        { contact: contacts[2], role: 'member', roleLabel: 'Release', inChargeOf: 'CI/CD & patch notes', responsibilities: ['Staging rollout'], online: false },
        { contact: contacts[4], role: 'member', roleLabel: 'Infra', inChargeOf: 'Realtime gateway', responsibilities: ['WebSocket scaling'], online: true },
        { contact: contacts[5], role: 'viewer', roleLabel: 'QA Lead', inChargeOf: 'Regression suite', responsibilities: ['Smoke checklist'], online: false },
      ];
      for (const r of roles) {
        if (!r.contact.projectIds.includes(projectId)) r.contact.projectIds.push(projectId);
      }
      const roomId = `room-${projectId}`;
      const state = {
        mode: 'local',
        currentUserId: harnessUserId,
        channel: {
          workspaceId: wsId,
          projectId,
          roomId,
          projectName,
          mainBotEnabled: true,
          kanbanSyncEnabled: true,
          createdBy: harnessUserId,
          createdAt: nowIso(-600),
          updatedAt: nowIso(-10),
          assignedLocalBotIds: ['bot-scout', 'bot-scribe'],
        },
        contacts: roles.map((r) => ({
          workspaceId: wsId,
          projectId,
          contactId: r.contact.id,
          role: r.role,
          roleLabel: r.roleLabel,
          inChargeOf: r.inChargeOf,
          responsibilities: r.responsibilities,
          favorite: r.contact.favorite,
          addedBy: harnessUserId,
          addedAt: nowIso(-500),
          updatedAt: nowIso(-30),
          contact: r.contact,
          userId: r.contact.userId,
          online: r.online,
          workspaceMember: Boolean(r.contact.userId),
        })),
        roomBots: [
          { botId: 'bot-scout', displayName: 'Scout', ownerId: harnessUserId, contributionId: 'contrib-scout', isMainBot: true, available: true, isLocal: true, assigned: true },
          { botId: 'bot-scribe', displayName: 'Scribe', ownerId: harnessUserId, contributionId: 'contrib-scribe', isMainBot: false, available: true, isLocal: true, assigned: true },
        ],
        mainBotId: 'bot-scout',
        messages: [
          {
            roomId,
            seq: 1,
            text: 'Welcome to the channel! @Aaron Phillips and @Alex Schleifer are leading the next milestone.',
            createdAt: nowIso(-180),
            author: { kind: 'user', userId: 'user-alex' },
            runId: null,
            messageKind: 'chat',
            reactions: [{ emoji: '🚀', userIds: ['user-aaron', harnessUserId] }],
          },
          {
            roomId,
            seq: 2,
            text: '@Scout can you summarize our open blockers for Friday?',
            createdAt: nowIso(-45),
            author: { kind: 'user', userId: 'user-aaron' },
            runId: 'run-1',
            messageKind: 'chat',
            reactions: [{ emoji: '👀', userIds: ['user-bradley'] }],
          },
          {
            roomId,
            seq: 3,
            text: 'Here is the quick summary:\n\n- **Realtime WS**: gateway scaling verified by `@Bradley Workman`\n- **Combat tuning**: awaiting final playtest sign-off\n- **Release checklist**: 2 QA items remaining',
            createdAt: nowIso(-44),
            author: { kind: 'bot', botId: 'bot-scout', ownerId: harnessUserId, displayName: 'Scout' },
            runId: 'run-1',
            messageKind: 'chat',
            reactions: [{ emoji: '✅', userIds: [harnessUserId, 'user-aaron'] }],
          },
          {
            roomId,
            seq: 4,
            text: 'Moved "Finalize hit-stop timing" to In Progress',
            createdAt: nowIso(-20),
            author: { kind: 'user', userId: 'user-aaron' },
            runId: null,
            messageKind: 'kanban',
            metadata: {
              viewId: `board-${projectId}`,
              rowId: 'task-hitstop',
              taskTitle: 'Finalize hit-stop timing',
              kind: 'status_changed',
              status: 'In Progress',
              assignees: [{ name: 'Aaron Phillips', email: 'aaron.phillips@activision.example' }],
            },
            reactions: [{ emoji: '🔥', userIds: ['user-alex'] }],
          },
          {
            roomId,
            seq: 5,
            text: 'Looks great — I will verify frame pacing after the next build!',
            createdAt: nowIso(-15),
            author: { kind: 'user', userId: 'user-corey' },
            runId: null,
            replyToSeq: 4,
            messageKind: 'chat',
            reactions: [],
          },
        ],
        hasMore: false,
        runs: [
          {
            id: 'run-1',
            workspaceId: wsId,
            roomId,
            ownerId: harnessUserId,
            requestedBy: 'user-aaron',
            botId: 'bot-scout',
            displayName: 'Scout',
            triggerSeq: 2,
            status: 'succeeded',
            progress: 100,
            createdAt: nowIso(-45),
            updatedAt: nowIso(-44),
          },
        ],
        members: [
          { userId: harnessUserId, name: 'You', email: 'you@studio.example' },
          { userId: 'user-aaron', name: 'Aaron Phillips', email: 'aaron.phillips@activision.example' },
          { userId: 'user-alex', name: 'Alex Schleifer', email: 'alex.schleifer@studio.example' },
          { userId: 'user-ben', name: 'Ben Francis', email: 'ben.francis@studio.example' },
          { userId: 'user-bradley', name: 'Bradley Workman', email: 'bradley.workman@studio.example' },
          { userId: 'user-corey', name: 'Corey Daniels', email: 'corey.daniels@studio.example' },
        ],
        localBots: harnessLocalBots,
      };
      harnessProjectsState.set(key, state);
    }
    return harnessProjectsState.get(key);
  };

  const nextSeq = (state) => state.messages.reduce((max, m) => Math.max(max, m.seq), 0) + 1;

  const hyperProjects = {
    listContacts: async (wsId, query = '') => {
      const q = query.trim().toLowerCase();
      return ensureWsContacts(wsId).filter((c) => !q || c.displayName.toLowerCase().includes(q) || c.email.toLowerCase().includes(q) || c.company.toLowerCase().includes(q));
    },
    createContact: async (wsId, input) => {
      const contacts = ensureWsContacts(wsId);
      const item = {
        id: `contact-${Date.now()}`,
        workspaceId: wsId,
        userId: null,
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
        favorite: Boolean(input.favorite),
        notes: input.notes ?? '',
        createdBy: harnessUserId,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        projectIds: [],
      };
      contacts.unshift(item);
      emitProjectEvent({ type: 'contacts_changed', workspaceId: wsId });
      return item;
    },
    updateContact: async (wsId, contactId, patch) => {
      const contacts = ensureWsContacts(wsId);
      const idx = contacts.findIndex((c) => c.id === contactId);
      if (idx === -1) throw new Error('Contact not found');
      contacts[idx] = { ...contacts[idx], ...patch, updatedAt: nowIso() };
      emitProjectEvent({ type: 'contacts_changed', workspaceId: wsId });
      return contacts[idx];
    },
    deleteContact: async (wsId, contactId) => {
      const contacts = ensureWsContacts(wsId);
      const idx = contacts.findIndex((c) => c.id === contactId);
      if (idx !== -1) contacts.splice(idx, 1);
      emitProjectEvent({ type: 'contacts_changed', workspaceId: wsId });
    },
    searchDirectory: async (wsId, query) => {
      const q = query.trim().toLowerCase();
      const existing = ensureWsContacts(wsId);
      return harnessDirectory
        .filter((d) => d.name.toLowerCase().includes(q) || d.email.toLowerCase().includes(q) || (d.company ?? '').toLowerCase().includes(q))
        .map((d) => ({
          ...d,
          existingContactId: existing.find((c) => c.email === d.email)?.id ?? null,
        }));
    },
    getProjectState: async (wsId, projectId, projectName) => {
      const state = ensureProjectState(wsId, projectId, projectName);
      if (projectName) state.channel.projectName = projectName;
      return structuredClone(state);
    },
    updateProjectSettings: async (wsId, projectId, patch) => {
      const state = ensureProjectState(wsId, projectId);
      state.channel = { ...state.channel, ...patch, updatedAt: nowIso() };
      if (patch.mainBotEnabled === false) {
        state.roomBots = state.roomBots.filter((b) => !b.isMainBot);
      } else if (patch.mainBotEnabled === true && !state.roomBots.some((b) => b.isMainBot)) {
        state.roomBots.unshift({ botId: 'bot-scout', displayName: 'Scout', ownerId: harnessUserId, contributionId: 'contrib-scout', isMainBot: true, available: true, isLocal: true, assigned: true });
      }
      emitProjectEvent({ type: 'project_channel_changed', workspaceId: wsId, projectId, roomId: state.channel.roomId });
      emitProjectEvent({ type: 'presence', workspaceId: wsId, roomId: state.channel.roomId, bots: structuredClone(state.roomBots) });
      return structuredClone(state.channel);
    },
    addProjectContact: async (wsId, projectId, input, projectName) => {
      const state = ensureProjectState(wsId, projectId, projectName);
      const contacts = ensureWsContacts(wsId);
      let contact = input.contactId ? contacts.find((c) => c.id === input.contactId) : null;
      if (!contact && input.contact) {
        contact = await hyperProjects.createContact(wsId, input.contact);
      }
      if (!contact) throw new Error('Contact not found');
      if (!contact.projectIds.includes(projectId)) contact.projectIds.push(projectId);
      const member = {
        workspaceId: wsId,
        projectId,
        contactId: contact.id,
        role: input.role ?? 'member',
        roleLabel: input.roleLabel ?? '',
        inChargeOf: input.inChargeOf ?? '',
        responsibilities: input.responsibilities ?? [],
        favorite: Boolean(input.favorite),
        addedBy: harnessUserId,
        addedAt: nowIso(),
        updatedAt: nowIso(),
        contact,
        userId: contact.userId,
        online: true,
        workspaceMember: Boolean(contact.userId),
      };
      state.contacts = [...state.contacts.filter((c) => c.contactId !== contact.id), member];
      emitProjectEvent({ type: 'project_contacts_changed', workspaceId: wsId, projectId, roomId: state.channel.roomId });
      emitProjectEvent({ type: 'project_membership_changed', workspaceId: wsId, projectId, roomId: state.channel.roomId, projectName: state.channel.projectName, action: 'added' });
      return { member: structuredClone(member), shareStatus: 'local' };
    },
    updateProjectContact: async (wsId, projectId, contactId, patch) => {
      const state = ensureProjectState(wsId, projectId);
      const idx = state.contacts.findIndex((c) => c.contactId === contactId);
      if (idx === -1) throw new Error('Project contact not found');
      state.contacts[idx] = {
        ...state.contacts[idx],
        ...patch,
        contact: patch.contact ? { ...state.contacts[idx].contact, ...patch.contact, updatedAt: nowIso() } : state.contacts[idx].contact,
        updatedAt: nowIso(),
      };
      emitProjectEvent({ type: 'project_contacts_changed', workspaceId: wsId, projectId, roomId: state.channel.roomId });
      return { member: structuredClone(state.contacts[idx]), shareStatus: 'local' };
    },
    removeProjectContact: async (wsId, projectId, contactId) => {
      const state = ensureProjectState(wsId, projectId);
      state.contacts = state.contacts.filter((c) => c.contactId !== contactId);
      emitProjectEvent({ type: 'project_contacts_changed', workspaceId: wsId, projectId, roomId: state.channel.roomId });
      emitProjectEvent({ type: 'project_membership_changed', workspaceId: wsId, projectId, roomId: state.channel.roomId, projectName: state.channel.projectName, action: 'removed' });
      return { shareStatus: 'local' };
    },
    assignProjectBot: async (wsId, projectId, botId, displayName) => {
      const state = ensureProjectState(wsId, projectId);
      const local = harnessLocalBots.find((b) => b.id === botId);
      const bot = {
        botId,
        displayName: displayName ?? local?.name ?? botId,
        ownerId: harnessUserId,
        contributionId: `contrib-${botId}`,
        isMainBot: Boolean(local?.isMainBot),
        available: true,
        isLocal: true,
        assigned: true,
      };
      state.roomBots = [...state.roomBots.filter((b) => b.botId !== botId), bot];
      emitProjectEvent({ type: 'presence', workspaceId: wsId, roomId: state.channel.roomId, bots: structuredClone(state.roomBots) });
      return structuredClone(state.roomBots);
    },
    revokeProjectBot: async (wsId, projectId, botIdOrContributionId) => {
      const state = ensureProjectState(wsId, projectId);
      state.roomBots = state.roomBots.filter((b) => b.botId !== botIdOrContributionId && b.contributionId !== botIdOrContributionId);
      emitProjectEvent({ type: 'presence', workspaceId: wsId, roomId: state.channel.roomId, bots: structuredClone(state.roomBots) });
      return structuredClone(state.roomBots);
    },
    loadEarlierMessages: async () => ({ messages: [], hasMore: false }),
    sendMessage: async (wsId, projectId, input) => {
      const state = ensureProjectState(wsId, projectId);
      const message = {
        roomId: state.channel.roomId,
        seq: nextSeq(state),
        text: input.text,
        createdAt: nowIso(),
        author: { kind: 'user', userId: harnessUserId },
        runId: null,
        clientRequestId: input.clientRequestId,
        replyToSeq: input.replyToSeq ?? null,
        messageKind: 'chat',
        reactions: [],
      };
      state.messages.push(message);
      emitProjectEvent({ type: 'message', workspaceId: wsId, projectId, roomId: state.channel.roomId, message: structuredClone(message) });
      let run = null;
      if (input.mentionBotId) {
        const bot = state.roomBots.find((b) => b.botId === input.mentionBotId);
        if (bot) {
          run = {
            id: `run-${Date.now()}`,
            workspaceId: wsId,
            roomId: state.channel.roomId,
            ownerId: harnessUserId,
            requestedBy: harnessUserId,
            botId: bot.botId,
            displayName: bot.displayName,
            triggerSeq: message.seq,
            status: 'running',
            progress: 40,
            createdAt: nowIso(),
            updatedAt: nowIso(),
          };
          state.runs.push(run);
          emitProjectEvent({ type: 'run_status', run: structuredClone(run) });
          setTimeout(() => {
            const done = { ...run, status: 'succeeded', progress: 100, updatedAt: nowIso() };
            state.runs = state.runs.map((r) => (r.id === run.id ? done : r));
            const reply = {
              roomId: state.channel.roomId,
              seq: nextSeq(state),
              text: `Got it! **${bot.displayName}** here (mock harness reply to: _${input.text}_).`,
              createdAt: nowIso(),
              author: { kind: 'bot', botId: bot.botId, ownerId: harnessUserId, displayName: bot.displayName },
              runId: run.id,
              replyToSeq: input.replyToSeq ?? null,
              messageKind: 'chat',
              reactions: [],
            };
            state.messages.push(reply);
            emitProjectEvent({ type: 'run_status', run: structuredClone(done) });
            emitProjectEvent({ type: 'message', workspaceId: wsId, projectId, roomId: state.channel.roomId, message: structuredClone(reply) });
          }, 600);
        }
      }
      return { message: structuredClone(message), run: run ? structuredClone(run) : null };
    },
    toggleReaction: async (wsId, projectId, seq, emoji) => {
      const state = ensureProjectState(wsId, projectId);
      const msg = state.messages.find((m) => m.seq === seq);
      if (!msg) return { seq, reactions: [] };
      const idx = msg.reactions.findIndex((r) => r.emoji === emoji);
      if (idx === -1) msg.reactions.push({ emoji, userIds: [harnessUserId] });
      else if (msg.reactions[idx].userIds.includes(harnessUserId)) {
        const nextUsers = msg.reactions[idx].userIds.filter((id) => id !== harnessUserId);
        if (nextUsers.length) msg.reactions[idx] = { emoji, userIds: nextUsers };
        else msg.reactions.splice(idx, 1);
      } else {
        msg.reactions[idx] = { emoji, userIds: [...msg.reactions[idx].userIds, harnessUserId] };
      }
      emitProjectEvent({ type: 'message_reaction_changed', workspaceId: wsId, roomId: state.channel.roomId, seq, reactions: structuredClone(msg.reactions) });
      return { seq, reactions: structuredClone(msg.reactions) };
    },
    sendTyping: async () => {},
    broadcastKanbanUpdate: async (wsId, projectId, input, projectName) => {
      const state = ensureProjectState(wsId, projectId, projectName);
      emitProjectEvent({
        type: 'project_kanban_updated',
        workspaceId: wsId,
        projectId,
        roomId: state.channel.roomId,
        viewId: input.viewId,
        rowId: input.rowId,
        taskTitle: input.taskTitle,
        kind: input.kind,
        status: input.status ?? null,
        assignees: input.assignees,
        actorUserId: harnessUserId,
        updatedAt: nowIso(),
      });
      let message = null;
      if (input.postToChat && state.channel.kanbanSyncEnabled) {
        message = {
          roomId: state.channel.roomId,
          seq: nextSeq(state),
          text: `${input.taskTitle}${input.status ? ` → ${input.status}` : ''}`,
          createdAt: nowIso(),
          author: { kind: 'user', userId: harnessUserId },
          runId: null,
          clientRequestId: input.clientRequestId,
          messageKind: 'kanban',
          metadata: {
            viewId: input.viewId,
            rowId: input.rowId,
            taskTitle: input.taskTitle,
            kind: input.kind,
            status: input.status ?? null,
            assignees: input.assignees,
          },
          reactions: [],
        };
        state.messages.push(message);
        emitProjectEvent({ type: 'message', workspaceId: wsId, projectId, roomId: state.channel.roomId, message: structuredClone(message) });
      }
      return { ok: true, message: message ? structuredClone(message) : null };
    },
    subscribeProject: async () => {},
    unsubscribeProject: async () => {},
    onEvent: (listener) => {
      projectListeners.add(listener);
      return () => projectListeners.delete(listener);
    },
  };

  const aiState = { backend: 'mmems-personal', phase: 'idle', ready: false, problem: 'unsupported', checks: [], autoStart: false, checkedAt: null };
  const hyperBots = new Proxy({
    onEvent: () => () => {},
    listProjectFolders: async () => ({ ok: true, value: [] }),
    listProjectFiles: async () => ({ ok: true, value: [] }),
    open: async () => ({ ok: true, value: { settings: { bots: [] }, rooms: [], messages: [], runs: [], approvals: [] } }),
    decide: async () => ({ ok: true, value: null }),
    decideApproval: async () => ({ ok: true, value: null }),
  }, { get: (target, name) => (name in target ? target[name] : fallback('hyperBots')[name]) });
  const hyperCloud = new Proxy({
    onEvent: () => () => {},
    approvals: async () => [],
    act: async (input) => {
      if (input?.type === 'context') return { userId: null, status: 'offline', workspaces: [] };
      return null;
    },
  }, { get: (target, name) => (name in target ? target[name] : fallback('hyperCloud')[name]) });
  const api = {
    hyperProjects,
    hyperBots,
    hyperCloud,
    outlook: new Proxy({
      status: async () => ({ ok: true, value: { available: false, userName: '', email: '', reason: 'Outlook requires the desktop app.' } }),
      presence: async () => ({ ok: true, value: { installed: false, running: false, connected: false } }),
      onPresence: () => () => {},
      people: {
        search: async ({ query = '', limit = 20 } = {}) => {
          const q = query.trim().toLowerCase();
          const value = harnessDirectory
            .filter((d) => !q || d.name.toLowerCase().includes(q) || d.email.toLowerCase().includes(q) || (d.company ?? '').toLowerCase().includes(q))
            .slice(0, limit)
            .map((d) => ({
              name: d.name,
              email: d.email,
              title: d.jobTitle ?? '',
              department: d.department ?? '',
              phone: d.workPhone ?? '',
              office: d.office ?? '',
              company: d.company ?? '',
              source: d.source === 'outlook' ? 'outlook' : 'ad',
            }));
          return { ok: true, value };
        },
        lookup: async ({ email = '' } = {}) => {
          const d = harnessDirectory.find((entry) => entry.email.toLowerCase() === email.toLowerCase());
          if (!d) return { ok: true, value: null };
          return {
            ok: true,
            value: {
              name: d.name,
              email: d.email,
              title: d.jobTitle ?? '',
              department: d.department ?? '',
              phone: d.workPhone ?? '',
              office: d.office ?? '',
              company: d.company ?? '',
              source: d.source === 'outlook' ? 'outlook' : 'ad',
            },
          };
        },
      },
    }, { get: (target, name) => name in target ? target[name] : fallback('outlook')[name] }),
    // Native service subscriptions must return a disposer; the browser harness has no AI service.
    desktop: {
      getSettings: async () => ({
        autoStart: true,
        closeToTray: true,
        autoStartSupported: false,
        autoStartApplied: false,
        hotkey: 'Ctrl+Alt+Space',
        hotkeyRegistered: false,
        hotkeyError: 'Global shortcuts require the desktop app.',
      }),
      setSettings: async (patch = {}) => ({
        autoStart: patch.autoStart ?? true,
        closeToTray: patch.closeToTray ?? true,
        autoStartSupported: false,
        autoStartApplied: false,
        hotkey: 'Ctrl+Alt+Space',
        hotkeyRegistered: false,
        hotkeyError: 'Global shortcuts require the desktop app.',
      }),
      resizeOverlay: async () => {},
      hideOverlay: async () => {},
      openMain: async () => {},
      onOverlayEvent: () => () => {},
      onMainEvent: () => () => {},
    },
    assistant: {
      parseCommand: async (input) => ({
        rawText: input?.text ?? '',
        cleanedCommand: input?.text ?? '',
        normalizedText: input?.text ?? '',
        canonicalText: input?.text ?? '',
        language: 'en',
        intent: 'general',
        resolvedBot: null,
        targetRoomId: null,
        availableBots: [],
        people: [],
        missingTools: [],
        requiresConfirmation: true,
        warnings: ['Voice assistant requires the desktop app.'],
        signedIn: false,
      }),
      searchPeople: async () => [],
      dispatch: async () => ({ ok: false, error: 'Voice assistant requires the desktop app.' }),
      decideApproval: async () => ({ ok: false, error: 'Voice assistant requires the desktop app.' }),
      listBots: async () => [],
    },
    // Native reminders need the main process; the renderer skips them when this is null.
    reminders: null,
    // The browser harness cannot install releases; report an idle updater.
    updates: {
      getState: async () => ({ currentVersion: '0.0.0-harness', status: 'idle', release: null, error: null, progress: null, canInstall: false, releaseUri: 'https://github.com/NaveDanan/HyperTask' }),
      onState: () => () => {},
      check: async () => ({ currentVersion: '0.0.0-harness', status: 'current', release: null, error: null, progress: null, canInstall: false, releaseUri: 'https://github.com/NaveDanan/HyperTask' }),
    },
    hyperOpenBot: {
      service: { state: async () => aiState, run: async () => aiState, configure: async () => aiState, onState: () => () => {} },
      onNativeDestination: () => () => {}, onChunk: () => () => {}, onSocket: () => () => {},
      cancel() {}, socketClose() {}, socketSend() {},
      start: async () => { throw new Error('AI transport is unavailable in the web harness'); },
      socketOpen: async () => { throw new Error('AI transport is unavailable in the web harness'); },
    },
    core: {
      init: (config) => rpc('core.init', config),
      request: (event, payload) => rpc('core.request', event, payload),
      log: (level, message) => void rpc('core.log', level, message),
      onNotification: (listener) => on(listeners.notification, listener),
      onPortMessage: (listener) => on(listeners.port, listener),
      onExit: (listener) => on(listeners.coreExit, listener),
    },
    app: Object.assign(fallback('app'), {
      relaunch: () => location.reload(),
      setZoomFactor: (factor) => (document.body.style.zoom = String(factor)),
      registerDeepLinkScheme: () => {},
      onDeepLink: () => () => {},
    }),
    clipboard: { writeText: (text) => void navigator.clipboard?.writeText(text).catch(() => {}), readText: async () => '' },
    window: {
      minimize() {},
      toggleMaximize() {},
      close() {},
      isMaximized: async () => false,
      onMaximizedChange: (listener) => on(listeners.maximized, listener),
      setFullScreen() {},
    },
    // Rejects like the IPC call so callers see network failures.
    net: { request: (options) => rpc('net.request', options) },
    shell: { openExternal: async () => {}, openPath: async () => '', showItemInFolder() {} },
    dialog: { pickDirectory: async () => null, pickFiles: async () => [], saveFile: async () => null },
  };
  window.hypertask = new Proxy(api, { get: (target, name) => (name in target ? target[name] : fallback(String(name))) });
})();
