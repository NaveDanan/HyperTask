import { expect, it } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS, hyperBotsToolPolicy, hyperBotsWithDirectRooms, hyperBotsWithProjectTools, HYPER_BOTS_TOOLS } from './HyperBots';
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
  expect(migrated.bots[0]!.tools).toEqual(['hypertask_search_tasks', 'hypertask_create_project', 'hypertask_list_project_members', 'hypertask_share_project']);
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
