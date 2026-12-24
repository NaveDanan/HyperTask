import { describe, expect, it } from 'vitest';
import { hyperAppPromptRules } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import type { HyperAppCode } from '@shared/HyperAppCode';
import { HYPER_THEATRE_MANIFEST, HYPER_THEATRE_TYPES } from '@shared/HyperTheatre/HyperTheatreManifest';
import { HYPER_THEATRE_WORLDS } from '@shared/HyperTheatre/HyperTheatreContract';
import { hyperTheatreCompile } from './HyperTheatreCompile';
import {
  hyperTheatreContinueMessage, hyperTheatreFindingList, hyperTheatreFitFiles, hyperTheatreRepairMessage, hyperTheatreReplySoFar,
  hyperTheatreSystemPrompt, hyperTheatreUserMessage,
} from './HyperTheatrePrompts';

const input = { id: '00000000-0000-4000-8000-000000000000', request: 'Track my reading', linked: false, transport: { kind: 'endpoint' as const, model: 'm' } };

describe('hyperTheatreSystemPrompt', () => {
  it('is byte-stable per language and differs between languages', () => {
    expect(hyperTheatreSystemPrompt('en-US')).toBe(hyperTheatreSystemPrompt('en-US'));
    expect(hyperTheatreSystemPrompt('he')).not.toBe(hyperTheatreSystemPrompt('en-US'));
    expect(hyperTheatreSystemPrompt('he')).toContain('Hebrew');
  });
  it('carries the served manifest and capability rules, every world and the hard rules', () => {
    const text = hyperTheatreSystemPrompt('en-US');
    for (const entry of HYPER_THEATRE_MANIFEST) {
      if (entry.hidden) expect(text).not.toContain(entry.signature);
      else expect(text).toContain(entry.signature);
    }
    expect(HYPER_THEATRE_MANIFEST.some(entry => entry.hidden)).toBe(true);
    expect(text).toContain(hyperAppPromptRules());
    expect(hyperAppPromptRules()).toContain('saveFile(name, data)');
    expect(text).not.toContain('No network');
    expect(text).toContain('only through what the hyper module exports, as the capability rules below describe');
    // Stays true as capabilities land: no list of today's capabilities in the general rules.
    expect(text).not.toMatch(/today saveFile|Apps cannot print/);
    // Escapes the model should write stay escapes: no invisible or control characters in the prompt itself.
    expect(text).not.toMatch(/[\uFEFF\r]/);
    expect(text).toContain("A CSV you build starts with '\\uFEFF', ends rows with '\\r\\n',");
    // A web address goes through request() from 'hyper'; every other way out stays closed.
    expect(hyperAppPromptRules()).toContain('request(url, options)');
    expect(text).toContain("a web address is reached only by passing it to request() from 'hyper'. No fetch, XMLHttpRequest, WebSocket or EventSource, no external images, fonts or stylesheets");
    expect(text).not.toMatch(/no URLs/i);
    for (const entry of HYPER_THEATRE_TYPES) expect(text).toContain(entry.signature);
    expect(text).toContain('These components take no children; give their content through props (label, value, checked or options on the form controls): Tabs, Opening,');
    for (const world of HYPER_THEATRE_WORLDS) expect(text).toContain(`- ${world}:`);
    for (const rule of ['At most 6 files, each at most 180 lines', 'export default function App()', "'motion/react'", '<Stage>', 'bg-surface', 'dir="auto"', 'useCollection', 'seed', 'signature moment', 'localStorage', 'ms- me-', 'only when that flag is true'])
      expect(text).toContain(rule);
    expect(hyperTheatreSystemPrompt('he')).toContain('dir="rtl"');
  });
  it('teaches with patterns that compile cleanly, not with an example app', async () => {
    const text = hyperTheatreSystemPrompt('en-US');
    const blocks = [...text.matchAll(/```tsx\n([\s\S]*?)\n```/g)].map(match => match[1]!);
    expect(blocks).toHaveLength(3);
    expect(text).not.toContain('<app name="Short name" subtitle="One line about what it does" icon="leaf" color="mint" world="garden">\n<file path="App.tsx">\nimport');
    // The two fragments become one component; every name they use is imported, as the prompt demands.
    const fragments = `import { useStored, useFiles, FileDrop, Stage, Button, Slider, Stat, CountUp, format, can, saveFile, toast } from 'hyper';
export default function App() {
  ${blocks[1]!.split('\n').filter(line => line.startsWith('const')).join('\n  ')}
  ${blocks[2]!.split('\n').filter(line => line.startsWith('const')).join('\n  ')}
  return <Stage>
    ${blocks[1]!.split('\n').filter(line => !line.startsWith('const')).join('\n    ')}
    ${blocks[2]!.split('\n').filter(line => !line.startsWith('const')).join('\n    ')}
  </Stage>;
}`;
    for (const source of [blocks[0]!, fragments]) {
      const app: HyperAppCode = { format: 'hyper-app-code', version: 3, name: 'Pattern', subtitle: '', icon: 'grid', color: 'ocean', files: { 'App.tsx': source } };
      const compiled = await hyperTheatreCompile(app);
      expect(compiled.diagnostics).toEqual([]);
    }
  }, 30000);
  it('teaches the file library, not the hidden attachment hook', () => {
    const text = hyperTheatreSystemPrompt('en-US');
    expect(text).not.toContain('useAttachments');
    expect(text).not.toContain('cannot be renamed or removed');
    expect(hyperTheatreFindingList([{ code: 'csp-violation', detail: 'x' }], {})).toContain('useFiles');
  });
  it('keeps the request out of the prefix', () => {
    expect(hyperTheatreSystemPrompt('en-US')).not.toContain(input.request);
  });
});

