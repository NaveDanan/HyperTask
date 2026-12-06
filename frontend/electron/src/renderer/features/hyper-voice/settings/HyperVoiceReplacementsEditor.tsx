import { ArrowDown, ArrowRight, ArrowUp, AtSign, Pencil, Plus, RotateCcw, Trash2, Type } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import {
  DEFAULT_HYPER_VOICE_REPLACEMENTS,
  HYPER_VOICE_REPLACEMENT_LENGTH,
  HYPER_VOICE_REPLACEMENT_LIMIT,
  hyperApplyVoiceReplacements,
  type HyperVoiceReplacementRule,
  type HyperVoiceReplacementRules,
} from '@shared/HyperVoiceReplacements';
import { SettingsRow, SettingsSection } from '@/features/settings/appearance/appearance-layout';
import { useI18nStore, useTr } from '@/i18n';
import { cn } from '@/lib/utils';
import { updateClientSettings, useClientSettings } from '../settings';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { toastManager } from '../ui/toast';
import { HyperVoiceNameAliases } from './HyperVoiceNameAliases';

type Kind = HyperVoiceReplacementRule['kind'];
type Draft = { index: number | null; phrase: string; kind: Kind; text: string; submitted: boolean };

const normalizePhrase = (phrase: string) => phrase.trim().replace(/\s+/gu, ' ').toLocaleLowerCase();
const isHebrewText = (text: string) => /[֐-׿]/u.test(text);

