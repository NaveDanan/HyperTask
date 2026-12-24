import type { HyperAppCode } from '../HyperAppCode';

/** Shared HyperTheatre (hyper-app-code version 3) contracts. See docs/HYPER_THEATRE.md section 5. */
export const HYPER_THEATRE_WORLDS = ['paper', 'midnight', 'garden', 'arcade', 'sunroom', 'ink', 'blueprint', 'aurora'] as const;
export type HyperTheatreWorldId = typeof HYPER_THEATRE_WORLDS[number];
export const HYPER_THEATRE_DEFAULT_WORLD: HyperTheatreWorldId = 'paper';
export type HyperTheatreFontId = 'heebo' | 'rubik' | 'frank' | 'fraunces';
/** `Stage` backdrop presets; each world has a default. */
export type HyperTheatreBackdrop = 'aurora' | 'mesh' | 'grain' | 'stars' | 'waves' | 'none';
export type HyperTheatreMode = 'light' | 'dark';
export const HYPER_THEATRE_FIELD_TYPES = ['text', 'number', 'date', 'boolean', 'list'] as const;
export type HyperTheatreFieldType = typeof HYPER_THEATRE_FIELD_TYPES[number];
export type HyperTheatreSchema = Record<string, Record<string, HyperTheatreFieldType>>;
/** Lucide icon node data: [tag, attributes] pairs. */
export type HyperTheatreIconNode = [string, Record<string, string>][];
export interface HyperTheatreDiagnostic { code: 'syntax' | 'import' | 'export' | 'css'; file: string; line: number; message: string; severity: 'error' | 'warning' }
export interface HyperTheatreCompiled {
  ok: boolean; modules: { path: string; code: string }[]; css: string; icons: Record<string, HyperTheatreIconNode>; keys: string[]; diagnostics: HyperTheatreDiagnostic[];
  /** Capability keys ('db:books') that a capability hook reads (useTable('books')), and those a key-value hook reads by that name (useCollection('db:books')): two different stores. */
  tableKeys?: string[]; plainKeys?: string[];
}
export type HyperTheatreFindingCode = 'compile' | 'runtime-error' | 'unhandled-rejection' | 'crash' | 'missing-module' | 'missing-component' | 'empty-render' | 'data-lost' | 'dropped-key' | 'csp-violation' | 'native-dialog' | 'timeout' | 'overflow-x' | 'contrast' | 'light-in-dark' | 'small-target' | 'tiny-text' | 'console-error';
export interface HyperTheatreFinding { code: HyperTheatreFindingCode; detail: string; /** "App.tsx:31" */ at?: string }
export interface HyperTheatreCheckResult { blocking: HyperTheatreFinding[]; warnings: HyperTheatreFinding[]; schema: HyperTheatreSchema; shots: { id: 'light' | 'narrow'; dataUrl: string }[] }
export type HyperTheatreChecker = (app: HyperAppCode, compiled: HyperTheatreCompiled, signal: AbortSignal) => Promise<HyperTheatreCheckResult>;
export interface HyperTheatreBoot { meta: { name: string; subtitle: string; world: HyperTheatreWorldId }; channel: string; hostOrigin: string; locale: 'he' | 'en-US'; keys: string[]; icons: Record<string, HyperTheatreIconNode> }
export interface HyperTheatreReport { errors: HyperTheatreFinding[]; schema: HyperTheatreSchema; ready: boolean }
export const HYPER_THEATRE_PLACEHOLDER = "import { Opening } from 'hyper';\nexport default function App() { return <Opening />; }\n";

/** Runtime globals between the document and the runtime. */
export interface HyperTheatreRuntimeGlobals {
  __hyperBoot(boot: HyperTheatreBoot): void;
  /** `path` is the app file path ("parts/List.tsx"); the factory is Babel's CommonJS output. */
  __hyperDefine(path: string, factory: (require: (specifier: string) => unknown, module: { exports: Record<string, unknown> }, exports: Record<string, unknown>) => void): void;
  __hyperMount(): Promise<void>;
  __hyperReport(): HyperTheatreReport;
}
