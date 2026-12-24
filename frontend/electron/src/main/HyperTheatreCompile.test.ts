import nodeFs, { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { HyperAppCode } from '@shared/HyperAppCode';

// Vitest serves CSS imports as empty strings, even with ?raw; production builds inline them.
vi.mock('tailwindcss/theme.css?raw', () => ({ default: readFileSync('node_modules/tailwindcss/theme.css', 'utf8') }));
vi.mock('tailwindcss/preflight.css?raw', () => ({ default: readFileSync('node_modules/tailwindcss/preflight.css', 'utf8') }));
vi.mock('tailwindcss/utilities.css?raw', () => ({ default: readFileSync('node_modules/tailwindcss/utilities.css', 'utf8') }));

import { hyperTheatreCompile, hyperTheatreFixClasses, hyperTheatreUnclosedTag } from './HyperTheatreCompile';

const app = (files: Record<string, string>): HyperAppCode => ({ format: 'hyper-app-code', version: 3, name: 'Habits', subtitle: '', icon: 'grid', color: 'ocean', files });
const compile = (files: Record<string, string>) => hyperTheatreCompile(app(files));
const errors = (result: Awaited<ReturnType<typeof compile>>) => result.diagnostics.filter(item => item.severity === 'error').map(item => `${item.code} ${item.file}:${item.line}`);
/** Run CommonJS module code the way the runtime does, with a recording require. */
function load(code: string, modules: Record<string, unknown> = {}) {
  const module = { exports: {} as Record<string, unknown> }, required: string[] = [];
  new Function('require', 'module', 'exports', code)((name: string) => { required.push(name); return modules[name] ?? new Proxy({}, { get: (_, key) => key === '__esModule' ? true : `<${String(key)}>` }); }, module, module.exports);
  return { exports: module.exports, required };
}

const HABITS = `import { Stage, Hero, Card, Button, Row, useCollection, toast } from 'hyper';
import { Plus, Trash2, Home } from 'lucide-react';
import { useState } from 'react';
import { HabitRow } from './parts/HabitRow';
import type { Habit } from './types';

export default function App() {
  const habits = useCollection<Habit>('habits', { fields: { title: 'text', done: 'boolean' } });
  const [draft, setDraft] = useState('');
  const [_ui] = [useStored('_ui', {}), useStored(\`settings\`, {})];
  return (
    <Stage>
      <Hero title="Habits" kicker="Today" />
      <Card className="ml-4 pr-2 text-left bg-white dark:bg-gray-800 border-gray-200">
        <Row>
          <input value={draft} onChange={event => setDraft(event.target.value)} />
          <Button icon="plus" onClick={() => { habits.add({ title: draft, done: false }); toast('Added'); }}>
            <Plus /> Add
          </Button>
        </Row>
        {habits.items.map(habit => <HabitRow key={habit.id} habit={habit} />)}
        <>
          <Home size={16} />
        </>
      </Card>
    </Stage>
  );
}
`;
const ROW = `import { Row, Badge } from 'hyper';
import { Trash2 } from 'lucide-react';
import type { Habit } from '../types';
export function HabitRow({ habit }: { habit: Habit }) {
  return <Row className="pl-3 rounded-l-lg"><span className="mr-2">{habit.title}</span><Badge tone="accent">{habit.done ? 'done' : 'open'}</Badge><Trash2 /></Row>;
}
`;
const TYPES = 'export interface Habit { id: string; title: string; done: boolean }\n';

describe('hyperTheatreCompile', () => {
  it('compiles a realistic multi-file app with no diagnostics', async () => {
    const result = await compile({ 'parts/HabitRow.tsx': ROW, 'App.tsx': HABITS, 'types.ts': TYPES });
    expect(result.diagnostics).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.modules.map(module => module.path)).toEqual(['App.tsx', 'parts/HabitRow.tsx', 'types.ts']);
    expect(result.keys).toEqual(['habits', 'settings']);
    // Icons are returned under the requested names; Home is a lucide alias of house. Any string literal
    // that names an icon comes along, since icon props take plain strings: here the field type 'text'.
    expect(Object.keys(result.icons).sort()).toEqual(['Home', 'Plus', 'Trash2', 'plus', 'text']);
    expect(result.icons.Home).toEqual(result.icons.Home && expect.arrayContaining([['path', expect.objectContaining({ d: expect.any(String) })]]));
    expect(result.icons.plus).toEqual(result.icons.Plus);
    const main = result.modules[0].code;
    expect(main).toContain('"data-hyper-at": "App.tsx:14"');
    expect(main).toContain('className: "ms-4 pe-2 text-start bg-surface border-line"');
    expect(main).not.toMatch(/data-hyper-at": "App.tsx:22"/); // the fragment
    expect(main).toContain('"data-hyper-at": "App.tsx:23"');
    const { exports, required } = load(main);
    expect(typeof exports.default).toBe('function');
    expect(required).toEqual(expect.arrayContaining(['hyper', 'react', 'lucide-react', './parts/HabitRow', 'react/jsx-runtime']));
    expect(required).not.toContain('./types');
    expect(result.modules[1].code).toContain('className: "ps-3 rounded-s-lg"');
    expect(result.css).toContain('.bg-surface');
  });

  it('keeps every source line on the same line of the compiled module', async () => {
    const source = ['import { Card } from "hyper";', 'type Props = {', '  a: number;', '};', '', 'export default function App() {',
      '  const x: number = mark(7);', '  /* comment */', '  return (', '    <Card', '      title="x"', '      onClick={() => mark(12)}', '    >', '      {mark(14)}', '    </Card>', '  );', '}', 'function mark(n: number) { return n; }', ''].join('\n');
    const result = await compile({ 'App.tsx': source });
    const lines = result.modules[0].code.split('\n');
    for (const line of [7, 12, 14]) expect(lines[line - 1]).toContain(`mark(${line})`);
    expect(lines[9]).toContain('(_hyper.Card, {');
    expect(result.modules[0].code).toContain('"data-hyper-at": "App.tsx:10"');
  });

  it('adds imports a model forgot: hyper, react, lucide icons and its own components', async () => {
    const result = await compile({
      'App.tsx': 'export default function App() {\n  const [n] = useState(0);\n  const list = useCollection("rows");\n  return <Stage><Card title={format.number(n)}><RowList /><Sparkles /><motion.div layout /><Fragment /></Card></Stage>;\n}\n',
      'parts/RowList.tsx': 'export function RowList() { return <ul />; }\n',
    });
    expect(errors(result)).toEqual([]);
    expect(result.diagnostics).toEqual([expect.objectContaining({ code: 'import', line: 4, severity: 'warning', message: expect.stringContaining("import { RowList } from './parts/RowList'") })]);
    const { required } = load(result.modules[0].code);
    expect(required).toEqual(expect.arrayContaining(['hyper', 'react', 'lucide-react', './parts/RowList.tsx']));
    expect(Object.keys(result.icons)).toEqual(['Sparkles']);
    expect(result.keys).toEqual(['rows']);
  });

  it('sends records kept in a browser database to useTable', async () => {
    const result = await compile({ 'App.tsx': "import Dexie from 'dexie';\nexport default function App() { return null; }\n" });
    expect(result.diagnostics).toEqual([expect.objectContaining({ line: 1, message: expect.stringContaining('useTable') })]);
  });

  it('reports invented exports, unknown components and disallowed packages on their own lines', async () => {
    const result = await compile({
      'App.tsx': [
        "import { Stage, Modal, useState as useLocal } from 'hyper';",
        "import { BarChart, Bar } from 'recharts';",
        "import { Button } from '@/components/ui/button';",
        "import ReactDOM from 'react-dom/client';",
        "import type { Thing } from 'some-types';",
        "import { CheckCircleFilled } from 'lucide-react';",
        'export default function App() {',
        '  return <Stage><Chip /></Stage>;',
        '}', ''].join('\n'),
    });
    expect(result.ok).toBe(false);
    const by = (line: number) => result.diagnostics.filter(item => item.line === line);
    expect(by(1)).toEqual([
      expect.objectContaining({ code: 'export', severity: 'error', message: `'hyper' has no export "Modal". Did you mean "Dialog"?` }),
      expect.objectContaining({ code: 'export', severity: 'error', message: expect.stringContaining("import { useState } from 'react'") }),
    ]);
    expect(by(2)).toEqual([expect.objectContaining({ code: 'import', severity: 'error', message: expect.stringMatching(/Cannot import "recharts"\. Apps may import only 'hyper', 'react', 'motion\/react', 'framer-motion', 'lucide-react'.*Use Chart/) })]);
    expect(by(3)[0].message).toContain("Use the components of 'hyper'");
    expect(by(4)[0].message).toContain('Do not mount the app');
    expect(by(5)).toEqual([]);
    expect(by(6)).toEqual([expect.objectContaining({ code: 'import', severity: 'warning', message: 'lucide-react has no icon "CheckCircleFilled"; showing "circle-check-big" instead.' })]);
    expect(result.icons.CheckCircleFilled).toBeDefined();
    expect(by(8)).toEqual([expect.objectContaining({ code: 'import', severity: 'error', message: `<Chip> is not defined: import it or declare it in App.tsx. 'hyper' has "Badge".` })]);
  });

  it('warns about a database table read through a key-value hook, and still compiles an app that saved data that way', async () => {
    const result = await compile({ 'App.tsx': [
      "import { Stage, useCollection, useTable } from 'hyper';",
      "import * as H from 'hyper';",
      "const other = { useStored: (key: string) => key, useTable: (key: string) => key };",
      "function useStored(key: string) { return key; }",
      "export default function App() {",
      "  const a = useCollection('db:books');",
      "  const b = useTable('books', { fields: { title: 'text' } });",
      "  const c = H.useStored('db:preferences', {});",
      "  other.useStored('db:mine'); useStored('db:mine'); other.useTable('mine');",
      "  return <Stage>{a.items.length + b.rows.length + String(c)}</Stage>;",
      "}",
    ].join('\n') });
    expect(result.ok).toBe(true);
    expect(result.diagnostics.map(item => `${item.severity} ${item.line} ${item.message}`)).toEqual([
      `warning 6 "db:books" is the saved name of useTable('books'). Read that table with useTable('books', { fields }), not useCollection.`,
      `warning 8 "db:preferences" is the saved name of useTable('preferences'). Read that table with useTable('preferences', { fields }), not useStored.`,
    ]);
    // An older app's own data under such a key stays guarded, and which hook reads each name is known.
    expect(result.keys).toEqual(expect.arrayContaining(['db:books', 'db:preferences']));
    expect(result.plainKeys).toEqual(['db:books', 'db:preferences']);
    expect(result.tableKeys).toEqual(['db:books']);
    // The app's own look-alikes name no saved data.
    expect(result.keys).not.toEqual(expect.arrayContaining(['db:mine']));
    // A table read counts only in a file the app loads.
    const unused = await compile({ 'App.tsx': "import { Stage } from 'hyper';\nexport default function App() { return <Stage />; }\n", 'parts/Books.tsx': "import { useTable } from 'hyper';\nexport function Books() { return useTable('books').rows.length; }\n" });
    expect(unused.tableKeys).toEqual([]);
    expect(unused.keys).toEqual([]);
    const used = await compile({ 'App.tsx': "import { Stage } from 'hyper';\nimport { Books } from './parts/Books';\nexport default function App() { return <Stage>{Books()}</Stage>; }\n", 'parts/Books.tsx': "import { useTable } from 'hyper';\nexport function Books() { return useTable('books').rows.length; }\n" });
    expect(used.tableKeys).toEqual(['db:books']);
    // Loaded through a star re-export or require(), it counts as well.
    const books = "import { useTable } from 'hyper';\nexport function Books() { return useTable('books').rows.length; }\n";
    for (const app of ["import { Stage } from 'hyper';\nimport { Books } from './parts/index';\nexport default function App() { return <Stage>{Books()}</Stage>; }\n",
      "import { Stage } from 'hyper';\nconst { Books } = require('./parts/Books');\nexport default function App() { return <Stage>{Books()}</Stage>; }\n",
      "import { Stage } from 'hyper';\nimport parts = require('./parts/Books');\nexport default function App() { return <Stage>{parts.Books()}</Stage>; }\n"]) {
      const result = await compile({ 'App.tsx': app, 'parts/index.ts': "export * from './Books';\n", 'parts/Books.tsx': books });
      expect(result.tableKeys).toEqual(['db:books']);
    }
  });

  it('reads saved data through hooks taken from hyper with require, too', async () => {
    for (const app of [
      "import { Stage } from 'hyper';\nconst { useTable, useCollection: useList } = require('hyper');\nexport default function App() { const b = useTable('books'); useList('notes'); return <Stage>{b.rows.length}</Stage>; }\n",
      "import { Stage } from 'hyper';\nimport H = require('hyper');\nexport default function App() { const b = H.useTable('books'); H.useCollection('notes'); return <Stage>{b.rows.length}</Stage>; }\n",
      "import { Stage } from 'hyper';\nconst H = require('hyper');\nexport default function App() { const b = H.useTable('books'); H.useCollection('notes'); return <Stage>{b.rows.length}</Stage>; }\n",
    ]) {
      const result = await compile({ 'App.tsx': app });
      expect(errors(result)).toEqual([]);
      expect(result.tableKeys).toEqual(['db:books']);
      expect(result.keys).toEqual(['db:books', 'notes']);
    }
  });

  it('reads saved data through hooks the app passes on from hyper in its own file', async () => {
    const app = "import { Stage } from 'hyper';\nimport { useTable, useList } from './hooks';\nimport * as Hooks from './hooks';\nexport default function App() { const b = useTable('books'); useList('notes'); Hooks.useStored('goal', 0); return <Stage>{b.rows.length}</Stage>; }\n";
    for (const hooks of ["export { useTable, useCollection as useList, useStored } from 'hyper';\n", "export * from 'hyper';\nexport { useCollection as useList } from 'hyper';\n"]) {
      const result = await compile({ 'App.tsx': app, 'hooks.ts': hooks });
      expect(errors(result)).toEqual([]);
      expect(result.tableKeys).toEqual(['db:books']);
      expect(result.keys).toEqual(['db:books', 'notes', 'goal']);
    }
  });

  it('refuses a hyper type used as a value, and accepts it re-exported as a type', async () => {
    const types = await compile({ 'App.tsx': "import { Stage, HyperFile, IconName } from 'hyper';\nexport type { HyperFile };\nexport { type IconName };\nexport default function App() { return <Stage />; }\n" });
    expect(types.diagnostics).toEqual([]);
    const result = await compile({ 'App.tsx': "import { Stage, HyperFile } from 'hyper';\nexport default function App() {\n  return <Stage><HyperFile /></Stage>;\n}\n" });
    expect(result.diagnostics.map(item => `${item.severity} ${item.file}:${item.line} ${item.message}`)).toEqual(['error App.tsx:3 "HyperFile" is a type, not a value: use it only in types, such as (file: HyperFile) => file.name.']);
    // Imported with `type`, it is erased just the same.
    for (const head of ["import type { HyperFile } from 'hyper';\nimport { Stage } from 'hyper';", "import { Stage, type HyperFile } from 'hyper';\n"]) {
      const typed = await compile({ 'App.tsx': `${head}\nexport default function App() {\n  return <Stage><HyperFile /></Stage>;\n}\n` });
      expect(typed.diagnostics.map(item => `${item.severity} ${item.line} ${item.message}`)).toEqual(['error 4 "HyperFile" is imported as a type, so it does not exist when the app runs. Use it only in types, or import a value without `type`.']);
    }
  });

  it('names the prop that takes a form control\'s content when it is given children', async () => {
    const result = await compile({ 'App.tsx': "import { Stage, Input, Switch } from 'hyper';\nexport default function App() {\n  return <Stage><Input label=\"Name\">Dana</Input><Switch checked onCheckedChange={() => {}} label=\"x\">On</Switch></Stage>;\n}\n" });
    expect(result.diagnostics.map(item => item.message)).toEqual([
      '<Input> takes no children. Pass that content through its props (see Input in the hyper module; value or defaultValue for its text), or put it next to <Input>.',
      '<Switch> takes no children. Pass that content through its props (see Switch in the hyper module; label for its text and checked for its state), or put it next to <Switch>.',
    ]);
  });

  it.each([
    "import type { HyperFile as Kind } from 'hyper';",
    "import type Kind from 'react';",
    "import type * as Kind from 'react';",
  ])('does not offer a re-exported type to another file as a value (%s)', async head => {
    const result = await compile({
      'App.tsx': "import { Stage, Button } from 'hyper';\nimport { Kind } from './kinds';\nexport default function App() { return <Stage><Button onClick={() => String(Kind)}>x</Button></Stage>; }\n",
      'kinds.ts': `${head}\nexport { Kind };\n`,
    });
    expect(errors(result)).toEqual(['export App.tsx:2']);
  });

  it('erases a re-export of a name imported as a type', async () => {
    const result = await compile({ 'App.tsx': "import type { ReactNode } from 'react';\nimport type { HyperFile } from 'hyper';\nexport { ReactNode, HyperFile };\nexport default function App() { return null; }\n" });
    expect(result.diagnostics).toEqual([]);
  });

  it('warns about icon names Lucide lacks and children a component does not show, and accepts hyper types', async () => {
    const result = await compile({ 'App.tsx': [
      "import { Stage, Icon, Button, Stat, Card, Tabs, Empty, Card as Panel, Stat as Metric, type HyperFile } from 'hyper';",
      "import { HyperFile as F2 } from 'hyper'; import * as H from 'hyper'; const nameOf = (file: F2): string => file.name;",
      "const tabs = [{ id: 'a', label: 'A', icon: 'my-own-tag', content: <p>a</p> }];",
      "function Badge2({ icon }: { icon: string }) { return <span>{icon}</span>; }",
      "export default function App() {",
      "  return <Stage><Icon name=\"trash-2\" /><Icon name=\"recyle-bin\" /><Button icon=\"plus\">Add</Button><Empty title=\"x\" icon=\"calender\" /><Card>ok</Card>",
      "    <Stat label=\"Total\" value={1}>extra</Stat><Tabs tabs={tabs}> </Tabs><Stat label=\"a\" value={1}>{/* note */}</Stat>",
      "    <Badge2 icon=\"pizza-slice-x\" /><Panel>shown</Panel><Metric label=\"b\" value={2}>lost</Metric><Icon name={'bookmrk'} /><H.Stat label=\"c\" value={3}>gone</H.Stat><H.Button icon={`setings`}>x</H.Button><Icon name={`calendar-days`} /><Stat label=\"d\" value={4} children=\"lost\" /></Stage>;",
      "}",
    ].join('\n') });
    const warnings = result.diagnostics.filter(item => item.severity === 'warning').map(item => `${item.line} ${item.message}`);
    expect(errors(result)).toEqual([]);
    // Only the SDK's own icon props and childless components, by their imported name; app data and comments are left alone.
    expect(warnings).toEqual([
      expect.stringMatching(/^6 There is no icon "recyle-bin"; showing "[a-z0-9-]+" instead\. Use a Lucide icon name in kebab-case/),
      expect.stringMatching(/^6 There is no icon "calender"; showing "calendar" instead\./),
      '7 <Stat> takes no children. Pass that content through its props (see Stat in the hyper module), or put it next to <Stat>.',
      '8 <Metric> takes no children. Pass that content through its props (see Stat in the hyper module), or put it next to <Stat>.',
      expect.stringMatching(/^8 There is no icon "bookmrk"; showing "bookmark" instead\./),
      '8 <H.Stat> takes no children. Pass that content through its props (see Stat in the hyper module), or put it next to <Stat>.',
      expect.stringMatching(/^8 There is no icon "setings"; showing "settings" instead\./),
      '8 <Stat> takes no children. Pass that content through its props (see Stat in the hyper module), or put it next to <Stat>.',
    ]);
    // A correct name written in braces is bundled, not left to the dashed circle.
    expect(result.icons['calendar-days']).toBeDefined();
    expect(result.icons['recyle-bin']).toBeDefined();
  });

  it('checks relative imports against the files and their exports', async () => {
    const result = await compile({
      'App.tsx': [
        "import { List } from './parts/List';",
        "import Row from './parts/Row';",
        "import { Gone } from './parts/Gone';",
        "import { Row as Again } from './Parts/row.js';",
        "import data from './data.json';",
        "import './theme.css';",
        'export default function App() { return <><List /><Row /><Again />{data.a}</>; }', ''].join('\n'),
      'parts/List.tsx': 'export default function List() { return <ul />; }\n',
      'parts/Row.tsx': 'export function Row() { return <li />; }\nexport const SIZE = 3;\n',
      'data.json': '{"a": "<b>"}', 'theme.css': '.x { color: red }',
    });
    expect(result.diagnostics.map(item => [item.line, item.code, item.message])).toEqual([
      [3, 'import', 'Cannot find "./parts/Gone" from App.tsx. Files in this app: App.tsx, data.json, parts/List.tsx, parts/Row.tsx, theme.css.'],
      [1, 'export', "parts/List.tsx has no export \"List\". Use its default export: import List from './parts/List'."],
      [2, 'export', "parts/Row.tsx has no default export. Use a named import: import { Row, SIZE } from './parts/Row'."],
    ]);
    // A .js suffix and wrong letter case still load: the import names the exact file.
    expect(load(result.modules[0].code).required).toContain('./parts/Row.tsx');
    expect(result.modules.find(module => module.path === 'data.json')!.code).toBe('module.exports = JSON.parse("{\\"a\\":\\"\\u003cb>\\"}");');
    expect(load(result.modules.find(module => module.path === 'data.json')!.code).exports).toEqual({ a: '<b>' });
  });

  it('rejects import() with a static-import hint, or the package diagnostic when the package is not allowed', async () => {
    const result = await compile({
      'App.tsx': "export default async function App() {\n  await import('./parts/X.tsx');\n  await import('recharts');\n  await import(name);\n  return null;\n}\n",
      'parts/X.tsx': 'export const X = 1;\n',
    });
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map(item => [item.line, item.code, item.message])).toEqual([
      [2, 'import', "import() is not supported: every file of the app is already loaded. Use a static import at the top of the file: import { ... } from './parts/X'."],
      [3, 'import', expect.stringMatching(/^Cannot import "recharts"\. .*Use Chart/)],
      [4, 'import', "import() is not supported: every file of the app is already loaded. Use a static import at the top of the file: import { ... } from './parts/List'."],
    ]);
  });

  it('ignores JSX pragmas, so the host keeps the JSX runtime', async () => {
    const result = await compile({ 'App.tsx': '/** @jsxImportSource preact */\n// @jsxRuntime classic\n/* @jsx h */\nexport default function App() { return <div />; }\n' });
    expect(result.diagnostics).toEqual([]);
    const { required } = load(result.modules[0].code);
    expect(required).toEqual(['react/jsx-runtime']);
  });

  it('reads no file while compiling', async () => {
    // Load Babel first: loading the module itself reads its file.
    await compile({ 'App.tsx': 'export default function App() { return null; }\n// warm-up\n' });
    const reads = (['readFileSync', 'existsSync', 'statSync', 'lstatSync', 'readdirSync', 'openSync', 'readFile', 'stat', 'access'] as const).map(name => vi.spyOn(nodeFs, name));
    try {
      const result = await compile({ 'App.tsx': "import data from './data.json';\nexport default function App() { return <div className=\"p-3\">{data.a}</div>; }\n// fresh content: no cache hit\n", 'data.json': '{"a": 1}', 'theme.css': '.x { color: red }' });
      expect(result.ok).toBe(true);
      for (const spy of reads) expect(spy).not.toHaveBeenCalled();
    } finally { for (const spy of reads) spy.mockRestore(); }
  });

  it('rejects what a CommonJS module cannot run and drops that file', async () => {
    const result = await compile({
      'App.tsx': "import { type Widget } from 'some-types';\nimport fs = require('fs');\nimport { X } from './parts/X';\nimport type Config = require('config');\nexport default function App(props: Widget & Config) { return <X />; }\n",
      'parts/X.tsx': 'const n = await Promise.resolve(1);\nconst u = import.meta.url;\nfor await (const x of []) {}\nawait using r = { [Symbol.asyncDispose]: async () => {} };\nexport function X() { return <b>{n}</b>; }\n',
    });
    expect(result.diagnostics.map(item => [item.file, item.line, item.code])).toEqual([
      ['App.tsx', 2, 'import'], ['parts/X.tsx', 1, 'syntax'], ['parts/X.tsx', 2, 'syntax'], ['parts/X.tsx', 3, 'syntax'], ['parts/X.tsx', 4, 'syntax'],
    ]);
    expect(result.modules.map(module => module.path)).toEqual(['App.tsx']);
    expect(load(result.modules[0].code).required).not.toEqual(expect.arrayContaining([expect.stringMatching(/^(some-types|config)$/)]));
  });

  it('keeps JSON keys such as __proto__ as data', async () => {
    const result = await compile({ 'App.tsx': 'export default function App() { return null; }\n', 'data.json': '{"__proto__": {"label": "x"}, "name": "n"}' });
    const data = load(result.modules.find(module => module.path === 'data.json')!.code).exports;
    expect(Object.keys(data)).toEqual(['__proto__', 'name']);
    expect((data as { label?: string }).label).toBeUndefined();
  });

  it('collects icons re-exported from lucide-react', async () => {
    const result = await compile({ 'App.tsx': "import { Add } from './icons';\nexport default function App() { return <Add />; }\n", 'icons.ts': "export { Plus as Add } from 'lucide-react';\n" });
    expect(result.diagnostics).toEqual([]);
    expect(Object.keys(result.icons)).toEqual(['Plus']);
  });

  it('rejects a star re-export of lucide-react', async () => {
    const result = await compile({ 'App.tsx': "import { Plus } from './icons';\nexport default function App() { return <Plus />; }\n", 'icons.ts': "export * from 'lucide-react';\n" });
    expect(result.diagnostics.map(item => [item.file, item.line, item.code, item.severity])).toEqual([['icons.ts', 1, 'export', 'error']]);
  });

  it('checks named re-exports against the file they come from', async () => {
    const result = await compile({
      'App.tsx': "import { Widget, Other } from './barrel';\nexport default function App() { return <><Widget /><Other /></>; }\n",
      'barrel.ts': "export { Widget, Other as Other } from './parts';\n",
      'parts.tsx': 'export function Other() { return null; }\n',
    });
    expect(result.diagnostics.map(item => [item.file, item.line, item.message])).toEqual([['barrel.ts', 1, 'parts.tsx has no export "Widget". It exports: Other.']]);
  });

  it('requires App.tsx to default-export a component', async () => {
    const result = await compile({ 'App.tsx': 'export function App() { return <div />; }\n' });
    expect(result.diagnostics).toEqual([expect.objectContaining({ code: 'export', file: 'App.tsx', line: 1, severity: 'error' })]);
    expect((await compile({ 'App.tsx': 'const App = () => <div />;\nexport { App as default };\n' })).ok).toBe(true);
  });

  describe('syntax errors', () => {
    const syntax = async (files: Record<string, string>) => {
      const result = await compile(files);
      expect(result.ok).toBe(false);
      return result.diagnostics.find(item => item.code === 'syntax')!;
    };

    it('reports a mismatched closing tag at that tag with a code frame', async () => {
      const diagnostic = await syntax({ 'App.tsx': 'export default function App() {\n  return (\n    <div>\n      <span>hi</div>\n    </span>\n  );\n}\n' });
      expect(diagnostic).toMatchObject({ file: 'App.tsx', line: 4, severity: 'error' });
      expect(diagnostic.message).toMatch(/^Expected corresponding JSX closing tag for <span>\. \(4:14\)/);
      expect(diagnostic.message).toContain('> 4 |       <span>hi</div>');
      expect(diagnostic.message).not.toContain('/App.tsx');
    });

    it('points an unclosed tag at its opening line, not where the parser gave up', async () => {
      const diagnostic = await syntax({ 'App.tsx': "import { Card } from 'hyper';\nexport default function App() {\n  const ok = 1 < 2;\n  return (\n    <Card title=\"Don't\">\n      <p>Don't forget\n      {ok && <b>x</b>}\n    </Card>\n  );\n}\n" });
      expect(diagnostic.line).toBe(6);
      expect(diagnostic.message).toMatch(/^<p> on line 6 is never closed \(the parser stopped at line 10: Unexpected token/);
      expect(diagnostic.message).toContain('>   6 |       <p>Don\'t forget');
    });

    it('omits only the failing file and keeps compiling the rest', async () => {
      const result = await compile({ 'App.tsx': "import { X } from './parts/X';\nexport default function App() { return <X />; }\n", 'parts/X.tsx': 'export function X() {\n  return (\n    <div>a</div>\n    <div>b</div>\n  );\n}\n' });
      expect(result.modules.map(module => module.path)).toEqual(['App.tsx']);
      expect(errors(result)).toEqual(['syntax parts/X.tsx:4']);
      expect(result.diagnostics[0].message).toContain('Adjacent JSX elements must be wrapped');
    });

    it('locates errors Babel reports without a position and invalid JSON', async () => {
      expect(await syntax({ 'App.tsx': "import { useState } from 'react';\n\nconst useState = 1;\nexport default function App() { return <div />; }\n" })).toMatchObject({ line: 3, message: expect.stringMatching(/^Duplicate declaration "useState"/) });
      expect(await syntax({ 'App.tsx': 'export default function App() { return <div />; }\n', 'data.json': '{\n  "a": 1,\n  "b": \n}' })).toMatchObject({ file: 'data.json', line: 4, message: expect.stringMatching(/^Invalid JSON at line 4/) });
      expect(await syntax({ 'App.tsx': 'export default function App() { return <div />; }\n', 'data.json': '{\n  "a": 1,\n  "b": 2,\n}' })).toMatchObject({ line: 3, message: expect.stringContaining('trailing comma') });
      expect(await syntax({ 'App.tsx': 'export default function App() { return <div />; }\n', 'data.json': '{\n  "url": "https://example.com/a\\"b",\n  "b": 2,\n}' })).toMatchObject({ line: 3, message: expect.stringContaining('trailing comma') });
    });
  });

  it('compiles Tailwind with world tokens, the dark variant and the app stylesheets', async () => {
    const result = await compile({
      'App.tsx': 'export default function App() {\n  return <div className="[&>svg]:size-4 before:content-[\'*\'] bg-surface text-muted dark:bg-raised bg-gray-900 text-indigo-600 font-display rounded-card bg-accent/40 md:grid-cols-2 hover:bg-accent-2">x</div>;\n}\n',
      'theme.css': '@import "https://fonts.example/x.css"; .kept { color: red }\n@tailwind utilities;\n.card { color: var(--hy-ink); content: "</style><script>"; }\n',
      'broken.css': '.a { color: red; }\n\n.x { @apply not-a-real-utility; }\n',
    });
    expect(result.ok).toBe(true);
    expect(result.diagnostics).toEqual([expect.objectContaining({ code: 'css', file: 'broken.css', line: 3, severity: 'warning' })]);
    const css = result.css;
    expect(css.startsWith('/*') || css.startsWith('@layer theme, base, components, utilities;')).toBe(true);
    for (const rule of ['background-color: var(--hy-surface)', 'color: var(--hy-muted)', 'background-color: var(--hy-n-900)', 'color: var(--hy-a-600)', 'font-family: var(--hy-font-display)', 'border-radius: var(--hy-radius)'])
      expect(css).toContain(rule);
    expect(css).toContain('size-4');
    expect(css).toContain("--tw-content: '*'");
    expect(css).toContain('.dark\\:bg-raised:where([data-theme=dark], [data-theme=dark] *)');
    expect(css).toContain('.card');
    expect(css).toContain('.kept');
    expect(css).not.toContain('fonts.example');
    expect(css).not.toContain('not-a-real-utility');
  });

  it('caches by content and hands out copies', async () => {
    const files = { 'App.tsx': "import { useTable, useCollection } from 'hyper';\nexport default function App() { useTable('t'); useCollection('db:p'); return <div className=\"p-4\" />; }\n" };
    const first = await compile(files);
    const warnings = first.diagnostics.length;
    first.diagnostics.push({ code: 'css', file: 'x', line: 1, message: 'mutated', severity: 'error' });
    first.modules[0].code = 'mutated';
    first.tableKeys!.push('db:mutated'); first.plainKeys!.push('db:mutated');
    const second = await compile({ ...files });
    expect(second.diagnostics).toHaveLength(warnings);
    expect(second.modules[0].code).not.toBe('mutated');
    expect(second.tableKeys).toEqual(['db:t']);
    expect(second.plainKeys).toEqual(['db:p']);
  });
});

describe('hyperTheatreFixClasses', () => {
  it.each([
    ['ml-2 mr-4 pl-px pr-auto', 'ms-2 me-4 ps-px pe-auto'],
    ['ml-1.5 pr-[3px] -ml-2 !mr-1 ml-2!', 'ms-1.5 pe-[3px] -ms-2 !me-1 ms-2!'],
    ['hover:ml-2 md:rtl:pl-4 [&>*]:mr-1', 'hover:ms-2 md:rtl:ps-4 [&>*]:me-1'],
    ['ml-foo mlx-2 pl ml-', 'ml-foo mlx-2 pl ml-'],
    ['text-left md:text-right', 'text-start md:text-end'],
    ['rounded-l rounded-r-lg rounded-tl-xl rounded-br', 'rounded-s rounded-e-lg rounded-ss-xl rounded-ee'],
    ['border-l border-r-2 border-l-gray-200 border-red-500 rounded-relative', 'border-s border-e-2 border-s-gray-200 border-red-500 rounded-relative'],
    ['absolute left-0 right-4 -left-2 left-full right-[10%]', 'absolute start-0 end-4 -start-2 start-full end-[10%]'],
    ['absolute left-1/2 -translate-x-1/2', 'absolute left-1/2 -translate-x-1/2'],
    ['left-auto right-px', 'start-auto end-px'],
    ['bg-white/80 bg-gray-50 hover:bg-slate-100 text-black text-zinc-900 text-stone-500 border-neutral-200', 'bg-surface/80 bg-bg hover:bg-raised text-ink text-ink text-muted border-line'],
    ['bg-white dark:bg-gray-800 dark:text-white dark:border-gray-700 dark:hover:bg-zinc-700 dark:bg-accent', 'bg-surface dark:bg-accent'],
    ['dark:bg-gray-800 bg-blue-500', 'dark:bg-gray-800 bg-blue-500'],
    ['  dark:text-white text-gray-600  ', '  text-muted  '],
    ['text-gray-400 bg-gray-200 text-white', 'text-gray-400 bg-gray-200 text-white'],
    ['Turn right now', 'Turn right now'],
  ])('%s', (input, output) => expect(hyperTheatreFixClasses(input)).toBe(output));

  it('drops dark overrides anywhere in a template once a colour in it was fixed', async () => {
    const result = await compile({ 'App.tsx': 'export default function App({ on }: { on: boolean }) {\n  return <div className={`bg-white ${on ? "ring" : ""} dark:bg-gray-800 p-2`} />;\n}\n' });
    expect(result.modules[0].code).toContain('`bg-surface ${on ? "ring" : ""} p-2`');
  });

  it('applies the translate exception to the whole template literal', async () => {
    const result = await compile({ 'App.tsx': 'export default function App({ open }: { open: boolean }) {\n  return <div className={`absolute left-1/2 ${open ? "ml-2" : ""} -translate-x-1/2 text-left`} />;\n}\n' });
    expect(result.modules[0].code).toContain('`absolute left-1/2 ${open ? "ms-2" : ""} -translate-x-1/2 text-start`');
  });

  it('keeps storage keys from aliased hooks and template keys unrewritten', async () => {
    const result = await compile({ 'App.tsx': "import { useStored as useSaved, useCollection as rows } from 'hyper';\nexport default function App() {\n  useSaved(`text-left`, 1);\n  rows('notes');\n  useSaved('text-right' as const, 2);\n  return null;\n}\n" });
    expect(result.keys).toEqual(['text-left', 'notes', 'text-right']);
    expect(result.modules[0].code).toContain('`text-left`');
    expect(result.modules[0].code).toContain("'text-right'");
  });

  it('never rewrites storage keys or module specifiers', async () => {
    const result = await compile({ 'App.tsx': "import { useCollection } from 'hyper';\nexport default function App() {\n  useCollection('text-left');\n  return <div title=\"text-left\" />;\n}\n" });
    expect(result.keys).toEqual(['text-left']);
    expect(result.modules[0].code).toContain("useCollection)('text-left')");
    expect(result.modules[0].code).toContain('title: "text-start"');
  });
});

describe('hyperTheatreUnclosedTag', () => {
  it.each([
    ['<div>\n  <p>text\n</div>', { name: 'p', line: 2 }],
    ["const a = 1 < 2;\nconst f = <T,>(x: T) => x;\nreturn (\n  <Card onClick={() => a > b} title='x'>\n    <span>Don't</span>\n    {a && <b>x</b>}\n", { name: 'Card', line: 4 }],
    ['return <>\n  <A/>\n', { name: '', line: 1 }],
  ])('finds the unclosed tag in %#', (source, expected) => expect(hyperTheatreUnclosedTag(source)).toEqual(expected));
  it('returns nothing for balanced JSX with comparisons and generics', () => {
    expect(hyperTheatreUnclosedTag('const x = useState<number>(0);\nif (a < b && c > d) {}\nreturn <div title="a>b">{x > 1 ? <b>y</b> : null}</div>;\n')).toBeUndefined();
  });
});
