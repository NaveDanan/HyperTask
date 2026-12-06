// Copied from t3code (apps/web/src/components/settings/SpeechLanguageSelect.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See src/shared/hyper-voice/NOTICE.md.
import { useTr } from '@/i18n';
import type { EnvironmentSpeechStatus } from "@shared/hyper-voice/speech";
import { effectiveSpeechLanguage } from "@shared/hyper-voice/speechShared";
import { useLocale } from "../gt";
import { updateClientSettings, useClientSettings } from "../settings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const languageNamesByLocale = new Map<string, Intl.DisplayNames>();
export function languageLabel(code: string, locale = "en"): string {
  let languageNames = languageNamesByLocale.get(locale);
  if (!languageNames) {
    languageNames = new Intl.DisplayNames([locale], { type: "language" });
    languageNamesByLocale.set(locale, languageNames);
  }
  return languageNames.of(code) ?? code;
}

type ModelLanguages = Pick<
  Extract<EnvironmentSpeechStatus, { supported: true }>,
  "languages" | "supportsLanguageDetection"
>;

export function SpeechLanguageSelect({ model }: { readonly model: ModelLanguages | null }) {
  const { tr } = useTr();
  const locale = useLocale();
  const preference = useClientSettings((settings) => settings.speechLanguage);
  const languages = model?.languages ?? [];
  const resolved = model
    ? effectiveSpeechLanguage(
        { languages, supportsLanguageDetection: model.supportsLanguageDetection ?? false },
        preference,
      )
    : preference;
  const effectiveLabel = resolved === "auto" ? tr('hyperVoice.speechLanguageSelect.autoDetect') : languageLabel(resolved, locale);
  const unavailable =
    preference !== "auto" && preference !== resolved
      ? tr('hyperVoice.speechLanguageSelect.languageUnavailable', { namedArgs: { language: languageLabel(preference, locale) } })
      : null;
  const label = unavailable
    ? tr('hyperVoice.speechLanguageSelect.languageUnavailable2', { namedArgs: { language: effectiveLabel, unavailable } })
    : preference === "auto" && resolved !== "auto"
      ? tr('hyperVoice.speechLanguageSelect.autoLanguage', { namedArgs: { language: effectiveLabel } })
      : effectiveLabel;
  return (
    <Select
      value={preference}
      disabled={!model}
      onValueChange={(value) => {
        if (value) void updateClientSettings({ speechLanguage: value });
      }}
    >
      <SelectTrigger size="sm" aria-label={tr('hyperVoice.speechLanguageSelect.transcriptionLanguage')} className="max-w-64">
        <SelectValue>{label}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        <SelectItem value="auto">
          {tr('hyperVoice.speechLanguageSelect.auto')}
        </SelectItem>
        {unavailable ? (
          <SelectItem value={preference} disabled>
            {unavailable}
          </SelectItem>
        ) : null}
        {languages
          .toSorted((left, right) =>
            languageLabel(left, locale).localeCompare(languageLabel(right, locale)),
          )
          .map((code) => (
            <SelectItem key={code} value={code}>
              {languageLabel(code, locale)}
            </SelectItem>
          ))}
      </SelectPopup>
    </Select>
  );
}
