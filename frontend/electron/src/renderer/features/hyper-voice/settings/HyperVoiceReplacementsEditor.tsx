import { ArrowDown, ArrowRight, ArrowUp, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  DEFAULT_HYPER_VOICE_REPLACEMENTS,
  HYPER_VOICE_REPLACEMENT_LENGTH,
  HYPER_VOICE_REPLACEMENT_LIMIT,
  type HyperVoiceReplacementRule,
} from '@shared/HyperVoiceReplacements';
import { SettingsRow, SettingsSection } from '@/features/settings/appearance/appearance-layout';
import { useI18nStore, useTr } from '@/i18n';
import { updateClientSettings, useClientSettings } from '../settings';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

export function HyperVoiceReplacementsEditor() {
  const { tr } = useTr();
  const hebrew = useI18nStore((state) => state.locale === 'he');
  const t = (key: string, phrase?: string) =>
    tr(`hyperVoiceReplacements.${key}`, phrase === undefined ? undefined : { namedArgs: { phrase } });
  const rules = useClientSettings((settings) => settings.voiceReplacements);
  const [editing, setEditing] = useState<{ index: number | null; phrase: string; kind: HyperVoiceReplacementRule['kind']; text: string } | null>(null);
  const save = (next: readonly HyperVoiceReplacementRule[]) => {
    void updateClientSettings({ voiceReplacements: next });
    setEditing(null);
  };
  const move = (index: number, offset: number) => {
    const next = [...rules];
    const target = index + offset;
    [next[index], next[target]] = [next[target]!, next[index]!];
    save(next);
  };
  const isDefault = JSON.stringify(rules) === JSON.stringify(DEFAULT_HYPER_VOICE_REPLACEMENTS);

  const editor = editing && (
    <form
      aria-label={t(editing.index === null ? 'add' : 'edit')}
      className="space-y-3 rounded-lg border border-border bg-background/60 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        const phrase = editing.phrase.trim();
        if (!phrase) return;
        const rule: HyperVoiceReplacementRule = editing.kind === 'mention'
          ? { kind: 'mention', phrase }
          : { kind: 'text', phrase, text: editing.text };
        save(editing.index === null ? [...rules, rule] : rules.map((previous, index) => index === editing.index ? rule : previous));
      }}
    >
      <div className="grid gap-3 @min-[26rem]/settings-row:grid-cols-2">
        <label className="grid content-start gap-1 text-xs font-medium">
          {t('phrase')}
          <Input
            autoFocus
            dir="auto"
            maxLength={HYPER_VOICE_REPLACEMENT_LENGTH}
            value={editing.phrase}
            onChange={(event) => setEditing({ ...editing, phrase: event.currentTarget.value })}
          />
        </label>
        <label className="grid content-start gap-1 text-xs font-medium">
          {t('type')}
          <select
            className="h-8.5 w-full rounded-lg border border-input bg-background px-2.5 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:h-7.5"
            value={editing.kind}
            onChange={(event) => setEditing({ ...editing, kind: event.currentTarget.value === 'mention' ? 'mention' : 'text' })}
          >
            <option value="text">{t('text')}</option>
            <option value="mention">{t('mention')}</option>
          </select>
        </label>
      </div>
      {editing.kind === 'text' ? (
        <label className="grid gap-1 text-xs font-medium">
          {t('replacement')}
          <Input
            dir="auto"
            maxLength={HYPER_VOICE_REPLACEMENT_LENGTH}
            value={editing.text}
            onChange={(event) => setEditing({ ...editing, text: event.currentTarget.value })}
          />
        </label>
      ) : (
        <p className="text-xs text-muted-foreground">{t('mentionHint')}</p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>{t('cancel')}</Button>
        <Button type="submit" size="sm" disabled={!editing.phrase.trim()}>{t('save')}</Button>
      </div>
    </form>
  );

  return (
    <SettingsSection id="hyper-voice-replacements" title={t('title')} dir={hebrew ? 'rtl' : undefined}>
      <SettingsRow
        title={t('rules')}
        description={t('description')}
        control={(
          <>
            <Button type="button" variant="ghost" size="sm" disabled={isDefault} onClick={() => save(DEFAULT_HYPER_VOICE_REPLACEMENTS)}>
              <RotateCcw aria-hidden="true" />
              {t('reset')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={rules.length >= HYPER_VOICE_REPLACEMENT_LIMIT}
              onClick={() => setEditing({ index: null, phrase: '', kind: 'text', text: '' })}
            >
              <Plus aria-hidden="true" />
              {t('add')}
            </Button>
          </>
        )}
      >
        <div className="mt-3 space-y-2 pb-2">
          {rules.length > 0 && (
            <ol className="divide-y divide-border/60 rounded-lg border border-border/70 bg-background/40">
              {rules.map((rule, index) => {
                return (
                  <li className="p-2" key={index}>
                    {editing?.index === index ? editor : (
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        <div className="grid min-w-40 flex-1 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 text-sm">
                          <span className="whitespace-pre-wrap break-words ps-1 font-medium"><bdi>{rule.phrase}</bdi></span>
                          <ArrowRight className="size-3.5 text-muted-foreground rtl:rotate-180" aria-hidden="true" />
                          <span className="whitespace-pre-wrap break-words text-muted-foreground">
                            {rule.kind === 'mention' ? t('mention') : <bdi>{rule.text || t('emptyReplacement')}</bdi>}
                          </span>
                        </div>
                        <div className="ms-auto flex items-center gap-0.5">
                          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('moveUp', rule.phrase)} title={t('up')} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp aria-hidden="true" /></Button>
                          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('moveDown', rule.phrase)} title={t('down')} disabled={index >= rules.length - 1} onClick={() => move(index, 1)}><ArrowDown aria-hidden="true" /></Button>
                          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('editRule', rule.phrase)} title={t('edit')} onClick={() => setEditing({ index, phrase: rule.phrase, kind: rule.kind, text: rule.kind === 'text' ? rule.text : '' })}><Pencil aria-hidden="true" /></Button>
                          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('deleteRule', rule.phrase)} title={t('delete')} onClick={() => save(rules.filter((_, position) => position !== index))}><Trash2 aria-hidden="true" /></Button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
          {editing?.index === null && editor}
          {rules.length === 0 && !editing && <p className="py-2 text-xs text-muted-foreground">{t('emptyRules')}</p>}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
