import { describe, expect, it } from 'vitest';
import { HyperTheatreReplyParser, hyperTheatreApply, hyperTheatrePath, hyperTheatreParseReply, type HyperTheatreParseEvent } from './HyperTheatreProtocol';

const APP = 'import { Stage } from \'hyper\';\nexport default function App() { return <Stage />; }\n';
const reply = `<app name="Habit Garden" subtitle="Grow a plant per habit" icon="leaf" color="mint" world="garden">
<file path="App.tsx">
${APP}</file>
<file path="parts/Plant.tsx">
export function Plant() { return <svg />; }
</file>
</app>`;

describe('hyperTheatreParseReply', () => {
  it('reads the header and whole files', () => {
    const parsed = hyperTheatreParseReply(reply);
    expect(parsed.header).toEqual({ name: 'Habit Garden', subtitle: 'Grow a plant per habit', icon: 'leaf', color: 'mint', world: 'garden' });
    expect(parsed.blocks).toEqual([{ kind: 'file', path: 'App.tsx', content: APP }, { kind: 'file', path: 'parts/Plant.tsx', content: 'export function Plant() { return <svg />; }\n' }]);
    expect(parsed).toMatchObject({ truncated: false, ended: true, ok: false });
  });

  it('strips fences around the reply and around a block, and accepts single quotes', () => {
    const parsed = hyperTheatreParseReply("Sure! Here it is:\n```xml\n<app name='Plan' world='ink'>\n<file path='App.tsx'>\n```tsx\n" + APP + "```\n</file>\n</app>\n```\nEnjoy.");
    expect(parsed.header).toMatchObject({ name: 'Plan', world: 'ink' });
    expect(parsed.blocks).toEqual([{ kind: 'file', path: 'App.tsx', content: APP }]);
  });

  it('defaults invalid icon, colour and world, cuts the name and keeps gershayim', () => {
    const parsed = hyperTheatreParseReply('<app name="אפליקציה של צה"ל עם שם ארוך מאוד מאוד מאוד מאוד" icon="rocket" color="red" world="space" hue="400">\n<file path="App.tsx">\nx\n</file>\n</app>');
    expect(parsed.header?.name).toHaveLength(36);
    expect(parsed.header?.name).toContain('צה"ל');
    expect(parsed.header).toEqual({ name: parsed.header?.name, hue: 40 });
  });

  it('drops unsafe paths and normalises common slips', () => {
    expect(hyperTheatrePath('../etc/passwd.ts')).toBeUndefined();
    expect(hyperTheatrePath('index.html')).toBeUndefined();
    expect(hyperTheatrePath('parts/__proto__.tsx')).toBeUndefined();
    expect(hyperTheatrePath('./src/App.jsx')).toBe('App.tsx');
    expect(hyperTheatrePath('src/parts/List.js')).toBe('parts/List.ts');
    const parsed = hyperTheatreParseReply('<app name="A">\n<file path="../x.tsx">\nbad\n</file>\n<file path="App.tsx">\nok\n</file>\n</app>');
    expect(parsed.blocks.map(block => block.path)).toEqual(['App.tsx']);
    expect(parsed.dropped).toEqual(['../x.tsx']);
  });

  it('marks an unclosed block truncated and discards it', () => {
    const parsed = hyperTheatreParseReply(reply.split('<file path="parts/Plant.tsx">')[0] + '<file path="parts/Plant.tsx">\nexport function Pla');
    expect(parsed.truncated).toBe(true);
    expect(parsed.blocks.map(block => block.path)).toEqual(['App.tsx']);
  });

  it('closes a file that forgot </file> when the next block starts, and a closing tag glued to code', () => {
    const parsed = hyperTheatreParseReply('<app name="A">\n<file path="App.tsx">\nconst a = 1;\n<file path="parts/B.tsx">\nexport const B = 2;</file>\n</app>');
    expect(parsed.blocks).toEqual([{ kind: 'file', path: 'App.tsx', content: 'const a = 1;\n' }, { kind: 'file', path: 'parts/B.tsx', content: 'export const B = 2;\n' }]);
    expect(parsed.truncated).toBe(false);
  });

  it('never treats JSX components as tags', () => {
    const code = 'export default function App() {\n  return (\n<Edit path="x">\n</Edit>\n<App />\n</File>\n  );\n}';
    const parsed = hyperTheatreParseReply(`<app name="A">\n<file path="App.tsx">\n${code}\n</file>\n</app>`);
    expect(parsed.blocks).toEqual([{ kind: 'file', path: 'App.tsx', content: code + '\n' }]);
  });

  it('ignores <think> text, also when the opening tag is missing', () => {
    expect(hyperTheatreParseReply('<think>\nmaybe <file path="App.tsx">\nwrong\n</file>\n</think>\n' + reply).blocks).toHaveLength(2);
    expect(hyperTheatreParseReply('plan: <file path="Bad.tsx">\nx\n</file>\n</think>\n' + reply).blocks.map(block => block.path)).toEqual(['App.tsx', 'parts/Plant.tsx']);
  });

  it('reads a lone fenced component as App.tsx, and named fences as files', () => {
    expect(hyperTheatreParseReply('Here:\n```tsx\n' + APP + '```').blocks).toEqual([{ kind: 'file', path: 'App.tsx', content: APP }]);
    expect(hyperTheatreParseReply('```tsx\nconst x = 1;\n```').blocks).toEqual([]);
    const named = hyperTheatreParseReply('**App.tsx**\n```tsx\n' + APP + '```\n```tsx parts/List.tsx\nexport const List = 1;\n```');
    expect(named.blocks.map(block => block.path)).toEqual(['App.tsx', 'parts/List.tsx']);
  });

  it('parses edits with sloppy markers, several hunks and a missing final marker', () => {
    const parsed = hyperTheatreParseReply('<edit path="App.tsx">\n<<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE\n<<<<<<< SEARCH\nc\n=======\nd\n</edit>');
    expect(parsed.blocks).toEqual([{ kind: 'edit', path: 'App.tsx', hunks: [{ search: 'a', replace: 'b' }, { search: 'c', replace: 'd' }] }]);
    const inFile = hyperTheatreParseReply('<file path="App.tsx">\n<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE\n</file>');
    expect(inFile.blocks[0]).toMatchObject({ kind: 'edit' });
  });

  it('recognises an OK polish reply', () => {
    expect(hyperTheatreParseReply('OK').ok).toBe(true);
    expect(hyperTheatreParseReply('```\nOK.\n```').ok).toBe(true);
    expect(hyperTheatreParseReply('I will change the header').ok).toBe(false);
  });

  it('streams the same blocks as the final parse, whatever the chunking', () => {
    for (const size of [1, 7, 64, 10000]) {
      const parser = new HyperTheatreReplyParser(), events: HyperTheatreParseEvent[] = [];
      for (let at = 0; at < reply.length; at += size) events.push(...parser.push(reply.slice(at, at + size)));
      const final = parser.finish();
      expect(events[0]).toMatchObject({ kind: 'header' });
      expect(events.filter(event => event.kind === 'block').map(event => event.kind === 'block' && event.block)).toEqual(final.blocks);
      expect(final.blocks).toEqual(hyperTheatreParseReply(reply).blocks);
    }
  });
});

