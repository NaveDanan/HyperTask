import * as React from 'react';
import * as ReactJsx from 'react/jsx-runtime';
import { hyperAt, hyperMessage, hyperRecord } from './HyperTheatreState';
import { HyperMissingChip, HyperMissingSlot } from './ui/HyperTheatreSlots';

/** CommonJS module linker for compiled app files (docs/HYPER_THEATRE.md 8.1). */
type Require = (specifier: string) => unknown;
export type HyperFactory = (require: Require, module: { exports: Record<string, unknown> }, exports: Record<string, unknown>) => void;
interface Loaded { exports: Record<string, unknown>; state: 'loading' | 'done' | 'failed'; error?: unknown }

const factories = new Map<string, HyperFactory>();
const loaded = new Map<string, Loaded>();
let externals: Record<string, unknown> = {};

export function linkerSetExternals(values: Record<string, unknown>) { externals = values; }
export function linkerReset() { factories.clear(); loaded.clear(); }
export const linkerHas = (path: string) => factories.has(normalize(path));

function normalize(path: string) {
  const parts: string[] = [];
  for (const part of String(path).replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop(); else parts.push(part);
  }
  return parts.join('/');
}

export function linkerDefine(path: string, factory: HyperFactory) {
  if (typeof factory !== 'function') return;
  const key = normalize(path);
  factories.set(key, factory);
  loaded.delete(key);
}

function resolveRelative(from: string, specifier: string): string | undefined {
  const base = from.includes('/') ? from.slice(0, from.lastIndexOf('/') + 1) : '';
  const target = normalize(base + specifier);
  for (const candidate of [target, `${target}.tsx`, `${target}.ts`, `${target}.json`, `${target}/index.tsx`, `${target}/index.ts`]) {
    if (factories.has(candidate)) return candidate;
  }
}

/* ------------------------------------------------------------------ Missing modules */

const stubs = new Map<string, Record<string, unknown>>();

/** Every export of a missing module renders a shimmering slot, so the rest of the app keeps assembling. */
function missingModule(label: string): Record<string, unknown> {
  const cached = stubs.get(label);
  if (cached) return cached;
  const components = new Map<string, React.FC<Record<string, unknown>>>();
  const component = (name: string) => {
    let slot = components.get(name);
    if (!slot) {
      slot = (props: Record<string, unknown>) => React.createElement(HyperMissingSlot, { label, at: props?.['data-hyper-at'] as string | undefined });
      slot.displayName = `Missing(${name})`;
      components.set(name, slot);
    }
    return slot;
  };
  const stub = new Proxy({} as Record<string, unknown>, {
    get: (_target, property) => {
      if (property === '__esModule') return true;
      if (typeof property === 'symbol' || property === 'then' || property === 'toJSON') return undefined;
      return component(property);
    },
    has: () => true,
  });
  stubs.set(label, stub);
  return stub;
}

/* ------------------------------------------------------------------ jsx with forgiveness */

const reportedMissing = new Set<string>();

function isValidType(type: unknown) {
  return typeof type === 'string' || typeof type === 'function' || typeof type === 'symbol' || (typeof type === 'object' && type !== null && '$$typeof' in type);
}

/** A null/undefined (or plain object) component type renders a small "missing" chip instead of crashing. */
export function hyperFixType(type: unknown, props: Record<string, unknown> | null | undefined): unknown {
  if (isValidType(type)) return type;
  const fallback = (type as { default?: unknown } | null)?.default;
  if (type && typeof type === 'object' && isValidType(fallback) && typeof fallback !== 'string') return fallback;
  const at = typeof props?.['data-hyper-at'] === 'string' ? props['data-hyper-at'] as string : undefined;
  const key = at ?? String(type);
  if (!reportedMissing.has(key)) {
    reportedMissing.add(key);
    hyperRecord('missing-component', `A component used here is ${type === null ? 'null' : typeof type === 'object' ? 'a plain object' : 'undefined'}. Check its import and that its file exports it.`, at);
  }
  return HyperMissingChip;
}

type JsxFn = (type: React.ElementType, props: unknown, key?: React.Key) => React.ReactElement;
const wrap = (fn: JsxFn): JsxFn => (type, props, key) => fn(hyperFixType(type, props as Record<string, unknown>) as React.ElementType, props, key);

export const hyperJsxRuntime = {
  __esModule: true,
  Fragment: ReactJsx.Fragment,
  jsx: wrap(ReactJsx.jsx as JsxFn),
  jsxs: wrap(ReactJsx.jsxs as JsxFn),
  jsxDEV: wrap(ReactJsx.jsx as JsxFn),
};

/* ------------------------------------------------------------------ require */

function requireFrom(from: string): Require {
  return (specifier: string) => {
    const spec = String(specifier);
    if (Object.hasOwn(externals, spec)) return externals[spec];
    if (/\.css$/i.test(spec)) return { __esModule: true, default: {} };
    if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
      const path = resolveRelative(spec.startsWith('/') ? '' : from, spec.startsWith('/') ? spec.slice(1) : spec);
      if (path) return linkerRequire(path);
      const label = normalize((from.includes('/') ? from.slice(0, from.lastIndexOf('/') + 1) : '') + spec);
      hyperRecord('missing-module', `"${spec}" (imported by ${from}) is not one of the app files yet.`, from ? `${from}:1` : undefined);
      return missingModule(label);
    }
    hyperRecord('missing-module', `"${spec}" is not available. Import only from hyper, react, motion/react, lucide-react or the app's own files.`, from ? `${from}:1` : undefined);
    return missingModule(spec);
  };
}

/** Evaluate (once) and return a module's exports; a module that throws becomes a missing-module stub. */
export function linkerRequire(path: string): Record<string, unknown> {
  const key = normalize(path);
  const existing = loaded.get(key);
  if (existing) return existing.state === 'failed' ? missingModule(key) : existing.exports;
  const factory = factories.get(key);
  if (!factory) return missingModule(key);
  const module = { exports: {} as Record<string, unknown> };
  const record: Loaded = { exports: module.exports, state: 'loading' };
  loaded.set(key, record);
  try {
    factory(requireFrom(key), module, module.exports);
    record.exports = module.exports;
    record.state = 'done';
    return record.exports;
  } catch (error) {
    record.state = 'failed';
    record.error = error;
    hyperRecord('missing-module', `${key} stopped while loading: ${hyperMessage(error)}`, hyperAt(error) ?? `${key}:1`);
    return missingModule(key);
  }
}

/** Load error of a module, if it threw while loading. */
export const linkerError = (path: string) => loaded.get(normalize(path))?.error;
