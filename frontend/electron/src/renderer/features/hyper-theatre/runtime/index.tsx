import './HyperTheatreFirst';
import './HyperTheatreRuntime.css';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import * as Motion from 'motion/react';
import type { HyperTheatreBoot, HyperTheatreRuntimeGlobals } from '@shared/HyperTheatre/HyperTheatreContract';
import { hyperJsxRuntime, linkerDefine, linkerError, linkerHas, linkerRequire, linkerSetExternals, type HyperFactory } from './HyperTheatreLinker';
import { hyperListenForHost } from './HyperTheatrePick';
import { hyperSdk } from './HyperTheatreSdk';
import { installShims } from './HyperTheatreShims';
import { installObjectUrlRegistry } from './HyperTheatreFiles';
import { hyperListenForGesture } from './HyperTheatreSound';
import { hyperAt, hyperMessage, hyperPost, hyperRecord, hyperReport, hyperSetBoot, hyperText, hyperWorld, theatre } from './HyperTheatreState';
import { storePreload } from './HyperTheatreStore';
import { HyperOverlay } from './ui/HyperTheatreOverlay';
import { HyperBoundary, hyperLucideModule, Icon } from './ui/HyperTheatreSlots';
import { Stage } from './ui/HyperTheatreLayout';

/**
 * HyperTheatre runtime entry (docs/HYPER_THEATRE.md section 8). Runs inside the sandboxed app frame,
 * before the bridge client. Exposes `__hyperBoot`, `__hyperDefine`, `__hyperMount` and `__hyperReport`.
 */
type Win = Window & Partial<HyperTheatreRuntimeGlobals> & { __hyperTheatreAbort?: AbortController } & Record<string, unknown>;
const win = window as unknown as Win;

win.__hyperTheatreAbort?.abort();
const abort = new AbortController();
win.__hyperTheatreAbort = abort;
installShims(abort.signal);
installObjectUrlRegistry(abort.signal);
hyperListenForGesture(abort.signal);
hyperListenForHost(abort.signal);

const esm = (namespace: object) => ({ ...namespace, default: (namespace as { default?: unknown }).default ?? namespace, __esModule: true });
const reactModule = { ...React, default: React, __esModule: true };
const motionModule = esm(Motion);
const sdkModule = { ...hyperSdk, default: hyperSdk, __esModule: true };
linkerSetExternals({
  react: reactModule, 'react/jsx-runtime': hyperJsxRuntime, 'react/jsx-dev-runtime': hyperJsxRuntime,
  'motion/react': motionModule, 'framer-motion': motionModule, hyper: sdkModule, 'lucide-react': hyperLucideModule,
});

// A forgotten import still works: SDK names and React hooks become globals when the name is free.
const globals: Record<string, unknown> = {
  ...hyperSdk, React, Fragment: React.Fragment, useState: React.useState, useEffect: React.useEffect, useMemo: React.useMemo, useRef: React.useRef,
  useCallback: React.useCallback, useReducer: React.useReducer, useContext: React.useContext, useLayoutEffect: React.useLayoutEffect, useId: React.useId,
  useTransition: React.useTransition, useDeferredValue: React.useDeferredValue, createContext: React.createContext, memo: React.memo, forwardRef: React.forwardRef,
};
for (const [name, value] of Object.entries(globals)) {
  if (!(name in window)) { try { win[name] = value; } catch { /* read-only global */ } }
}

interface Failure { message: string; at?: string }

function HyperFailure({ message, at }: Failure) {
  return (
    <Stage width="narrow">
      <div className="hy-failure" role="alert">
        <span className="hy-failure__icon"><Icon name="triangle-alert" size={22} /></span>
        <h1 className="hy-failure__title">{hyperText('cannotStart')}</h1>
        <code className="hy-failure__detail" dir="ltr">{message}{at ? `\n${at}` : ''}</code>
      </div>
    </Stage>
  );
}

