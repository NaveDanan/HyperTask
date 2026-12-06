import { hyperBotsCoreDomain } from './HyperBotsCoreDomain';

/**
 * Core domain "personal settings & reminders": the owner's reminders (the Reminders panel), the notification inbox,
 * appearance (light/dark mode, font; the app language is read, never changed), date and time formats, notifications,
 * the profile's display name, and opening a Settings page. Never: the app language or direction, sign-in or sign-out,
 * password or email, account deletion, cloud or self-hosted
 * servers, AI endpoints and keys, certificates, Developer mode, or any bot's own settings and permissions.
 * Main side: src/main/HyperBotsCorePersonal.ts.
 */
export const HYPER_BOTS_CORE_PERSONAL = hyperBotsCoreDomain('core-personal', 'Personal settings & reminders',
  'the owner’s reminders (list, create, edit, remove), notification inbox, profile and display name, appearance (light/dark, font), date/time formats, notifications on/off, and opening a Settings page',
  {
    hypertask_list_reminders: { access: 'read', label: 'List reminders' },
    hypertask_list_inbox: { access: 'read', label: 'Read the notification inbox' },
    hypertask_get_profile: { access: 'read', label: 'Read the owner’s profile' },
    hypertask_get_settings: { access: 'read', label: 'Read appearance, date/time and notification settings' },
    // Opening a page changes only what the owner sees in the window, never a setting.
    hypertask_open_settings: { access: 'read', label: 'Open a Settings page' },
    hypertask_create_reminder: { access: 'write', label: 'Create reminders' },
    hypertask_update_reminder: { access: 'write', label: 'Edit reminders' },
    hypertask_remove_reminder: { access: 'write', label: 'Remove reminders', destructive: true },
    // Account settings: they apply in every workspace, so their cards name no workspace.
    hypertask_update_appearance: { access: 'write', label: 'Change light/dark mode and font', scope: 'account' },
    hypertask_update_date_time_format: { access: 'write', label: 'Change date and time formats', scope: 'account' },
    hypertask_set_notifications: { access: 'write', label: 'Turn notifications on or off', scope: 'account' },
    hypertask_update_display_name: { access: 'write', label: 'Change the display name', scope: 'account' },
  });

/**
 * Settings pages a bot may open for the owner (ids of SettingsPage in the renderer's settings-dialog-store, and its
 * `connections/<id>` pages). Only pages with none of the forbidden settings on them: not My account (sign-in and
 * sign-out, password, account deletion), Desktop (Developer mode, update endpoint), Voice and its provider page (API
 * keys), Skills (which bots use which tools), the Connections overview or the AI endpoint, Jira, Newsletter, Microsoft
 * Entra, OpenBot or server pages (credentials, endpoints, cloud and self-hosted servers), certificates, billing, plan or
 * feature flags. HYPER_BOTS_CORE_FORBIDDEN_SETTINGS_PAGES lists them; a test keeps the two apart.
 */
export const HYPER_BOTS_CORE_SETTINGS_PAGES = [
  'appearance', 'workspace', 'member', 'notifications', 'shortcuts', 'taskhub', 'archived', 'manageData', 'sites', 'connections/outlook',
] as const;

/** Settings pages that show sign-in, passwords, account deletion, cloud or server setup, keys, certificates, billing, bot permissions or Developer mode. */
export const HYPER_BOTS_CORE_FORBIDDEN_SETTINGS_PAGES = [
  'account', 'desktop', 'voice', 'skills', 'connections', 'ai', 'cloud', 'jira', 'plan', 'billing', 'companyCertificates', 'featureFlags',
  'connections/ai', 'connections/jira', 'connections/newsletter', 'connections/entra', 'connections/openbot', 'connections/browsers',
  'connections/voice', 'connections/server',
] as const;

/** The languages of the Language picker (FLUTTER_SUPPORTED_LOCALES in the renderer; a test keeps them equal). */
export const HYPER_BOTS_CORE_LOCALES = [
  'am-ET', 'ar-SA', 'ca-ES', 'cs-CZ', 'ckb-KU', 'de-DE', 'en-US', 'en-GB', 'es-VE', 'eu-ES', 'el-GR', 'fr-FR', 'fr-CA',
  'he', 'hu-HU', 'id-ID', 'it-IT', 'ja-JP', 'ko-KR', 'pl-PL', 'pt-BR', 'ru-RU', 'sv-SE', 'th-TH', 'tr-TR', 'uk-UA',
  'ur', 'vi-VN', 'zh-CN', 'zh-TW', 'fa', 'hin', 'mr-IN',
] as const;
