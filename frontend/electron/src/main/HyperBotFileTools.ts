import { z } from 'zod';
import { createHash } from 'node:crypto';
import { HYPER_BOT_FILE_READ_LENGTH, HyperBotFileName, hyperBotFileExtension, hyperBotIsTextFile } from '@shared/HyperBotFiles';
import { HYPER_BOTS_TOOLS, type HyperBotsToolName } from '@shared/HyperBots';
import { HyperBotCreateFile, HyperBotCreateFileParameters, hyperBotGenerateFile } from './HyperBotGenerateFiles';
import { HyperBotsToolError, type HyperBotsTool } from './HyperBotsRuntime';
import { HyperBotPatchOutcomeError, type HyperBotWorkspace } from './HyperBotWorkspace';
import { hyperBotParsePatch } from './HyperBotPatch';
import { hyperBotValidateDocument } from './HyperBotDocuments';

const Offset = z.int().min(0).optional();
const List = z.strictObject({ offset: Offset, limit: z.int().min(1).max(40).optional() });
const Read = z.strictObject({ name: HyperBotFileName, offset: Offset, limit: z.int().min(1).max(HYPER_BOT_FILE_READ_LENGTH).optional() });
const Search = z.strictObject({ query: z.string().trim().min(1).max(120), name: HyperBotFileName.optional(), offset: Offset,
  limit: z.int().min(1).max(8).optional() });
const Patch = z.strictObject({ patch: z.string().min(1).max(32_000) });

function fileTool<S extends z.ZodType>(
  name: HyperBotsToolName, description: string, schema: S,
  perform: (botId: string, args: z.output<S>, signal: AbortSignal, beforeFileWrite?: () => void) => unknown | Promise<unknown>,
  parameters: z.ZodType = schema,
): HyperBotsTool {
  return {
    name, access: HYPER_BOTS_TOOLS[name].access, description,
    parameters: z.toJSONSchema(parameters, { target: 'draft-7', io: 'input' }),
    parse: args => schema.parse(args),
    summarize: args => HYPER_BOTS_TOOLS[name].label + (args && typeof args === 'object' && 'name' in args ? ' · ' + args.name : ''),
    async run(args, signal, _fingerprint, options) {
      signal.throwIfAborted();
      if (!options?.botId) throw new HyperBotsToolError('refused', 'The bot folder is unavailable.');
      try { return await perform(options.botId, schema.parse(args), signal, options.beforeFileWrite); }
      catch (error) {
        signal.throwIfAborted();
        if (error instanceof HyperBotPatchOutcomeError) throw error;
        throw new HyperBotsToolError('refused', error instanceof Error ? error.message : 'The bot folder operation failed.');
      }
    },
  };
}

function bindPatch(workspace: HyperBotWorkspace): NonNullable<HyperBotsTool['bind']> {
  return async (args, signal, botId) => {
    signal.throwIfAborted();
    if (!botId) throw new Error('The bot folder is unavailable.');
    const operations = hyperBotParsePatch(Patch.parse(args).patch);
    const known = new Set(workspace.list(botId).map(file => file.name));
    const hashes: string[] = [];
    const card = operations.flatMap(operation => {
      const { name, kind } = operation;
      if (kind !== 'add') {
        if (!known.has(name)) throw new Error('File not found: ' + name);
        hashes.push(workspace.reference(botId, name).digest);
      }
      const moveTo = kind === 'update' ? operation.moveTo : undefined;
      if (moveTo) return [{ label: 'Move from', value: 'files/' + name }, { label: 'Move to', value: 'files/' + moveTo }];
      return [{ label: kind === 'add' ? 'Add' : kind === 'delete' ? 'Delete' : 'Update', value: 'files/' + name }];
    });
    const fingerprint = createHash('sha256').update(JSON.stringify([botId, card, hashes])).digest('hex');
    return { destination: 'Bot folder', fingerprint, card, ...(operations.every(operation => operation.kind === 'add') && { newFilesOnly: true as const }) };
  };
}

