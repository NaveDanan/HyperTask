import { z } from 'zod';
import { HYPER_BOT_FILE_READ_LENGTH, HyperBotFileName, hyperBotSupportsUpload } from '@shared/HyperBotFiles';
import { HYPER_BOTS_TOOLS, type HyperBotsToolName } from '@shared/HyperBots';
import { HyperBotCreateFile, HyperBotCreateFileParameters, hyperBotGenerateFile } from './HyperBotGenerateFiles';
import { HyperBotsToolError, type HyperBotsTool } from './HyperBotsRuntime';
import type { HyperBotWorkspace } from './HyperBotWorkspace';

const Offset = z.int().min(0).optional();
const List = z.strictObject({ offset: Offset });
const Read = z.strictObject({ name: HyperBotFileName, offset: Offset, limit: z.int().min(1).max(HYPER_BOT_FILE_READ_LENGTH).optional() });
const Search = z.strictObject({ query: z.string().trim().min(1).max(120), name: HyperBotFileName.optional(), offset: Offset });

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
        throw new HyperBotsToolError('refused', error instanceof Error ? error.message : 'The bot folder operation failed.');
      }
    },
  };
}

export function hyperBotFileTools(workspace: HyperBotWorkspace): HyperBotsTool[] {
  return [
    fileTool('bot_list_files', 'List files in your own bot folder. Pass nextOffset to continue.', List, (botId, { offset = 0 }) => {
      const files = workspace.list(botId);
      return { files: files.slice(offset, offset + 40), nextOffset: offset + 40 < files.length ? offset + 40 : null };
    }),
    fileTool('bot_read_file', 'Read extracted text from a text, PDF, Word, Excel or PowerPoint file in your bot folder. Offsets and limits are in UTF-16 characters. Pass nextOffset to continue.', Read,
      async (botId, { name, offset = 0, limit = HYPER_BOT_FILE_READ_LENGTH }, signal) => {
        const { text, truncated } = await workspace.extract({ botId, name }, signal);
        return { name, offset, text: text.slice(offset, offset + limit), nextOffset: offset + limit < text.length ? offset + limit : null, truncated };
      }),
    fileTool('bot_search_files', 'Search extracted text in your bot folder for a literal phrase, optionally in one named file. Offsets page through matching candidate files. Return excerpts only.', Search,
      async (botId, { name, query, offset = 0 }, signal) => {
        const files = name ? [{ name }] : workspace.list(botId).filter(file => hyperBotSupportsUpload(file.name));
        const hits: { name: string; offset: number; excerpt: string }[] = [];
        const unreadable: string[] = [];
        const needle = query.toLowerCase();
        const end = Math.min(offset + 8, files.length);
        for (const file of files.slice(offset, end)) {
          signal.throwIfAborted();
          try {
            const { text } = await workspace.extract({ botId, name: file.name }, signal);
            const match = text.toLowerCase().indexOf(needle);
            if (match >= 0) hits.push({ name: file.name, offset: Math.max(0, match - 100), excerpt: text.slice(Math.max(0, match - 100), match + query.length + 100) });
          } catch { signal.throwIfAborted(); unreadable.push(file.name); }
        }
        return { hits, unreadable, nextOffset: end < files.length ? end : null };
      }),
    fileTool('bot_create_file',
      'Create and attach a new file to your reply. Supply a matching name and format. Word takes blocks, Excel takes sheets, PowerPoint takes slides, and md/txt/csv/json/html take text. For an Excel formula use {"value":"=SUM(A1:A5)","formula":true}; ordinary strings stay text. A numbered suffix is added to duplicate names.',
      HyperBotCreateFile, async (botId, args, signal, beforeFileWrite) => {
        const { bytes, type } = await hyperBotGenerateFile(args);
        signal.throwIfAborted();
        beforeFileWrite?.();
        return { file: workspace.create(botId, args.name, bytes, type) };
      }, HyperBotCreateFileParameters),
  ];
}
