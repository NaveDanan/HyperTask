import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { UserEventGetAppearanceSetting } from './backend/events/hyper-user';
import { resolveLocale } from './i18n';
import {
  bootHyperRendererLocale,
  holdHyperUntilLocale,
  HyperRendererDirectionProvider,
  watchHyperRendererLocale,
} from './i18n/HyperRendererLocale';
import { useAppStore } from './startup/app-store';
import './styles/app.css';

const mode = new URLSearchParams(window.location.search).get('mode');
const isVoiceOverlay = mode === 'voice-overlay';
const root = createRoot(document.getElementById('root')!);
watchHyperRendererLocale();

async function startRenderer() {
  const known = await bootHyperRendererLocale({
    overlay: isVoiceOverlay,
    // The overlay can open before the main window has warmed its locale cache.
    readCoreLocale: async () => {
      const result = await UserEventGetAppearanceSetting();
      if (!result.ok) return null;
      const { locale, resetToDefault } = result.value;
      const [language, country = ''] = navigator.language.split('-');
      return !resetToDefault && locale?.languageCode
        ? resolveLocale(locale.languageCode, locale.countryCode)
        : resolveLocale(language!, country);
    },
  });
  if (!known) {
    // No saved copy yet: the launcher applies the core's language; a failed start shows its screen at once.
    const release = holdHyperUntilLocale();
    const stop = useAppStore.subscribe((state) => {
      if (state.route.name === 'launching') return;
      stop();
      release();
    });
  }

  if (isVoiceOverlay) document.documentElement.dataset.hyperOverlay = 'true';

  const HyperVoiceAssistantApp = lazy(() =>
    import('./features/hyper-voice/assistant/HyperVoiceAssistantApp').then((module) => ({
      default: module.HyperVoiceAssistantApp,
    })),
  );
  root.render(
    <StrictMode>
      <HyperRendererDirectionProvider>
        {isVoiceOverlay ? <Suspense fallback={null}><HyperVoiceAssistantApp /></Suspense> : <App />}
      </HyperRendererDirectionProvider>
    </StrictMode>,
  );

  if (!isVoiceOverlay && Reflect.get(window, '__HYPER_HARNESS__')) {
    void import('./features/hyper-database/HyperDatabaseHarness').then((module) =>
      module.installHyperDatabaseHarness(),
    );
  }
}

void startRenderer();