export function HyperVoiceReplacementsEditor() {
  const { tr } = useTr();
  const hebrew = useI18nStore((state) => state.locale === 'he');
  const t = (key: string, namedArgs?: Record<string, string>) =>
    tr(`hyperVoiceReplacements.${key}`, namedArgs ? { namedArgs } : undefined);
  const rules = useClientSettings((settings) => settings.voiceReplacements);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const listRef = useRef<HTMLOListElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const formId = useId();

  const focusLater = (find: () => HTMLElement | null | undefined) =>
    requestAnimationFrame(() => (find() ?? addRef.current)?.focus());
  const ruleControl = (index: number, action: string) =>
    listRef.current?.querySelector<HTMLButtonElement>(`[data-rule-index="${index}"] [data-action="${action}"]:not(:disabled)`);

  const save = (next: readonly HyperVoiceReplacementRule[]) => {
    void updateClientSettings({ voiceReplacements: next });
    setEditing(null);
  };
  const saveWithUndo = (next: readonly HyperVoiceReplacementRule[], title: string) => {
    const previous: HyperVoiceReplacementRules = rules;
    save(next);
    toastManager.add({
      title,
      timeout: 8000,
      actionProps: { children: t('undo'), onClick: () => void updateClientSettings({ voiceReplacements: previous }) },
    });
  };
  const closeEditor = (draft: Draft) => {
    setEditing(null);
    focusLater(() => (draft.index === null ? addRef.current : ruleControl(draft.index, 'edit')));
  };
  const move = (index: number, offset: number) => {
    const next = [...rules];
    const target = index + offset;
    [next[index], next[target]] = [next[target]!, next[index]!];
    save(next);
    setAnnouncement(t('moved', { phrase: rules[index]!.phrase, position: String(target + 1), count: String(rules.length) }));
    // Keep focus on the rule that moved, so repeated presses keep moving it.
    focusLater(() => ruleControl(target, offset < 0 ? 'up' : 'down') ?? ruleControl(target, offset < 0 ? 'down' : 'up'));
  };
  const remove = (index: number) => {
    saveWithUndo(rules.filter((_, position) => position !== index), t('deleted', { phrase: rules[index]!.phrase }));
    focusLater(() => ruleControl(Math.min(index, rules.length - 2), 'delete'));
  };
  const isDefault = JSON.stringify(rules) === JSON.stringify(DEFAULT_HYPER_VOICE_REPLACEMENTS);

  const phraseError = (draft: Draft) => {
    const phrase = normalizePhrase(draft.phrase);
    if (!phrase) return draft.submitted ? t('phraseRequired') : null;
    const duplicate = rules.findIndex((rule, index) => index !== draft.index && normalizePhrase(rule.phrase) === phrase);
    return duplicate === -1 ? null : t('phraseDuplicate', { phrase: rules[duplicate]!.phrase });
  };

  const editor = (draft: Draft) => {
    const error = phraseError(draft);
    const phrase = draft.phrase.trim().replace(/\s+/gu, ' ');
    const sampleName = isHebrewText(phrase) || (!phrase && hebrew) ? 'דנה כהן' : 'Dana Cohen';
    const sample = phrase ? `${phrase} ${sampleName}` : '';
    const rule: HyperVoiceReplacementRule = draft.kind === 'mention'
      ? { kind: 'mention', phrase }
      : { kind: 'text', phrase, text: draft.text };
    const result = sample ? hyperApplyVoiceReplacements(sample, [rule]).trim() : '';
    const kindOption = (kind: Kind, icon: ReactNode) => (
      <label
        className={cn(
          'flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 text-start transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
          draft.kind === kind ? 'border-primary bg-primary/8' : 'border-border hover:bg-accent/50',
        )}
      >
        <input
          type="radio"
          className="sr-only"
          name={`${formId}-kind`}
          value={kind}
          checked={draft.kind === kind}
          onChange={() => setEditing({ ...draft, kind })}
        />
        <span className={cn('mt-0.5 shrink-0', draft.kind === kind ? 'text-primary' : 'text-muted-foreground')}>{icon}</span>
        <span className="grid gap-0.5">
          <span className="text-sm font-medium">{t(kind === 'text' ? 'textOption' : 'mentionOption')}</span>
          <span className="text-xs font-normal text-muted-foreground">{t(kind === 'text' ? 'textOptionHint' : 'mentionOptionHint')}</span>
        </span>
      </label>
    );

    return (
      <form
        aria-label={t(draft.index === null ? 'add' : 'edit')}
        className="space-y-3 rounded-lg border border-border bg-background/60 p-3"
        noValidate
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          closeEditor(draft);
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (!phrase || error) {
            setEditing({ ...draft, submitted: true });
            event.currentTarget.querySelector<HTMLInputElement>('input[name="phrase"]')?.focus();
            return;
          }
          save(draft.index === null ? [...rules, rule] : rules.map((previous, index) => (index === draft.index ? rule : previous)));
          focusLater(() => (draft.index === null ? ruleControl(rules.length, 'edit') : ruleControl(draft.index, 'edit')));
        }}
      >
        <label className="grid content-start gap-1 text-xs font-medium">
          {t('phrase')}
          <Input
            autoFocus
            name="phrase"
            dir="auto"
            placeholder={t('phrasePlaceholder')}
            maxLength={HYPER_VOICE_REPLACEMENT_LENGTH}
            value={draft.phrase}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${formId}-error` : undefined}
            onChange={(event) => setEditing({ ...draft, phrase: event.currentTarget.value })}
          />
          {error && <span id={`${formId}-error`} className="font-normal text-destructive">{error}</span>}
        </label>
        <fieldset className="grid gap-1">
          <legend className="mb-1 text-xs font-medium">{t('type')}</legend>
          <div className="grid gap-2 @min-[26rem]/settings-row:grid-cols-2">
            {kindOption('text', <Type className="size-4" aria-hidden="true" />)}
            {kindOption('mention', <AtSign className="size-4" aria-hidden="true" />)}
          </div>
        </fieldset>
        {draft.kind === 'text' && (
          <label className="grid gap-1 text-xs font-medium">
            {t('replacement')}
            <Input
              dir="auto"
              placeholder={t('replacementPlaceholder')}
              maxLength={HYPER_VOICE_REPLACEMENT_LENGTH}
              value={draft.text}
              onChange={(event) => setEditing({ ...draft, text: event.currentTarget.value })}
            />
            <span className="font-normal text-muted-foreground">{t('replacementHint')}</span>
          </label>
        )}
        {sample && (
          <div className="grid gap-1 rounded-md bg-muted/50 px-2.5 py-2 text-xs" aria-live="polite">
            <span className="text-muted-foreground">{t('example')}</span>
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <bdi className="rounded border border-border/60 bg-background px-1.5 py-0.5">{sample}</bdi>
              <ArrowRight className="size-3.5 text-muted-foreground hyper-mirror-icon" aria-label={t('becomes')} />
              <bdi className="rounded border border-border/60 bg-background px-1.5 py-0.5 font-medium">{result || t('nothingLeft')}</bdi>
            </span>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => closeEditor(draft)}>{t('cancel')}</Button>
          <Button type="submit" size="sm" disabled={Boolean(phrase && error)}>{t('save')}</Button>
        </div>
      </form>
    );
  };

  return (
    <SettingsSection id="hyper-voice-replacements" title={t('title')} dir={hebrew ? 'rtl' : undefined}>
      <SettingsRow
        title={t('rules')}
        description={t('description')}
        control={(
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isDefault}
              onClick={() => {
                saveWithUndo(DEFAULT_HYPER_VOICE_REPLACEMENTS, t('resetDone'));
                focusLater(() => addRef.current);
              }}
            >
              <RotateCcw aria-hidden="true" />
              {t('reset')}
            </Button>
            <Button
              ref={addRef}
              type="button"
              variant="outline"
              size="sm"
              disabled={rules.length >= HYPER_VOICE_REPLACEMENT_LIMIT}
              onClick={() => setEditing({ index: null, phrase: '', kind: 'text', text: '', submitted: false })}
            >
              <Plus aria-hidden="true" />
              {t('add')}
            </Button>
          </>
        )}
      >
        <div className="mt-3 space-y-2 pb-2">
          {rules.length > 0 && (
            <ol ref={listRef} className="divide-y divide-border/60 rounded-lg border border-border/70 bg-background/40">
              {rules.map((rule, index) => (
                <li className="p-2" key={index} data-rule-index={index}>
                  {editing?.index === index ? editor(editing) : (
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <div className="grid min-w-40 flex-1 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 text-sm">
                        <span className="whitespace-pre-wrap break-words ps-1 font-medium"><bdi>{rule.phrase}</bdi></span>
                        <ArrowRight className="size-3.5 text-muted-foreground hyper-mirror-icon" aria-label={t('becomes')} />
                        {rule.kind === 'mention' ? (
                          <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                            <AtSign className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                            <span className="break-words">{t('mentionSummary')}</span>
                          </span>
                        ) : rule.text.trim() ? (
                          <span className="whitespace-pre-wrap break-words text-muted-foreground"><bdi>{rule.text}</bdi></span>
                        ) : (
                          <span className="break-words italic text-muted-foreground">{t('emptyReplacement')}</span>
                        )}
                      </div>
                      <div className="ms-auto flex items-center gap-0.5">
                        <Button type="button" variant="ghost" size="icon-sm" data-action="up" aria-label={t('moveUp', { phrase: rule.phrase })} title={t('up')} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp aria-hidden="true" /></Button>
                        <Button type="button" variant="ghost" size="icon-sm" data-action="down" aria-label={t('moveDown', { phrase: rule.phrase })} title={t('down')} disabled={index >= rules.length - 1} onClick={() => move(index, 1)}><ArrowDown aria-hidden="true" /></Button>
                        <Button type="button" variant="ghost" size="icon-sm" data-action="edit" aria-label={t('editRule', { phrase: rule.phrase })} title={t('edit')} onClick={() => setEditing({ index, phrase: rule.phrase, kind: rule.kind, text: rule.kind === 'text' ? rule.text : '', submitted: false })}><Pencil aria-hidden="true" /></Button>
                        <Button type="button" variant="ghost" size="icon-sm" data-action="delete" aria-label={t('deleteRule', { phrase: rule.phrase })} title={t('delete')} onClick={() => remove(index)}><Trash2 aria-hidden="true" /></Button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          {editing?.index === null && editor(editing)}
          {rules.length === 0 && !editing && <p className="py-2 text-xs text-muted-foreground">{t('emptyRules')}</p>}
          <p className="sr-only" aria-live="polite">{announcement}</p>
        </div>
      </SettingsRow>
      <HyperVoiceNameAliases />
    </SettingsSection>
  );
}
