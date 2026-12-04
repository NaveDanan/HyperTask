// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { createHash, randomUUID } from 'node:crypto';
import { toBinary } from '@bufbuild/protobuf';
import { z } from 'zod';
import {
  HYPER_DOCUMENT_EXTRA_MARKDOWN_VIEW_KEY,
  HYPER_DOCUMENT_EXTRA_MODE_KEY,
  HYPER_DOCUMENT_EXTRA_VERSION_KEY,
  HYPER_DOCUMENT_MARKDOWN_VIEWS,
  HYPER_DOCUMENT_MAX_CONTENT,
  HYPER_DOCUMENT_MODES,
  HYPER_DOCUMENT_MODE_META,
  buildHyperDocumentInitialData,
  hyperDocumentDefaultPayload,
  hyperDocumentModeContent,
  hyperDocumentPlainText,
  hyperDocumentSetModeContent,
  hyperDocumentSwitchMode,
  hyperDocumentViewExtra,
  hyperMergeDocumentViewExtra,
  readHyperDocument,
  readHyperDocumentFromData,
  type HyperDocumentMarkdownView,
  type HyperDocumentMode,
  type HyperDocumentPayload,
} from '@shared/HyperDocumentModel';
import { hyperProjectForView, hyperProjectViews } from '@shared/HyperGeneralProject';
import { hyperIsGeneralProject, hyperTaskViewExtra } from '@shared/HyperTaskView';
import { HYPER_BOTS_PROJECT_DOCUMENT_TOOLS, type HyperBotsAccess, type HyperBotsCardRow } from '@shared/HyperBots';
import { HYPER_DOCUMENT_PROJECT_TOOL_SPECS } from '@shared/HyperDocumentProjectToolSpecs';
import { hyperDocumentWrite } from '@shared/HyperDocumentWriter';
import { hyperOpenUiDocumentPrompt, hyperOpenUiValidate } from '@shared/HyperOpenUiSpec';
import {
  CloseDocumentPayloadPBSchema,
  DocumentDataPBSchema,
  OpenDocumentPayloadPBSchema,
} from '@shared/protobuf/hyper-document/entities_pb';
import { UpdateViewIconPayloadPBSchema, ViewIconTypePB } from '@shared/protobuf/hyper-folder/icon_pb';
import {
  CreateViewPayloadPBSchema,
  RepeatedViewPBSchema,
  UpdateViewPayloadPBSchema,
  ViewIdPBSchema,
  ViewLayoutPB,
  ViewPBSchema,
  type ViewPB,
} from '@shared/protobuf/hyper-folder/view_pb';
import { hyperBotsParseArgs } from './HyperBotsOutlookTools';
import { HyperBotsProjectCore, type HyperBotsProjectRequest } from './HyperBotsProjectCore';
import { HyperBotsToolError, type HyperBotsBinding, type HyperBotsTool } from './HyperBotsRuntime';
import { HYPER_BOTS_TEXT_PART_MAX, hyperBotsTextPart } from './HyperBotsTextPart';

export { HYPER_BOTS_PROJECT_DOCUMENT_TOOLS };

export type HyperBotsProjectDocumentToolName = (typeof HYPER_BOTS_PROJECT_DOCUMENT_TOOLS)[number];
export type HyperBotsProjectDocumentTool = Omit<HyperBotsTool, 'name'> & {
  name: HyperBotsProjectDocumentToolName;
};

export interface HyperBotsProjectDocumentsOptions {
  /** OpenUI Lang validator for interactive pages; invalid programs are refused before approval. */
  validateOpenUi?: (code: string) => { valid: boolean; errors: string[] };
}

/** The production wiring: the same OpenUI document library the page renders with. */
export const HYPER_BOTS_PROJECT_DOCUMENT_OPENUI: Required<HyperBotsProjectDocumentsOptions> = {
  validateOpenUi: (code) => hyperOpenUiValidate(code, 'document'),
};

const MODE_GUIDE = [
  'Choose the page mode from the owner\'s request:',
  '- "markdown": notes, plans, specs and READMEs. Content is Markdown (headings, lists, task lists, tables, code).',
  '- "richtext": the same Markdown content, opened in the visual editor for owners who prefer formatting buttons.',
  '- "html": a styled homepage or landing page. Content is semantic HTML with an optional <style> block. Scripts, iframes and event handlers are removed and the preview runs in a sandbox, so do not rely on JavaScript.',
  '- "interactive": dashboards, status trackers, calculators and interactive homepages. Content is OpenUI Lang (rules below).',
  'Interactive pages can read live project data with Query() and the project_* tools below, so a dashboard stays current without being rewritten. Link to project views with @NavigateView(viewId, label) using view IDs from hypertask_list_projects.',
  'Read a page with hypertask_read_document before replacing it. To add to a Markdown or Rich Text page use append=true; to add to an HTML or interactive page use edits (append is refused there).',
  'A long page is read in parts: call hypertask_read_document again with offset = nextOffset until nextOffset is null. To change part of a long page, use hypertask_update_document with edits (exact find/replace) instead of rewriting the whole page.',
].join('\n');

/** Largest guide section a tool result carries; tool results are cut at 20,000 characters by the runtime. */
export const HYPER_BOTS_DOCUMENT_GUIDE_SECTION_MAX = 9_000;
/** Largest part of a page source one read returns (as JSON-escaped text), well inside the runtime's result cap. */
export const HYPER_BOTS_DOCUMENT_READ_MAX = HYPER_BOTS_TEXT_PART_MAX;
/** Largest find or replace text of one targeted page edit. */
export const HYPER_BOTS_DOCUMENT_EDIT_MAX = 20_000;

