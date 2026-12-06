import { hyperBotsPromptText } from './HyperBotPromptContext';
import { hyperBotSafeChatCredential } from './HyperBotSecrets';

/**
 * An owner message as the bots receive it: pasted credentials removed (when `scrub`; the reminder is added once) and
 * people mentions in the prompt's form (`@Name <email>`, email lowercased), without trailing spaces. Leading spaces
 * stay: they decide whether a line opens a code block (four spaces before a fence make it plain text), and with it
 * whether a mention inside routes.
 */
export function hyperBotsEditCanonical(text: string, scrub: boolean): string {
  return hyperBotsPromptText(scrub ? hyperBotSafeChatCredential(text) : text).trimEnd();
}

/**
 * Whether an edit would send the bots the message they already answered. Formatting-only changes (an email's casing
 * in a mention, another credential in place of one that was already removed) count as the same, so saving them never
 * runs the turn again (which would repeat whatever it did, such as creating a Jira issue). The message editor (Save
 * stays off) and main (an unchanged edit is a no-op) both use this comparison.
 */
export function hyperBotsSameEdit(before: string, after: string, scrub = true): boolean {
  return hyperBotsEditCanonical(before, scrub) === hyperBotsEditCanonical(after, scrub);
}