function HyperRoot({ App, failure, onReady }: { App?: React.ComponentType; failure?: Failure; onReady: () => void }) {
  React.useEffect(() => { onReady(); }, [onReady]);
  const spring = hyperWorld().spring;
  return (
    <Motion.MotionConfig reducedMotion="user" transition={{ type: 'spring', stiffness: spring.stiffness, damping: spring.damping }}>
      <HyperBoundary scope="root">{failure || !App ? <HyperFailure {...(failure ?? { message: 'App.tsx did not load.' })} /> : <App />}</HyperBoundary>
      <HyperOverlay />
    </Motion.MotionConfig>
  );
}

const isComponent = (value: unknown): value is React.ComponentType =>
  typeof value === 'function' || (typeof value === 'object' && value !== null && '$$typeof' in value);

function loadApp(): { App?: React.ComponentType; failure?: Failure } {
  const diagnostics = bootDiagnostics; // theatre.boot is sanitized, so the optional extension is kept aside at boot
  if (!linkerHas('App.tsx')) {
    const first = Array.isArray(diagnostics) ? diagnostics.find(item => item && (item as { file?: unknown }).file === 'App.tsx') ?? diagnostics[0] : undefined;
    const message = first ? String((first as { message?: unknown }).message ?? 'App.tsx did not compile.') : 'App.tsx did not compile.';
    const at = first ? `${String((first as { file?: unknown }).file ?? 'App.tsx')}:${Number((first as { line?: unknown }).line) || 1}` : 'App.tsx:1';
    hyperRecord('compile', message, at);
    return { failure: { message, at } };
  }
  const exports = linkerRequire('App.tsx');
  const error = linkerError('App.tsx');
  if (error !== undefined) return { failure: { message: hyperMessage(error), at: hyperAt(error) ?? 'App.tsx:1' } };
  const App = [exports.default, exports.App, ...Object.values(exports)].find(isComponent);
  if (!App) {
    hyperRecord('missing-component', 'App.tsx has no default export. End it with: export default function App() { ... }', 'App.tsx:1');
    return { failure: { message: 'App.tsx has no default export.', at: 'App.tsx:1' } };
  }
  return { App };
}

let bootDiagnostics: unknown;
let mounted: Promise<void> | undefined;
const frame = () => new Promise<void>(resolve => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => resolve()) : setTimeout(resolve, 16)));

async function mount() {
  try {
    await storePreload([...theatre.boot.keys, '_ls', '_sound']);
    let host = document.getElementById('hyper-root');
    if (!host) { host = document.createElement('div'); host.id = 'hyper-root'; document.body.append(host); }
    const { App, failure } = loadApp();
    const crash = (error: unknown, info?: { componentStack?: string }) =>
      hyperRecord('crash', hyperMessage(error), hyperAt(error) ?? hyperAt(info?.componentStack ?? ''));
    const root = createRoot(host, {
      onUncaughtError: crash,
      onCaughtError: crash,
      onRecoverableError: error => hyperRecord('console-error', hyperMessage(error), hyperAt(error)),
    });
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 3000);
      root.render(<HyperRoot App={App} failure={failure} onReady={() => { clearTimeout(timer); resolve(); }} />);
    });
    const fonts = (document as Document & { fonts?: { ready: Promise<unknown> } }).fonts?.ready;
    if (fonts) await Promise.race([fonts, new Promise(resolve => setTimeout(resolve, 700))]);
    await frame();
    await frame();
  } catch (error) {
    hyperRecord('runtime-error', hyperMessage(error), hyperAt(error));
  } finally {
    theatre.ready = true;
    hyperPost({ type: 'hyper-theatre-ready' });
  }
}

win.__hyperBoot = (boot: HyperTheatreBoot) => {
  hyperSetBoot(boot);
  bootDiagnostics = (boot as HyperTheatreBoot & { diagnostics?: unknown })?.diagnostics;
};
win.__hyperDefine = (path: string, factory: HyperFactory) => linkerDefine(path, factory);
win.__hyperMount = () => (mounted ??= mount());
win.__hyperReport = () => hyperReport();
