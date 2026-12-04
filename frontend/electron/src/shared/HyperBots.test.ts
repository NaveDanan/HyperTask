import { expect, it } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, HYPER_BOTS_MAIL_ORGANIZE_TOOLS, HYPER_BOTS_PERMISSION_LEVELS, HYPER_BOTS_PERSONAL_TOOLS, HYPER_BOTS_PROJECT_SETUP_TOOLS, hyperBotsToolPolicy, hyperBotsUpgraded, hyperBotsWithDirectRooms, hyperBotsWithMailOrganizing, hyperBotsWithProjectCreation, hyperBotsWithProjectTools, HYPER_BOTS_TOOLS } from './HyperBots';
it('migrates legacy rooms to groups and appends exactly one direct room per bot without mutation', () => {
  const settings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS);
  delete settings.rooms[0]!.kind;
  const next = hyperBotsWithDirectRooms(settings);
  expect(settings.rooms).toHaveLength(1);
  expect(settings.rooms[0]!.kind).toBeUndefined();
  expect(next.rooms).toEqual([{ ...settings.rooms[0], kind: 'group' }, { id: 'dm-scout', name: 'Scout', kind: 'direct', botIds: ['scout'] }, { id: 'dm-scribe', name: 'Scribe', kind: 'direct', botIds: ['scribe'] }]);
  expect(hyperBotsWithDirectRooms(next)).toEqual(next);
  expect(hyperBotsWithDirectRooms(settings)).toEqual(next);
});
it('keeps existing direct rooms and deterministically resolves truncated IDs and collisions', () => {
  const settings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS);
  settings.bots[0]!.id = 'a'.repeat(32); settings.rooms = [{ id: ('dm-' + 'a'.repeat(32)).slice(0, 32), name: 'Collision', botIds: [], kind: 'group' }, { id: 'custom', name: 'Existing', kind: 'direct', botIds: ['scribe'] }];
  const first = hyperBotsWithDirectRooms(settings);
  const direct = first.rooms.find(room => room.botIds[0] === settings.bots[0]!.id)!;
  expect(direct.id).toBe('dm-' + 'a'.repeat(27) + '-2');
  expect(direct.id).toHaveLength(32);
  expect(first.rooms.find(room => room.id === 'custom')).toEqual(settings.rooms[1]);
  expect(hyperBotsWithDirectRooms(settings)).toEqual(first);
  expect(hyperBotsWithDirectRooms(first)).toEqual(first);
});
it('allocates successive collision suffixes without changing group IDs', () => {
  const settings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS);
  settings.rooms.push({ id: 'dm-scout', name: 'One', botIds: [] }, { id: 'dm-scout-2', name: 'Two', botIds: [] });
  expect(hyperBotsWithDirectRooms(settings).rooms.at(-2)?.id).toBe('dm-scout-3');
});
it('offers directory search on Scout and asks for approval by default', () => {
  const scout = HYPER_BOTS_DEFAULT_SETTINGS.bots.find(b => b.id === 'scout')!;
  expect(scout.tools).toEqual(expect.arrayContaining(['outlook_search_people', 'outlook_create_event', 'outlook_send_message']));
  expect(HYPER_BOTS_DEFAULT_SETTINGS.policy.outlook_search_people).toBe('ask');
});

it('registers project creation/sharing with delivery and upgrades existing project-enabled Scout only once', () => {
  expect(HYPER_BOTS_TOOLS.hypertask_create_project.access).toBe('write');
  expect(HYPER_BOTS_TOOLS.hypertask_list_project_members.access).toBe('read');
  expect(HYPER_BOTS_TOOLS.hypertask_share_project).toMatchObject({ access: 'write', delivery: true, group: 'hypertask-projects' });
  const old = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS); delete old.projectSharingVersion;
  old.bots[0]!.tools = ['hypertask_search_tasks'];
  old.permissionLevel = 'full';
  const migrated = hyperBotsWithProjectTools(old);
  expect(hyperBotsToolPolicy(migrated, migrated.bots[0]!, 'hypertask_create_project')).toBe('ask');
  expect(migrated.bots[0]!.tools).toEqual(['hypertask_search_tasks']);
  migrated.bots[0]!.tools = ['hypertask_search_tasks'];
  expect(hyperBotsWithProjectTools(migrated)).toEqual(migrated);
  old.bots[0]!.tools = ['outlook_list_events'];
  expect(hyperBotsWithProjectTools(old).bots[0]!.tools).toEqual(['outlook_list_events']);
});