describe('hyperTheatreApply', () => {
  const files = { 'App.tsx': 'function App() {\n    return <Stage>\n      <Hero title="A" />\n    </Stage>;\n}\n' };
  it('applies an exact unique match', () => {
    const result = hyperTheatreApply(files, [{ kind: 'edit', path: 'App.tsx', hunks: [{ search: '      <Hero title="A" />', replace: '      <Hero title="B" />' }] }]);
    expect(result.files['App.tsx']).toContain('title="B"');
    expect(result).toMatchObject({ changed: ['App.tsx'], problems: [] });
  });
  it('matches ignoring per-line indentation and re-indents', () => {
    const result = hyperTheatreApply(files, [{ kind: 'edit', path: 'App.tsx', hunks: [{ search: 'return <Stage>\n  <Hero title="A" />', replace: 'return <Stage>\n  <Hero title="C" />' }] }]);
    expect(result.files['App.tsx']).toBe('function App() {\n    return <Stage>\n      <Hero title="C" />\n    </Stage>;\n}\n');
  });
  it('reports an ambiguous or missing match and leaves the file alone', () => {
    const result = hyperTheatreApply({ 'App.tsx': 'a\na\n' }, [{ kind: 'edit', path: 'App.tsx', hunks: [{ search: 'a', replace: 'b' }] }, { kind: 'edit', path: 'parts/X.tsx', hunks: [{ search: 'z', replace: 'y' }] }]);
    expect(result.files['App.tsx']).toBe('a\na\n');
    expect(result.changed).toEqual([]);
    expect(result.problems.map(problem => problem.message)).toEqual([expect.stringContaining('Send the whole file'), expect.stringContaining('whole <file> block')]);
  });
  it('replaces and creates whole files, and an empty SEARCH creates a new file', () => {
    const result = hyperTheatreApply(files, [{ kind: 'file', path: 'parts/A.tsx', content: 'x\n' }, { kind: 'edit', path: 'parts/B.tsx', hunks: [{ search: '', replace: 'y' }] }]);
    expect(result.files).toMatchObject({ 'parts/A.tsx': 'x\n', 'parts/B.tsx': 'y\n' });
    expect(result.changed).toEqual(['parts/A.tsx', 'parts/B.tsx']);
  });
});

