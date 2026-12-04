import { z } from 'zod';
import type { EnvironmentSpeechModel } from '@shared/hyper-voice/speech';
import {
  hyperBotsCoreEvents, hyperBotsCoreFingerprint, hyperBotsCoreTool, hyperBotsCoreVerify, hyperBotsCoreWorkspaceBinding,
  type HyperBotsCoreContext, type HyperBotsCoreFactory,
} from './HyperBotsCoreKit';
import { HyperBotsToolError } from './HyperBotsRuntime';

// Core domain "people, Outlook & Hyper Voice status" (catalog: src/shared/HyperBotsCoreDesktop.ts). Read only:
// - an exact person lookup by email, through the same Outlook bridge op as the people picker ('people.lookup': the
//   company directory first, then Outlook contacts and the address book);
// - Outlook's presence as the Outlook notice shows it, and opening a calendar event in Outlook ('open');
// - Hyper Voice's local speech status and models, as Settings → Voice shows them. Nothing here records audio,
//   downloads or removes models, or reads cloud speech keys.

const email = z.email().max(320).describe('The person’s exact email address.');
const eventId = z.string().max(2048).regex(/^[A-Fa-f0-9]+(?:\|\d{4}-\d{2}-\d{2}T[\d:.]+Z)?$/, 'Use an event ID from outlook_list_events.').describe('Outlook event ID from outlook_list_events.');
const voiceArgs = z.strictObject({ includeModels: z.boolean().optional().describe('Also list the speech models (default true).') });
const clip = (text: string, max = 200) => text.length > max ? text.slice(0, max) + '…' : text;
const failure = (error: unknown, fallback: string) => {
  if (error instanceof HyperBotsToolError) return error;
  const message = error instanceof Error && error.message && error.message.length < 300 ? error.message : fallback;
  return new HyperBotsToolError('refused', message);
};
const modelOut = (model: EnvironmentSpeechModel) => ({
  id: model.id, name: clip(model.name, 120), state: model.state, ...(model.active && { active: true }), ...(model.recommended && { recommended: true }),
  sizeMB: Math.round(model.size / 1_048_576), languages: model.languages.slice(0, 20), streaming: model.supportsStreaming, ...(model.bundled && { bundled: true }),
});

export const hyperBotsCoreDesktopTools: HyperBotsCoreFactory = (context: HyperBotsCoreContext) => {
  const readScope = async (signal: AbortSignal, approved?: string | null) => {
    const workspaceId = await hyperBotsCoreEvents(context, signal).pin();
    hyperBotsCoreVerify(approved, hyperBotsCoreFingerprint([context.userKey, workspaceId]));
  };
  const bind = (_: unknown, signal: AbortSignal) => hyperBotsCoreWorkspaceBinding(context, signal);
  const outlook = () => {
    const access = context.host?.outlook;
    if (!access) throw new HyperBotsToolError('refused', 'Outlook is not available on this computer.');
    return access;
  };

  return [
    hyperBotsCoreTool('hypertask_lookup_person', z.strictObject({ email }),
      'Look up one person by exact email address in the company directory and Outlook: name, title, department, office, company and phone. Returns found: false when nobody has that address. To search by name, use outlook_search_people.',
      args => `Look up ${args.email}`,
      async (args, signal, approved) => {
        await readScope(signal, approved);
        let person;
        try { person = await outlook().request('people.lookup', { email: args.email }); }
        catch (error) { throw failure(error, 'The directory could not be reached. Try again on the company network.'); }
        if (!person) return { email: args.email.toLowerCase(), found: false };
        return { found: true, name: clip(person.name), email: person.email, ...(person.title && { title: clip(person.title) }),
          ...(person.department && { department: clip(person.department) }), ...(person.office && { office: clip(person.office) }),
          ...(person.company && { company: clip(person.company) }), ...(person.phone && { phone: clip(person.phone, 60) }), source: person.source };
      }, { bind }),
    hyperBotsCoreTool('hypertask_outlook_status', z.strictObject({}),
      'Check classic Outlook on this computer: whether it is installed, running, and connected to HyperTask (needed for calendar and mail tools).',
      () => 'Check Outlook status',
      async (_, signal, approved) => {
        await readScope(signal, approved);
        const { installed, running, connected } = outlook().presence();
        return { installed, running, connected,
          ...(!connected && { note: !installed ? 'Classic Outlook is not installed.' : !running ? 'Outlook is closed. The owner opens Outlook to use calendar and mail.' : 'Outlook is starting or not responding yet.' }) };
      }, { bind }),
    hyperBotsCoreTool('hypertask_outlook_open_event', z.strictObject({ eventId }),
      'Open a calendar event in Outlook on this computer for the owner to see. It does not change the event.',
      () => 'Open a calendar event in Outlook',
      async (args, signal, approved) => {
        await readScope(signal, approved);
        const access = outlook();
        if (!access.presence().connected) throw new HyperBotsToolError('refused', 'Outlook is not connected. The owner opens Outlook first.');
        try { await access.request('open', { id: args.eventId }); }
        catch (error) { throw failure(error, 'Outlook could not open that event. List events again and use a current ID.'); }
        return { opened: args.eventId };
      }, { bind }),
    hyperBotsCoreTool('hypertask_voice_status', voiceArgs,
      'Read Hyper Voice’s local speech-to-text status (ready, missing model, or unsupported; the active model, acceleration) and its speech models with their install state.',
      () => 'Read Hyper Voice model status',
      async (args, signal, approved) => {
        await readScope(signal, approved);
        const voice = context.host?.voice;
        if (!voice) throw new HyperBotsToolError('refused', 'Hyper Voice is not available.');
        let status, models;
        try {
          status = await voice.status();
          models = args.includeModels === false ? undefined : await voice.models();
        } catch (error) { throw failure(error, 'Hyper Voice could not report its status.'); }
        const out = status.supported
          ? { supported: true, state: status.state, activeModel: { id: status.modelId, name: clip(status.model, 120) }, acceleration: status.acceleration,
            streaming: status.supportsStreaming, gpus: status.gpuDevices.length }
          : { supported: false, reason: clip(status.reason, 300) };
        return { ...out, ...(models && { models: models.models.slice(0, 60).map(modelOut) }) };
      }, { bind }),
  ];
};
