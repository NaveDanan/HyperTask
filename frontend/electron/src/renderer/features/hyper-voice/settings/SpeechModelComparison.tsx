// Copied from t3code (apps/web/src/components/settings/SpeechModelComparison.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License.
// See src/shared/hyper-voice/NOTICE.md.
import { useTr } from '@/i18n';
import type { EnvironmentSpeechModel, SpeechBenchmarkTier } from "@shared/hyper-voice/speech";
import { T, useLocale, Var } from "../gt";

import { languageLabel } from "./SpeechLanguageSelect";

const commonLanguages = [
  "en",
  "zh",
  "hi",
  "es",
  "fr",
  "bn",
  "pt",
  "id",
  "ur",
  "ru",
  "de",
  "ja",
  "mr",
  "vi",
  "te",
  "sw",
  "ha",
  "tr",
  "tl",
  "ta",
  "jw",
  "ko",
  "am",
  "th",
  "it",
  "gu",
  "kn",
  "yo",
];

export function orderSpeechLanguages(
  languages: readonly string[],
  preferred: readonly string[],
  locale = "en",
) {
  const order = [...new Set([...preferred, ...commonLanguages])];
  const rank = new Map(order.map((code, index) => [code, index]));
  return languages.toSorted(
    (left, right) =>
      (rank.get(left) ?? order.length) - (rank.get(right) ?? order.length) ||
      languageLabel(left, locale).localeCompare(languageLabel(right, locale)),
  );
}

export function ModelBenchmarks({
  model,
  languages,
  tier,
  facts,
}: {
  model: EnvironmentSpeechModel;
  languages: readonly string[];
  tier: SpeechBenchmarkTier | undefined;
  /** Plain facts, such as language count and size, shown after the scores. */
  facts: readonly string[];
}) {
  const { tr } = useTr();
  const locale = useLocale();
  const data = model.benchmark;
  const seconds = tier === undefined ? undefined : data?.secondsPer30s[tier];
  const visible = !data
    ? []
    : languages.length
      ? languages
      : [model.languages.find((code) => data.accuracy[code]) ?? model.languages[0]].filter(
          (code): code is string => code !== undefined,
        );
  return (
    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
      {visible.map((code) => {
        const score = data?.accuracy[code];
        return (
          <span key={code}>
            {score ? (
              <T>
                <Var>{languageLabel(code, locale)}</Var>:{" "}
                <strong className="font-medium text-foreground">
                  <Var>{score.grade}</Var>
                </strong>{" "}
                (<Var>{score.errorPercent}</Var>{tr('hyperVoice.speechModelComparison.error')}</T>
            ) : (
              <T>
                <Var>{languageLabel(code, locale)}</Var>{tr('hyperVoice.speechModelComparison.notBenchmarked')}</T>
            )}
          </span>
        );
      })}
      {data ? (
        <span>
          {seconds === undefined ? (
            <T>{tr('hyperVoice.speechModelComparison.speedUpdateServerForThisBenchmark')}</T>
          ) : seconds === null ? (
            <T>{tr('hyperVoice.speechModelComparison.speedNotBenchmarked')}</T>
          ) : (
            <T>{tr('hyperVoice.speechModelComparison.speed')}{" "}
              <strong className="font-medium text-foreground">
                <Var>{Number(seconds.toFixed(2))}</Var>{tr('hyperVoice.speechModelComparison.s')}</strong>{" "}{tr('hyperVoice.speechModelComparison.s2')}</T>
          )}
        </span>
      ) : null}
      {facts.map((fact) => (
        <span key={fact}>{fact}</span>
      ))}
    </div>
  );
}
