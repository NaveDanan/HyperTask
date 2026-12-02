import { LayoutDirectionPB } from '@shared/protobuf/hyper-user/user_setting_pb';
import { useI18nStore } from '@/i18n';
import { useAppearanceStore } from '@/theme/appearance-store';

export function useHyperReminderDirection() {
  const locale = useI18nStore(state => state.locale);
  const rtl = useAppearanceStore(state => state.appearance.layoutDirection === LayoutDirectionPB.RTLLayout);
  return rtl || /^(he|ar|fa|ur)(-|$)/.test(locale) ? 'rtl' : 'ltr';
}
