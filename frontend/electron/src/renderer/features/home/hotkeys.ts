import { useEffect } from 'react';
import { ThemeModePB } from '@shared/protobuf/hyper-user/user_setting_pb';
import { KeyValueStorage } from '@/startup/kv';
import { appearanceActions, effectiveBrightness, useAppearanceStore } from '@/theme/appearance-store';
import { tabsActions, useTabsStore } from '../tabs/tabs-store';
import { homeSettingActions, useHomeSettingStore } from './home-setting-store';
import { hyperRunTabShortcut } from './HyperTabShortcuts';
import { createNewPage, openSettings, renameSelectedView, switchToNextSpace, toggleCommandPalette } from './notifiers';

const isMac = navigator.userAgent.includes('Mac');
/** A Latin letter (accented too): the layout's own shortcut letter, whatever key it sits on. */
const latin = (key: string) => /^\p{Script=Latin}$/u.test(key);
/** The key's position stands for W or T only in a non-Latin layout, and never with Alt or AltGr (typing a character). */
const byPosition = (event: KeyboardEvent, code: string) =>
  event.code === code && !latin(event.key) && !event.altKey && !event.getModifierState?.('AltGraph');

function scale(next: number) {
  const value = Math.round(Math.min(2, Math.max(0.5, next)) * 100) / 100;
  window.hypertask.app.setZoomFactor(value);
  void KeyValueStorage.set('scaleFactor', String(value));
}

/** HomeHotKeys (workspace/presentation/home/hotkeys.dart): in-app shortcuts, capture phase. */
export function useHomeHotKeys() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = isMac ? event.metaKey : event.ctrlKey;
      const key = event.key;
      let handled = true;

      if (key === 'F2' && !mod) {
        renameSelectedView.emit();
      } else if (!mod) {
        handled = false;
      } else if (key === '\\' || key === '.') {
        if (!useHomeSettingStore.getState().isNotificationPanelCollapsed) homeSettingActions.collapseNotificationPanel();
        else homeSettingActions.collapseMenu();
      } else if (event.shiftKey && key.toLowerCase() === 'l') {
        const dark = effectiveBrightness(useAppearanceStore.getState()) === 'dark';
        void appearanceActions.setThemeMode(dark ? ThemeModePB.Light : ThemeModePB.Dark);
      } else if ((key.toLowerCase() === 'w' || byPosition(event, 'KeyW')) && !event.shiftKey) {
        // A page with its own tabs (the Hyper-Bot file preview) closes its active tab first, by the key's position too
        // in a non-Latin layout (Hebrew); a Latin layout keeps its own letter there (Ctrl+Z on AZERTY). The app tab still
        // closes only for the letter W, as before.
        if (!hyperRunTabShortcut('close')) {
          if (key.toLowerCase() === 'w') tabsActions.closeCurrentTab();
          else handled = false;
        }
      } else if (event.shiftKey && (key.toLowerCase() === 't' || byPosition(event, 'KeyT'))) {
        handled = hyperRunTabShortcut('reopen');
      } else if (key === 'PageUp') {
        tabsActions.selectTab(useTabsStore.getState().currentIndex - 1);
      } else if (key === 'PageDown') {
        tabsActions.selectTab(useTabsStore.getState().currentIndex + 1);
      } else if (key === '=' || key === '+' || event.code === 'NumpadAdd') {
        void window.hypertask.prefs.getAll().then((p) => scale(Number(p.scaleFactor ?? 1) + 0.1));
      } else if (key === '-' || event.code === 'NumpadSubtract') {
        void window.hypertask.prefs.getAll().then((p) => scale(Number(p.scaleFactor ?? 1) - 0.1));
      } else if (key === '0' || event.code === 'Numpad0') {
        scale(1);
      } else if (key.toLowerCase() === 'o' && !event.shiftKey) {
        switchToNextSpace.emit();
      } else if (key.toLowerCase() === 'n' && !event.shiftKey) {
        createNewPage.emit();
      } else if (key === ',') {
        openSettings.emit();
      } else if (key.toLowerCase() === 'p' && !event.shiftKey) {
        toggleCommandPalette.emit();
      } else {
        handled = false;
      }

      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
}
