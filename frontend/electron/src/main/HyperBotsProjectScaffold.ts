// Copyright (c) HyperTask by NaveDanan. All rights reserved.
// One approved hypertask_create_project call that sets up a complete project: views, a homepage, document pages,
// starter tasks and starter files. Each part reuses the existing tool code (HyperBotsProjectManagement for the
// project and its views, HyperBotsProjectDocuments for pages, HyperBotsProjectTasks for tasks, HyperBotWorkspace for
// files); this module only validates the plan, lists it on the approval card and runs it once, in order.
import { z } from 'zod';
import { HYPER_DOCUMENT_MARKDOWN_VIEWS, HYPER_DOCUMENT_MODES, HYPER_DOCUMENT_MODE_META, type HyperDocumentMode } from '@shared/HyperDocumentModel';
import type { HyperBotFileScope, HyperBotFileType } from '@shared/HyperBotFiles';
import type { HyperBotsCardRow } from '@shared/HyperBots';
import { HyperBotCreateFile, HyperBotCreateFileParameters, hyperBotGenerateFile } from './HyperBotGenerateFiles';
import { hyperBotValidateDocument } from './HyperBotDocuments';
import { HyperBotsToolError } from './HyperBotsRuntime';

/** Size caps of one project setup. Model arguments are also capped at 64 KB by the runtime. */
export const HYPER_BOTS_SCAFFOLD_LIMITS = {
  views: 4,
  pages: 8,
  tasks: 30,
  files: 5,
  /** Characters of the homepage or of one page. */
  pageContent: 20_000,
  taskDescription: 2_000,
  /** Characters of all page content, task descriptions and file contents together. */
  totalText: 60_000,
} as const;
/** Characters of one approval-card row the setup builds; the store keeps rows of up to 20,000. */
export const HYPER_BOTS_SCAFFOLD_CARD_ROW_MAX = 19_000;

export const HYPER_BOTS_PROJECT_VIEW_KINDS = ['kanban', 'gantt', 'calendar', 'grid'] as const;
export type HyperBotsProjectViewKindName = (typeof HYPER_BOTS_PROJECT_VIEW_KINDS)[number];
export const HYPER_BOTS_PROJECT_VIEW_LABELS: Record<HyperBotsProjectViewKindName, string> = { kanban: 'Kanban', gantt: 'Gantt', calendar: 'Calendar', grid: 'Table' };

const line = (max: number) => z.string().trim().min(1).max(max).refine(value => !/[\r\n]/.test(value), 'Use one line.');
const safeTitle = line(150).refine(value => !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value), 'Use a title without control characters.');
const emoji = line(32).refine(value => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)].length === 1
  && /[\p{Extended_Pictographic}\p{Regional_Indicator}⃣]/u.test(value), 'Use one emoji.');
const mode = z.enum(HYPER_DOCUMENT_MODES).default('markdown');
const content = z.string().max(HYPER_BOTS_SCAFFOLD_LIMITS.pageContent);

const homepage = z.strictObject({
  mode: mode.describe('Homepage mode: markdown, richtext, html (styled static page) or interactive (OpenUI Lang dashboard).'),
  content: content.min(1).describe('Homepage content in the chosen mode. It becomes the project\'s root page.'),
  markdownView: z.enum(HYPER_DOCUMENT_MARKDOWN_VIEWS).optional(),
});
const page = z.strictObject({
  title: safeTitle,
  mode: mode.describe('Page mode: markdown, richtext, html or interactive.'),
  content: content.default('').describe('Page content matching the mode.'),
  markdownView: z.enum(HYPER_DOCUMENT_MARKDOWN_VIEWS).optional(),
  icon: emoji.optional(),
});
const task = z.strictObject({
  title: line(300),
  description: z.string().max(HYPER_BOTS_SCAFFOLD_LIMITS.taskDescription).optional(),
  status: line(100).optional().describe('Column name such as To Do, Doing or Done.'),
  assignees: z.array(z.strictObject({ name: line(150), email: z.email().max(320) })).max(10).optional()
    .describe('Verified coworkers from hypertask_find_people or the owner\'s own words.'),
  startDate: z.iso.date().optional().describe('Gantt start, YYYY-MM-DD. Needs a gantt view.'),
  endDate: z.iso.date().optional().describe('Gantt inclusive end, YYYY-MM-DD. Needs a gantt view.'),
  view: z.enum(['kanban', 'gantt']).optional().describe('Which new view holds the task. Defaults to gantt for dated tasks when a gantt is created, otherwise kanban.'),
});

