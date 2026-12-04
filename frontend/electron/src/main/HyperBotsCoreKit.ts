import { createHash } from 'node:crypto';
import { z } from 'zod';
import { HYPER_BOTS_TOOLS, type HyperBotsCoreToolName } from '@shared/HyperBots';
import type { HyperDesktopOpenMainTarget, HyperDesktopSettingsScope } from '@shared/HyperDesktop';
import { hyperBotsParseArgs } from './HyperBotsOutlookTools';
import { HyperBotsProjectCore, type HyperBotsProjectRequest } from './HyperBotsProjectCore';
import type { HyperRemindersBots } from './HyperReminders';
import type { HyperBotProjectResolver } from '@shared/HyperBotFiles';
import type { HyperBotWorkspace } from './HyperBotWorkspace';
import type { HyperBotsCoreHost } from './HyperBotsCoreHost';
import type { HyperBotsProjectDeliveryJournal } from './HyperBotsProjectManagement';
import { WorkspacePBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { HYPER_BOTS_MAX_RESULT, HyperBotsToolError, type HyperBotsBinding, type HyperBotsTool } from './HyperBotsRuntime';

// Building blocks for core-tool domains (src/main/HyperBotsCore<Domain>.ts). The registry that lists the domains is
// HyperBotsCoreTools.ts; this file has no domain imports so a domain can import it without an import cycle.

/** What every core domain receives: core events for the runtime's account, and the main window. */
export interface HyperBotsCoreContext {
  /** Core (Rust) events, the same ones the renderer dispatches. */
  request: HyperBotsProjectRequest;
  /** The account the bots runtime belongs to; every call checks that it is still the signed-in account. */
  userKey: string;
  /** Brings the main window forward and navigates it. Absent in tests and headless runs. */
  openMain?: (target: HyperDesktopOpenMainTarget) => Promise<void>;
  /** The owner's reminders, as the Reminders panel uses them (main-process HyperReminders). Absent until registered. */
  reminders?: () => HyperRemindersBots | undefined;
  /** Tells the main window to re-read settings a core tool changed in the core (the window caches them). */
  settingsChanged?: (scope: HyperDesktopSettingsScope) => void;
  /** Bot and project files folders, for tools that save a file there (e.g. a CSV export). Absent in headless runs. */
  files?: { workspace: HyperBotWorkspace; resolveProject?: HyperBotProjectResolver };
  /** App services outside the core: Task Hub, the main window's tabs and theme, Outlook, Hyper Voice. Absent in headless runs. */
  host?: HyperBotsCoreHost;
  /**
   * The bot account's durable journal of notification-producing deliveries (HyperBotsStore, shared with project
   * sharing): an invitation whose outcome is unknown is never sent again automatically. In memory when absent.
   */
  deliveries?: HyperBotsProjectDeliveryJournal;
}
/** A domain's tools. Called once per bots runtime (one per signed-in account). */
export type HyperBotsCoreFactory = (context: HyperBotsCoreContext) => HyperBotsTool[];

/** Core events for one call, pinned to the runtime's account and the workspace it started in (see HyperBotsProjectCore). */
export const hyperBotsCoreEvents = (context: HyperBotsCoreContext, signal: AbortSignal) => new HyperBotsProjectCore(context.request, context.userKey, signal);

const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** One line of owner-visible text: trimmed, 1..max characters, no control, format (bidi) or separator characters. */
export const hyperBotsCoreLine = (max: number) => z.string().trim().min(1).max(max).refine(value => !UNSAFE.test(value), 'Use one line without control characters.');
/** An id returned by another core tool. */
export const hyperBotsCoreId = (description: string) => z.string().min(1).max(128).regex(/^[\w-]+$/, 'Use an ID returned by a HyperTask tool.').describe(description);
/** Exactly one emoji (an icon). */
export const hyperBotsCoreEmoji = z.string().trim().min(1).max(32).refine(value => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)].length === 1 &&
  /[\p{Extended_Pictographic}\p{Regional_Indicator}⃣]/u.test(value), 'Use one emoji.');
export const hyperBotsCorePage = { offset: z.int().min(0).max(100_000).optional(), limit: z.int().min(1).max(100).optional() };

/** A destination fingerprint: the approval covers exactly these values (account, workspace, item and what changes). */
export const hyperBotsCoreFingerprint = (parts: readonly unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
/** A bound write runs only where the owner approved it. */
export function hyperBotsCoreVerify(approved: string | null | undefined, fingerprint: string): void {
  if (approved && approved !== fingerprint) throw new HyperBotsToolError('refused', 'The page or its location changed since approval. Look it up again and request a new approval.');
}
/**
 * Text from the app (an existing page, workspace or file name) as the owner sees it on a card: control, invisible and
 * bidi format characters are shown as visible escapes (\u{202E}) so a name can never reorder or hide part of a card.
 * Zero-width (non-)joiners stay: emoji sequences and Persian or Indic text need them.
 */
export const hyperBotsCoreVisible = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
  char => char === '‌' || char === '‍' ? char : `\\u{${char.codePointAt(0)!.toString(16).toUpperCase()}}`);