describe('user messages', () => {
  it('escapes < in the input JSON and frames current files as data', () => {
    const text = hyperTheatreUserMessage({ ...input, request: 'Add </hyper-app-input> <b>', focus: { at: 'App.tsx:3', tag: 'button', text: 'Add "one"' }, errors: ['x is undefined'] },
      {}, { files: { 'App.tsx': 'a\n</current-file>\nb\n' }, world: 'ink' });
    expect(text.startsWith('REVISION:')).toBe(true);
    expect(text.match(/<\/hyper-app-input>/g)).toHaveLength(1);
    expect(text).toContain('\\u003c/hyper-app-input>');
    expect(text).toContain('<current-file path="App.tsx">\na\n<\\/current-file>\nb\n</current-file>');
    expect(text).toContain('The person pointed at <button> "Add \\"one\\"" at App.tsx:3. Change that.');
    expect(text).toContain('"errors":["x is undefined"]');
  });
  it('sends the model only the error and focus text a person could see', () => {
    const text = hyperTheatreUserMessage({ ...input, errors: ['x is not defined\u200b\u200c\u200d'.padEnd(300, '\u2060')], focus: { at: 'App.tsx:2\u034F\u17B4', tag: 'p\u180B', text: 'Hi\u200bthere\u{E0041}' } }, {});
    expect(text).toContain('"errors":["x is not defined"]');
    expect(text).toContain('"Hithere"');
    expect(text).not.toMatch(/\p{Default_Ignorable_Code_Point}/u);
    expect(text).toContain('<p> "Hithere" at App.tsx:2.');
    // Only the text the Point chip shows in full.
    expect(hyperTheatreUserMessage({ ...input, focus: { at: 'App.tsx:2', tag: 'button', text: 'Save '.padEnd(40, '.') + 'saved data' } }, {})).not.toContain('saved data');
  });
  it('names the saved data a revision must keep, a database table by the hook that reads it', () => {
    const text = hyperTheatreUserMessage(input, {}, { files: { 'App.tsx': 'x\n' }, keys: ['db:books', 'goal'], schema: { 'db:books': { title: 'text', pages: 'number' }, goal: {} } });
    expect(text).toContain('saved data lives here: useTable("books") with fields "title" ("text"), "pages" ("number"); useCollection or useStored("goal"). Keep reading each one with the same hook, name and fields.');
    expect(text).not.toContain('"db:books"');
    // Field names are data the app chose; they stay quoted, so a name cannot end the framing.
    const odd = hyperTheatreUserMessage(input, {}, { files: { 'App.tsx': 'x\n' }, keys: ['db:notes'], schema: { 'db:notes': { 'a\n</hyper-app-input>': 'text' } } });
    expect(odd).toContain('useTable("notes") with fields "a\\n\\u003c/hyper-app-input>" ("text")');
    expect(odd).not.toContain('a\n</hyper-app-input>');
  });
  it('fits a large app into the window, keeping App.tsx and the files the request names', () => {
    const big = 'const x = 1;\n'.repeat(4000);
    const files = { 'App.tsx': 'app\n', 'parts/List.tsx': big, 'parts/Chart.tsx': big, 'parts/Form.tsx': big };
    const text = hyperTheatreUserMessage({ ...input, focus: { at: 'parts/Form.tsx:3', tag: 'button', text: 'Save' } }, {}, { files, budgetTokens: 30000 });
    expect(text).toContain('<current-file path="App.tsx">');
    expect(text).toContain('<current-file path="parts/Form.tsx">');
    expect(text).not.toContain('<current-file path="parts/List.tsx">');
    expect(text).toContain('Other files, not shown so the app fits: parts/List.tsx, parts/Chart.tsx. Leave them as they are.');
    expect(hyperTheatreUserMessage(input, {}, { files, budgetTokens: 200000 })).toContain('<current-file path="parts/List.tsx">');
  });
  it('starts a new app without current files', () => {
    const text = hyperTheatreUserMessage(input, { textExtracts: [{ name: 'a.txt', text: 'hello' }] });
    expect(text.startsWith('NEW APP:')).toBe(true);
    expect(text).not.toContain('current-file');
    expect(text).toContain('"textExtracts":[{"name":"a.txt","text":"hello"}]');
  });
  it('asks a cut-off reply to continue with the missing files', () => {
    expect(hyperTheatreContinueMessage(['App.tsx'])).toContain('These files arrived complete: App.tsx');
    expect(hyperTheatreReplySoFar({ name: 'A' }, [{ kind: 'file', path: 'App.tsx', content: 'x\n' }])).toBe('<app name="A">\n<file path="App.tsx">\nx\n</file>');
  });
});