/** The optional setup parts of hypertask_create_project. */
export const hyperBotsScaffoldFields = {
  homepage: homepage.optional().describe('The project homepage: content of the project\'s root page. Use instead of description.'),
  pages: z.array(page).max(HYPER_BOTS_SCAFFOLD_LIMITS.pages).optional().describe('Document pages created under the project, in order.'),
  tasks: z.array(task).max(HYPER_BOTS_SCAFFOLD_LIMITS.tasks).optional().describe('Starter tasks for the new kanban or gantt view (include that view in views).'),
  files: z.array(HyperBotCreateFileParameters).max(HYPER_BOTS_SCAFFOLD_LIMITS.files).optional()
    .describe('Starter files saved in the project files folder, same fields as bot_create_file (local bot chats only).'),
};

export type HyperBotsScaffoldTask = z.output<typeof task>;
export type HyperBotsScaffoldInput = {
  name: string;
  description?: string;
  views?: HyperBotsProjectViewKindName[];
  homepage?: z.output<typeof homepage>;
  pages?: z.output<typeof page>[];
  tasks?: HyperBotsScaffoldTask[];
  files?: z.output<typeof HyperBotCreateFileParameters>[];
};

/** The new view a starter task goes to. */
export function hyperBotsScaffoldTaskView(entry: Pick<HyperBotsScaffoldTask, 'view' | 'startDate' | 'endDate'>, views: readonly string[] = []): 'kanban' | 'gantt' {
  if (entry.view) return entry.view;
  if ((entry.startDate || entry.endDate) && views.includes('gantt')) return 'gantt';
  return views.includes('kanban') ? 'kanban' : 'gantt';
}

const fileText = (file: z.output<typeof HyperBotCreateFileParameters>) => file.text ?? JSON.stringify(file.blocks ?? file.sheets ?? file.slides ?? '');

/** Cross-field checks of a project setup, added to the argument schema. */
export function hyperBotsCheckScaffold(input: HyperBotsScaffoldInput, ctx: z.RefinementCtx) {
  const views = input.views ?? [];
  if (input.homepage && input.description) {
    ctx.addIssue({ code: 'custom', path: ['description'], message: 'The homepage replaces the description page. Put the description in the homepage content.' });
  }
  input.tasks?.forEach((entry, index) => {
    const target = hyperBotsScaffoldTaskView(entry, views);
    if (!views.includes(target)) {
      ctx.addIssue({ code: 'custom', path: ['tasks', index, 'view'], message: `Starter tasks go into a new ${target} view: add "${target}" to views.` });
    }
    if ((entry.startDate || entry.endDate) && target !== 'gantt') {
      ctx.addIssue({ code: 'custom', path: ['tasks', index, 'startDate'], message: 'Dates need a gantt view: add "gantt" to views and set view "gantt".' });
    }
    if (entry.startDate && entry.endDate && entry.endDate < entry.startDate) {
      ctx.addIssue({ code: 'custom', path: ['tasks', index, 'endDate'], message: 'endDate must not be before startDate.' });
    }
  });
  const names = new Set<string>();
  input.files?.forEach((file, index) => {
    const parsed = HyperBotCreateFile.safeParse(file);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) ctx.addIssue({ code: 'custom', path: ['files', index, ...issue.path], message: issue.message });
    }
    const key = file.name.normalize('NFC').toLowerCase();
    if (names.has(key)) ctx.addIssue({ code: 'custom', path: ['files', index, 'name'], message: 'Give each starter file its own name.' });
    names.add(key);
  });
  const total = (input.homepage?.content.length ?? 0)
    + (input.pages ?? []).reduce((sum, entry) => sum + entry.content.length, 0)
    + (input.tasks ?? []).reduce((sum, entry) => sum + (entry.description?.length ?? 0), 0)
    + (input.files ?? []).reduce((sum, file) => sum + fileText(file).length, 0);
  if (total > HYPER_BOTS_SCAFFOLD_LIMITS.totalText) {
    ctx.addIssue({ code: 'custom', path: ['pages'], message: `A project setup carries up to ${HYPER_BOTS_SCAFFOLD_LIMITS.totalText} characters of content. Create the rest with hypertask_create_document after the project exists.` });
  }
}