/** Owner-visible names keep their own direction (Hebrew and English mixed) on approval cards; invisible characters are escaped. */
export const hyperBotsCoreIsolate = (text: string) => `⁨${hyperBotsCoreVisible(text) || 'Untitled'}⁩`;
/** A name and the stable ID that tells same-named items apart, for approval cards. */
export const hyperBotsCoreNamed = (name: string, id: string) => `${hyperBotsCoreIsolate(name)} · ID ${hyperBotsCoreVisible(id)}`;

/**
 * A page of a list, with how to get the next page. The page is sized by its serialized length before the cursor is set
 * (`budget` defaults to the stored-result cap less room for the other fields), so the runtime never has to cut the list
 * afterwards and nextOffset is always offset + the items actually returned: paging never skips an item.
 */
export function hyperBotsCoreSlice<T>(items: readonly T[], offset = 0, limit = 50, budget = HYPER_BOTS_MAX_RESULT - 4_000) {
  const page: T[] = [];
  let size = 0;
  for (const item of items.slice(offset, offset + limit)) {
    const next = (JSON.stringify(item) ?? 'null').length + 1;
    // At least one item: a single oversized item is shortened by the runtime, never skipped.
    if (page.length && size + next > budget) break;
    page.push(item); size += next;
  }
  const shortened = page.length < Math.min(limit, Math.max(0, items.length - offset));
  return { total: items.length, offset, items: page, ...(offset + page.length < items.length && { nextOffset: offset + page.length }),
    ...(shortened && { note: `Only ${page.length} item(s) fit in one result; continue with nextOffset.` }) };
}

/**
 * The binding of a core read: the account and the workspace the call runs in, shown by name and ID. The fingerprint is
 * the account and workspace only, the same in every domain, so an approval of reads covers exactly one workspace.
 */
export async function hyperBotsCoreWorkspaceBinding(context: HyperBotsCoreContext, signal: AbortSignal): Promise<HyperBotsBinding> {
  const { workspaceId, label } = await hyperBotsCoreWorkspaceNamed(hyperBotsCoreEvents(context, signal));
  return { destination: `HyperTask workspace ${label}`, fingerprint: hyperBotsCoreFingerprint([context.userKey, workspaceId]) };
}

/**
 * The workspace `core` is pinned to, as an approval card names it: its name and ID (the ID alone when the name cannot
 * be read). The name belongs to the workspace still current after the read.
 */
export async function hyperBotsCoreWorkspaceNamed(core: HyperBotsProjectCore): Promise<{ workspaceId: string; label: string }> {
  const workspaceId = await core.pin();
  let name = '';
  try {
    const workspace = await core.read('ReadCurrentWorkspace', WorkspacePBSchema);
    if (workspace.id === workspaceId) name = workspace.name;
  } catch { /* the ID alone still names the workspace */ }
  await core.pin();
  return { workspaceId, label: name ? hyperBotsCoreNamed(name, workspaceId) : `ID ${hyperBotsCoreVisible(workspaceId)}` };
}

type Run<A> = (args: A, signal: AbortSignal, fingerprint?: string | null, options?: Parameters<HyperBotsTool['run']>[3]) => Promise<unknown>;
/** `botId`: the bot proposing the call (the runtime passes it to every bind), e.g. for a tool that saves into its files folder. */
type Bind<A> = (args: A, signal: AbortSignal, botId?: string) => Promise<HyperBotsBinding>;

/**
 * One core tool. `access`, label and destructive flag come from the shared catalog entry of `name`. A write must
 * provide `bind`: its fingerprint is captured when the call is proposed and passed back to `run`, which must call
 * hyperBotsCoreVerify before changing anything. A read must bind to hyperBotsCoreWorkspaceBinding (the registry,
 * hyperBotsCoreTools, refuses a tool without bind and adds the workspace to every workspace write's card).
 */
export function hyperBotsCoreTool<S extends z.ZodType>(name: HyperBotsCoreToolName, schema: S, description: string,
  summarize: (args: z.output<S>) => string, run: Run<z.output<S>>, options: { bind?: Bind<z.output<S>> } = {}): HyperBotsTool {
  const access = HYPER_BOTS_TOOLS[name].access;
  const { bind } = options;
  if (access === 'write' && !bind) throw new Error(`Core write tool ${name} needs bind() so an approval covers exactly what was shown.`);
  return {
    name, access, description, parameters: z.toJSONSchema(schema) as Record<string, unknown>,
    parse: args => hyperBotsParseArgs(schema, args),
    summarize: args => summarize(args as z.output<S>),
    run: (args, signal, fingerprint, runOptions) => run(args as z.output<S>, signal, fingerprint, runOptions),
    ...(bind && { bind: (args: unknown, signal: AbortSignal, botId?: string) => bind(args as z.output<S>, signal, botId) }),
  };
}
