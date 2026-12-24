import { createHash } from 'node:crypto';
import { compile as compileTailwind } from 'tailwindcss';
import tailwindTheme from 'tailwindcss/theme.css?raw';
import tailwindPreflight from 'tailwindcss/preflight.css?raw';
import tailwindUtilities from 'tailwindcss/utilities.css?raw';
import type { HyperAppCode } from '@shared/HyperAppCode';
import type { HyperTheatreCompiled, HyperTheatreDiagnostic, HyperTheatreIconNode } from '@shared/HyperTheatre/HyperTheatreContract';
import { HYPER_THEATRE_CHILDLESS, HYPER_THEATRE_MANIFEST_NAMES, HYPER_THEATRE_TYPE_NAMES } from '@shared/HyperTheatre/HyperTheatreManifest';
import { hyperAppCapabilityAliases, hyperAppCapabilityKeys, hyperAppCapabilityPackageHints } from '@shared/HyperAppCapabilities/HyperAppCapabilityIndex';
import { HYPER_THEATRE_ICONS } from './HyperTheatreGenerated/HyperTheatreIcons';

/*
 * HyperTheatre compiler (docs/HYPER_THEATRE.md section 6). Model-written TSX goes through Babel with
 * no config files and only host plugins; nothing here reads a disk path derived from model input.
 * Diagnostics go back to the model, so each one names the file and the source line.
 */

type Babel = typeof import('@babel/standalone');
// Babel's AST and path types live in a nested @babel/core; the plugin is typed loosely on purpose.
type Path = any;

export const HYPER_THEATRE_ALLOWED_IMPORTS = ['hyper', 'react', 'motion/react', 'framer-motion', 'lucide-react'] as const;
const ALLOWED = new Set<string>(HYPER_THEATRE_ALLOWED_IMPORTS);
const ALLOWED_TEXT = `${HYPER_THEATRE_ALLOWED_IMPORTS.map(name => `'${name}'`).join(', ')} and this app's own files ('./parts/List')`;
const REACT_NAMES = new Set(['useState', 'useEffect', 'useLayoutEffect', 'useInsertionEffect', 'useMemo', 'useCallback', 'useRef', 'useReducer', 'useContext', 'useId',
  'useTransition', 'useDeferredValue', 'useSyncExternalStore', 'useImperativeHandle', 'useDebugValue', 'useOptimistic', 'useActionState', 'use', 'createContext',
  'createElement', 'cloneElement', 'isValidElement', 'Children', 'Fragment', 'StrictMode', 'Suspense', 'Profiler', 'memo', 'forwardRef', 'lazy', 'startTransition',
  'createRef', 'Component', 'PureComponent']);