const isolate = (value: string) => `‎⁨${value.replace(/\p{Bidi_Control}/gu, '')}⁩`;
const modeLabel = (value: HyperDocumentMode) => HYPER_DOCUMENT_MODE_META[value].label;

/** True when the call does more than create the project and its views. */
export function hyperBotsHasScaffold(input: HyperBotsScaffoldInput) {
  return !!(input.homepage || input.pages?.length || input.tasks?.length || input.files?.length);
}

/** Approval-card rows listing every page, task and file the setup creates. */
export function hyperBotsScaffoldCard(input: HyperBotsScaffoldInput): HyperBotsCardRow[] {
  const rows: HyperBotsCardRow[] = [];
  if (input.homepage) {
    rows.push({ label: 'Homepage', value: `${modeLabel(input.homepage.mode)} · ${input.homepage.content.length} characters\n${input.homepage.content.trim().slice(0, 400)}`, long: true });
  }
  if (input.pages?.length) {
    rows.push({ label: `Pages (${input.pages.length})`, value: input.pages.map((entry, index) =>
      `${index + 1}. ${entry.icon ? entry.icon + ' ' : ''}${isolate(entry.title)} · ${modeLabel(entry.mode)} · ${entry.content.length} characters`).join('\n'), long: true });
  }
  if (input.tasks?.length) {
    const lines = input.tasks.map((entry, index) => [
      `${index + 1}. ${isolate(entry.title)}`,
      HYPER_BOTS_PROJECT_VIEW_LABELS[hyperBotsScaffoldTaskView(entry, input.views)],
      entry.status,
      entry.startDate || entry.endDate ? `${entry.startDate ?? '…'} – ${entry.endDate ?? '…'}` : undefined,
      entry.assignees?.length ? entry.assignees.map(person => `${person.name} <${person.email}>`).join(', ') : undefined,
    ].filter(Boolean).join(' · '));
    // A stored card row holds up to 20,000 characters: a long task list is split over rows instead of being cut.
    const groups: { first: number; lines: string[]; size: number }[] = [];
    lines.forEach((text, index) => {
      const last = groups.at(-1);
      if (last && last.size + 1 + text.length <= HYPER_BOTS_SCAFFOLD_CARD_ROW_MAX) { last.lines.push(text); last.size += 1 + text.length; }
      else groups.push({ first: index + 1, lines: [text], size: text.length });
    });
    for (const group of groups) {
      const last = group.first + group.lines.length - 1;
      rows.push({ label: groups.length === 1 ? `Starter tasks (${lines.length})` : `Starter tasks ${group.first}–${last} of ${lines.length}`, value: group.lines.join('\n'), long: true });
    }
  }
  if (input.files?.length) {
    rows.push({ label: `Starter files (${input.files.length})`, value: input.files.map(file => `files/${file.name} · ${file.format.toUpperCase()}`).join('\n')
      + '\nSaved in the new project\'s files folder.', long: true });
  }
  return rows;
}

/** What the setup reuses; a session without them refuses those parts before anything is created. */
export interface HyperBotsScaffoldDeps {
  documents?: {
    checkContent(mode: HyperDocumentMode, content: string): void;
    /** Creates one page; `partial` with `unfinished` when the page exists but a later step (content, mode, icon) did not finish. */
    createProjectDocument(input: { projectId: string; title: string; mode: HyperDocumentMode; content: string; markdownView?: (typeof HYPER_DOCUMENT_MARKDOWN_VIEWS)[number]; icon?: string }, signal: AbortSignal): Promise<{
      documentId: string; title: string; mode: HyperDocumentMode; partial?: true; unfinished?: { step: string; outcome: 'failed' | 'unknown'; error: string };
    }>;
  };
  workspace?: {
    createInScope(scope: HyperBotFileScope, name: string, bytes: Buffer, type: HyperBotFileType, meta?: { botId?: string; projectName?: string }, options?: { exactName?: boolean }): { name: string; size: number; digest: string };
  };
}
/** Runtime options of the approved call: a local bot chat passes the bot, which starter files need. */
export type HyperBotsScaffoldRunOptions = { botId?: string; botName?: string; beforeFileWrite?: () => void };