/** What an approval card shows for targeted edits: each replaced and new text, shortened. */
function editsPreview(edits: ReadonlyArray<{ find: string; replace: string }>): string {
  const clip = (text: string) => (text.length > 240 ? `${text.slice(0, 240)}…` : text) || '(Empty)';
  const shown = edits.slice(0, 8).map(({ find, replace }, index) => `${index + 1}. Replace:\n${clip(find)}\nWith:\n${clip(replace)}`);
  if (edits.length > shown.length) shown.push(`…and ${edits.length - shown.length} more`);
  return shown.join('\n\n');
}

const DOCUMENT_CONTENT_FIELD = { markdown: 'markdown', richtext: 'markdown', html: 'html', interactive: 'openui' } as const satisfies Record<HyperDocumentMode, keyof HyperDocumentPayload>;

/** What a new page stores from its first moment: its payload, the CreateView initial data and the view extra (mode). */
export function hyperBotsDocumentInitial(mode: HyperDocumentMode, content: string, markdownView?: HyperDocumentMarkdownView) {
  const base = hyperDocumentDefaultPayload(mode, {
    markdownView: markdownView ?? (mode === 'markdown' && content.trim() ? 'rendered' : 'plain'),
  });
  const payload = hyperDocumentSetModeContent(base, mode, content);
  return {
    payload,
    initialData: toBinary(DocumentDataPBSchema, buildHyperDocumentInitialData(payload)),
    extra: JSON.stringify({
      [HYPER_DOCUMENT_EXTRA_VERSION_KEY]: 1,
      [HYPER_DOCUMENT_EXTRA_MODE_KEY]: payload.mode,
      [HYPER_DOCUMENT_EXTRA_MARKDOWN_VIEW_KEY]: payload.markdownView,
    }),
  };
}

/** The steps that follow creating a page; a page whose step did not finish still exists. */
export type HyperBotsDocumentStep = 'content' | 'mode' | 'icon';
const DOCUMENT_STEP_LABEL: Record<HyperBotsDocumentStep, string> = { content: 'content', mode: 'editor mode', icon: 'icon' };
/** A created page; `partial` with `unfinished` when a step after the create did not finish (the page exists). */
export type HyperBotsCreatedProjectDocument = {
  created: true; documentId: string; projectId: string; projectName: string; parentId: string; title: string;
  mode: HyperDocumentMode; markdownView: HyperDocumentMarkdownView; path: string;
  partial?: true; unfinished?: { step: HyperBotsDocumentStep; outcome: 'failed' | 'unknown'; error: string }; message?: string;
};

/** Applies exact, unique find/replace edits in order; refuses an edit whose text is missing or ambiguous. */
function applyDocumentEdits(source: string, edits: ReadonlyArray<{ find: string; replace: string }>): string {
  let text = source;
  edits.forEach(({ find, replace }, index) => {
    const at = text.indexOf(find);
    const label = edits.length > 1 ? `Edit ${index + 1}` : 'The edit';
    if (at < 0) {
      throw new HyperBotsToolError('refused', `${label}: its find text was not found on the page. Read the page again with hypertask_read_document and copy the text exactly.`);
    }
    if (text.indexOf(find, at + 1) >= 0) {
      throw new HyperBotsToolError('refused', `${label}: its find text occurs more than once on the page. Include more surrounding text so it matches exactly once.`);
    }
    text = text.slice(0, at) + replace + text.slice(at + find.length);
  });
  if (text.length > HYPER_DOCUMENT_MAX_CONTENT) {
    throw new HyperBotsToolError('refused', `The edited page would exceed ${HYPER_DOCUMENT_MAX_CONTENT} characters.`);
  }
  return text;
}

export interface HyperBotsDocumentGuideSection {
  /** Pass as guideSection to hypertask_read_document. */
  section: string;
  /** The guide headings this section covers. */
  covers: string[];
  text: string;
}

let guideSections: HyperBotsDocumentGuideSection[] | null = null;

/**
 * The authoring guide in sections a bot reads on demand: page modes first, then the OpenUI Lang document
 * reference split at its headings into parts that each fit well inside one tool result.
 */
export function hyperBotsProjectDocumentGuideSections(): HyperBotsDocumentGuideSection[] {
  if (guideSections) return guideSections;
  const reference = hyperOpenUiDocumentPrompt({ tools: HYPER_DOCUMENT_PROJECT_TOOL_SPECS });
  const parts: Array<{ heading: string; text: string }> = [];
  for (const line of reference.split('\n')) {
    const heading = /^## (.+)$/.exec(line)?.[1];
    if (heading || !parts.length) parts.push({ heading: heading?.trim() ?? 'Overview', text: line });
    else parts[parts.length - 1]!.text += `\n${line}`;
  }
  // A heading longer than one section is cut at line boundaries.
  const pieces = parts.flatMap(part => {
    if (part.text.length <= HYPER_BOTS_DOCUMENT_GUIDE_SECTION_MAX) return [part];
    const out: Array<{ heading: string; text: string }> = [];
    let current = '';
    for (const line of part.text.split('\n')) {
      if (current && current.length + line.length + 1 > HYPER_BOTS_DOCUMENT_GUIDE_SECTION_MAX) {
        out.push({ heading: `${part.heading} (${out.length + 1})`, text: current });
        current = '';
      }
      current = current ? `${current}\n${line}` : line.slice(0, HYPER_BOTS_DOCUMENT_GUIDE_SECTION_MAX);
    }
    if (current) out.push({ heading: `${part.heading} (${out.length + 1})`, text: current });
    return out;
  });
  const sections: HyperBotsDocumentGuideSection[] = [{ section: 'modes', covers: ['Page modes'], text: MODE_GUIDE }];
  for (const piece of pieces) {
    const last = sections.at(-1)!;
    if (last.section !== 'modes' && last.text.length + piece.text.length + 1 <= HYPER_BOTS_DOCUMENT_GUIDE_SECTION_MAX) {
      last.text += `\n${piece.text}`;
      last.covers.push(piece.heading);
    } else {
      sections.push({ section: `openui-${sections.length}`, covers: [piece.heading], text: piece.text });
    }
  }
  guideSections = sections;
  return sections;
}

