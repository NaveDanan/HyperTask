// Ported from t3code (apps/web/src/components/settings/TypographySettings.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md in this folder.
// The Typography section of the Appearance page. Every t3code row is here; the font, size and smoothing
// values live in appearance-prefs.ts and the theme store, and the rules that apply them are in
// styles/appearance-typography.css and in the composer, terminal and markdown code blocks.

import { useTr, tr as translateNow } from '@/i18n';
import type { ReactNode } from 'react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { appearanceActions, useAppearanceStore } from '@/theme/appearance-store';
import { AdvancedSettings, SettingResetButton, SettingsRow, SettingsSection } from './appearance-layout';
import { Input, Select, SelectItem, SelectPopup, SelectTrigger, SelectValue, Switch } from './HyperSettingsControls';
import {
  DEFAULT_APPEARANCE_PREFS,
  MAX_CODE_FONT_SIZE,
  MAX_INTERFACE_FONT_SIZE,
  MAX_PROMPT_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_INTERFACE_FONT_SIZE,
  MIN_PROMPT_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  resetAppearancePrefs,
  updateAppearancePrefs,
  useAppearancePrefsStore,
} from './appearance-prefs';
import { CodeFontPreview, PromptFontPreview, TerminalFontPreview } from './HyperFontPreviews';
import { discoverInstalledFonts, HyperFontFamilyPicker, useFontEnumeration } from './HyperFontFamilyPicker';
import {
  DEFAULT_CODE_FONT_STACK,
  DEFAULT_SANS_FONT_STACK,
  resolveDefaultFamilyLabel,
  appearanceFontStack,
  isFontFamilyAvailable,
  isMonospaceFamily,
  monospaceStack,
  setSeparateFonts,
  useSeparateFonts,
} from './font-families';

let fontDefaultFamilies: { readonly sans: string; readonly code: string } | undefined;

/** t3code's resolveFontDefaultFamilies: the names shown for an empty family, cached once the fonts have loaded. */
function resolveFontDefaultFamilies() {
  if (fontDefaultFamilies !== undefined) return fontDefaultFamilies;
  const families = {
    sans: resolveDefaultFamilyLabel(DEFAULT_SANS_FONT_STACK) ?? 'hyperSettings.typographySettings.systemDefault',
    code: resolveDefaultFamilyLabel(DEFAULT_CODE_FONT_STACK) ?? 'hyperSettings.typographySettings.systemMonospace',
  };
  if (document.fonts.status === 'loaded') fontDefaultFamilies = families;
  return families;
}

/** t3code's isMacPlatform: the platform names a Mac or an Apple mobile device. */
function isMacPlatform(platform: string): boolean {
  return /mac|iphone|ipad|ipod/i.test(platform);
}

function InterfaceFontRow({ preview }: { preview?: ReactNode }) {
  const { tr } = useTr();
  const font = useAppearanceStore((s) => s.appearance.font);
  const size = useAppearancePrefsStore((s) => s.fontSizeInterface);
  return (
    <FontFamilySettingsRow
      title={tr('hyperSettings.typographySettings.interfaceFont')}
      description={tr('hyperSettings.typographySettings.everythingOutsideCodeBlocksAndThe')}
      defaultFamily={tr(resolveFontDefaultFamilies().sans)}
      defaultValue={''}
      value={font}
      onValueChange={(next) => void appearanceActions.setFontFamily(next)}
      onReset={() => {
        void appearanceActions.resetFontFamily();
        void resetAppearancePrefs(['fontSizeInterface']);
      }}
      size={{
        label: tr('hyperSettings.typographySettings.interfaceFontSize'),
        min: MIN_INTERFACE_FONT_SIZE,
        max: MAX_INTERFACE_FONT_SIZE,
        value: size,
        defaultValue: DEFAULT_APPEARANCE_PREFS.fontSizeInterface,
        onChange: (fontSizeInterface) => void updateAppearancePrefs({ fontSizeInterface }),
      }}
      preview={preview}
    />
  );
}