type BaseResult = { created: boolean; partial?: boolean; projectId?: string; name?: string; views?: { viewId: string; kind: string }[]; homepage?: { documentId: string; mode: HyperDocumentMode } } & Record<string, unknown>;
/** A page that exists but whose step after the create did not finish. */
type Issue = { step: 'page'; item: string; documentId: string; unfinished: string; outcome: 'failed' | 'unknown'; error: string };
/**
 * The project result plus what the setup created; `partial` lists failed (outcome failed/unknown), created-with-issue
 * (`issues`: the item exists) and notAttempted items.
 */
export type HyperBotsScaffoldResult = BaseResult & {
  pages?: { title: string; documentId: string; mode: HyperDocumentMode; issue?: string }[];
  tasks?: { title: string; viewId: string; rowId: string }[];
  files?: { name: string; size: number; projectId: string }[];
  failed?: Failure[];
  issues?: Issue[];
  notAttempted?: { step: string; item: string }[];
};
export interface HyperBotsScaffoldSteps {
  /** Creates the project (with the homepage as its root page's first content) and its views, with the duplicate-name check and approval fingerprint. */
  createProject(): Promise<BaseResult>;
  /** Creates one task in a view, without retrying. */
  createTask(input: { viewId: string; view: 'board' | 'gantt'; title: string; description?: string; status?: string; assignees?: { name: string; email: string }[]; startDate?: string; endDate?: string }): Promise<{ task: { rowId: string } }>;
  /** Refuses unless the project still exists as a top-level project (not trashed) in the account and workspace the setup started in. */
  confirmProject(projectId: string): Promise<void>;
}

/** `documentId`: the ID an uncertain create asked for; the item may exist under it. */
type Failure = { step: 'page' | 'task' | 'file'; item: string; outcome: 'failed' | 'unknown'; error: string; documentId?: string };
const detail = (error: unknown) => (error instanceof Error ? error.message : String(error));
const requestedId = (error: unknown) => {
  const progress = error instanceof HyperBotsToolError ? error.progress as { documentId?: unknown } | undefined : undefined;
  return typeof progress?.documentId === 'string' ? progress.documentId : undefined;
};

/** Everything that can be checked or generated before the project exists, so a bad plan creates nothing. */
async function prepare(input: HyperBotsScaffoldInput, deps: HyperBotsScaffoldDeps, options: HyperBotsScaffoldRunOptions | undefined, signal: AbortSignal) {
  if ((input.homepage || input.pages?.length) && !deps.documents) {
    throw new HyperBotsToolError('refused', 'Project pages are unavailable in this session, so nothing was created.');
  }
  if (input.homepage) deps.documents!.checkContent(input.homepage.mode, input.homepage.content);
  for (const entry of input.pages ?? []) deps.documents!.checkContent(entry.mode, entry.content);
  const files: { name: string; bytes: Buffer; type: HyperBotFileType }[] = [];
  if (input.files?.length) {
    if (!deps.workspace || !options?.botId) {
      throw new HyperBotsToolError('refused', 'Starter files can be added only from a local bot chat on this computer. Nothing was created; remove files or ask in a local chat.');
    }
    for (const raw of input.files) {
      const file = HyperBotCreateFile.parse(raw);
      try {
        const { bytes, type } = await hyperBotGenerateFile(file, { author: options.botName });
        await hyperBotValidateDocument(file.name, bytes, signal);
        files.push({ name: file.name, bytes, type });
      } catch (error) {
        signal.throwIfAborted();
        throw new HyperBotsToolError('refused', `${file.name}: ${detail(error)} Nothing was created.`);
      }
    }
  }
  return files;
}

/**
 * Creates the project, then each requested part in order. A part that certainly failed is reported and the next part
 * is tried; an uncertain outcome (it may exist) stops the setup. Nothing is retried, and the result lists every ID.
 */
