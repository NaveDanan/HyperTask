import { hyperBotsCoreDomain } from './HyperBotsCoreDomain';

/**
 * Core domain "desktop": look up one person by exact email in the company directory and Outlook, Outlook's presence
 * (installed, running, connected), opening a calendar event in Outlook, and Hyper Voice's model status and models.
 * Never: sending mail, Outlook sign-in, voice recording, model downloads or removal, or cloud speech keys.
 * Main side: src/main/HyperBotsCoreDesktop.ts.
 */
export const HYPER_BOTS_CORE_DESKTOP = hyperBotsCoreDomain('core-desktop', 'People, Outlook & Hyper Voice status',
  'look up a person by exact email (directory and Outlook), check whether Outlook is installed, running and connected, open a calendar event in Outlook, and read Hyper Voice’s speech model status and installed models',
  {
    hypertask_lookup_person: { access: 'read', label: 'Look up a person by email' },
    hypertask_outlook_status: { access: 'read', label: 'Check Outlook status' },
    // Shows the event in Outlook on this PC; it does not change it.
    hypertask_outlook_open_event: { access: 'read', label: 'Open a calendar event in Outlook' },
    hypertask_voice_status: { access: 'read', label: 'Read Hyper Voice model status' },
  });
