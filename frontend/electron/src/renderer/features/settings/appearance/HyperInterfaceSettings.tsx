// Ported from t3code (apps/web/src/components/settings/AppearanceSettingsPanel.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md in this folder.
// The Interface section of t3code's Appearance settings, with its Advanced fold. Titles, descriptions,
// ranges, steps, defaults and labels follow t3code. Each preference is stored through appearance-prefs.ts;
// the features that read it are listed in appearance-prefs.ts and the OpenBot composer.

import { useTr } from '@/i18n';
import {
  AdvancedSettings,
  SettingResetButton,
  SettingsRow,
  SettingsSection,
  SettingsSlider,
} from './appearance-layout';
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue, Switch } from './HyperSettingsControls';
import {
  DEFAULT_APPEARANCE_PREFS,
  MAX_APPEARANCE_CONTRAST,
  MAX_GLASS_OPACITY,
  MAX_PANEL_ANIMATION_DURATION_MS,
  MIN_APPEARANCE_CONTRAST,
  MIN_GLASS_OPACITY,
  MIN_PANEL_ANIMATION_DURATION_MS,
  resetAppearancePrefs,
  updateAppearancePrefs,
  useAppearancePrefsStore,
  type ChatWidth,
  type EffortDisplay,
  type EnvironmentIdentificationMode,
} from './appearance-prefs';
import { HyperPanelAnimationsPreview } from './HyperPanelAnimationsPreview';
import {
  resolveSidebarStageBackdropVariant,
  useEnvironmentIdentificationMode,
  useEnvironmentStageLabel,
  type SidebarStageBackdropVariant,
} from '@/features/sidebar/HyperSidebarStageBackdrop';

const CHAT_WIDTH_LABELS: Record<ChatWidth, string> = {
  comfortable: 'hyperSettings.interfaceSettings.comfortable',
  wide: 'hyperSettings.interfaceSettings.wide',
  full: 'hyperSettings.interfaceSettings.full',
};

const EFFORT_DISPLAY_LABELS: Record<EffortDisplay, string> = {
  label: 'hyperSettings.interfaceSettings.word',
  bars: 'hyperSettings.interfaceSettings.bars',
};

const ENVIRONMENT_IDENTIFICATION_LABELS: Record<EnvironmentIdentificationMode, string> = {
  artwork: 'hyperSettings.interfaceSettings.artwork',
  'nightly-artwork': 'hyperSettings.interfaceSettings.nightlyArtwork',
  'dev-artwork': 'hyperSettings.interfaceSettings.devArtwork',
  pill: 'hyperSettings.interfaceSettings.versionPill',
  none: 'hyperSettings.interfaceSettings.none',
};

// The default "artwork" follows the running channel (Dev for an unpackaged build), so it is labeled as
// that channel's art, or as "None" on Latest. The other channel's art is offered as a fixed choice.
function environmentIdentificationOptions(
  stageVariant: SidebarStageBackdropVariant | null,
): ReadonlyArray<readonly [EnvironmentIdentificationMode, string]> {
  if (stageVariant === 'dev') {
    return [
      ['artwork', 'hyperSettings.interfaceSettings.devArtwork'],
      ['nightly-artwork', 'hyperSettings.interfaceSettings.nightlyArtwork'],
      ['pill', 'hyperSettings.interfaceSettings.versionPill'],
      ['none', 'hyperSettings.interfaceSettings.none'],
    ];
  }
  if (stageVariant === 'nightly') {
    return [
      ['artwork', 'hyperSettings.interfaceSettings.nightlyArtwork'],
      ['dev-artwork', 'hyperSettings.interfaceSettings.devArtwork'],
      ['pill', 'hyperSettings.interfaceSettings.versionPill'],
      ['none', 'hyperSettings.interfaceSettings.none'],
    ];
  }
  return [
    ['artwork', 'hyperSettings.interfaceSettings.none'],
    ['nightly-artwork', 'hyperSettings.interfaceSettings.nightlyArtwork'],
    ['dev-artwork', 'hyperSettings.interfaceSettings.devArtwork'],
  ];
}