it('requires per-tool opt-in for new project writes even at Full access', () => {
  const settings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS);
  const scout = settings.bots[0]!;
  const writes = [
    'hypertask_create_project', 'hypertask_create_project_view', 'hypertask_move_task',
    'hypertask_create_event', 'hypertask_update_event', 'hypertask_move_event',
  ] as const;
  for (const tool of writes) {
    expect(scout.tools).toContain(tool);
    expect(hyperBotsToolPolicy(settings, scout, tool)).toBe('ask');
  }
  scout.permissionLevel = 'full';
  for (const tool of writes) expect(hyperBotsToolPolicy(settings, scout, tool)).toBe('ask');
  scout.toolPolicies = { hypertask_move_task: 'allow' };
  expect(hyperBotsToolPolicy(settings, scout, 'hypertask_move_task')).toBe('allow');
  expect(hyperBotsToolPolicy(settings, scout, 'hypertask_create_task')).toBe('allow');
});

it('gives every bot of an older settings file project setup once, asking before each change even at Full', () => {
  const old = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS); delete old.projectCreationVersion;
  old.permissionLevel = 'full';
  old.bots = [{ ...old.bots[0]!, tools: ['hypertask_search_tasks', 'hypertask_list_projects'] }, { ...old.bots[1]!, tools: ['jira_create_issue'], toolPolicies: { hypertask_create_project_view: 'allow' } }];
  const migrated = hyperBotsWithProjectCreation(old);
  expect(migrated.projectCreationVersion).toBe(1);
  expect(migrated.bots[0]!.tools).toEqual(['hypertask_search_tasks', 'hypertask_list_projects', ...HYPER_BOTS_PROJECT_SETUP_TOOLS.filter(tool => tool !== 'hypertask_list_projects')]);
  expect(migrated.bots[1]!.tools).toEqual(['jira_create_issue', ...HYPER_BOTS_PROJECT_SETUP_TOOLS]);
  for (const bot of migrated.bots) for (const tool of HYPER_BOTS_PROJECT_SETUP_TOOLS) {
    if (HYPER_BOTS_TOOLS[tool].access === 'write' && bot.toolPolicies?.[tool] !== 'allow') expect(hyperBotsToolPolicy(migrated, bot, tool)).toBe('ask');
  }
  // An owner's own choice for a tool stays.
  expect(migrated.bots[1]!.toolPolicies?.hypertask_create_project_view).toBe('allow');
  expect(old.bots[0]!.tools).toEqual(['hypertask_search_tasks', 'hypertask_list_projects']);
  // Only once: tools the owner turns off afterwards stay off, and new installs already have it.
  const trimmed = { ...migrated, bots: migrated.bots.map(bot => ({ ...bot, tools: ['jira_create_issue' as const] })) };
  expect(hyperBotsWithProjectCreation(trimmed)).toBe(trimmed);
  expect(hyperBotsWithProjectCreation(HYPER_BOTS_DEFAULT_SETTINGS)).toBe(HYPER_BOTS_DEFAULT_SETTINGS);
  // A new install's bots can all set up projects too.
  for (const bot of HYPER_BOTS_DEFAULT_SETTINGS.bots) expect(bot.tools).toEqual(expect.arrayContaining([...HYPER_BOTS_PROJECT_SETUP_TOOLS]));
});

it('gives every bot of an older settings file the mail organizing tools once, each asking, reads included, and keeps the owner choices', () => {
  const old = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS); delete old.mailOrganizeVersion;
  old.permissionLevel = 'elevated';
  old.bots = [{ ...old.bots[0]!, tools: ['outlook_list_messages', 'outlook_send_message'], toolPolicies: { outlook_list_messages: 'allow' } },
    { ...old.bots[1]!, tools: ['jira_create_issue'], toolPolicies: { outlook_move_messages: 'allow' } }];
  const before = structuredClone(old);
  const migrated = hyperBotsWithMailOrganizing(old);
  expect(migrated.mailOrganizeVersion).toBe(1);
  expect(old).toEqual(before);
  expect(migrated.bots[0]!.tools).toEqual(['outlook_list_messages', 'outlook_send_message', ...HYPER_BOTS_MAIL_ORGANIZE_TOOLS.filter(tool => tool !== 'outlook_list_messages')]);
  expect(migrated.bots[1]!.tools).toEqual(['jira_create_issue', ...HYPER_BOTS_MAIL_ORGANIZE_TOOLS]);
  // Every added tool asks, the mail reads too: at Elevated they would otherwise run without asking.
  expect(hyperBotsToolPolicy(old, { ...old.bots[1]!, tools: [...HYPER_BOTS_MAIL_ORGANIZE_TOOLS] }, 'outlook_list_mail_folders')).toBe('allow');
  for (const tool of HYPER_BOTS_MAIL_ORGANIZE_TOOLS.filter(tool => tool !== 'outlook_list_messages')) expect(migrated.bots[0]!.toolPolicies?.[tool]).toBe('ask');
  for (const tool of HYPER_BOTS_MAIL_ORGANIZE_TOOLS.filter(tool => tool !== 'outlook_move_messages')) expect(hyperBotsToolPolicy(migrated, migrated.bots[1]!, tool)).toBe('ask');
  // The owner's own choices stay: a tool the bot had keeps its Allow, and a choice made for a tool before it was added stays.
  expect(hyperBotsToolPolicy(migrated, migrated.bots[0]!, 'outlook_list_messages')).toBe('allow');
  expect(migrated.bots[1]!.toolPolicies?.outlook_move_messages).toBe('allow');
  // Only once: tools the owner turns off afterwards stay off, and choices made later stay.
  const trimmed = { ...migrated, bots: migrated.bots.map(bot => ({ ...bot, tools: ['jira_create_issue' as const], toolPolicies: { outlook_list_mail_folders: 'allow' as const } })) };
  expect(hyperBotsWithMailOrganizing(trimmed)).toBe(trimmed);
  // New installs already have it: their settings stay as they are, and the personal tool set holds every organizing tool.
  expect(hyperBotsWithMailOrganizing(HYPER_BOTS_DEFAULT_SETTINGS)).toBe(HYPER_BOTS_DEFAULT_SETTINGS);
  expect(HYPER_BOTS_PERSONAL_TOOLS).toEqual(expect.arrayContaining([...HYPER_BOTS_MAIL_ORGANIZE_TOOLS]));
  for (const bot of HYPER_BOTS_DEFAULT_SETTINGS.bots) expect(bot.tools).toEqual(expect.arrayContaining([...HYPER_BOTS_MAIL_ORGANIZE_TOOLS]));
  for (const tool of HYPER_BOTS_MAIL_ORGANIZE_TOOLS) expect(HYPER_BOTS_TOOLS[tool].group).toBe('outlook-mail');
});

