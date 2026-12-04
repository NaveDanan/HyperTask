// Adapted from OpenAI Codex assistant directives, Copyright 2025 OpenAI, Apache-2.0.
// See resources/assets/licenses/OpenAI-Codex.txt.
import { HyperBotArtifact, hyperBotWorkspaceFileName, type HyperBotArtifact as Artifact } from '@shared/HyperBotFiles';
import { hyperBotMapPromptProse } from '@shared/HyperBotPromptContext';

const fields = new Set(['path', 'label', 'sheet', 'range', 'projectId']);
const attribute = /[ \t]*([a-zA-Z]+)[ \t]*=[ \t]*(?:"((?:\\"|[^"\r\n])*)"|'((?:\\'|[^'\r\n])*)'|([^{}"'\s]+))/y;
const close = /[ \t]*}/y;
const metadata = HyperBotArtifact.pick({ label: true, sheet: true, range: true, projectId: true });
// A directive inside a sentence leaves the file's label or name behind, so the sentence still reads.
const literal = (text: string) => text.replace(/[\\`*_[\]<>#|~]/g, '\\$&');

function readDirective(suffix: string) {
  const args: Record<string, string> = Object.create(null);
  let index = 0;
  while (true) {
    close.lastIndex = index;
    if (close.test(suffix)) {
      const name = args.path && hyperBotWorkspaceFileName(args.path);
      const parsed = metadata.safeParse({
        label: args.label,
        sheet: args.sheet,
        range: args.range,
        projectId: args.projectId,
      });
      return name && parsed.success ? { end: close.lastIndex, name, metadata: parsed.data } : undefined;
    }
    attribute.lastIndex = index;
    const match = attribute.exec(suffix);
    if (!match) return;
    const [, key, double, single, unquoted] = match;
    if (!fields.has(key!) || Object.hasOwn(args, key!)) return;
    args[key!] = double?.replaceAll('\\"', '"') ?? single?.replaceAll("\\'", "'") ?? unquoted!;
    if (/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(args[key]!)) return;
    index = attribute.lastIndex;
  }
}

export function hyperBotReplyArtifacts(
  content: string,
  resolve: (name: string, options?: { projectId?: string }) => Artifact,
) {
  const artifacts = new Map<string, Artifact>();
  const text = hyperBotMapPromptProse(content, line => {
    if (!line.includes(':artifact{') || /^[ \t]{4}|^\t/.test(line)) return line;
    const tokens = [...line.matchAll(/\\.|`+|:+artifact\{/g)];
    const tickEnds = new Map<number, number>();
    const lastTick = new Map<number, number>();
    for (const token of tokens.toReversed()) {
      if (token[0][0] !== '`') continue;
      const next = lastTick.get(token[0].length);
      if (next !== undefined) tickEnds.set(token.index, next + token[0].length);
      lastTick.set(token[0].length, token.index);
    }
    let result = '', copied = 0, skip = 0;
    for (const token of tokens) {
      if (token.index < skip) continue;
      const codeEnd = tickEnds.get(token.index);
      if (codeEnd !== undefined) { skip = codeEnd; continue; }
      if (artifacts.size >= 12 || !/^:{1,3}artifact\{$/.test(token[0])) continue;
      const start = token.index + token[0].length;
      const directive = readDirective(line.slice(start, start + 1024));
      if (!directive) continue;
      skip = start + directive.end;
      try {
        const file = resolve(directive.name, directive.metadata.projectId ? { projectId: directive.metadata.projectId } : undefined);
        const key = (file.projectId ?? '') + '\0' + file.name;
        artifacts.set(key, { ...file, ...directive.metadata });
        const before = line.slice(copied, token.index);
        result += before + (/\S/.test(result + before) ? literal(directive.metadata.label ?? file.name) : '');
        copied = skip;
      } catch { /* unavailable file: retain the original reply text */ }
    }
    return result + line.slice(copied);
  });
  return { text, artifacts: [...artifacts.values()] };
}
