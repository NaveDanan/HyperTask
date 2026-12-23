// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compile } from 'tailwindcss';
import { Spinner } from './spinner';
import { Spinner as VoiceSpinner } from '@/features/hyper-voice/ui/spinner';
import { observeVisibleAnimation } from '@/features/hyper-voice/ui/visibleAnimation';
import {
  RefreshIcon as ThemeRefreshIcon,
  Spinner as ThemeSpinner,
} from '@/features/settings/appearance/HyperThemeImportControls';
import { HyperToolMessage, HyperTranscript } from '@/features/hyper-openbot/transcript/HyperTranscript';
import { HyperEndpointModels } from '@/features/settings/ai/HyperEndpointModels';
import { HyperCloudNotice } from '@/features/hyper-bots/HyperCloudControls';
import { HyperBotsOutbox } from '@/features/hyper-bots/HyperBotsController';
import { HyperBotsView } from '@/features/hyper-bots/HyperBotScreen';
import { HYPER_APP_KIT_V2_CSS } from '@shared/HyperAppKit/HyperAppKitCss';
import { hyperAppKitShadowCss } from '@shared/HyperAppKit/HyperAppKitDom';

const rendererRoot = resolve(dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, '$1')), '../..');
const electronRoot = resolve(rendererRoot, '../..');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('HyperSpinnerMotion CSS and reduced-motion exemptions', () => {
  it('compiles visible-animate-spin and preserves --animate-spin under reduced motion', async () => {
    const appCssPath = resolve(rendererRoot, 'styles/app.css');
    const source = readFileSync(appCssPath, 'utf8');
    const req = createRequire(appCssPath);
    const compiler = await compile(source, {
      base: dirname(appCssPath),
      async loadStylesheet(id, from) {
        let resolved: string;
        if (id.startsWith('.')) {
          resolved = resolve(from, id);
        } else if (id === 'tailwindcss') {
          resolved = resolve(electronRoot, 'node_modules/tailwindcss/index.css');
        } else if (id === 'tw-animate-css') {
          resolved = resolve(electronRoot, 'node_modules/tw-animate-css/dist/tw-animate.css');
        } else {
          try {
            resolved = req.resolve(id, { paths: [from, resolve(electronRoot, 'node_modules')] });
          } catch {
            return { path: id, base: from, content: '' };
          }
        }
        return { path: resolved, base: dirname(resolved), content: readFileSync(resolved, 'utf8') };
      },
    });
    const compiled = compiler.build(['animate-spin', 'visible-animate-spin', 'animate-pulse']);
    expect(compiled).toMatch(/--animate-spin:\s*spin 1s linear infinite/);
    expect(compiled).toMatch(/\.visible-animate-spin\s*\{[^}]*animation:\s*var\(--animate-spin\)/);
    expect(compiled).toMatch(/\.visible-animate-spin\s*\{[^}]*animation-play-state:\s*var\(--visible-animation-state,\s*running\)/);
    expect(compiled).not.toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?--animate-spin:\s*none/);
    expect(compiled).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?--animate-pulse:\s*none/);
    expect(compiled).toMatch(/@keyframes\s+spin\s*\{/);
  });

  it('exempts spinners from animation:none in HyperAppKit reduced-motion CSS', () => {
    for (const css of [HYPER_APP_KIT_V2_CSS, hyperAppKitShadowCss]) {
      expect(css).toContain('*:not(.animate-spin):not([data-slot="spinner"]){animation:none!important}');
      expect(css).not.toContain('*{animation:none!important');
    }
  });
});