it('asks before every mail organizing write at every permission level, Full included, unless the owner allows that tool', () => {
  const writes = ['outlook_move_messages', 'outlook_create_mail_folder', 'outlook_update_messages'] as const;
  const settings = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS);
  for (const level of HYPER_BOTS_PERMISSION_LEVELS) {
    const bot = { ...settings.bots[0]!, permissionLevel: level };
    for (const tool of writes) {
      expect(HYPER_BOTS_TOOLS[tool].requiresExplicitAllow).toBe(true);
      expect(hyperBotsToolPolicy(settings, bot, tool)).toBe('ask');
      // The Bot settings Ask switch still sets Allow for the tool, and that choice is honored.
      expect(hyperBotsToolPolicy(settings, { ...bot, toolPolicies: { [tool]: 'allow' } }, tool)).toBe('allow');
    }
  }
});

it('keeps an older owner\'s legacy read Allow when the mail upgrade adds that read to a bot', () => {
  const old = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS); delete old.mailOrganizeVersion; delete old.permissionLevel;
  old.policy = { ...old.policy, outlook_read_message: 'allow' };
  old.bots = [{ ...old.bots[0]!, tools: ['outlook_list_events'] }, { ...old.bots[1]!, permissionLevel: 'supervised', tools: ['jira_create_issue'] }];
  expect(hyperBotsToolPolicy(old, { ...old.bots[0]!, tools: ['outlook_read_message'] }, 'outlook_read_message')).toBe('allow');
  const migrated = hyperBotsWithMailOrganizing(old);
  // The legacy global choice is in effect for the first bot (no permission level): no per-bot Ask overrides it.
  expect(migrated.bots[0]!.toolPolicies?.outlook_read_message).toBeUndefined();
  expect(hyperBotsToolPolicy(migrated, migrated.bots[0]!, 'outlook_read_message')).toBe('allow');
  // Reads the owner never allowed still ask, as do writes.
  expect(migrated.bots[0]!.toolPolicies?.outlook_list_messages).toBe('ask');
  expect(hyperBotsToolPolicy(migrated, migrated.bots[0]!, 'outlook_move_messages')).toBe('ask');
  // A bot with its own permission level does not follow the legacy policy, so the read asks there.
  expect(migrated.bots[1]!.toolPolicies?.outlook_read_message).toBe('ask');
});

it('runs the mail upgrade after the Outlook removal upgrade, so mail reading it adds never earns "Delete mail"', () => {
  const old = structuredClone(HYPER_BOTS_DEFAULT_SETTINGS); delete old.mailOrganizeVersion; delete old.outlookRemovalVersion;
  old.bots = [{ ...old.bots[0]!, tools: ['outlook_send_message'] }, old.bots[1]!];
  const scout = hyperBotsUpgraded(old).bots.find(bot => bot.id === 'scout')!;
  expect(scout.tools).toEqual(expect.arrayContaining([...HYPER_BOTS_MAIL_ORGANIZE_TOOLS]));
  expect(scout.tools).not.toContain('outlook_delete_message');
  // A bot that could already list and send mail still gains it, as before.
  old.bots = [{ ...old.bots[0]!, tools: ['outlook_list_messages', 'outlook_send_message'] }, old.bots[1]!];
  expect(hyperBotsUpgraded(old).bots.find(bot => bot.id === 'scout')!.tools).toContain('outlook_delete_message');
});