async function verifyFile(workspace: HyperBotWorkspace, file: ReturnType<HyperBotWorkspace['create']>, signal: AbortSignal) {
  try {
    const { text, truncated, extractionWarnings, ...structure } = await workspace.extract(file, signal);
    const warnings = [
      ...(truncated ? ['Text extraction reached its limit.'] : []),
      ...(!text ? ['No readable text was found.'] : []),
      ...(extractionWarnings ? [extractionWarnings + ' warning(s) from the Word extractor.'] : []),
    ];
    return { readable: true, ...structure, preview: text.slice(0, 800).split('\n').slice(0, 8).join('\n'), warnings };
  } catch {
    return { readable: false, warnings: [signal.aborted ? 'Read-back was interrupted.' : 'The saved file could not be read back.'] };
  }
}

export function hyperBotFileTools(workspace: HyperBotWorkspace): HyperBotsTool[] {
  return [
    fileTool('bot_list_files', 'List files in your own bot folder with their names and byte sizes. Use offset and limit to page, passing nextOffset to continue.', List, (botId, { offset = 0, limit = 40 }) => {
      const files = workspace.list(botId);
      return { files: files.slice(offset, offset + limit), nextOffset: offset + limit < files.length ? offset + limit : null };
    }),
    fileTool('bot_read_file', 'Read extracted text from a text, PDF, Word, Excel or PowerPoint file in your bot folder. Offsets and limits are in UTF-16 characters. Pass nextOffset to continue.', Read,
      async (botId, { name, offset = 0, limit = HYPER_BOT_FILE_READ_LENGTH }, signal) => {
        const { text, truncated } = await workspace.extract({ botId, name }, signal);
        return { name, offset, text: text.slice(offset, offset + limit), nextOffset: offset + limit < text.length ? offset + limit : null, truncated };
      }),
    fileTool('bot_search_files', 'Grep extracted text for a literal phrase (case-insensitive), optionally in one file. Returns up to three matching lines per file, each with its line and character offset. Use nextOffset to page candidate files.', Search,
      async (botId, { name, query, offset = 0, limit = 8 }, signal) => {
        const files = name ? [{ name }] : workspace.list(botId).filter(file => hyperBotIsTextFile(file.name) || ['pdf', 'docx', 'xlsx', 'pptx'].includes(hyperBotFileExtension(file.name)));
        const hits: { name: string; line: number; offset: number; excerpt: string }[] = [];
        const unreadable: string[] = [];
        const needle = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
        const end = Math.min(offset + limit, files.length);
        for (const file of files.slice(offset, end)) {
          signal.throwIfAborted();
          try {
            const { text } = await workspace.extract({ botId, name: file.name }, signal);
            let start = 0, matches = 0;
            for (const [index, value] of text.split('\n').entries()) {
              const match = value.search(needle);
              if (match >= 0) {
                hits.push({ name: file.name, line: index + 1, offset: start + match, excerpt: value.slice(Math.max(0, match - 100), match + query.length + 100) });
                if (++matches === 3) break;
              }
              start += value.length + 1;
            }
          } catch { signal.throwIfAborted(); unreadable.push(file.name); }
        }
        return { hits, unreadable, nextOffset: end < files.length ? end : null };
      }),
    fileTool('bot_create_file',
      'Create and attach a new file to your reply. Supply a matching name and format. Word takes blocks, Excel takes sheets, PowerPoint takes slides, and md/txt/csv/json/html take text. For an Excel formula use {"value":"=SUM(A1:A5)","formula":true}; ordinary strings stay text. A numbered suffix is added to duplicate names. Check the read-back verification and correct any issues before replying.',
      HyperBotCreateFile, async (botId, args, signal, beforeFileWrite) => {
        const { bytes, type } = await hyperBotGenerateFile(args);
        await hyperBotValidateDocument(args.name, bytes, signal);
        signal.throwIfAborted();
        beforeFileWrite?.();
        const file = workspace.create(botId, args.name, bytes, type);
        return { file, verification: await verifyFile(workspace, file, signal) };
      }, HyperBotCreateFileParameters),
    { ...fileTool('bot_apply_patch',
      'Edit .md, .txt, .csv, .json, or .html in your own bot folder. Use Codex apply_patch syntax: *** Begin Patch, then *** Add File: name (+ lines), *** Delete File: name, or *** Update File: name (optional *** Move to: name, then @@ or @@ context and lines prefixed with space, - or +). End with *** End Patch. Names are relative to the files folder. Read a changed file to verify it and use :artifact{path="file name"} in your reply to share it.',
      Patch, (botId, { patch }, _signal, beforeFileWrite) => workspace.applyPatch(botId, patch, beforeFileWrite)), bind: bindPatch(workspace) },
  ];
}