/** The whole guide: mode guidance plus the OpenUI Lang document reference. */
export function hyperBotsProjectDocumentGuide(): string {
  return hyperBotsProjectDocumentGuideSections().map(section => section.text).join('\n\n');
}

/** The short index list results carry instead of the guide itself. */
function guideIndex() {
  return {
    modes: MODE_GUIDE,
    sections: hyperBotsProjectDocumentGuideSections().map(({ section, covers }) => ({ section, covers })),
    howTo: 'Before writing an interactive page, read every openui-* section with hypertask_read_document({ guideSection }).',
  };
}

const isolate = (value: string) => `\u200E\u2068${value.replace(/\p{Bidi_Control}/gu, '')}\u2069`;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/[\r\n]/.test(value), 'Use one line.');
const safeTitle = line(150).refine(
  (value) => !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value),
  'Use a title without control characters.',
);
const emojiIcon = line(32).refine(
  (value) =>
    [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)].length === 1 &&
    /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u.test(value),
  'Use one emoji.',
);

const listDocumentsArgs = z.strictObject({
  projectId: line(128).describe('Dedicated project ID returned by hypertask_list_projects.'),
});

const readDocumentArgs = z
  .strictObject({
    documentId: line(128)
      .optional()
      .describe('Document view ID returned by hypertask_list_project_documents or hypertask_list_projects.'),
    guideSection: line(32)
      .optional()
      .describe('Instead of a page, read one section of the page authoring guide (section names come from hypertask_list_project_documents).'),
    offset: z
      .int()
      .min(0)
      .max(HYPER_DOCUMENT_MAX_CONTENT)
      .optional()
      .describe('Character offset into the page source to start reading at. Long pages come in parts: pass the nextOffset of the previous result to read the next part. Default 0.'),
    maxChars: z
      .int()
      .min(1_000)
      .max(HYPER_BOTS_DOCUMENT_READ_MAX)
      .optional()
      .describe(`Largest part to return, in characters (default and maximum ${HYPER_BOTS_DOCUMENT_READ_MAX}).`),
  })
  .refine(
    (input) => (input.documentId === undefined) !== (input.guideSection === undefined),
    'Pass either documentId or guideSection.',
  )
  .refine(
    (input) => input.guideSection === undefined || (input.offset === undefined && input.maxChars === undefined),
    'offset and maxChars apply to a page (documentId), not to a guide section.',
  );

const createDocumentArgs = z.strictObject({
  projectId: line(128).describe('Dedicated project ID returned by hypertask_list_projects.'),
  title: safeTitle.describe('Page title shown in the sidebar and document header.'),
  mode: z
    .enum(HYPER_DOCUMENT_MODES)
    .default('markdown')
    .describe('Editor mode: markdown, richtext, html, or interactive (OpenUI Lang dashboard/homepage).'),
  content: z
    .string()
    .max(HYPER_DOCUMENT_MAX_CONTENT)
    .default('')
    .describe('Page content matching the chosen mode (Markdown for markdown/richtext, semantic HTML for html, OpenUI Lang statements for interactive).'),
  markdownView: z
    .enum(HYPER_DOCUMENT_MARKDOWN_VIEWS)
    .optional()
    .describe('Initial Markdown view sub-mode: plain, rendered, or split.'),
  parentViewId: line(128)
    .optional()
    .describe('Optional parent document ID inside the same project to nest this page under.'),
  icon: emojiIcon.optional().describe('Optional single emoji icon for the page.'),
});

const updateDocumentArgs = z
  .strictObject({
    documentId: line(128).describe('Document ID (can be the project root page or any child document in the project).'),
    title: safeTitle.optional().describe('Optional new title for the page.'),
    mode: z
      .enum(HYPER_DOCUMENT_MODES)
      .optional()
      .describe('Optional mode to switch to: markdown, richtext, html, or interactive.'),
    content: z
      .string()
      .max(HYPER_DOCUMENT_MAX_CONTENT)
      .optional()
      .describe('New content for the active/selected mode. Without append it replaces the WHOLE page, so it must be the complete new page.'),
    append: z
      .boolean()
      .optional()
      .describe('When true, adds content at the end of a Markdown or Rich Text page instead of replacing it. A non-empty HTML or interactive page cannot be appended to; use edits.'),
    edits: z
      .array(
        z.strictObject({
          find: z.string().min(1).max(HYPER_BOTS_DOCUMENT_EDIT_MAX).describe('Exact text of the current page source (as hypertask_read_document returned it). It must occur exactly once; include surrounding lines to make it unique.'),
          replace: z.string().max(HYPER_BOTS_DOCUMENT_EDIT_MAX).describe('Text that replaces it; empty deletes it.'),
        }),
      )
      .min(1)
      .max(50)
      .optional()
      .describe('Targeted changes to the current page source, applied in order. Use this for long pages instead of rewriting the whole page with content. Cannot be combined with content, append or a mode change.'),
    markdownView: z.enum(HYPER_DOCUMENT_MARKDOWN_VIEWS).optional(),
  })
  .refine(
    (input) =>
      input.title !== undefined ||
      input.mode !== undefined ||
      input.content !== undefined ||
      input.edits !== undefined ||
      input.markdownView !== undefined,
    'Specify at least one document change (title, mode, content, edits, or markdownView).',
  )
  .refine(
    (input) => input.edits === undefined || (input.content === undefined && input.append === undefined),
    'Pass either content (with optional append) or edits, not both.',
  );