export async function hyperBotsScaffoldProject(
  input: HyperBotsScaffoldInput,
  signal: AbortSignal,
  deps: HyperBotsScaffoldDeps,
  options: HyperBotsScaffoldRunOptions | undefined,
  steps: HyperBotsScaffoldSteps,
): Promise<HyperBotsScaffoldResult> {
  if (!hyperBotsHasScaffold(input)) return steps.createProject();
  const files = await prepare(input, deps, options, signal);
  const base = await steps.createProject();
  // The homepage is written by the project create itself (the root page's first content), never afterwards.
  const planned = [
    ...(input.pages ?? []).map(entry => ({ step: 'page', item: entry.title })),
    ...(input.tasks ?? []).map(entry => ({ step: 'task', item: entry.title })),
    ...files.map(file => ({ step: 'file', item: file.name })),
  ];
  if (!base.created) return base;
  if (base.partial || !base.projectId) {
    return { ...base, notAttempted: planned, message: `${String(base.message ?? 'The project exists but its views were not all created.')} Pages, tasks and files were not created; add them with the individual tools after checking the project.` };
  }
  const projectId = base.projectId;
  const failed: Failure[] = [];
  const issues: Issue[] = [];
  const notAttempted: { step: string; item: string }[] = [];
  let stopped = false;
  const attempt = async <T>(step: Failure['step'], item: string, work: () => Promise<T>): Promise<T | undefined> => {
    if (stopped || signal.aborted) { notAttempted.push({ step, item }); return undefined; }
    try { return await work(); }
    catch (error) {
      const certain = error instanceof HyperBotsToolError && (error.kind === 'args' || error.kind === 'refused');
      const id = requestedId(error);
      failed.push({ step, item, outcome: certain ? 'failed' : 'unknown', error: detail(error), ...(id && { documentId: id }) });
      if (!certain) stopped = true;
      return undefined;
    }
  };

  const pages: { title: string; documentId: string; mode: HyperDocumentMode; issue?: string }[] = [];
  for (const entry of input.pages ?? []) {
    const created = await attempt('page', entry.title, () => deps.documents!.createProjectDocument({
      projectId, title: entry.title, mode: entry.mode, content: entry.content,
      ...(entry.markdownView && { markdownView: entry.markdownView }), ...(entry.icon && { icon: entry.icon }),
    }, signal));
    if (!created) continue;
    pages.push({ title: created.title, documentId: created.documentId, mode: created.mode, ...(created.unfinished && { issue: created.unfinished.step }) });
    // The page exists: it is listed as created with an issue, never as failed, so nobody creates it again.
    if (created.unfinished) {
      issues.push({ step: 'page', item: entry.title, documentId: created.documentId, unfinished: created.unfinished.step, outcome: created.unfinished.outcome, error: created.unfinished.error });
      if (created.unfinished.outcome === 'unknown') stopped = true;
    }
  }
  const tasks: { title: string; viewId: string; rowId: string }[] = [];
  for (const entry of input.tasks ?? []) {
    const kind = hyperBotsScaffoldTaskView(entry, input.views);
    const view = base.views?.find(candidate => candidate.kind === kind);
    const created = await attempt('task', entry.title, async () => {
      if (!view) throw new HyperBotsToolError('refused', `The ${kind} view was not created.`);
      const { view: _view, ...fields } = entry;
      return steps.createTask({ ...fields, viewId: view.viewId, view: kind === 'kanban' ? 'board' : 'gantt' });
    });
    if (created && view) tasks.push({ title: entry.title, viewId: view.viewId, rowId: created.task.rowId });
  }
  const saved: { name: string; size: number }[] = [];
  for (const file of files) {
    const created = await attempt('file', file.name, async () => {
      // Right before each write: the project still exists (not trashed) in the same account and workspace.
      await steps.confirmProject(projectId);
      signal.throwIfAborted();
      options?.beforeFileWrite?.();
      try {
        // Saved under exactly the approved name: a name already in use is a failure, not a renamed copy.
        return deps.workspace!.createInScope({ kind: 'project', projectId }, file.name, file.bytes, file.type, { botId: options!.botId, projectName: base.name }, { exactName: true });
      } catch (error) {
        // A failed save rolls back; one that could not roll back may have left the file.
        throw new HyperBotsToolError(/roll back/i.test(detail(error)) ? 'transport' : 'refused', detail(error));
      }
    });
    if (created) saved.push({ name: created.name, size: created.size });
  }
  const complete = !failed.length && !issues.length && !notAttempted.length;
  return {
    ...base,
    ...(pages.length && { pages }),
    ...(tasks.length && { tasks }),
    ...(saved.length && { files: saved.map(file => ({ ...file, projectId })) }),
    ...(!complete && {
      partial: true, failed, ...(issues.length && { issues }), ...(notAttempted.length && { notAttempted }),
      message: 'The project exists with the items listed. Report exactly what was created and what failed; do not repeat this call. Items in issues exist (with the listed documentId) but a step did not finish: finish them with hypertask_update_document instead of creating them again. Items with outcome "unknown" may exist (a documentId is the one requested): inspect the project before adding them again with the individual tools.',
    }),
  };
}