/** lucide-react exports that are not icons (types, helpers). */
const LUCIDE_NOT_ICONS = new Set(['LucideIcon', 'LucideProps', 'IconNode', 'Icon', 'icons', 'createLucideIcon', 'DynamicIcon', 'LucideProvider', 'IconProps', 'default']);
/** Hints for packages a model reaches for out of habit (each capability's first, so it can replace a core hint, then the core list). */
const PACKAGE_HINTS: [RegExp, string][] = [
  ...hyperAppCapabilityPackageHints(),
  [/^(@\/|~\/|src\/)?components\/ui\/|^@radix-ui\/|^@headlessui\/|^@mui\/|^antd$|^@chakra-ui\//, "Use the components of 'hyper' (Button, Card, Dialog, Input, Select, Tabs...)."],
  [/^recharts$|^chart\.js|^react-chartjs|^@nivo\/|^victory$|^d3/, "Use Chart (bar, line, area, donut) or Canvas from 'hyper'."],
  [/^react-icons|^@heroicons\/|^@tabler\/icons|^lucide$|^@phosphor-icons\//, "Import icons by name from 'lucide-react'."],
  [/^clsx$|^classnames$|^tailwind-merge$/, "Use cn from 'hyper'."],
  [/^date-fns|^dayjs$|^moment$|^luxon$/, "Use format and today from 'hyper', or Date."],
  [/^uuid$|^nanoid$/, 'Use crypto.randomUUID().'],
  [/^motion$|^motion\//, "Import motion and AnimatePresence from 'motion/react' or 'hyper'."],
  [/^canvas-confetti$|^react-confetti/, "Use celebrate() from 'hyper'."],
  [/^react-dom(\/client)?$/, "Do not mount the app: App.tsx only needs `export default function App()`; the host renders it."],
  [/^zustand$|^jotai$|^redux|^@reduxjs\//, "Keep state in React, records in useTable and settings in useStored from 'hyper'."],
  [/^axios$|^swr$|^@tanstack\//, "Keep records in useTable and settings in useStored from 'hyper'."],
];
/** Common invented hyper names mapped to the real export (edit distance cannot find these). */
const HYPER_ALIASES: Record<string, string> = {
  Modal: 'Dialog', Sheet: 'Dialog', Drawer: 'Dialog', Popup: 'Dialog', TextField: 'Input', TextInput: 'Input', SearchInput: 'Input', TextArea: 'Textarea',
  Toggle: 'Switch', Dropdown: 'Select', Picker: 'Select', RadioGroup: 'Segmented', ToggleGroup: 'Segmented', ButtonGroup: 'Segmented', Container: 'Stack', Column: 'Stack', VStack: 'Stack',
  HStack: 'Row', Flex: 'Row', Header: 'Hero', PageHeader: 'Hero', Title: 'Hero', Page: 'Stage', Layout: 'Stage', Screen: 'Stage', App: 'Stage', Panel: 'Card', Section: 'Card', Tile: 'Card',
  Metric: 'Stat', KPI: 'Stat', StatCard: 'Stat', Tag: 'Badge', Chip: 'Badge', Pill: 'Badge', ProgressBar: 'Progress', ProgressRing: 'Ring', Gauge: 'Ring', Counter: 'CountUp',
  EmptyState: 'Empty', Placeholder: 'Empty', FadeIn: 'Reveal', Animate: 'Reveal', BarChart: 'Chart', LineChart: 'Chart', PieChart: 'Chart', DonutChart: 'Chart', AreaChart: 'Chart',
  useStorage: 'useStored', useLocalStorage: 'useStored', usePersistentState: 'useStored', useStore: 'useCollection', useList: 'useCollection', useRecords: 'useTable', useDatabase: 'useTable',
  useClock: 'useNow', useTime: 'useNow', notify: 'toast', showToast: 'toast', confirm: 'confirmAction', confetti: 'celebrate', playSound: 'play', clsx: 'cn', classNames: 'cn',
  ...hyperAppCapabilityAliases(),
};
/** Saved-data hooks whose literal first argument names a storage key: hook -> key prefix. */
const KEY_HOOKS: Record<string, string> = { useCollection: '', useStored: '', ...hyperAppCapabilityKeys() };
/** The hook that owns each capability prefix, the first to declare it (useTable for 'db:'); others only read it (useTotals). */
const OWNER_HOOKS: ReadonlySet<string> = new Set(Object.entries(hyperAppCapabilityKeys()).filter(([, prefix], index, all) => all.findIndex(([, other]) => other === prefix) === index).map(([hook]) => hook));
/** The first use of a name as a value, not in a type (a parameter type, an interface, `export type { X }`), or undefined. */
const valueUse = (path: any, local: string, typeOnly = false) => path.scope.getBinding(local)?.referencePaths.find((ref: any) => !ref.findParent((up: any) => up.isTSType() || up.isTSTypeAnnotation() || up.isTSInterfaceDeclaration() || up.isTSTypeAliasDeclaration()
  // Re-exporting a name imported with `type` is erased along with the import.
  || (up.isExportSpecifier() && (typeOnly || up.node.exportKind === 'type' || up.parent.exportKind === 'type'))));

let babelModule: Promise<Babel> | undefined;
async function loadBabel(): Promise<Babel> {
  babelModule ??= import('@babel/standalone').then(mod => ((mod as unknown as { transform?: unknown }).transform ? mod : (mod as unknown as { default: Babel }).default) as Babel);
  return babelModule;
}

// ---------------------------------------------------------------- helpers

const normal = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
function distance(a: string, b: string): number {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length];
}
/** Where a form control's content goes instead of children. */
const HYPER_FORM_CONTROLS: Readonly<Record<string, string>> = {
  Input: 'value or defaultValue for its text', Textarea: 'value or defaultValue for its text', Select: 'options for its choices', Segmented: 'options for its choices',
  Switch: 'label for its text and checked for its state', Checkbox: 'label for its text and checked for its state', Slider: 'label and value',
};
/** hyper components whose `icon` prop is an icon name. */
const HYPER_ICON_PROPS: ReadonlySet<string> = new Set(['Button', 'Stat', 'Empty']);
/**
 * The hyper export a name refers to (`import { Card as Panel }` gives Card, `import * as H` gives Card for H.Card),
 * or undefined when it is not from 'hyper'. `local` is a name, or a member of an object name.
 */
function hyperImported(path: any, local: string, member?: string, via?: (specifier: string, name: string) => string | undefined): string | undefined {
  const binding = path.scope.getBinding(local);
  if (!binding) return member === undefined && HYPER_THEATRE_MANIFEST_NAMES.has(local) ? local : undefined; // the compiler adds the import
  const node = binding.path.node;
  // import H = require('hyper'): a namespace.
  if (node?.type === 'TSImportEqualsDeclaration')
    return member !== undefined && node.moduleReference?.type === 'TSExternalModuleReference' && node.moduleReference.expression?.value === 'hyper' ? member : undefined;
  // const H = require('hyper'), or const { useTable, Card: Panel } = require('hyper').
  if (node?.type === 'VariableDeclarator') {
    const init = node.init;
    if (!(init?.type === 'CallExpression' && init.callee?.type === 'Identifier' && init.callee.name === 'require' && !binding.path.scope.hasBinding('require')
      && init.arguments[0]?.type === 'StringLiteral' && init.arguments[0].value === 'hyper')) return undefined;
    if (node.id.type === 'Identifier') return member;
    if (member !== undefined || node.id.type !== 'ObjectPattern') return undefined;
    const property = node.id.properties.find((item: any) => item.type === 'ObjectProperty' && item.value?.type === 'Identifier' && item.value.name === local && !item.computed);
    return property ? (property.key.type === 'StringLiteral' ? property.key.value : property.key.name) : undefined;
  }
  const source = binding.path.parentPath?.node?.source?.value;
  // From the app's own file that re-exports it from 'hyper' (export { useTable } from 'hyper').
  if (binding.kind === 'module' && via && typeof source === 'string' && (source.startsWith('./') || source.startsWith('../'))) {
    if (binding.path.isImportNamespaceSpecifier()) return member !== undefined ? via(source, member) : undefined;
    if (member !== undefined || !binding.path.isImportSpecifier()) return undefined;
    const imported = binding.path.node.imported;
    return via(source, imported.type === 'StringLiteral' ? imported.value : imported.name);
  }
  if (binding.kind !== 'module' || source !== 'hyper') return undefined;
  if (member !== undefined) return binding.path.isImportNamespaceSpecifier() ? member : undefined;
  if (!binding.path.isImportSpecifier()) return undefined;
  const imported = binding.path.node.imported;
  return imported.type === 'StringLiteral' ? imported.value : imported.name;
}
/** A JSX attribute's text when it is fixed in the code: name="x", name={'x'} or name={`x`}. */
function jsxText(value: any): string | undefined {
  const inner = value?.type === 'JSXExpressionContainer' ? value.expression : value;
  if (inner?.type === 'StringLiteral') return inner.value;
  if (inner?.type === 'TemplateLiteral' && !inner.expressions.length) return inner.quasis[0].value.cooked ?? undefined;
  return undefined;
}

function closest(name: string, candidates: Iterable<string>): string | undefined {
  let best: string | undefined, score = Infinity;
  const target = name.toLowerCase();
  for (const candidate of candidates) {
    const value = distance(target, candidate.toLowerCase());
    if (value < score) { best = candidate; score = value; }
  }
  return best && score <= Math.max(2, Math.ceil(name.length * 0.6)) ? best : undefined;
}
const lineOf = (source: string, index: number) => source.slice(0, Math.max(0, index)).split('\n').length;
function frame(source: string, line: number): string {
  const lines = source.split('\n');
  const out: string[] = [];
  for (let number = Math.max(1, line - 2); number <= Math.min(lines.length, line + 2); number++) out.push(`${number === line ? '>' : ' '} ${String(number).padStart(3)} | ${lines[number - 1]}`);
  return out.join('\n');
}

let iconIndex: { byNormal: Map<string, string>; names: string[] } | undefined;
/** Normalised icon name (canonical or lucide alias, e.g. `trash2` or `home`) to the kebab key of HYPER_THEATRE_ICONS. */
function icons() {
  if (iconIndex) return iconIndex;
  const byNormal = new Map<string, string>();
  // The table lists canonical icons before aliases, and an alias shares its icon's node array.
  const canonical = new Map<HyperTheatreIconNode, string>();
  for (const [key, node] of Object.entries(HYPER_THEATRE_ICONS)) {
    if (!canonical.has(node)) canonical.set(node, key);
    if (!byNormal.has(normal(key))) byNormal.set(normal(key), canonical.get(node)!);
  }
  iconIndex = { byNormal, names: [...byNormal.keys()] };
  return iconIndex;
}
/** `Trash2`, `Trash2Icon`, `LucideTrash2`, `trash-2` and aliases such as `Home` to the kebab icon key. */
function iconKey(name: string): string | undefined {
  const { byNormal } = icons();
  const bare = name.replace(/^Lucide(?=[A-Z])/, '').replace(/(?<=[a-z0-9])Icon$/, '');
  return byNormal.get(normal(name)) ?? byNormal.get(normal(bare));
}

// ---------------------------------------------------------------- class fixes

const SIDE_VALUE = /^(\d[\d./]*|px|auto|\[.+\])$/;
const INSET_VALUE = /^(\d[\d./]*|px|auto|full|\[.+\])$/;
const NEUTRAL = 'gray|slate|zinc|neutral|stone';
const ALPHA = '(\\/[\\w.%\\[\\]]+)?';
const COLOR_RULES: [RegExp, string][] = [
  [new RegExp(`^bg-white${ALPHA}$`), 'bg-surface'],
  [new RegExp(`^bg-(?:${NEUTRAL})-50${ALPHA}$`), 'bg-bg'],
  [new RegExp(`^bg-(?:${NEUTRAL})-100${ALPHA}$`), 'bg-raised'],
  [new RegExp(`^text-black${ALPHA}$`), 'text-ink'],
  [new RegExp(`^text-(?:${NEUTRAL})-(?:700|800|900|950)${ALPHA}$`), 'text-ink'],
  [new RegExp(`^text-(?:${NEUTRAL})-(?:500|600)${ALPHA}$`), 'text-muted'],
  [new RegExp(`^border-(?:${NEUTRAL})-(?:100|200|300)${ALPHA}$`), 'border-line'],
];
const DARK_COLOR = new RegExp(`^(?:bg|text|border)-(?:white|black|(?:${NEUTRAL})-\\d+)${ALPHA}$`);
const MAYBE_CLASS = new RegExp(`(?:^|[\\s:!-])(?:m[lr]|p[lr]|text|rounded|border|left|right)-|white|black|${NEUTRAL}`);

interface ClassToken { variants: string; important: '' | '!' | 'end'; negative: boolean; base: string }
function splitToken(token: string): ClassToken {
  let depth = 0, cut = -1;
  for (let index = 0; index < token.length; index++) {
    const char = token[index];
    if (char === '[' || char === '(') depth++;
    else if (char === ']' || char === ')') depth = Math.max(0, depth - 1);
    else if (char === ':' && depth === 0) cut = index;
  }
  const variants = token.slice(0, cut + 1);
  let rest = token.slice(cut + 1), important: ClassToken['important'] = '';
  if (rest.startsWith('!')) { important = '!'; rest = rest.slice(1); } else if (rest.endsWith('!')) { important = 'end'; rest = rest.slice(0, -1); }
  const negative = rest.startsWith('-');
  return { variants, important, negative, base: negative ? rest.slice(1) : rest };
}
const joinToken = (token: ClassToken) => `${token.variants}${token.important === '!' ? '!' : ''}${token.negative ? '-' : ''}${token.base}${token.important === 'end' ? '!' : ''}`;
const isDark = (token: ClassToken) => token.variants.split(':').includes('dark');

function fixBase(base: string, translate: boolean): { base: string; color: boolean } {
  let match = /^([mp])([lr])-(.+)$/.exec(base);
  if (match && SIDE_VALUE.test(match[3])) return { base: `${match[1]}${match[2] === 'l' ? 's' : 'e'}-${match[3]}`, color: false };
  if (base === 'text-left') return { base: 'text-start', color: false };
  if (base === 'text-right') return { base: 'text-end', color: false };
  match = /^rounded-(l|r|tl|tr|bl|br)(-.+)?$/.exec(base);
  if (match) return { base: `rounded-${({ l: 's', r: 'e', tl: 'ss', tr: 'se', bl: 'es', br: 'ee' } as Record<string, string>)[match[1]]}${match[2] ?? ''}`, color: false };
  match = /^border-(l|r)(-.+)?$/.exec(base);
  if (match) return { base: `border-${match[1] === 'l' ? 's' : 'e'}${match[2] ?? ''}`, color: false };
  match = /^(left|right)-(.+)$/.exec(base);
  if (match && !translate && INSET_VALUE.test(match[2])) return { base: `${match[1] === 'left' ? 'start' : 'end'}-${match[2]}`, color: false };
  return { base, color: false };
}
function fixColor(token: ClassToken): boolean {
  if (isDark(token) || token.negative) return false;
  for (const [pattern, replacement] of COLOR_RULES) {
    const match = pattern.exec(token.base);
    if (match) { token.base = replacement + (match[1] ?? ''); return true; }
  }
  return false;
}

/**
 * Physical to logical classes and raw neutrals to world tokens, token by token, keeping variant
 * prefixes. `whole` is the full text of the string (all quasis of a template) for the
 * translate-x exception and the dark: cleanup. Returns the input unchanged when nothing applies.
 */
export function hyperTheatreFixClasses(text: string, whole = text): string {
  return fixTokens(text, whole, false).text;
}
/** `dropDark`: a colour was fixed elsewhere in the same template, so this part drops its dark overrides too. */
function fixTokens(text: string, whole: string, dropDark: boolean): { text: string; color: boolean } {
  if (!MAYBE_CLASS.test(text)) return { text, color: false };
  const translate = /translate-x/.test(whole);
  const parts = text.split(/(\s+)/);
  const tokens: (ClassToken | undefined)[] = [];
  let changed = false, color = false;
  for (let index = 0; index < parts.length; index += 2) {
    if (!parts[index]) { tokens.push(undefined); continue; }
    const token = splitToken(parts[index]);
    const fixed = fixBase(token.base, translate);
    if (fixed.base !== token.base) { token.base = fixed.base; changed = true; }
    if (fixColor(token)) { changed = true; color = true; }
    tokens.push(token);
  }
  if (color || dropDark) for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token && isDark(token) && DARK_COLOR.test(token.base)) { tokens[index] = null as unknown as undefined; changed = true; }
  }
  if (!changed) return { text, color };
  let out = '';
  for (let index = 0; index < parts.length; index += 2) {
    const token = tokens[index / 2];
    if (token === null) continue;
    const separator = index > 0 ? parts[index - 1] : '';
    out += (out || index === 0 ? separator : '') + (token ? joinToken(token) : parts[index]);
  }
  // Keep the original edges when the first or last token was dropped.
  const lead = /^\s*/.exec(text)![0], trail = /\s*$/.exec(text)![0];
  return { text: lead + out.trim() + (out.trim() ? trail : ''), color };
}
/** Run the fixes over every quasi of a template literal; `${}` boundaries split the string. */
export function hyperTheatreFixTemplate(quasis: string[]): string[] {
  const whole = quasis.join(' ');
  const color = quasis.some(part => fixTokens(part, whole, false).color);
  return quasis.map(part => fixTokens(part, whole, color).text);
}

// ---------------------------------------------------------------- JSX balance hint

/**
 * Babel reports an unclosed JSX tag as "Unexpected token" at the end of the function, which
 * sends the model to the wrong line. This scanner finds the unclosed tag; undefined when unsure.
 */
export function hyperTheatreUnclosedTag(source: string): { name: string; line: number } | undefined {
  type Frame = { kind: 'tag'; name: string; at: number } | { kind: 'brace' };
  const stack: Frame[] = [];
  let index = 0, mode: 'js' | 'text' = 'js', previous = '';
  const length = source.length;
  const top = () => stack[stack.length - 1];
  const skipString = (quote: string) => { index++; while (index < length && source[index] !== quote && source[index] !== '\n') index += source[index] === '\\' ? 2 : 1; index++; };
  const skipTemplate = () => {
    index++; let depth = 0;
    while (index < length) {
      const char = source[index];
      if (char === '\\') { index += 2; continue; }
      if (depth === 0 && char === '`') { index++; return; }
      if (char === '$' && source[index + 1] === '{') { depth++; index += 2; continue; }
      if (char === '}' && depth > 0) depth--;
      index++;
    }
  };
  const skipBraces = (): boolean => {
    let depth = 0;
    while (index < length) {
      const char = source[index];
      if (char === '"' || char === "'") { skipString(char); continue; }
      if (char === '`') { skipTemplate(); continue; }
      if (char === '{') depth++;
      if (char === '}' && --depth === 0) { index++; return true; }
      index++;
    }
    return false;
  };
  /** Parse `<Name attrs>` or `<Name attrs />` at index; undefined if it is not a tag. */
  const openTag = (): { name: string; selfClosing: boolean; end: number } | undefined => {
    const start = index;
    if (source[index + 1] === '>') return { name: '', selfClosing: false, end: index + 2 };
    const name = /^[A-Za-z_$][\w$.:-]*/.exec(source.slice(index + 1, index + 120))?.[0];
    if (!name) return;
    index += 1 + name.length;
    while (index < length) {
      const char = source[index];
      if (/\s/.test(char)) { index++; continue; }
      if (char === '/' && source[index + 1] === '>') { const end = index + 2; index = start; return { name, selfClosing: true, end }; }
      if (char === '>') { const end = index + 1; index = start; return { name, selfClosing: false, end }; }
      if (char === '{') { if (!skipBraces()) break; continue; }
      if (char === '"' || char === "'") { skipString(char); continue; }
      const attribute = /^[\w:.-]+/.exec(source.slice(index, index + 80))?.[0];
      if (attribute) { index += attribute.length; if (source[index] === '=') index++; continue; }
      break;
    }
    index = start;
    return undefined;
  };
  const close = (name: string, at: number): { name: string; line: number } | undefined | 'ok' => {
    const frame = top();
    if (frame?.kind !== 'tag') return { name, line: lineOf(source, at) };
    if (frame.name === name) { stack.pop(); return 'ok'; }
    return { name: frame.name, line: lineOf(source, frame.at) };
  };
  while (index < length) {
    const char = source[index];
    if (mode === 'text') {
      if (char === '{') { stack.push({ kind: 'brace' }); mode = 'js'; index++; previous = '{'; continue; }
      if (char === '<' && source[index + 1] === '/') {
        const match = /^<\/\s*([\w$.:-]*)\s*>/.exec(source.slice(index, index + 120));
        if (!match) return;
        const result = close(match[1], index);
        if (result !== 'ok') return result;
        index += match[0].length;
        mode = top()?.kind === 'tag' ? 'text' : 'js';
        previous = '>';
        continue;
      }
      if (char === '<') {
        const tag = openTag();
        if (!tag) return;
        if (!tag.selfClosing) stack.push({ kind: 'tag', name: tag.name, at: index });
        index = tag.end;
        continue;
      }
      index++;
      continue;
    }
    if (char === '/' && source[index + 1] === '/') { while (index < length && source[index] !== '\n') index++; continue; }
    if (char === '/' && source[index + 1] === '*') { const end = source.indexOf('*/', index + 2); index = end < 0 ? length : end + 2; continue; }
    if (char === '"' || char === "'") { skipString(char); previous = 'a'; continue; }
    if (char === '`') { skipTemplate(); previous = 'a'; continue; }
    if (char === '{') { stack.push({ kind: 'brace' }); index++; previous = '{'; continue; }
    if (char === '}') {
      if (top()?.kind === 'brace') stack.pop();
      else if (top()?.kind === 'tag') return;
      index++; previous = '}';
      if (top()?.kind === 'tag') mode = 'text';
      continue;
    }
    if (char === '<' && (previous === '' || /[(,=?:[{}>&|]/.test(previous) || previous === 'return')) {
      const tag = openTag();
      if (tag) {
        if (!tag.selfClosing) { stack.push({ kind: 'tag', name: tag.name, at: index }); mode = 'text'; }
        index = tag.end; previous = '>';
        continue;
      }
    }
    if (/\s/.test(char)) { index++; continue; }
    const word = /^[\w$]+/.exec(source.slice(index, index + 64))?.[0];
    if (word) { previous = word === 'return' ? 'return' : 'a'; index += word.length; continue; }
    previous = char; index++;
  }
  for (let position = stack.length - 1; position >= 0; position--) {
    const frame = stack[position];
    if (frame.kind === 'tag') return { name: frame.name, line: lineOf(source, frame.at) };
  }
  return undefined;
}

// ---------------------------------------------------------------- per-file plugin

interface FileFacts {
  keys: string[];
  tableKeys: string[];
  plainKeys: string[];
  icons: Map<string, string | undefined>;
  exports: Set<string>;
  exportsAll: boolean;
  hasDefault: boolean;
  relative: { target: string; line: number; names: string[]; specifier: string }[];
  diagnostics: HyperTheatreDiagnostic[];
}
interface Project {
  files: ReadonlySet<string>;
  /** Value exports found by a quick scan, used to add forgotten imports of the app's own components. */
  scanned: Map<string, ReturnType<typeof scanExports>>;
}

const relativeOf = (from: string, to: string) => {
  const fromParts = from.split('/').slice(0, -1), toParts = to.split('/');
  while (fromParts.length && toParts.length > 1 && fromParts[0] === toParts[0]) { fromParts.shift(); toParts.shift(); }
  return (fromParts.length ? fromParts.map(() => '..').join('/') + '/' : './') + toParts.join('/');
};
/** Resolve a relative specifier: X, X.tsx, X.ts, X.json, X/index.tsx (case-insensitive when unique). */
function resolveRelative(from: string, specifier: string, files: ReadonlySet<string>, loose = true): string | undefined {
  const parts = from.split('/').slice(0, -1);
  for (const part of specifier.split('/')) {
    if (part === '.' || part === '') continue;
    if (part === '..') { if (!parts.length) return; parts.pop(); } else parts.push(part);
  }
  const base = parts.join('/');
  const stripped = base.replace(/\.(?:js|jsx|mjs)$/, '');
  const strict = [base, `${base}.tsx`, `${base}.ts`, `${base}.json`, `${base}/index.tsx`];
  for (const candidate of strict) if (files.has(candidate)) return candidate;
  if (!loose) return undefined;
  const candidates = [...strict, `${stripped}.tsx`, `${stripped}.ts`];
  for (const candidate of candidates) if (files.has(candidate)) return candidate;
  const lower = new Map<string, string[]>();
  for (const file of files) lower.set(file.toLowerCase(), [...(lower.get(file.toLowerCase()) ?? []), file]);
  for (const candidate of candidates) { const found = lower.get(candidate.toLowerCase()); if (found?.length === 1) return found[0]; }
  return undefined;
}

function scanExports(source: string): { names: Set<string>; defaultName?: string; hyper: Map<string, string>; hyperAll: boolean } {
  const names = new Set<string>(), hyper = new Map<string, string>();
  // What it passes on from 'hyper': export { useTable, useCollection as useList } from 'hyper', or export * from 'hyper'.
  for (const match of source.matchAll(/export\s*\{([^}]*)\}\s*from\s*['"]hyper['"]/g)) for (const part of match[1].split(',')) {
    const [from, as] = part.trim().split(/\s+as\s+/).map(name => name.trim());
    if (from && !from.startsWith('type ') && /^[A-Za-z_$][\w$]*$/.test(from)) hyper.set(as && /^[A-Za-z_$][\w$]*$/.test(as) ? as : from, from);
  }
  const hyperAll = /export\s*\*\s*from\s*['"]hyper['"]/.test(source);
  for (const match of source.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(match[1]);
  for (const match of source.matchAll(/export\s*\{([^}]*)\}(?!\s*from)/g)) for (const part of match[1].split(',')) {
    const name = part.trim().split(/\s+as\s+/).pop()?.trim();
    if (name && name !== 'default' && /^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
  }
  const defaultName = /export\s+default\s+(?:async\s+)?(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/.exec(source)?.[1] ?? /export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/m.exec(source)?.[1];
  return { names, defaultName, hyper, hyperAll };
}

function hyperPlugin(file: string, project: Project, facts: FileFacts) {
  return ({ types: t }: { types: any }) => {
    const diagnostic = (code: HyperTheatreDiagnostic['code'], line: number, message: string, severity: HyperTheatreDiagnostic['severity'] = 'error') =>
      facts.diagnostics.push({ code, file, line, message, severity });
    const lineAt = (node: any) => node?.loc?.start?.line ?? 1;
    /** The hyper export an app file passes on under `name` (one step), or undefined. */
    const via = (specifier: string, name: string) => {
      const target = resolveRelative(file, specifier, project.files);
      const scanned = target ? project.scanned.get(target) : undefined;
      return scanned?.hyper.get(name) ?? (scanned?.hyperAll && HYPER_THEATRE_MANIFEST_NAMES.has(name) ? name : undefined);
    };
    const fromApp = (path: any, local: string, member?: string) => hyperImported(path, local, member, via);
    /** String nodes that are not class names: module specifiers and storage keys. */
    const protectedStrings = new WeakSet<object>();
    const lucideNamespaces = new Set<string>();
    const missing = new Map<string, { source: string; kind: 'named' | 'namespace' | 'default'; imported: string }>();

    const checkSpecifier = (specifier: string, line: number, node: any): string | undefined => {
      if (ALLOWED.has(specifier)) return specifier;
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        const target = resolveRelative(file, specifier, project.files);
        if (!target) {
          const known = [...project.files].filter(path => /\.(?:tsx|ts|json|css|txt)$/.test(path)).join(', ');
          diagnostic('import', line, `Cannot find "${specifier}" from ${file}. Files in this app: ${known}.`);
          return;
        }
        if (target.endsWith('.css')) return target;
        // Point the import at the exact file, so .js suffixes and wrong letter case still load.
        const exact = relativeOf(file, target);
        if (node && resolveRelative(file, specifier, project.files, false) !== target) node.value = exact;
        return target;
      }
      const hint = PACKAGE_HINTS.find(([pattern]) => pattern.test(specifier))?.[1];
      diagnostic('import', line, `Cannot import "${specifier}". Apps may import only ${ALLOWED_TEXT}.${hint ? ' ' + hint : ''}`);
      return;
    };
    /** Every file is bundled up front, so import() has nothing to load; it would also bypass the module checks. */
    const dynamicImport = (node: any) => {
      const first = node.source ?? node.arguments?.[0], line = lineAt(node);
      let from = './parts/List';
      if (t.isStringLiteral(first)) {
        protectedStrings.add(first);
        // A package that cannot be imported at all gets that diagnostic instead.
        if (!checkSpecifier(first.value, line, undefined)) return;
        from = first.value.replace(/\.tsx?$/, '');
      }
      diagnostic('import', line, `import() is not supported: every file of the app is already loaded. Use a static import at the top of the file: import { ... } from '${from}'.`);
    };
    const addIcon = (requested: string, line: number) => {
      if (LUCIDE_NOT_ICONS.has(requested) || facts.icons.has(requested)) return;
      const key = iconKey(requested);
      if (key) { facts.icons.set(requested, key); return; }
      const { names, byNormal } = icons();
      if (!names.length) { facts.icons.set(requested, undefined); return; }
      const near = closest(normal(requested.replace(/Icon$/, '')), names);
      const fallback = near ? byNormal.get(near) : undefined;
      facts.icons.set(requested, fallback);
      diagnostic('import', line, fallback ? `lucide-react has no icon "${requested}"; showing "${fallback}" instead.` : `lucide-react has no icon "${requested}".`, 'warning');
    };
    // An icon name written on a hyper component (<Icon name="...">, icon="..." on Button, Stat, Empty) that Lucide does not have draws the closest one.
    const checkIconName = (requested: string, line: number) => {
      if (!requested || facts.icons.has(requested)) return;
      const key = iconKey(requested);
      if (key) { facts.icons.set(requested, key); return; }
      const { names, byNormal } = icons();
      if (!names.length) return;
      const near = closest(normal(requested), names);
      const fallback = near ? byNormal.get(near) : undefined;
      if (fallback) facts.icons.set(requested, fallback);
      diagnostic('import', line, `There is no icon "${requested}"${fallback ? `; showing "${fallback}" instead` : ''}. Use a Lucide icon name in kebab-case, such as "plus" or "trash-2".`, 'warning');
    };

    const inner = {
      ImportDeclaration(path: Path) {
        const node = path.node, line = lineAt(node);
        protectedStrings.add(node.source);
        const values = node.specifiers.filter((s: any) => s.importKind !== 'type');
        // A name imported with `type` is erased, so a use as a value would be undefined when the app runs.
        for (const s of node.specifiers) if (node.importKind === 'type' || s.importKind === 'type') {
          const used = valueUse(path, s.local.name, true);
          if (used) diagnostic('export', lineAt(used.node), `"${s.local.name}" is imported as a type, so it does not exist when the app runs. Use it only in types, or import a value without \`type\`.`);
        }
        if (node.importKind === 'type') return;
        // Only inline type specifiers: nothing to load at run time (Babel would keep a bare require).
        if (node.specifiers.length && !values.length) { path.remove(); return; }
        const specifier: string = node.source.value;
        const target = checkSpecifier(specifier, line, node.source);
        if (!target) return;
        if (target === 'hyper') {
          for (const s of values) {
            if (t.isImportNamespaceSpecifier(s)) continue;
            if (t.isImportDefaultSpecifier(s)) { diagnostic('export', line, `'hyper' has no default export. Use named imports: import { Stage, Card } from 'hyper'.`); continue; }
            const name = s.imported.type === 'StringLiteral' ? s.imported.value : s.imported.name;
            if (HYPER_THEATRE_MANIFEST_NAMES.has(name)) continue;
            // A type such as HyperFile imported without `type`: erased with the other types, so it may appear only in types.
            if (HYPER_THEATRE_TYPE_NAMES.has(name)) {
              const used = valueUse(path, s.local.name);
              if (used) diagnostic('export', lineAt(used.node), `"${name}" is a type, not a value: use it only in types, such as (file: ${name}) => file.name.`);
              continue;
            }
            if (REACT_NAMES.has(name)) { diagnostic('export', line, `"${name}" comes from 'react', not 'hyper': import { ${name} } from 'react'.`); continue; }
            const suggestion = HYPER_ALIASES[name] ?? closest(name, HYPER_THEATRE_MANIFEST_NAMES);
            diagnostic('export', line, `'hyper' has no export "${name}".${suggestion ? ` Did you mean "${suggestion}"?` : ''}`);
          }
        } else if (target === 'lucide-react') {
          for (const s of values) {
            if (t.isImportSpecifier(s)) addIcon(s.imported.type === 'StringLiteral' ? s.imported.value : s.imported.name, line);
            else lucideNamespaces.add(s.local.name);
          }
        } else if (!ALLOWED.has(target) && !target.endsWith('.css')) {
          const names = values.flatMap((s: any) => t.isImportNamespaceSpecifier(s) ? [] : [t.isImportDefaultSpecifier(s) ? 'default' : (s.imported.name ?? s.imported.value)]);
          facts.relative.push({ target, line, names, specifier });
        }
      },
      'ExportNamedDeclaration|ExportAllDeclaration'(path: Path) {
        const node = path.node;
        if (node.source) {
          protectedStrings.add(node.source);
          if (node.exportKind !== 'type') {
            const target = checkSpecifier(node.source.value, lineAt(node), node.source);
            // Icons are made on demand by name, so a star re-export has nothing to copy.
            if (target === 'lucide-react' && path.isExportAllDeclaration()) diagnostic('export', lineAt(node), "export * from 'lucide-react' is not supported. Import icons by name from 'lucide-react', or re-export them by name: export { Plus } from 'lucide-react'.");
            if (target && path.isExportAllDeclaration()) {
              facts.exportsAll = true;
              if (!ALLOWED.has(target) && !target.endsWith('.css')) facts.relative.push({ target, line: lineAt(node), names: [], specifier: node.source.value });
            }
            // `export { Plus as Add } from 'lucide-react'` renders Plus wherever Add is used.
            if (target === 'lucide-react') for (const s of node.specifiers ?? []) if (t.isExportSpecifier(s) && s.exportKind !== 'type') addIcon(s.local.name ?? s.local.value, lineAt(node));
            // `export { Widget } from './parts'` needs Widget in parts, like an import does.
            if (target && !ALLOWED.has(target) && !target.endsWith('.css') && path.isExportNamedDeclaration()) {
              const names = node.specifiers.filter((s: any) => t.isExportSpecifier(s) && s.exportKind !== 'type').map((s: any) => s.local.name ?? s.local.value);
              if (names.length) facts.relative.push({ target, line: lineAt(node), names, specifier: node.source.value });
            }
          }
        }
        if (path.isExportNamedDeclaration()) {
          const declaration = node.declaration;
          if (declaration?.id?.name) facts.exports.add(declaration.id.name);
          if (declaration?.declarations) for (const item of declaration.declarations) for (const name of Object.keys(t.getBindingIdentifiers(item.id))) facts.exports.add(name);
          for (const s of node.specifiers ?? []) {
            // A type (export type { X }, or a name imported with `type`) is erased, so other files cannot use it as a value.
            const local = !node.source && t.isIdentifier(s.local) ? path.scope.getBinding(s.local.name) : undefined;
            if (node.exportKind === 'type' || s.exportKind === 'type' || (local && (local.path.isImportSpecifier() || local.path.isImportDefaultSpecifier() || local.path.isImportNamespaceSpecifier()) && (local.path.node.importKind === 'type' || local.path.parent.importKind === 'type'))) continue;
            const exported = s.exported.type === 'StringLiteral' ? s.exported.value : s.exported.name;
            if (exported === 'default') facts.hasDefault = true; else facts.exports.add(exported);
          }
        }
      },
      ExportDefaultDeclaration(path: Path) {
        if (facts.hasDefault) diagnostic('export', lineAt(path.node), `${file} has more than one default export.`);
        facts.hasDefault = true;
      },
      CallExpression(path: Path) {
        const node = path.node, callee = node.callee;
        // `useStored('key' as const)`: the key is the literal inside the type assertion.
        let first = node.arguments[0];
        while (t.isTSAsExpression(first) || t.isTSSatisfiesExpression(first) || t.isTSNonNullExpression(first) || t.isParenthesizedExpression(first)) first = first.expression;
        if (callee.type === 'Import') { dynamicImport(node); return; }
        if (t.isIdentifier(callee, { name: 'require' }) && !path.scope.hasBinding('require')) {
          if (t.isStringLiteral(first)) {
            protectedStrings.add(first);
            const target = checkSpecifier(first.value, lineAt(node), first);
            if (target && !ALLOWED.has(target) && !target.endsWith('.css')) facts.relative.push({ target, line: lineAt(node), names: [], specifier: first.value });
          } else diagnostic('import', lineAt(node), 'Imports must name a file or package as a plain string.');
          return;
        }
        let name = t.isIdentifier(callee) ? callee.name : t.isMemberExpression(callee) && t.isIdentifier(callee.property) ? callee.property.name : '';
        // The hook itself (`useStored`, an alias, or `hyper.useStored` from a namespace import), not a look-alike of the app's own.
        const fromHyper = t.isIdentifier(callee) ? fromApp(path, callee.name) !== undefined
          : t.isMemberExpression(callee) && !callee.computed && t.isIdentifier(callee.object) && t.isIdentifier(callee.property) && fromApp(path, callee.object.name, callee.property.name) !== undefined;
        // `import { useStored as useSaved }` or `const { useStored: useSaved } = require('hyper')` names the hook it takes.
        const resolved = t.isIdentifier(callee) ? fromApp(path, callee.name) : undefined;
        if (resolved) name = resolved;
        if (!Object.hasOwn(KEY_HOOKS, name)) return;
        const key = t.isStringLiteral(first) ? first.value : t.isTemplateLiteral(first) && first.expressions.length === 0 ? first.quasis[0].value.cooked : undefined;
        if (first) protectedStrings.add(first);
        // 'db:books' is how useTable('books') is saved; useCollection('db:books') reads a different, key-value store. A warning,
        // since an app may already keep its own data under such a key, and opening it recompiles it.
        const owner = fromHyper && typeof key === 'string' && !KEY_HOOKS[name] ? Object.entries(KEY_HOOKS).find(([, prefix]) => prefix && key.startsWith(prefix)) : undefined;
        if (owner && !facts.plainKeys.includes(key!)) facts.plainKeys.push(key!);
        if (fromHyper && typeof key === 'string' && key && OWNER_HOOKS.has(name) && !facts.tableKeys.includes(KEY_HOOKS[name] + key)) facts.tableKeys.push(KEY_HOOKS[name] + key);
        if (owner) diagnostic('export', lineAt(path.node), `"${key}" is the saved name of ${owner[0]}('${key!.slice(owner[1].length)}'). Read that table with ${owner[0]}('${key!.slice(owner[1].length)}', { fields }), not ${name}.`, 'warning');
        if (fromHyper && typeof key === 'string' && key && !key.startsWith('_') && !facts.keys.includes(KEY_HOOKS[name] + key)) facts.keys.push(KEY_HOOKS[name] + key);
      },
      ImportExpression(path: Path) { dynamicImport(path.node); },
      TSImportEqualsDeclaration(path: Path) {
        const node = path.node, reference = node.moduleReference;
        if (!t.isTSExternalModuleReference(reference)) return;
        // Babel keeps the require of `import type X = require('...')`; a type has nothing to load.
        if (node.importKind === 'type') { path.remove(); return; }
        protectedStrings.add(reference.expression);
        const target = checkSpecifier(reference.expression.value, lineAt(node), reference.expression);
        if (target && !ALLOWED.has(target) && !target.endsWith('.css')) facts.relative.push({ target, line: lineAt(node), names: [], specifier: reference.expression.value });
      },
      // The CommonJS module factory is a plain function in a classic script.
      AwaitExpression(path: Path) { if (!path.getFunctionParent()) diagnostic('syntax', lineAt(path.node), 'Top-level await is not supported. Move it into a function, for example inside useEffect.'); },
      ForOfStatement(path: Path) { if (path.node.await && !path.getFunctionParent()) diagnostic('syntax', lineAt(path.node), 'Top-level for await is not supported. Move it into a function, for example inside useEffect.'); },
      VariableDeclaration(path: Path) { if (path.node.kind === 'await using' && !path.getFunctionParent()) diagnostic('syntax', lineAt(path.node), 'Top-level await using is not supported. Move it into a function.'); },
      MetaProperty(path: Path) { if (path.node.meta.name === 'import') diagnostic('syntax', lineAt(path.node), 'import.meta is not available in apps.'); },
      JSXOpeningElement(path: Path) {
        const node = path.node, name = node.name;
        const isFragment = (t.isJSXIdentifier(name) && name.name === 'Fragment')
          || (t.isJSXMemberExpression(name) && t.isJSXIdentifier(name.object, { name: 'React' }) && t.isJSXIdentifier(name.property, { name: 'Fragment' }));
        if (t.isJSXMemberExpression(name) && t.isJSXIdentifier(name.object) && lucideNamespaces.has(name.object.name)) addIcon(name.property.name, lineAt(node));
        if (isFragment) return;
        const tag = t.isJSXIdentifier(name) ? fromApp(path, name.name)
          : t.isJSXMemberExpression(name) && t.isJSXIdentifier(name.object) ? fromApp(path, name.object.name, name.property.name) : undefined;
        const shown = t.isJSXIdentifier(name) ? name.name : t.isJSXMemberExpression(name) && t.isJSXIdentifier(name.object) ? `${name.object.name}.${name.property.name}` : tag;
        if (tag) for (const attribute of node.attributes) {
          if (!t.isJSXAttribute(attribute) || !t.isJSXIdentifier(attribute.name)) continue;
          const text = jsxText(attribute.value);
          if (text !== undefined && ((attribute.name.name === 'icon' && HYPER_ICON_PROPS.has(tag)) || (attribute.name.name === 'name' && tag === 'Icon'))) checkIconName(text, lineAt(node));
        }
        const element = path.parentPath.node;
        if (tag && HYPER_THEATRE_CHILDLESS.has(tag) && (node.attributes.some((attribute: any) => t.isJSXAttribute(attribute) && t.isJSXIdentifier(attribute.name, { name: 'children' })) || element.children?.some((child: any) => t.isJSXText(child) ? child.value.trim() : !(t.isJSXExpressionContainer(child) && t.isJSXEmptyExpression(child.expression)))))
          diagnostic('export', lineAt(node), `<${shown}> takes no children. Pass that content through its props (see ${tag} in the hyper module${Object.hasOwn(HYPER_FORM_CONTROLS, tag) ? '; ' + HYPER_FORM_CONTROLS[tag] : ''}), or put it next to <${tag}>.`, 'warning');
        node.attributes = node.attributes.filter((attribute: any) => !(t.isJSXAttribute(attribute) && t.isJSXIdentifier(attribute.name, { name: 'data-hyper-at' })));
        const value = t.stringLiteral(`${file}:${lineAt(node)}`);
        protectedStrings.add(value);
        node.attributes.push(t.jsxAttribute(t.jsxIdentifier('data-hyper-at'), value));
      },
      MemberExpression(path: Path) {
        const node = path.node;
        if (t.isIdentifier(node.object) && lucideNamespaces.has(node.object.name) && t.isIdentifier(node.property) && !node.computed) addIcon(node.property.name, lineAt(node));
      },
      'Identifier|JSXIdentifier'(path: Path) {
        const node = path.node, name: string = node.name;
        if (!/^[A-Za-z_$]/.test(name) || name === 'this' || missing.has(name) || path.scope.hasBinding(name)) return;
        const jsx = t.isJSXIdentifier(node);
        if (jsx) {
          // Only the root of an element name (`Card` in <Card>, `motion` in <motion.div>), never attributes or lowercase tags.
          const parent = path.parent;
          if (!(t.isJSXOpeningElement(parent) || t.isJSXClosingElement(parent) || (t.isJSXMemberExpression(parent) && parent.object === node))) return;
          if (!/^[A-Z]/.test(name) && !(t.isJSXMemberExpression(parent) && parent.object === node)) return;
          if (t.isJSXClosingElement(parent)) return;
        } else if (!path.isReferencedIdentifier() || path.parentPath.isTSTypeReference() || path.parentPath.isTSQualifiedName() || path.findParent((p: Path) => p.isTSType?.())) return;
        const line = lineAt(node);
        if (HYPER_THEATRE_MANIFEST_NAMES.has(name)) { missing.set(name, { source: 'hyper', kind: 'named', imported: name }); return; }
        if (REACT_NAMES.has(name)) { missing.set(name, { source: 'react', kind: 'named', imported: name }); return; }
        if (name === 'React') { missing.set(name, { source: 'react', kind: 'namespace', imported: name }); return; }
        const owners = [...project.scanned].filter(([path, info]) => path !== file && (info.names.has(name) || info.defaultName === name));
        if (owners.length === 1) {
          const [owner, info] = owners[0];
          missing.set(name, { source: relativeOf(file, owner), kind: info.names.has(name) ? 'named' : 'default', imported: name });
          diagnostic('import', line, `"${name}" was used without an import; added: import ${info.names.has(name) ? `{ ${name} }` : name} from '${relativeOf(file, owner).replace(/\.tsx?$/, '')}'.`, 'warning');
          if (!owner.endsWith('.json')) facts.relative.push({ target: owner, line, names: [info.names.has(name) ? name : 'default'], specifier: relativeOf(file, owner) });
          return;
        }
        if (!jsx) return;
        if (iconKey(name)) { missing.set(name, { source: 'lucide-react', kind: 'named', imported: name }); addIcon(name, line); return; }
        const suggestion = HYPER_ALIASES[name] ?? closest(name, HYPER_THEATRE_MANIFEST_NAMES);
        missing.set(name, { source: '', kind: 'named', imported: name });
        diagnostic('import', line, `<${name}> is not defined: import it or declare it in ${file}.${suggestion ? ` 'hyper' has "${suggestion}".` : ''}`);
      },
      StringLiteral(path: Path) {
        const node = path.node;
        if (protectedStrings.has(node) || path.parentPath.isImportDeclaration() || path.parentPath.isExportDeclaration?.() || path.parentPath.isTSLiteralType?.()) return;
        const value: string = node.value;
        if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && Object.hasOwn(HYPER_THEATRE_ICONS, value)) facts.icons.set(value, value);
        else if (/^[A-Z][A-Za-z0-9]+$/.test(value) && !facts.icons.has(value)) { const key = iconKey(value); if (key) facts.icons.set(value, key); }
        const fixed = hyperTheatreFixClasses(value);
        if (fixed !== value) { node.value = fixed; node.extra = undefined; }
      },
      TemplateLiteral(path: Path) {
        const quasis = path.node.quasis;
        if (protectedStrings.has(path.node) || path.parentPath.isTaggedTemplateExpression()) return;
        const cooked = hyperTheatreFixTemplate(quasis.map((q: any) => q.value.cooked ?? q.value.raw));
        const raw = hyperTheatreFixTemplate(quasis.map((q: any) => q.value.raw));
        quasis.forEach((q: any, index: number) => { if (raw[index] !== q.value.raw) q.value = { raw: raw[index], cooked: cooked[index] }; });
      },
    };
    return {
      name: 'hyper-theatre',
      visitor: {
        Program: {
          enter(program: Path) {
            // JSX pragmas (@jsx, @jsxFrag, @jsxImportSource, @jsxRuntime) would send the JSX output to
            // other modules. The host chooses the JSX runtime, so they are removed before the preset reads them.
            for (const comment of program.parent.comments ?? []) if (comment.value.includes('@jsx')) comment.value = comment.value.replace(/@jsx\w*/g, '');
            program.traverse(inner);
            const groups = new Map<string, any[]>();
            const declarations: any[] = [];
            for (const [local, entry] of missing) {
              if (!entry.source) continue;
              if (entry.kind === 'namespace') { declarations.push(t.importDeclaration([t.importNamespaceSpecifier(t.identifier(local))], t.stringLiteral(entry.source))); continue; }
              if (entry.kind === 'default') { declarations.push(t.importDeclaration([t.importDefaultSpecifier(t.identifier(local))], t.stringLiteral(entry.source))); continue; }
              groups.set(entry.source, [...(groups.get(entry.source) ?? []), t.importSpecifier(t.identifier(local), t.identifier(entry.imported))]);
            }
            for (const [source, specifiers] of groups) declarations.push(t.importDeclaration(specifiers, t.stringLiteral(source)));
            if (declarations.length) {
              program.unshiftContainer('body', declarations);
              // Recompute bindings so TypeScript import elision and the CommonJS transform see the new references.
              program.scope.crawl();
            }
          },
        },
      },
    };
  };
}

// ---------------------------------------------------------------- CSS

const THEME_MAPPING = [
  ...['bg', 'surface', 'raised', 'ink', 'muted', 'line', 'accent', 'accent-ink', 'accent-2', 'success', 'warning', 'danger'].map(name => `--color-${name}: var(--hy-${name});`),
  ...['gray', 'slate', 'zinc', 'neutral', 'stone'].flatMap(ramp => ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950'].map(step => `--color-${ramp}-${step}: var(--hy-n-${step});`)),
  ...['blue', 'indigo'].flatMap(ramp => ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950'].map(step => `--color-${ramp}-${step}: var(--hy-a-${step});`)),
  '--font-sans: var(--hy-font-body);', '--font-body: var(--hy-font-body);', '--font-display: var(--hy-font-display);', '--radius-card: var(--hy-radius);',
].join(' ');
export const HYPER_THEATRE_TAILWIND_INPUT = `@layer theme, base, components, utilities;
@import "tailwindcss/theme.css" layer(theme);
@import "tailwindcss/preflight.css" layer(base);
@import "tailwindcss/utilities.css" layer(utilities);
@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));
@theme inline { ${THEME_MAPPING} }
`;
const STYLESHEETS: Record<string, string> = { 'tailwindcss/theme.css': tailwindTheme, 'tailwindcss/preflight.css': tailwindPreflight, 'tailwindcss/utilities.css': tailwindUtilities };

async function buildCss(appCss: string, candidates: string[]): Promise<string> {
  const compiler = await compileTailwind(HYPER_THEATRE_TAILWIND_INPUT + appCss, {
    base: '/',
    loadStylesheet: async (id: string, base: string) => {
      if (!Object.hasOwn(STYLESHEETS, id)) throw new Error(`Cannot import "${id}".`);
      return { path: id, base, content: STYLESHEETS[id] };
    },
    loadModule: async (id: string) => { throw new Error(`Cannot load "${id}": CSS plugins and configs are not supported.`); },
  } as Parameters<typeof compileTailwind>[1]);
  return compiler.build(candidates);
}
/** Model CSS minus directives that would reach outside the app (@import, Tailwind entry points and plugins), up to their `;` or line end. */
const appStylesheet = (css: string) => css.replace(/@(?:import|tailwind|config|plugin|source|reference)\b[^;\n]*;?/g, '');

// ---------------------------------------------------------------- entry point

const cache = new Map<string, Promise<HyperTheatreCompiled>>();
const CACHE_SIZE = 16;
const order = (paths: string[]) => [...paths].sort((a, b) => (a === 'App.tsx' ? -1 : b === 'App.tsx' ? 1 : a < b ? -1 : a > b ? 1 : 0));
const copy = (compiled: HyperTheatreCompiled): HyperTheatreCompiled => ({
  ...compiled, modules: compiled.modules.map(module => ({ ...module })), icons: { ...compiled.icons }, keys: [...compiled.keys], tableKeys: compiled.tableKeys && [...compiled.tableKeys], plainKeys: compiled.plainKeys && [...compiled.plainKeys], diagnostics: compiled.diagnostics.map(item => ({ ...item })),
});

/** Compile a version 3 app: Babel per ts/tsx file, Tailwind CSS, icons, storage keys, diagnostics. */
export async function hyperTheatreCompile(app: HyperAppCode): Promise<HyperTheatreCompiled> {
  const entries = order(Object.keys(app.files)).map(path => [path, app.files[path]] as const);
  const key = createHash('sha256').update(JSON.stringify(entries)).digest('hex');
  let pending = cache.get(key);
  if (pending) { cache.delete(key); cache.set(key, pending); }
  else {
    pending = compileFiles(entries);
    cache.set(key, pending);
    pending.catch(() => cache.delete(key));
    while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  }
  return copy(await pending);
}

async function compileFiles(entries: (readonly [string, string])[]): Promise<HyperTheatreCompiled> {
  const Babel = await loadBabel();
  const files = new Set(entries.map(([path]) => path));
  const project: Project = { files, scanned: new Map(entries.filter(([path]) => /\.tsx?$/.test(path)).map(([path, source]) => [path, scanExports(source)])) };
  const modules: { path: string; code: string }[] = [];
  const diagnostics: HyperTheatreDiagnostic[] = [];
  const keys: string[] = [], tableKeys: string[] = [], plainKeys: string[] = [];
  const iconRequests = new Map<string, string | undefined>();
  const candidates: string[] = [];
  const facts = new Map<string, FileFacts>();
  const css: [string, string][] = [];

  for (const [path, source] of entries) {
    if (/\.tsx?$/.test(path)) {
      const fileFacts: FileFacts = { keys: [], tableKeys: [], plainKeys: [], icons: new Map(), exports: new Set(), exportsAll: false, hasDefault: false, relative: [], diagnostics: [] };
      try {
        const result = Babel.transform(source, {
          filename: '/' + path, retainLines: true, comments: false, babelrc: false, configFile: false, sourceType: 'module',
          presets: ['typescript', ['react', { runtime: 'automatic', development: false }]],
          plugins: [hyperPlugin(path, project, fileFacts), 'transform-modules-commonjs'],
        });
        const code = result?.code ?? '';
        if (!fileFacts.diagnostics.some(item => item.code === 'syntax')) modules.push({ path, code });
        candidates.push(code);
        facts.set(path, fileFacts);
        for (const [name, icon] of fileFacts.icons) if (!iconRequests.has(name) || icon) iconRequests.set(name, icon);
        diagnostics.push(...fileFacts.diagnostics);
      } catch (error) {
        diagnostics.push(syntaxDiagnostic(path, source, error));
        candidates.push(source);
      }
    } else if (path.endsWith('.json')) {
      // Parsed at run time: as an object literal, a "__proto__" key would set the prototype instead of a property.
      try { modules.push({ path, code: `module.exports = JSON.parse(${JSON.stringify(JSON.stringify(JSON.parse(source))).replaceAll('<', '\\u003c')});` }); }
      catch (error) { diagnostics.push(jsonDiagnostic(Babel, path, source, error)); }
    } else if (path.endsWith('.txt')) {
      modules.push({ path, code: `module.exports = ${JSON.stringify(source).replaceAll('<', '\\u003c')};` });
    } else if (path.endsWith('.css')) {
      css.push([path, appStylesheet(source)]);
    }
  }

  // Cross-file checks: a named or default import must exist in the file it names.
  for (const [path, fileFacts] of facts) for (const item of fileFacts.relative) {
    const target = facts.get(item.target);
    if (!target || target.exportsAll) continue;
    for (const name of item.names) {
      if (name === 'default' ? target.hasDefault : target.exports.has(name)) continue;
      const named = [...target.exports];
      const fix = name === 'default'
        ? named.length ? ` Use a named import: import { ${named.join(', ')} } from '${item.specifier}'.` : ''
        : target.hasDefault && named.length === 0 ? ` Use its default export: import ${name} from '${item.specifier}'.` : named.length ? ` It exports: ${named.join(', ')}${target.hasDefault ? ' and a default export' : ''}.` : '';
      diagnostics.push({ code: 'export', file: path, line: item.line, message: `${item.target} has no ${name === 'default' ? 'default export' : `export "${name}"`}.${fix}`, severity: 'error' });
    }
  }
  // Saved data counts only in a file the app loads: App.tsx and what it imports, requires or re-exports, file by file.
  const loaded = new Set<string>(facts.has('App.tsx') ? ['App.tsx'] : []);
  for (const path of loaded) for (const item of facts.get(path)?.relative ?? []) if (facts.has(item.target)) loaded.add(item.target);
  for (const path of loaded) {
    const fileFacts = facts.get(path)!;
    for (const [all, items] of [[keys, fileFacts.keys], [tableKeys, fileFacts.tableKeys], [plainKeys, fileFacts.plainKeys]] as const)
      for (const item of items) if (!all.includes(item)) all.push(item);
  }
  const app = facts.get('App.tsx');
  if (app && !app.hasDefault) diagnostics.push({ code: 'export', file: 'App.tsx', line: 1, message: 'App.tsx must default-export the app component: export default function App() { ... }', severity: 'error' });

  const iconMap: Record<string, HyperTheatreIconNode> = {};
  for (const [name, icon] of iconRequests) if (icon && Object.hasOwn(HYPER_THEATRE_ICONS, icon)) iconMap[name] = HYPER_THEATRE_ICONS[icon];

  // Splitting on one quote kind at a time also keeps quoted arbitrary values such as content-['*'] inside a "..." string.
  const source = candidates.join('\n');
  const words = [/[\s"'`;{}]+/, /[\s"`;{}]+/, /[\s'`;{}]+/].flatMap(separator => source.split(separator)).map(word => word.replace(/,+$/, '')).filter(Boolean);
  const unique = [...new Set(words)];
  let compiledCss = '';
  try {
    compiledCss = await buildCss(css.map(([, text]) => text).join('\n'), unique);
  } catch {
    // Keep each stylesheet that compiles on its own; report the others.
    const kept: string[] = [];
    for (const [path, text] of css) {
      try { await buildCss(text, []); kept.push(text); }
      catch (error) {
        const message = String((error as Error)?.message ?? error);
        // Tailwind names the culprit in backticks or quotes but gives no position.
        const culprit = /[`"]([^`"\n]+)[`"]/.exec(message)?.[1], at = culprit ? text.indexOf(culprit) : -1;
        diagnostics.push({ code: 'css', file: path, line: at < 0 ? 1 : lineOf(text, at), message: `This stylesheet was skipped: ${message.slice(0, 300)}`, severity: 'warning' });
      }
    }
    try { compiledCss = await buildCss(kept.join('\n'), unique); }
    catch { compiledCss = await buildCss('', unique); }
  }

  return { ok: !diagnostics.some(item => item.severity === 'error'), modules, css: compiledCss, icons: iconMap, keys, tableKeys, plainKeys, diagnostics };
}

function syntaxDiagnostic(path: string, source: string, error: unknown): HyperTheatreDiagnostic {
  const raw = String((error as Error)?.message ?? error);
  const located = (error as { loc?: { line?: number } })?.loc?.line;
  const framed = /^>\s*(\d+)\s*\|/m.exec(raw)?.[1];
  let line = located ?? (framed ? Number(framed) : 1);
  let message = raw.replace(new RegExp(`^/?${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*`), '').replace(/^\w*Error:\s*/, '');
  const reason = (error as { reasonCode?: string })?.reasonCode;
  if (path.endsWith('.ts') && /<[A-Za-z][\w.]*[\s>/]/.test(source) && /Unexpected token|Unterminated regular expression|Expression expected|JSX/.test(raw)) message += '\nJSX needs a .tsx file.';
  // Only Babel's generic "Unexpected token" can stand for an unclosed tag; its other messages are precise.
  if (path.endsWith('.tsx') && (reason === 'UnexpectedToken' || /^Unexpected token/.test(message))) {
    const unclosed = hyperTheatreUnclosedTag(source);
    if (unclosed && unclosed.line <= line) {
      message = `<${unclosed.name || ''}> on line ${unclosed.line} is never closed (the parser stopped at line ${line}: ${message.split('\n')[0]})\n${frame(source, unclosed.line)}`;
      line = unclosed.line;
    }
  }
  return { code: 'syntax', file: path, line, message: message.trim().slice(0, 1500), severity: 'error' };
}

/** JSON.parse no longer reports a position; locate the error with Babel's parser or the usual suspects. */
function jsonDiagnostic(Babel: Babel, path: string, source: string, error: unknown): HyperTheatreDiagnostic {
  let line = 1, detail = String((error as Error)?.message ?? error).split('\n')[0];
  try {
    (Babel as unknown as { packages: { parser: { parseExpression(code: string): unknown } } }).packages.parser.parseExpression(source);
    // Double-quoted strings are skipped, so a URL's // is not mistaken for a comment.
    let suspect: RegExpMatchArray | undefined;
    for (const match of source.matchAll(/"(?:[^"\\\n]|\\.)*"|,\s*[}\]]|'|\/\/|\/\*|\bundefined\b|\bNaN\b/g)) if (!match[0].startsWith('"')) { suspect = match; break; }
    if (suspect) { line = lineOf(source, suspect.index ?? 0); detail = /^,/.test(suspect[0]) ? 'trailing comma' : `${suspect[0].trim()} is not allowed in JSON`; }
  } catch (parse) {
    const at = (parse as { loc?: { line?: number } })?.loc?.line;
    if (at) { line = at; detail = String((parse as Error).message).replace(/\s*\(\d+:\d+\)$/, ''); }
  }
  return { code: 'syntax', file: path, line, message: `Invalid JSON at line ${line}: ${detail}.\n${frame(source, line)}`, severity: 'error' };
}