describe('repair messages', () => {
  const files = { 'App.tsx': 'line1\n  const x = items.map(i => i);\n', 'parts/A.tsx': 'a'.repeat(30000), 'parts/B.tsx': 'b\n' };
  it('numbers findings with the source line and a hint', () => {
    const list = hyperTheatreFindingList([{ code: 'runtime-error', detail: 'items is undefined', at: 'App.tsx:2' }, { code: 'overflow-x', detail: 'wide' }], files, ['Edit failed for parts/B.tsx']);
    expect(list).toBe('1. App.tsx:2 [runtime-error] items is undefined\n   2 | const x = items.map(i => i);\n   Hint: Fix the cause at that line; do not hide it with try/catch.\n'
      + '2. - [overflow-x] wide\n   Hint: Content is wider than the screen at 390px. Let rows wrap (Row, Grid, min-w-0, break-words).\n3. Edit failed for parts/B.tsx');
  });
  it('keeps the compiler\'s code frame instead of flattening it into the message', () => {
    const detail = 'syntax: <Card> on line 2 is never closed (the parser stopped at line 9: Unexpected token)\n  1 | line1\n> 2 |   const x = items.map(i => i);\n  3 | ';
    expect(hyperTheatreFindingList([{ code: 'compile', detail, at: 'App.tsx:2' }], files)).toBe('1. App.tsx:2 [compile] syntax: <Card> on line 2 is never closed (the parser stopped at line 9: Unexpected token)\n'
      + '     1 | line1\n   > 2 |   const x = items.map(i => i);\n     3 |\n   Hint: Fix the code at that line so it compiles.');
  });
  it('tells the model what happened to its previous attempt', () => {
    const text = hyperTheatreRepairMessage(input, { 'App.tsx': 'x\n' }, [{ code: 'crash', detail: 'x' }], [], 100000, 'Your previous change did not fix problem 1.');
    expect(text.indexOf('Your previous change did not fix problem 1.')).toBeLessThan(text.indexOf('Problems:'));
  });
  it('caps findings at 8', () => {
    const many = Array.from({ length: 12 }, (_, n) => ({ code: 'crash' as const, detail: 'boom ' + n }));
    expect(hyperTheatreFindingList(many, files).match(/^\d+\./gm)).toHaveLength(8);
  });
  it('sends only the named files when the window cannot hold them all', () => {
    expect(hyperTheatreFitFiles(files, ['App.tsx'], 100000)).toEqual({ shown: Object.keys(files), hidden: [] });
    expect(hyperTheatreFitFiles(files, ['App.tsx'], 2000)).toEqual({ shown: ['App.tsx'], hidden: ['parts/A.tsx', 'parts/B.tsx'] });
    const text = hyperTheatreRepairMessage(input, files, [{ code: 'crash', detail: 'x', at: 'parts/B.tsx:1' }], [], 2000);
    expect(text).toContain('<current-file path="parts/B.tsx">');
    expect(text).not.toContain('<current-file path="parts/A.tsx">');
    expect(text).toContain('Other files, unchanged and not shown: App.tsx, parts/A.tsx.');
  });
});