describe('Hyper-Voice visible spinner observer', () => {
  it('runs while intersecting and visible even when OS prefers-reduced-motion is reduce', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
    let callback!: IntersectionObserverCallback;
    let instance!: IntersectionObserver;
    const observe = vi.fn();
    const unobserve = vi.fn();
    const disconnect = vi.fn();
    class TrackingObserver {
      constructor(cb: IntersectionObserverCallback) {
        callback = cb;
        instance = this as unknown as IntersectionObserver;
      }
      observe = observe;
      unobserve = unobserve;
      disconnect = disconnect;
    }
    vi.stubGlobal('IntersectionObserver', TrackingObserver);

    const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const cleanup = observeVisibleAnimation(el);
    expect(observe).toHaveBeenCalledWith(el);
    expect(el.style.getPropertyValue('--visible-animation-state')).toBe('paused');

    callback([{ target: el, isIntersecting: true } as unknown as IntersectionObserverEntry], instance);
    expect(el.style.getPropertyValue('--visible-animation-state')).toBe('running');
    expect(el.style.getPropertyValue('--visible-animation-will-change')).toBe('transform');

    callback([{ target: el, isIntersecting: false } as unknown as IntersectionObserverEntry], instance);
    expect(el.style.getPropertyValue('--visible-animation-state')).toBe('paused');

    cleanup?.();
    expect(unobserve).toHaveBeenCalledWith(el);
    expect(disconnect).toHaveBeenCalled();
  });

  it('defaults to running when IntersectionObserver is unavailable', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    observeVisibleAnimation(el);
    expect(el.style.getPropertyValue('--visible-animation-state')).toBe('running');
  });
});

describe('Spinner and refresh icon classes across non-bot UI components', () => {
  it('renders shared, voice, and theme spinners with unconditional spin classes', () => {
    const shared = renderToStaticMarkup(<Spinner />);
    expect(shared).toContain('animate-spin');
    expect(shared).not.toContain('motion-reduce:animate-none');

    const voice = renderToStaticMarkup(<VoiceSpinner size="sm" />);
    expect(voice).toContain('visible-animate-spin');
    expect(voice).toContain('data-slot="spinner"');
    expect(voice).not.toContain('motion-safe:');

    const themeSpinner = renderToStaticMarkup(<ThemeSpinner size="sm" />);
    expect(themeSpinner).toContain('animate-spin');
    expect(themeSpinner).not.toContain('motion-safe:');

    const themeRefreshIdle = renderToStaticMarkup(<ThemeRefreshIcon />);
    expect(themeRefreshIdle).not.toContain('animate-spin');
    const themeRefreshBusy = renderToStaticMarkup(<ThemeRefreshIcon refreshing />);
    expect(themeRefreshBusy).toContain('animate-spin');
    expect(themeRefreshBusy).not.toContain('motion-safe:');
  });

  it('renders HyperTranscript and HyperEndpointModels active indicators with animate-spin and no reduced-motion kill', () => {
    const tool = renderToStaticMarkup(<HyperToolMessage id="t1" label="Search" status="running" />);
    expect(tool).toContain('animate-spin');
    expect(tool).not.toContain('motion-reduce:animate-none');

    const busyTranscript = renderToStaticMarkup(<HyperTranscript messages={[]} busy />);
    expect(busyTranscript).toContain('animate-spin');
    expect(busyTranscript).not.toContain('motion-reduce:animate-none');

    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      act(() => root.render(
        <HyperEndpointModels models={[]} overrides={[]} disabled={false} refreshing={false} refresh={vi.fn()} change={vi.fn()} />,
      ));
      expect(container.querySelector('svg.animate-spin')).toBeNull();
      act(() => root.render(
        <HyperEndpointModels models={[]} overrides={[]} disabled refreshing refresh={vi.fn()} change={vi.fn()} />,
      ));
      expect(container.querySelector('svg.animate-spin')).not.toBeNull();
    } finally {
      act(() => root.unmount());
    }
  });

  it('renders HyperCloudNotice and opening HyperBotsView loaders with animate-spin and no reduced-motion kill', () => {
    const notice = renderToStaticMarkup(<HyperCloudNotice loading />);
    expect(notice).toContain('animate-spin');
    expect(notice).not.toContain('motion-reduce:animate-none');

    const opening = renderToStaticMarkup(
      <HyperBotsView
        state={{ phase: 'opening', snapshot: null, models: [], sending: false, saving: false, deciding: [] }}
        outbox={new HyperBotsOutbox()}
        actions={{
          reload: vi.fn(),
          select: vi.fn(),
          send: vi.fn(),
          decide: vi.fn(),
          saveSettings: vi.fn(async () => true),
        }}
      />,
    );
    expect(opening.match(/animate-spin/g)).toHaveLength(2);
    expect(opening).not.toContain('motion-reduce:animate-none');
  });
});
