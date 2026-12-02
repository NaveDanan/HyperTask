import { LayoutDirectionPB } from '@shared/protobuf/hyper-user/user_setting_pb';
import { useI18nStore } from '@/i18n';
import { useAppearanceStore } from '@/theme/appearance-store';

export function useHyperReminderDirection() {
  const locale = useI18nStore(state => state.locale);
  const rtl = useAppearanceStore(state => state.appearance.layoutDirection === LayoutDirectionPB.RTLLayout);
  return rtl || /^(he|ar|fa|ur)(-|$)/.test(locale) ? 'rtl' : 'ltr';
}

/**
 * A user title keeps its own direction (dir="auto") so RTL text wraps and truncates from its start,
 * but lines up with the UI's start edge. Chromium has no text-align: match-parent, hence the physical side.
 */
export function hyperReminderAlign(dir: 'rtl' | 'ltr') {
  return dir === 'rtl' ? 'text-right' : 'text-left';
}