function PromptFontRow() {
  const { tr } = useTr();
  const font = useAppearancePrefsStore((s) => s.fontFamilyComposer);
  const size = useAppearancePrefsStore((s) => s.fontSizePrompt);
  const interfaceFamily = useAppearanceStore((s) => s.appearance.font).trim() || tr(resolveFontDefaultFamilies().sans);
  return (
    <FontFamilySettingsRow
      title={tr('hyperSettings.typographySettings.promptFont')}
      description={tr('hyperSettings.typographySettings.onlyTheBoxYouWritePrompts')}
      defaultFamily={interfaceFamily}
      defaultValue={DEFAULT_APPEARANCE_PREFS.fontFamilyComposer}
      value={font}
      onValueChange={(fontFamilyComposer) => void updateAppearancePrefs({ fontFamilyComposer })}
      onReset={() => void resetAppearancePrefs(['fontFamilyComposer', 'fontSizePrompt'])}
      size={{
        label: tr('hyperSettings.typographySettings.promptFontSize'),
        min: MIN_PROMPT_FONT_SIZE,
        max: MAX_PROMPT_FONT_SIZE,
        value: size,
        defaultValue: DEFAULT_APPEARANCE_PREFS.fontSizePrompt,
        onChange: (fontSizePrompt) => void updateAppearancePrefs({ fontSizePrompt }),
      }}
      preview={<PromptFontPreview />}
    />
  );
}

function CodeFontRow({
  title = translateNow('hyperSettings.typographySettings.codeFont'),
  description = translateNow('hyperSettings.typographySettings.codeBlocksDiffsAndFilePreviews'),
  preview,
}: {
  title?: string;
  description?: string;
  preview?: ReactNode;
}) {
  const { tr } = useTr();
  const font = useAppearanceStore((s) => s.appearance.monospaceFont);
  const size = useAppearancePrefsStore((s) => s.fontSizeCode);
  return (
    <FontFamilySettingsRow
      title={title}
      description={description}
      defaultFamily={tr(resolveFontDefaultFamilies().code)}
      defaultValue={''}
      value={font}
      onValueChange={(next) => void appearanceActions.setMonospaceFont(next)}
      onReset={() => {
        void appearanceActions.setMonospaceFont('');
        void resetAppearancePrefs(['fontSizeCode']);
      }}
      requireMonospace
      size={{
        label: tr('hyperSettings.typographySettings.codeFontSize'),
        min: MIN_CODE_FONT_SIZE,
        max: MAX_CODE_FONT_SIZE,
        value: size,
        defaultValue: DEFAULT_APPEARANCE_PREFS.fontSizeCode,
        onChange: (fontSizeCode) => void updateAppearancePrefs({ fontSizeCode }),
      }}
      preview={preview ?? <CodeFontPreview />}
    />
  );
}

function TerminalFontRow() {
  const { tr } = useTr();
  const font = useAppearancePrefsStore((s) => s.fontFamilyTerminal);
  const size = useAppearancePrefsStore((s) => s.fontSizeTerminal);
  return (
    <FontFamilySettingsRow
      title={tr('hyperSettings.typographySettings.terminalFont')}
      description={tr('hyperSettings.typographySettings.terminalOutputIndependentFromCodeBlocks')}
      defaultFamily={tr(resolveFontDefaultFamilies().code)}
      defaultValue={DEFAULT_APPEARANCE_PREFS.fontFamilyTerminal}
      value={font}
      onValueChange={(fontFamilyTerminal) => void updateAppearancePrefs({ fontFamilyTerminal })}
      onReset={() => void resetAppearancePrefs(['fontFamilyTerminal', 'fontSizeTerminal'])}
      requireMonospace
      size={{
        label: tr('hyperSettings.typographySettings.terminalFontSize'),
        min: MIN_TERMINAL_FONT_SIZE,
        max: MAX_TERMINAL_FONT_SIZE,
        value: size,
        defaultValue: DEFAULT_APPEARANCE_PREFS.fontSizeTerminal,
        onChange: (fontSizeTerminal) => void updateAppearancePrefs({ fontSizeTerminal }),
      }}
      preview={<TerminalFontPreview family={appearanceFontStack(font.trim(), monospaceStack())} size={size} />}
    />
  );
}

function FontSettingsGroup() {
  return (
    <>
      <InterfaceFontRow />
      <PromptFontRow />
      <CodeFontRow />
      <TerminalFontRow />
    </>
  );
}

function SimpleFontRows() {
  const { tr } = useTr();
  const codeFont = useAppearanceStore((s) => s.appearance.monospaceFont);
  const codeSize = useAppearancePrefsStore((s) => s.fontSizeCode);
  return (
    <>
      <InterfaceFontRow preview={<PromptFontPreview />} />
      <CodeFontRow
        title={tr('hyperSettings.typographySettings.monospaceFont')}
        description={tr('hyperSettings.typographySettings.codeBlocksDiffsFilePreviewsAnd')}
        preview={
          <>
            <CodeFontPreview />
            <TerminalFontPreview family={appearanceFontStack(codeFont.trim(), monospaceStack())} size={codeSize} />
          </>
        }
      />
    </>
  );
}

