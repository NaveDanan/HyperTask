import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as Effect from 'effect/Effect';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import { expect, it } from 'vitest';
import { layer, VoiceSettingsService } from './VoiceSettings';

it('saves learned names atomically per account in existing settings and removes a normalized phrase', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'hypertask-name-aliases-'));
  const file = path.join(directory, 'settings.json');
  const first = ManagedRuntime.make(layer(file));
  const reopened = ManagedRuntime.make(layer(file));
  try {
    await fs.writeFile(file, JSON.stringify({ speechTranslateToEnglish: true }));
    const service = await first.runPromise(Effect.gen(function* () { return yield* VoiceSettingsService; }));
    const nave = { spokenName: 'נווה דנן', name: 'Danan Nave', email: 'nave@example.com', source: 'ad' as const };
    const cohen = { spokenName: 'דוד כהן', name: 'David Cohen', email: 'david@example.com', source: 'outlook' as const };
    await Promise.all([
      first.runPromise(service.changeNameAlias('account-a', nave.spokenName, nave)),
      first.runPromise(service.changeNameAlias('account-a', cohen.spokenName, cohen)),
      first.runPromise(service.changeNameAlias('account-b', nave.spokenName, { ...nave, email: 'another@example.com' })),
    ]);
    const otherService = await reopened.runPromise(Effect.gen(function* () { return yield* VoiceSettingsService; }));
    expect(await reopened.runPromise(otherService.listNameAliases('account-a'))).toEqual([cohen, nave]);
    expect(await reopened.runPromise(otherService.listNameAliases('account-b'))).toMatchObject([{ email: 'another@example.com' }]);
    expect(await reopened.runPromise(otherService.changeNameAlias('account-a', 'נְווה   דנן'))).toEqual([cohen]);
    expect(await reopened.runPromise(otherService.listNameAliases('missing'))).toEqual([]);
  } finally {
    await first.dispose();
    await reopened.dispose();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