export type HyperBotsListProjectDocuments = z.output<typeof listDocumentsArgs>;
export type HyperBotsReadProjectDocument = z.output<typeof readDocumentArgs>;
export type HyperBotsCreateProjectDocument = z.output<typeof createDocumentArgs>;
export type HyperBotsUpdateProjectDocument = z.output<typeof updateDocumentArgs>;

export interface HyperBotsProjectDocumentSummary {
  documentId: string;
  title: string;
  mode: HyperDocumentMode;
  parentId: string;
  isRoot: boolean;
  path: string;
}

export class HyperBotsProjectDocuments {
  private mutations: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly request: HyperBotsProjectRequest,
    private readonly userKey: string,
    private readonly options: HyperBotsProjectDocumentsOptions = {},
  ) {}

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const work = this.mutations.then(run);
    this.mutations = work.catch(() => undefined);
    return work;
  }

  private core(signal: AbortSignal) {
    return new HyperBotsProjectCore(this.request, this.userKey, signal);
  }

  private verify(approved: string | null | undefined, fingerprint: string) {
    if (approved && approved !== fingerprint) {
      throw new HyperBotsToolError(
        'refused',
        'The target project or document changed since approval. Start a new request.',
      );
    }
  }

  private path(view: ViewPB, items: readonly ViewPB[]) {
    const byId = new Map(items.map((item) => [item.id, item]));
    const names: string[] = [];
    const seen = new Set<string>();
    let current: ViewPB | undefined = view;
    while (current && !seen.has(current.id) && hyperTaskViewExtra(current)?.is_space !== true) {
      seen.add(current.id);
      names.unshift(current.name || 'Untitled');
      current = byId.get(current.parentViewId);
    }
    return names.join(' / ');
  }

  private label(view: ViewPB, items: readonly ViewPB[]) {
    const byId = new Map(items.map((item) => [item.id, item]));
    const names: string[] = [];
    const seen = new Set<string>();
    const roots = new Set(hyperProjectViews(items).map((item) => item.id));
    let current: ViewPB | undefined = view;
    while (current && !seen.has(current.id) && hyperTaskViewExtra(current)?.is_space !== true) {
      seen.add(current.id);
      names.unshift(`\u2068${current.name || 'Untitled'}\u2069`);
      if (roots.has(current.id) || hyperIsGeneralProject(current)) break;
      current = byId.get(current.parentViewId);
    }
    return '\u200E' + names.join(' / ');
  }

  private async index(signal: AbortSignal) {
    const core = this.core(signal);
    const workspaceId = await core.pin();
    const { items } = await core.read('GetAllViews', RepeatedViewPBSchema);
    return { core, workspaceId, items };
  }

  private validateInteractiveContent(mode: HyperDocumentMode, content: string) {
    if (mode !== 'interactive' || !content.trim() || !this.options.validateOpenUi) return;
    const verdict = this.options.validateOpenUi(content);
    if (!verdict.valid) {
      const detail = verdict.errors.slice(0, 3).join('; ') || 'Invalid OpenUI Lang syntax.';
      throw new HyperBotsToolError(
        'args',
        `The interactive page OpenUI Lang could not be validated: ${detail}. Fix the program and try again; the openui-* guide sections (hypertask_read_document with guideSection) have the component reference.`,
      );
    }
  }

  /** Refuses page content that could not be saved in `mode` (invalid OpenUI Lang), before anything is created. */
  checkContent(mode: HyperDocumentMode, content: string) {
    this.validateInteractiveContent(mode, content);
  }

  private async projectScope(projectId: string, signal: AbortSignal) {
    const { core, workspaceId, items } = await this.index(signal);
    const candidate = hyperProjectViews(items).find((view) => view.id === projectId);
    if (!candidate) {
      throw new HyperBotsToolError(
        'refused',
        'Choose a dedicated top-level project returned by hypertask_list_projects. General is not a target project.',
      );
    }
    const project = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: candidate.id });
    if (project.layout !== ViewLayoutPB.Document) {
      throw new HyperBotsToolError('refused', 'The selected project does not support documents.');
    }
    return { core, workspaceId, items, project };
  }

  private async documentScope(documentId: string, signal: AbortSignal) {
    const { core, workspaceId, items } = await this.index(signal);
    if (!items.some((item) => item.id === documentId)) {
      throw new HyperBotsToolError(
        'refused',
        'That document ID is outside the current workspace or no longer exists. Run hypertask_list_project_documents first.',
      );
    }
    const view = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: documentId });
    if (view.layout !== ViewLayoutPB.Document) {
      throw new HyperBotsToolError('refused', 'That view ID is not a Document page.');
    }
    if (hyperIsGeneralProject(view)) {
      throw new HyperBotsToolError('refused', 'The General aggregate page cannot be edited as a project document.');
    }
    const project = hyperProjectForView(view, items);
    if (!project || !hyperProjectViews(items).some((item) => item.id === project.id)) {
      throw new HyperBotsToolError(
        'refused',
        'Choose a document inside a dedicated top-level project returned by hypertask_list_projects.',
      );
    }
    return { core, workspaceId, items, view, project };
  }

  // ---- List project documents ------------------------------------------------------------

  async bindListDocuments(input: HyperBotsListProjectDocuments, signal: AbortSignal): Promise<HyperBotsBinding> {
    const { core, workspaceId, items, project } = await this.projectScope(input.projectId, signal);
    await core.pin();
    return {
      destination: this.label(project, items),
      fingerprint: hash([this.userKey, workspaceId, project.id, 'list-docs']),
    };
  }

  async listProjectDocuments(
    input: HyperBotsListProjectDocuments,
    signal: AbortSignal,
    approved?: string | null,
  ): Promise<{ projectId: string; projectName: string; documents: HyperBotsProjectDocumentSummary[]; authoringGuide: ReturnType<typeof guideIndex> }> {
    const { core, workspaceId, items, project } = await this.projectScope(input.projectId, signal);
    this.verify(approved, hash([this.userKey, workspaceId, project.id, 'list-docs']));

    const candidates = items.filter(
      (view) =>
        view.layout === ViewLayoutPB.Document &&
        (view.id === project.id || hyperProjectForView(view, items)?.id === project.id),
    );
    // Keep project root first, then preserve workspace ordering for child pages.
    candidates.sort((a, b) => (a.id === project.id ? -1 : b.id === project.id ? 1 : 0));

    const documents: HyperBotsProjectDocumentSummary[] = [];
    for (const candidate of candidates) {
      const view =
        candidate.id === project.id
          ? project
          : await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: candidate.id }).catch(() => null);
      if (!view || view.layout !== ViewLayoutPB.Document) continue;
      let mode: HyperDocumentMode = hyperDocumentViewExtra(view).mode ?? 'markdown';
      if (!hyperDocumentViewExtra(view).mode) {
        const data = await core
          .read('GetDocumentData', DocumentDataPBSchema, OpenDocumentPayloadPBSchema, { documentId: view.id })
          .catch(() => null);
        if (data) mode = readHyperDocumentFromData(data).mode;
      }
      documents.push({
        documentId: view.id,
        title: view.name || 'Untitled',
        mode,
        parentId: view.parentViewId,
        isRoot: view.id === project.id,
        path: this.path(view, items),
      });
    }

    await core.pin();
    return {
      projectId: project.id,
      projectName: project.name || 'Untitled',
      documents,
      authoringGuide: guideIndex(),
    };
  }

  // ---- Read document ---------------------------------------------------------------------

  private guideSection(name: string) {
    const section = hyperBotsProjectDocumentGuideSections().find((item) => item.section === name);
    if (!section) {
      throw new HyperBotsToolError(
        'args',
        `Unknown guide section. Use one of: ${hyperBotsProjectDocumentGuideSections().map((item) => item.section).join(', ')}.`,
      );
    }
    return section;
  }

  async bindReadDocument(input: HyperBotsReadProjectDocument, signal: AbortSignal): Promise<HyperBotsBinding> {
    if (input.guideSection !== undefined) {
      this.guideSection(input.guideSection);
      return {
        destination: 'HyperTask page authoring guide',
        fingerprint: hash([this.userKey, 'doc-guide', input.guideSection]),
      };
    }
    const { core, workspaceId, items, view } = await this.documentScope(input.documentId!, signal);
    await core.pin();
    return {
      destination: this.label(view, items),
      fingerprint: hash([this.userKey, workspaceId, view.id, 'read-doc']),
    };
  }

  async readProjectDocument(
    input: HyperBotsReadProjectDocument,
    signal: AbortSignal,
    approved?: string | null,
  ) {
    if (input.guideSection !== undefined) {
      this.verify(approved, hash([this.userKey, 'doc-guide', input.guideSection]));
      const section = this.guideSection(input.guideSection);
      const all = hyperBotsProjectDocumentGuideSections();
      const next = all[all.indexOf(section) + 1];
      return { guideSection: section.section, covers: section.covers, text: section.text, nextSection: next?.section ?? null };
    }
    const { core, workspaceId, items, view, project } = await this.documentScope(input.documentId!, signal);
    this.verify(approved, hash([this.userKey, workspaceId, view.id, 'read-doc']));

    const data = await core.read('GetDocumentData', DocumentDataPBSchema, OpenDocumentPayloadPBSchema, {
      documentId: view.id,
    });
    const payload = readHyperDocumentFromData(data, hyperDocumentViewExtra(view));
    await core.pin();

    // The active mode's source is returned in parts that each fit one tool result; the model pages with nextOffset.
    const source = hyperDocumentModeContent(payload);
    const contentField = DOCUMENT_CONTENT_FIELD[payload.mode];
    const part = hyperBotsTextPart(source, input.offset ?? 0, input.maxChars ?? HYPER_BOTS_DOCUMENT_READ_MAX);
    const whole = part.offset === 0 && part.nextOffset === null;
    // The plain-text rendering only accompanies a page read whole in one small part.
    const plainText = whole ? hyperDocumentPlainText(payload) : '';
    const withPlainText = whole && JSON.stringify(plainText).length + JSON.stringify(part.text).length <= HYPER_BOTS_DOCUMENT_READ_MAX + 2_000;

    return {
      documentId: view.id,
      projectId: project.id,
      projectName: project.name || 'Untitled',
      isRoot: view.id === project.id,
      title: view.name || 'Untitled',
      path: this.path(view, items),
      mode: payload.mode,
      markdownView: payload.markdownView,
      contentField,
      [contentField]: part.text,
      contentLength: source.length,
      offset: part.offset,
      nextOffset: part.nextOffset,
      ...(part.nextOffset !== null && {
        truncated: `This part holds characters ${part.offset}-${part.end} of ${source.length}. Call hypertask_read_document again with offset: ${part.nextOffset} for the rest. To change part of this page, use hypertask_update_document with edits.`,
      }),
      ...(withPlainText && { plainText }),
    };
  }

  // ---- Create project document -----------------------------------------------------------

  private async createScope(
    input: HyperBotsCreateProjectDocument,
    signal: AbortSignal,
    approved?: string | null,
  ) {
    const { core, workspaceId, items, project } = await this.projectScope(input.projectId, signal);
    if (project.oneOfIsLocked.value) {
      throw new HyperBotsToolError('refused', 'The project is locked. Unlock it before adding a document.');
    }

    let parent = project;
    if (input.parentViewId && input.parentViewId !== project.id) {
      if (!items.some((item) => item.id === input.parentViewId)) {
        throw new HyperBotsToolError('refused', 'The parent document ID was not found in this workspace.');
      }
      const candidate = await core.read('GetView', ViewPBSchema, ViewIdPBSchema, { value: input.parentViewId });
      if (
        candidate.layout !== ViewLayoutPB.Document ||
        hyperProjectForView(candidate, items)?.id !== project.id
      ) {
        throw new HyperBotsToolError(
          'refused',
          'parentViewId must be a Document page inside the target project.',
        );
      }
      if (candidate.oneOfIsLocked.value) {
        throw new HyperBotsToolError('refused', 'The parent document is locked.');
      }
      parent = candidate;
    }

    this.validateInteractiveContent(input.mode, input.content);

    const fingerprint = hash([
      this.userKey,
      workspaceId,
      project.id,
      parent.id,
      input.title,
      input.mode,
      input.markdownView ?? null,
      input.icon ?? null,
      hash(input.content),
    ]);
    this.verify(approved, fingerprint);
    await core.pin();
    return { core, workspaceId, items, project, parent, fingerprint };
  }

  async bindCreateDocument(
    input: HyperBotsCreateProjectDocument,
    signal: AbortSignal,
  ): Promise<HyperBotsBinding> {
    const scope = await this.createScope(input, signal);
    const preview = input.content.trim().slice(0, 600);
    const card: HyperBotsCardRow[] = [
      { label: 'Project', value: isolate(scope.project.name || 'Untitled') },
      ...(scope.parent.id !== scope.project.id
        ? [{ label: 'Parent page', value: isolate(scope.parent.name || 'Untitled') }]
        : []),
      { label: 'Title', value: isolate(input.title) },
      { label: 'Mode', value: HYPER_DOCUMENT_MODE_META[input.mode].label },
      ...(input.icon ? [{ label: 'Icon', value: input.icon }] : []),
      ...(preview ? [{ label: 'Content preview', value: preview, long: true }] : []),
    ];
    return {
      destination: this.label(scope.parent, scope.items),
      fingerprint: scope.fingerprint,
      card,
    };
  }

  createProjectDocument(
    input: HyperBotsCreateProjectDocument,
    signal: AbortSignal,
    approved?: string | null,
  ): Promise<HyperBotsCreatedProjectDocument> {
    return this.serialize(async () => {
      const scope = await this.createScope(input, signal, approved);
      const { payload, initialData, extra } = hyperBotsDocumentInitial(input.mode, input.content, input.markdownView);
      const requestedId = randomUUID();

      const created = await scope.core.write('CreateView', ViewPBSchema, CreateViewPayloadPBSchema, {
        parentViewId: scope.parent.id,
        name: input.title,
        layout: ViewLayoutPB.Document,
        oneOfViewId: { case: 'viewId', value: requestedId },
        initialData,
        oneOfExtra: { case: 'extra', value: extra },
      }).catch((error: unknown) => {
        // A refusal created nothing. Any other outcome is uncertain: the page may exist under the requested ID.
        if (error instanceof HyperBotsToolError && error.kind !== 'transport') throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw new HyperBotsToolError(
          'transport',
          `${message} The page may have been created with document ID ${requestedId}. Check hypertask_list_project_documents before adding it again.`,
          { documentId: requestedId, uncertain: true },
        );
      });

      const result = {
        created: true as const,
        documentId: created.id,
        projectId: scope.project.id,
        projectName: scope.project.name || 'Untitled',
        parentId: scope.parent.id,
        title: created.name || input.title,
        mode: payload.mode,
        markdownView: payload.markdownView,
        path: this.path(created, [...scope.items, created]),
      };
      // The page exists from here on: a step that does not finish is reported with its ID, never as a failed create.
      let step: HyperBotsDocumentStep = 'content';
      try {
        // Ensure CRDT content is persisted even if CreateView initialized a default doc, then close cleanly.
        try {
          await scope.core.pin();
          await hyperDocumentWrite(this.request, { documentId: created.id, payload });
        } finally {
          await scope.core
            .writeVoid('CloseDocument', CloseDocumentPayloadPBSchema, { documentId: created.id })
            .catch(() => undefined);
        }

        step = 'mode';
        const currentExtra = hyperDocumentViewExtra(created);
        if (currentExtra.mode !== payload.mode || currentExtra.markdownView !== payload.markdownView) {
          await scope.core.writeVoid('UpdateView', UpdateViewPayloadPBSchema, {
            viewId: created.id,
            oneOfExtra: {
              case: 'extra',
              value: hyperMergeDocumentViewExtra(created, {
                mode: payload.mode,
                markdownView: payload.markdownView,
              }),
            },
          });
        }

        if (input.icon) {
          step = 'icon';
          await scope.core.writeVoid('UpdateViewIcon', UpdateViewIconPayloadPBSchema, {
            viewId: created.id,
            oneOfIcon: { case: 'icon', value: { ty: ViewIconTypePB.Emoji, value: input.icon } },
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const certain = error instanceof HyperBotsToolError && error.kind !== 'transport';
        return {
          ...result,
          partial: true,
          unfinished: { step, outcome: certain ? 'failed' : 'unknown', error: message },
          message: `The page was created (document ID ${created.id}), but its ${DOCUMENT_STEP_LABEL[step]} was not ${certain ? 'set' : 'confirmed'}. Do not create it again; check the page and finish it with hypertask_update_document.`,
        };
      }
      return result;
    });
  }

  // ---- Update project document -----------------------------------------------------------

  private computeNextPayload(
    current: HyperDocumentPayload,
    input: HyperBotsUpdateProjectDocument,
  ): HyperDocumentPayload {
    const targetMode = input.mode ?? current.mode;
    // A mode change converts the page's current content like the editor's mode switch does, so a mode-only
    // change never opens a blank page.
    const switched = hyperDocumentSwitchMode(current, targetMode);
    let next: HyperDocumentPayload = {
      ...switched,
      markdownView: input.markdownView ?? switched.markdownView,
    };

    if (input.content !== undefined) {
      let resolvedContent = input.content;
      if (input.append) {
        const existing = hyperDocumentModeContent(next, targetMode);
        // Appending is plain concatenation, which is safe only for Markdown text. Merging OpenUI statements replaces
        // every statement the new part names again (root included), so it would replace the dashboard; and a second
        // HTML document after the first is not a section of it. Those pages change only through targeted edits.
        if (existing.trim() && (targetMode === 'interactive' || targetMode === 'html')) {
          throw new HyperBotsToolError('refused', targetMode === 'interactive'
            ? 'Interactive pages with content cannot be appended to: OpenUI statements that reuse a name (root included) replace the existing ones, so the dashboard would be replaced. Read the page with hypertask_read_document and use hypertask_update_document with edits: add the new statements and add their names to root.'
            : 'HTML pages with content cannot be appended to: the new part would become a second document after the page. Read the page with hypertask_read_document and use hypertask_update_document with edits to insert the new section inside the existing body.');
        }
        if (existing.trim()) resolvedContent = `${existing.trimEnd()}\n\n${input.content}`;
      }
      this.validateInteractiveContent(targetMode, resolvedContent);
      next = hyperDocumentSetModeContent(next, targetMode, resolvedContent);
    } else if (input.edits) {
      // Edits address the source the bot read; a mode change would convert it first, so the find texts would not match.
      if (targetMode !== current.mode) {
        throw new HyperBotsToolError('refused', 'Apply edits without changing the page mode; change the mode in a separate update.');
      }
      const edited = applyDocumentEdits(hyperDocumentModeContent(next, targetMode), input.edits);
      this.validateInteractiveContent(targetMode, edited);
      next = hyperDocumentSetModeContent(next, targetMode, edited);
    }

    return next;
  }

  private async updateScope(
    input: HyperBotsUpdateProjectDocument,
    signal: AbortSignal,
    approved?: string | null,
  ) {
    const { core, workspaceId, items, view, project } = await this.documentScope(input.documentId, signal);
    if (view.oneOfIsLocked.value || project.oneOfIsLocked.value) {
      throw new HyperBotsToolError('refused', 'The document or project is locked. Unlock it before editing.');
    }

    const currentDoc = await core.read('GetDocumentData', DocumentDataPBSchema, OpenDocumentPayloadPBSchema, {
      documentId: view.id,
    });
    const currentPayload = readHyperDocumentFromData(currentDoc, hyperDocumentViewExtra(view));
    /** The stored version this edit is based on; the write refuses when the page changed after it. */
    const baseFingerprint = readHyperDocument(currentDoc).fingerprint;
    const nextPayload = this.computeNextPayload(currentPayload, input);

    const fingerprint = hash([
      this.userKey,
      workspaceId,
      project.id,
      view.id,
      view.name,
      hash(currentPayload),
      input.title ?? null,
      input.mode ?? null,
      input.append ?? false,
      input.markdownView ?? null,
      input.content !== undefined ? hash(input.content) : null,
      input.edits !== undefined ? hash(input.edits) : null,
    ]);
    this.verify(approved, fingerprint);
    await core.pin();
    return { core, workspaceId, items, view, project, currentPayload, nextPayload, baseFingerprint, fingerprint };
  }

  async bindUpdateDocument(
    input: HyperBotsUpdateProjectDocument,
    signal: AbortSignal,
  ): Promise<HyperBotsBinding> {
    const scope = await this.updateScope(input, signal);
    const card: HyperBotsCardRow[] = [
      { label: 'Project', value: isolate(scope.project.name || 'Untitled') },
      { label: 'Document', value: isolate(scope.view.name || 'Untitled') },
      ...(input.title && input.title !== scope.view.name
        ? [{ label: 'New title', value: isolate(input.title) }]
        : []),
      {
        label: 'Mode',
        value: HYPER_DOCUMENT_MODE_META[scope.nextPayload.mode].label,
      },
      {
        label: 'Action',
        value: input.append ? 'Append content'
          : input.content !== undefined ? 'Replace content'
            : input.edits ? `Edit content (${input.edits.length} ${input.edits.length === 1 ? 'change' : 'changes'})`
              : 'Update settings',
      },
      ...(input.content !== undefined
        ? [{ label: 'Content preview', value: input.content.trim().slice(0, 600) || '(Empty)', long: true }]
        : []),
      ...(input.edits ? [{ label: 'Changes', value: editsPreview(input.edits), long: true }] : []),
    ];
    return {
      destination: this.label(scope.view, scope.items),
      fingerprint: scope.fingerprint,
      card,
    };
  }

  updateProjectDocument(
    input: HyperBotsUpdateProjectDocument,
    signal: AbortSignal,
    approved?: string | null,
  ) {
    return this.serialize(async () => {
      const scope = await this.updateScope(input, signal, approved);

      // The shared writer opens the document (Rust needs that before ApplyAction) and intentionally leaves it
      // open, so an open page keeps its CRDT handle and receives DidReceiveUpdate live. It shares a per-document
      // lock with the pages' own saves and refuses when the page changed after this edit was read.
      // A title-only change does not touch the content, so a standard document is never converted by a rename.
      if (input.content !== undefined || input.edits !== undefined || input.mode !== undefined || input.markdownView !== undefined) {
        await scope.core.pin();
        let result: Awaited<ReturnType<typeof hyperDocumentWrite>>;
        try {
          result = await hyperDocumentWrite(this.request, {
            documentId: scope.view.id,
            payload: scope.nextPayload,
            base: scope.baseFingerprint,
          });
        } catch (error) {
          throw new HyperBotsToolError('transport', `The page could not be saved: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (result.status === 'conflict') {
          throw new HyperBotsToolError(
            'refused',
            'The page changed while this edit was being saved (someone may be editing it). Read it again with hypertask_read_document and retry.',
          );
        }
      }

      const currentExtra = hyperDocumentViewExtra(scope.view);
      const extraChanged =
        currentExtra.mode !== scope.nextPayload.mode ||
        currentExtra.markdownView !== scope.nextPayload.markdownView;
      const titleChanged = input.title !== undefined && input.title !== scope.view.name;

      if (titleChanged || extraChanged) {
        await scope.core.writeVoid('UpdateView', UpdateViewPayloadPBSchema, {
          viewId: scope.view.id,
          ...(titleChanged ? { oneOfName: { case: 'name', value: input.title! } } : {}),
          ...(extraChanged
            ? {
                oneOfExtra: {
                  case: 'extra',
                  value: hyperMergeDocumentViewExtra(scope.view, {
                    mode: scope.nextPayload.mode,
                    markdownView: scope.nextPayload.markdownView,
                  }),
                },
              }
            : {}),
        });
      }

      await scope.core.pin();
      return {
        updated: true,
        documentId: scope.view.id,
        projectId: scope.project.id,
        projectName: scope.project.name || 'Untitled',
        isRoot: scope.view.id === scope.project.id,
        title: input.title ?? (scope.view.name || 'Untitled'),
        mode: scope.nextPayload.mode,
        markdownView: scope.nextPayload.markdownView,
        path: this.path(scope.view, scope.items),
      };
    });
  }
}

export function hyperBotsProjectDocumentTools(
  documents: HyperBotsProjectDocuments,
): HyperBotsProjectDocumentTool[] {
  const tool = <S extends z.ZodType>(
    name: HyperBotsProjectDocumentToolName,
    access: HyperBotsAccess,
    schema: S,
    description: string,
    summarize: (args: z.output<S>) => string,
    run: (args: z.output<S>, signal: AbortSignal, fingerprint?: string | null) => Promise<unknown>,
    bind: (args: z.output<S>, signal: AbortSignal) => ReturnType<NonNullable<HyperBotsTool['bind']>>,
  ): HyperBotsProjectDocumentTool => ({
    name,
    access,
    description,
    parameters: z.toJSONSchema(schema),
    parse: (args) => hyperBotsParseArgs(schema, args),
    summarize: (args) => summarize(args as z.output<S>),
    run: (args, signal, fingerprint) => run(args as z.output<S>, signal, fingerprint),
    bind: (args, signal) => bind(args as z.output<S>, signal),
  });

  return [
    tool(
      'hypertask_list_project_documents',
      'read',
      listDocumentsArgs,
      'List all Document pages in a dedicated HyperTask project, including its root homepage document and nested child pages with their document IDs and modes (markdown, richtext, html, interactive). The result includes authoringGuide: how to pick a mode and the index of the OpenUI Lang guide sections; read those with hypertask_read_document({ guideSection }) before writing an interactive page. Call this before creating or rewriting a page.',
      () => 'List project documents',
      (args, signal, fingerprint) => documents.listProjectDocuments(args, signal, fingerprint),
      (args, signal) => documents.bindListDocuments(args, signal),
    ),
    tool(
      'hypertask_read_document',
      'read',
      readDocumentArgs,
      'Read a HyperTask project document by documentId, returning its title, editor mode and its source in the active mode (Markdown, HTML or OpenUI Lang; contentField names the field). A long page comes in parts: when nextOffset is not null, call again with offset: nextOffset until it is null, and join the parts in order. Or pass guideSection (instead of documentId) to read one section of the page authoring guide listed by hypertask_list_project_documents.',
      (args) => (args.guideSection !== undefined ? 'Read page authoring guide' : 'Read project document'),
      (args, signal, fingerprint) => documents.readProjectDocument(args, signal, fingerprint),
      (args, signal) => documents.bindReadDocument(args, signal),
    ),
    tool(
      'hypertask_create_document',
      'write',
      createDocumentArgs,
      'Create a new Document page inside a dedicated HyperTask project in markdown, richtext, html, or interactive (OpenUI Lang) mode. Use mode="interactive" with valid OpenUI Lang for interactive dashboards and dynamic homepages, mode="html" for a styled static homepage, and markdown for written pages. Follow the authoring guide (hypertask_list_project_documents, then hypertask_read_document with guideSection). The page opens in the project sidebar.',
      (args) => `Create ${HYPER_DOCUMENT_MODE_META[args.mode].shortLabel} document “\u200E\u2068${args.title}\u2069”`,
      (args, signal, fingerprint) => documents.createProjectDocument(args, signal, fingerprint),
      (args, signal) => documents.bindCreateDocument(args, signal),
    ),
    tool(
      'hypertask_update_document',
      'write',
      updateDocumentArgs,
      'Edit an existing HyperTask project document (including the project root homepage or any child page). Can update title, switch mode (markdown/richtext/html/interactive), replace the whole content (content must then be the complete new page), append content to a Markdown or Rich Text page (append=true; a non-empty HTML or interactive page takes edits instead), or apply targeted edits: exact find/replace pairs against the source hypertask_read_document returned, each find matching exactly once. For a long page (read in parts), prefer edits over rewriting it. Open tabs update live.',
      (args) =>
        args.title
          ? `Update document “\u200E\u2068${args.title}\u2069”`
          : args.append
            ? 'Append to project document'
            : 'Update project document',
      (args, signal, fingerprint) => documents.updateProjectDocument(args, signal, fingerprint),
      (args, signal) => documents.bindUpdateDocument(args, signal),
    ),
  ];
}
