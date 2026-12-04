import { describe, expect, it, vi } from 'vitest';
import type { HyperBotsCoreHost } from './HyperBotsCoreHost';
import { hyperBotsCoreDesktopTools } from './HyperBotsCoreDesktop';
import { hyperCoreExec, hyperCoreFake, hyperCoreRefusal as refusal } from './HyperBotsCoreHost.test-support';
import { HyperOutlookLost } from './HyperOutlookBridge';

const EVENT_ID = '00000000A1B2C3D4E5F6|2026-12-05T09:00:00.000Z';
const person = { name: 'Dana Levi', email: 'dana@example.com', title: 'PM', department: 'Product', phone: '', office: 'TLV', company: 'Acme', source: 'ad' as const };

async function fixture(host: HyperBotsCoreHost = {}) {
  const core = await hyperCoreFake(() => undefined);
  const presence = { installed: true, running: true, connected: true };
  const outlook = { request: vi.fn(async (op: string, args: unknown) => op === 'people.lookup' ? ((args as { email: string }).email === person.email ? person : null) : undefined), presence: () => presence };
  const voice = {
    status: vi.fn(async () => ({ supported: true as const, state: 'ready' as const, modelId: 'base', model: 'Whisper base', size: 1, supportsStreaming: true, supportsTranslation: false,
      acceleration: 'auto' as const, benchmarkTier: 'cpu' as const, modelUnloadTimeout: 'never' as never, gpuDevices: [] })),
    models: vi.fn(async () => ({ models: [{ id: 'base', name: 'Whisper base', description: '', size: 150 * 1_048_576, languages: ['en', 'he'], accuracy: 1, speed: 1,
      recommended: true, supportsStreaming: true, supportsLanguageDetection: true, supportsTranslation: false, active: true, state: 'installed' as const }] })),
  };
  const tools = hyperBotsCoreDesktopTools({ request: core.request, userKey: core.userKey, host: { outlook: outlook as never, voice: voice as never, ...host } });
  return { presence, outlook, voice, ...hyperCoreExec(tools) };
}

describe('desktop core tools', () => {
  it('looks up a person by exact email', async () => {
    const { exec, outlook, tool } = await fixture();
    expect((await exec('hypertask_lookup_person', { email: 'dana@example.com' })).result).toEqual({
      found: true, name: 'Dana Levi', email: 'dana@example.com', title: 'PM', department: 'Product', office: 'TLV', company: 'Acme', source: 'ad' });
    expect(outlook.request).toHaveBeenCalledWith('people.lookup', { email: 'dana@example.com' });
    expect((await exec('hypertask_lookup_person', { email: 'Nobody@Example.com' })).result).toEqual({ email: 'nobody@example.com', found: false });
    expect(() => tool('hypertask_lookup_person').parse({ email: 'dana' })).toThrow();
    expect(tool('hypertask_lookup_person').summarize({ email: 'dana@example.com' })).toBe('Look up dana@example.com');
  });

  it('reports Outlook presence and opens an event only when Outlook is connected', async () => {
    const { exec, presence, outlook, tool } = await fixture();
    expect((await exec('hypertask_outlook_status', {})).result).toEqual({ installed: true, running: true, connected: true });
    await exec('hypertask_outlook_open_event', { eventId: EVENT_ID });
    expect(outlook.request).toHaveBeenCalledWith('open', { id: EVENT_ID });
    Object.assign(presence, { running: false, connected: false });
    expect((await exec('hypertask_outlook_status', {})).result).toMatchObject({ connected: false, note: expect.stringMatching(/closed/) });
    await refusal(exec('hypertask_outlook_open_event', { eventId: EVENT_ID }), /not connected/);
    expect(() => tool('hypertask_outlook_open_event').parse({ eventId: '../etc' })).toThrow();
  });

  it('turns an Outlook failure into a short refusal', async () => {
    const { exec, outlook } = await fixture();
    outlook.request.mockRejectedValueOnce(new HyperOutlookLost('Outlook timed out.'));
    await refusal(exec('hypertask_lookup_person', { email: 'dana@example.com' }), /Outlook timed out/);
  });

  it('reads Hyper Voice status and models without downloading anything', async () => {
    const { exec, voice } = await fixture();
    expect((await exec('hypertask_voice_status', {})).result).toEqual({
      supported: true, state: 'ready', activeModel: { id: 'base', name: 'Whisper base' }, acceleration: 'auto', streaming: true, gpus: 0,
      models: [{ id: 'base', name: 'Whisper base', state: 'installed', active: true, recommended: true, sizeMB: 150, languages: ['en', 'he'], streaming: true }] });
    voice.models.mockClear();
    expect((await exec('hypertask_voice_status', { includeModels: false })).result).not.toHaveProperty('models');
    expect(voice.models).not.toHaveBeenCalled();
  });

  it('refuses when Outlook or Hyper Voice is not available', async () => {
    const core = await hyperCoreFake(() => undefined);
    const { exec } = hyperCoreExec(hyperBotsCoreDesktopTools({ request: core.request, userKey: core.userKey }));
    await refusal(exec('hypertask_outlook_status', {}), /Outlook is not available/);
    await refusal(exec('hypertask_voice_status', {}), /Hyper Voice is not available/);
  });
});