export function HyperInterfaceSettingsSection() {
  const { tr } = useTr();
  const appearanceContrast = useAppearancePrefsStore((s) => s.appearanceContrast);
  const glassOpacity = useAppearancePrefsStore((s) => s.glassOpacity);
  const chatWidth = useAppearancePrefsStore((s) => s.chatWidth);
  const effortDisplay = useAppearancePrefsStore((s) => s.effortDisplay);
  const mathRenderingEnabled = useAppearancePrefsStore((s) => s.mathRenderingEnabled);
  const panelAnimationDurationMs = useAppearancePrefsStore((s) => s.panelAnimationDurationMs);
  const environmentIdentificationMode = useAppearancePrefsStore((s) => s.environmentIdentificationMode);
  const persistComposerContextStrip = useAppearancePrefsStore((s) => s.persistComposerContextStrip);
  const environmentStageLabel = useEnvironmentStageLabel();
  const environmentStageVariant = resolveSidebarStageBackdropVariant(environmentStageLabel);
  const environmentIdentificationOptionList = environmentIdentificationOptions(environmentStageVariant);
  const environmentIdentificationLabel =
    environmentIdentificationOptionList.find(([value]) => value === environmentIdentificationMode)?.[1] ??
    ENVIRONMENT_IDENTIFICATION_LABELS[environmentIdentificationMode];
  const effectiveEnvironmentIdentificationMode = useEnvironmentIdentificationMode();
  const themeHidesEnvironmentArtwork =
    effectiveEnvironmentIdentificationMode === 'pill' &&
    resolveSidebarStageBackdropVariant(environmentStageLabel, environmentIdentificationMode) !== null;
  const environmentIdentificationDescription = themeHidesEnvironmentArtwork
    ? environmentStageVariant
      ? tr('hyperSettings.interfaceSettings.showVersionPill')
      : tr('hyperSettings.interfaceSettings.builtInArtwork')
    : environmentStageVariant
      ? tr('hyperSettings.interfaceSettings.environmentChoice')
      : tr('hyperSettings.interfaceSettings.sidebarArtwork');

  return (
    <SettingsSection id="appearance-interface" title={tr('hyperSettings.interfaceSettings.interface')}>
      <SettingsRow
        title={tr('hyperSettings.interfaceSettings.contrast')}
        description={tr('hyperSettings.interfaceSettings.adjustTheContrastOfColorsAnd')}
        resetAction={
          appearanceContrast !== DEFAULT_APPEARANCE_PREFS.appearanceContrast ? (
            <SettingResetButton label={tr('hyperSettings.interfaceSettings.contrast2')} onClick={() => void resetAppearancePrefs(['appearanceContrast'])} />
          ) : null
        }
        control={
          <SettingsSlider
            label={tr('hyperSettings.interfaceSettings.contrast')}
            id="appearance-contrast"
            value={appearanceContrast}
            min={MIN_APPEARANCE_CONTRAST}
            max={MAX_APPEARANCE_CONTRAST}
            step={5}
            unit="%"
            onChange={(value) => void updateAppearancePrefs({ appearanceContrast: value })}
          />
        }
      />

      <SettingsRow
        title={tr('hyperSettings.interfaceSettings.glassOpacity')}
        description={tr('hyperSettings.interfaceSettings.higherValuesMakeMenusDialogsAnd')}
        resetAction={
          glassOpacity !== DEFAULT_APPEARANCE_PREFS.glassOpacity ? (
            <SettingResetButton label={tr('hyperSettings.interfaceSettings.glassOpacity2')} onClick={() => void resetAppearancePrefs(['glassOpacity'])} />
          ) : null
        }
        control={
          <SettingsSlider
            label={tr('hyperSettings.interfaceSettings.glassOpacity')}
            id="glass-opacity"
            value={glassOpacity}
            min={MIN_GLASS_OPACITY}
            max={MAX_GLASS_OPACITY}
            step={5}
            unit="%"
            onChange={(value) => void updateAppearancePrefs({ glassOpacity: value })}
          />
        }
      />

      <SettingsRow
        title={tr('hyperSettings.interfaceSettings.chatWidth')}
        description={tr('hyperSettings.interfaceSettings.setHowWideMessagesAndThe')}
        resetAction={
          chatWidth !== DEFAULT_APPEARANCE_PREFS.chatWidth ? (
            <SettingResetButton label={tr('hyperSettings.interfaceSettings.chatWidth2')} onClick={() => void resetAppearancePrefs(['chatWidth'])} />
          ) : null
        }
        control={
          <div className="w-full sm:w-40">
            <Select
              value={chatWidth}
              onValueChange={(value) => {
                if (value === 'comfortable' || value === 'wide' || value === 'full')
                  void updateAppearancePrefs({ chatWidth: value });
              }}
            >
              <SelectTrigger size="sm" className="w-full min-w-0" aria-label={tr('hyperSettings.interfaceSettings.chatWidth')}>
                <SelectValue>{tr(CHAT_WIDTH_LABELS[chatWidth])}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="comfortable">{tr('hyperSettings.interfaceSettings.comfortableDefault')}</SelectItem>
                <SelectItem value="wide">{tr('hyperSettings.interfaceSettings.wide')}</SelectItem>
                <SelectItem value="full">{tr('hyperSettings.interfaceSettings.full')}</SelectItem>
              </SelectPopup>
            </Select>
          </div>
        }
      />

      <SettingsRow
        title={tr('hyperSettings.interfaceSettings.effortDisplay')}
        description={tr('hyperSettings.interfaceSettings.showReasoningEffortInTheComposer')}
        resetAction={
          effortDisplay !== DEFAULT_APPEARANCE_PREFS.effortDisplay ? (
            <SettingResetButton label={tr('hyperSettings.interfaceSettings.effortDisplay2')} onClick={() => void resetAppearancePrefs(['effortDisplay'])} />
          ) : null
        }
        control={
          <div className="w-full sm:w-40">
            <Select
              value={effortDisplay}
              onValueChange={(value) => {
                if (value === 'bars' || value === 'label') void updateAppearancePrefs({ effortDisplay: value });
              }}
            >
              <SelectTrigger size="sm" className="w-full min-w-0" aria-label={tr('hyperSettings.interfaceSettings.effortDisplay')}>
                <SelectValue>{tr(EFFORT_DISPLAY_LABELS[effortDisplay])}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="label">{tr('hyperSettings.interfaceSettings.wordDefault')}</SelectItem>
                <SelectItem value="bars">{tr('hyperSettings.interfaceSettings.bars')}</SelectItem>
              </SelectPopup>
            </Select>
          </div>
        }
      />

      <SettingsRow
        title={tr('hyperSettings.interfaceSettings.renderMath')}
        description={tr('hyperSettings.interfaceSettings.typesetLatexMathSuchAsX')}
        resetAction={
          mathRenderingEnabled !== DEFAULT_APPEARANCE_PREFS.mathRenderingEnabled ? (
            <SettingResetButton
              label={tr('hyperSettings.interfaceSettings.mathRendering')}
              onClick={() => void resetAppearancePrefs(['mathRenderingEnabled'])}
            />
          ) : null
        }
        control={
          <Switch
            checked={mathRenderingEnabled}
            onCheckedChange={(checked) =>
              void updateAppearancePrefs({
                mathRenderingEnabled: Boolean(checked),
              })
            }
            aria-label={tr('hyperSettings.interfaceSettings.renderMath')}
          />
        }
      />

      <AdvancedSettings>
        <SettingsRow
          title={tr('hyperSettings.interfaceSettings.panelAnimations')}
          description={tr('hyperSettings.interfaceSettings.setHowFastPanelsOpenAnd')}
          resetAction={
            panelAnimationDurationMs !== DEFAULT_APPEARANCE_PREFS.panelAnimationDurationMs ? (
              <SettingResetButton
                label={tr('hyperSettings.interfaceSettings.panelAnimations2')}
                onClick={() => void resetAppearancePrefs(['panelAnimationDurationMs'])}
              />
            ) : null
          }
          control={
            <div className="grid w-full grid-cols-[5rem_minmax(0,1fr)] items-center gap-3 sm:w-auto sm:grid-cols-[7rem_13rem] sm:gap-4">
              <HyperPanelAnimationsPreview durationMs={panelAnimationDurationMs} />
              <SettingsSlider
                label={tr('hyperSettings.interfaceSettings.panelAnimationDuration')}
                id="panel-animation-duration"
                value={panelAnimationDurationMs}
                min={MIN_PANEL_ANIMATION_DURATION_MS}
                max={MAX_PANEL_ANIMATION_DURATION_MS}
                step={25}
                unit=" ms"
                badgeClassName="min-w-16"
                className=""
                onChange={(value) =>
                  void updateAppearancePrefs({
                    panelAnimationDurationMs: value,
                  })
                }
              />
            </div>
          }
        />

        <SettingsRow
          title={tr('hyperSettings.interfaceSettings.environmentIdentification')}
          description={environmentIdentificationDescription}
          resetAction={
            environmentIdentificationMode !== DEFAULT_APPEARANCE_PREFS.environmentIdentificationMode ? (
              <SettingResetButton
                label={tr('hyperSettings.interfaceSettings.environmentIdentification2')}
                onClick={() => void resetAppearancePrefs(['environmentIdentificationMode'])}
              />
            ) : null
          }
          control={
            <Select
              value={environmentIdentificationMode}
              onValueChange={(value) => {
                const option = environmentIdentificationOptionList.find(([optionValue]) => optionValue === value);
                if (option)
                  void updateAppearancePrefs({
                    environmentIdentificationMode: option[0],
                  });
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={tr('hyperSettings.interfaceSettings.environmentIdentification')}>
                <SelectValue>{tr(environmentIdentificationLabel)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {environmentIdentificationOptionList.map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {tr(label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />

        <SettingsRow
          title={tr('hyperSettings.interfaceSettings.composerContext')}
          description={tr('hyperSettings.interfaceSettings.keepBranchAndWorktreeControlsBelow')}
          resetAction={
            persistComposerContextStrip !== DEFAULT_APPEARANCE_PREFS.persistComposerContextStrip ? (
              <SettingResetButton
                label={tr('hyperSettings.interfaceSettings.composerContext2')}
                onClick={() => void resetAppearancePrefs(['persistComposerContextStrip'])}
              />
            ) : null
          }
          control={
            <Switch
              checked={persistComposerContextStrip}
              onCheckedChange={(checked) =>
                void updateAppearancePrefs({
                  persistComposerContextStrip: Boolean(checked),
                })
              }
              aria-label={tr('hyperSettings.interfaceSettings.keepComposerContextVisibleInActive')}
            />
          }
        />
      </AdvancedSettings>
    </SettingsSection>
  );
}