function SeparateFontsRow({
  checked,
  onCheckedChange,
}: {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const { tr } = useTr();
  return (
    <SettingsRow
      title={tr('hyperSettings.typographySettings.separateFonts')}
      description={tr('hyperSettings.typographySettings.setThePromptCodeAndTerminal')}
      control={
        <Switch
          checked={checked}
          onCheckedChange={(next) => onCheckedChange(Boolean(next))}
          aria-label={tr('hyperSettings.typographySettings.separateFonts')}
        />
      }
    />
  );
}

function WordWrapRow() {
  const { tr } = useTr();
  const wordWrap = useAppearancePrefsStore((s) => s.wordWrap);
  return (
    <SettingsRow
      title={tr('hyperSettings.typographySettings.wordWrap')}
      description={tr('hyperSettings.typographySettings.wrapLongLinesInCodeBlocks')}
      resetAction={
        wordWrap !== DEFAULT_APPEARANCE_PREFS.wordWrap ? (
          <SettingResetButton label={tr('hyperSettings.typographySettings.wordWrapping')} onClick={() => void resetAppearancePrefs(['wordWrap'])} />
        ) : null
      }
      control={
        <Switch
          checked={wordWrap}
          onCheckedChange={(checked) => void updateAppearancePrefs({ wordWrap: Boolean(checked) })}
          aria-label={tr('hyperSettings.typographySettings.wrapCodeDiffsAndFilePreviews')}
        />
      }
    />
  );
}

function FontSmoothingRow() {
  const { tr } = useTr();
  const smoothing = useAppearancePrefsStore((s) => s.fontSmoothing);
  if (!isMacPlatform(navigator.platform)) return null;
  return (
    <SettingsRow
      title={tr('hyperSettings.typographySettings.fontSmoothing')}
      description={tr('hyperSettings.typographySettings.useThinnerGrayscaleTextSmoothingInstead')}
      resetAction={
        smoothing !== DEFAULT_APPEARANCE_PREFS.fontSmoothing ? (
          <SettingResetButton label={tr('hyperSettings.typographySettings.fontSmoothing2')} onClick={() => void resetAppearancePrefs(['fontSmoothing'])} />
        ) : null
      }
      control={
        <Switch
          checked={smoothing}
          onCheckedChange={(checked) => void updateAppearancePrefs({ fontSmoothing: Boolean(checked) })}
          aria-label={tr('hyperSettings.typographySettings.fontSmoothing')}
        />
      }
    />
  );
}

export function HyperTypographySettingsSection() {
  const { tr } = useTr();
  const separate = useSeparateFonts();
  return (
    <SettingsSection id="typography" title={tr('hyperSettings.typographySettings.typography')}>
      {separate ? <FontSettingsGroup /> : <SimpleFontRows />}
      <WordWrapRow />
      <AdvancedSettings>
        <SeparateFontsRow checked={separate} onCheckedChange={(next) => void setSeparateFonts(next)} />
        <FontSmoothingRow />
      </AdvancedSettings>
    </SettingsSection>
  );
}

interface FontFamilyRowProps {
  readonly title: string;
  readonly description: string;
  readonly defaultFamily: string;
  readonly defaultValue: string;
  readonly preview?: ReactNode;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly onReset: () => void;
  readonly requireMonospace?: boolean;
  readonly size: {
    readonly label: string;
    readonly min: number;
    readonly max: number;
    readonly value: number;
    readonly defaultValue: number;
    readonly onChange: (v: number) => void;
  };
}

/** One font row: a family picker or text field, a size select, and the preview below. */
function FontFamilySettingsRow({
  title,
  description,
  defaultFamily,
  defaultValue,
  preview,
  value,
  onValueChange,
  onReset,
  requireMonospace = false,
  size,
}: FontFamilyRowProps) {
  const { tr } = useTr();
  const trimmed = value.trim();
  const [draft, setDraft] = useState(value);
  const [draftSettled, setDraftSettled] = useState(true);
  // Each pending commit remembers the value it was typed against, so one that outlives
  // an external change (hydration, reset, picker selection) drops its stale draft.
  const commitTimerRef = useRef<{
    readonly id: number;
    readonly value: string;
  } | null>(null);
  const cancelPendingCommit = () => {
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current.id);
    commitTimerRef.current = null;
  };
  // Bumped on every external value change, so a pending commit typed before one never lands,
  // even if the value has since changed back to what it was typed against.
  const [adopted, setAdopted] = useState({ value, generation: 0 });
  if (adopted.value !== value) {
    setAdopted({ value, generation: adopted.generation + 1 });
    setDraft(value);
    setDraftSettled(true);
  }
  const readAdoptedGeneration = useEffectEvent(() => adopted.generation);
  useEffect(
    () => () => {
      if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current.id);
    },
    [],
  );
  const acceptsFamily = (candidate: string) =>
    isFontFamilyAvailable(candidate) && (!requireMonospace || isMonospaceFamily(candidate));
  const commitDraft = (next: string) => {
    setDraftSettled(true);
    if (next.trim().length === 0 || acceptsFamily(next)) {
      onValueChange(next);
    }
  };
  const flushDraft = () => {
    const pending = commitTimerRef.current;
    cancelPendingCommit();
    if (pending !== null && pending.value === value) commitDraft(draft);
  };
  const draftTrimmed = draft.trim();
  const draftPending = draftSettled && draftTrimmed.length > 0 && draftTrimmed !== trimmed;
  const resetToDefault = () => {
    cancelPendingCommit();
    setDraft(defaultValue);
    setDraftSettled(true);
    onReset();
  };
  const resetAction =
    value !== defaultValue || size.value !== size.defaultValue ? (
      <SettingResetButton label={title.toLowerCase()} onClick={resetToDefault} />
    ) : null;
  const fontEnumeration = useFontEnumeration();
  const [inputFocused, setInputFocused] = useState(false);
  const familyControl =
    fontEnumeration.status === 'granted' ? (
      <HyperFontFamilyPicker
        ariaLabel={`${title} family`}
        defaultFamily={defaultFamily}
        selectedFamily={trimmed}
        requireMonospace={requireMonospace}
        initialOpen={inputFocused}
        onSelect={onValueChange}
      />
    ) : (
      <Input
        size="sm"
        aria-label={tr('hyperSettings.typographySettings.valueFamily', { namedArgs: { value: String(title) } })}
        aria-invalid={draftPending || undefined}
        autoCapitalize="off"
        autoComplete="off"
        className="min-w-0 flex-1"
        maxLength={200}
        onFocus={() => {
          setInputFocused(true);
          discoverInstalledFonts();
        }}
        onBlur={() => {
          setInputFocused(false);
          flushDraft();
        }}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setDraft(next);
          setDraftSettled(false);
          cancelPendingCommit();
          const typedAgainst = value;
          const typedInGeneration = adopted.generation;
          commitTimerRef.current = {
            id: window.setTimeout(() => {
              commitTimerRef.current = null;
              if (readAdoptedGeneration() === typedInGeneration) commitDraft(next);
            }, 400),
            value: typedAgainst,
          };
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') flushDraft();
          if (event.key === 'Escape') {
            // Discard uncommitted typing without closing the settings page,
            // which is what an unhandled Escape does.
            event.preventDefault();
            event.stopPropagation();
            cancelPendingCommit();
            setDraft(value);
            setDraftSettled(true);
          }
        }}
        placeholder={defaultFamily}
        spellCheck={false}
        value={draft}
      />
    );
  const control = (
    <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto @min-[32rem]/settings-row:flex-nowrap">
      <div className="min-w-36 flex-1 sm:w-44 sm:flex-none">{familyControl}</div>
      <Select
        value={String(size.value)}
        onValueChange={(next) => {
          if (typeof next !== 'string') return;
          const parsed = Number(next);
          if (Number.isInteger(parsed) && parsed >= size.min && parsed <= size.max) {
            size.onChange(parsed);
          }
        }}
      >
        <SelectTrigger size="sm" className="w-22 shrink-0" aria-label={size.label}>
          <SelectValue>{tr('hyperSettings.typographySettings.valuePx', { namedArgs: { value: String(size.value) } })}</SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {Array.from({ length: size.max - size.min + 1 }, (_, index) => size.min + index).map((px) => (
            <SelectItem key={px} value={String(px)}>
              {px}{tr('hyperSettings.typographySettings.px')}</SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
  return (
    <SettingsRow title={title} description={description} resetAction={resetAction} control={control}>
      {preview}
    </SettingsRow>
  );
}
