import { expect, it } from 'vitest';
import { hyperBotsEditCanonical, hyperBotsSameEdit } from './HyperBotMessageEdit';
import { hyperBotSafeChatCredential } from './HyperBotSecrets';
import { hyperBotCreateGroup, hyperBotsWithDirectRooms, HYPER_BOTS_DEFAULT_SETTINGS } from './HyperBots';

const reminder = '\n\n(Please use a secure vault card if you need the removed credential.)';

it('adds the vault reminder once, also to text that already carries it', () => {
  const once = hyperBotSafeChatCredential('Log in, password: hunter22');
  expect(once).toBe('Log in, [credential removed]' + reminder);
  expect(hyperBotSafeChatCredential(once)).toBe(once);
  expect(hyperBotSafeChatCredential('Log in, password: other-secret' + reminder)).toBe(once);
  // Text that carries the reminder still fits the prompt limit after the credential is replaced.
  const full = 'x'.repeat(20000 - reminder.length - ' password: a'.length) + reminder + ' password: a';
  expect(hyperBotSafeChatCredential(full).length).toBeLessThanOrEqual(20000);
});

it('compares edits as the bots receive them', () => {
  const sent = 'Ask @[Dana Levi](mailto:Dana.Levi@Example.com) about it, [credential removed]' + reminder;
  // Trailing spaces, an email's casing in a mention, another credential in place of the removed one.
  expect(hyperBotsSameEdit(sent, `${sent}  \n`)).toBe(true);
  expect(hyperBotsSameEdit(sent, 'Ask @[Dana Levi](mailto:dana.levi@example.com) about it, [credential removed]' + reminder)).toBe(true);
  expect(hyperBotsSameEdit(sent, 'Ask @[Dana Levi](mailto:Dana.Levi@Example.com) about it, password: other-secret' + reminder)).toBe(true);
  expect(hyperBotsEditCanonical(sent, true)).toContain('@Dana Levi <dana.levi@example.com>');
  // Real changes, and mentions inside code (sent as written), still count.
  expect(hyperBotsSameEdit(sent, sent + ' today')).toBe(false);
  expect(hyperBotsSameEdit(sent, 'Ask @[Dana Cohen](mailto:dana.levi@example.com) about it, [credential removed]' + reminder)).toBe(false);
  expect(hyperBotsSameEdit('```\n@[D](mailto:D@x.com)\n```', '```\n@[D](mailto:d@x.com)\n```')).toBe(false);
  // Leading spaces decide whether a line opens a code block, and so whether the mention inside it routes.
  expect(hyperBotsSameEdit('    ```\n@scout check\n```', '```\n@scout check\n```')).toBe(false);
  expect(hyperBotsSameEdit(' hi', 'hi')).toBe(false);
  // Without the vault scrub, a different credential is a different message.
  expect(hyperBotsSameEdit('password: a1', 'password: b2', false)).toBe(false);
});

it('never gives a new group the ID of an earlier room', () => {
  const settings = hyperBotsWithDirectRooms({ ...structuredClone(HYPER_BOTS_DEFAULT_SETTINGS), rooms: [] });
  expect(hyperBotCreateGroup(settings, 'Ops', ['scout', 'scribe']).room.id).toBe('ops');
  expect(hyperBotCreateGroup(settings, 'Ops', ['scout', 'scribe'], 'Ops', ['ops']).room.id).toBe('ops-2');
  expect(hyperBotCreateGroup(settings, 'Ops', ['scout', 'scribe'], 'Ops', ['ops', 'ops-2']).room.id).toBe('ops-3');
});
