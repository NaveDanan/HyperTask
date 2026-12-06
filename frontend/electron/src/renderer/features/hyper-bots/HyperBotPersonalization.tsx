import { useI18nStore, useTr } from '@/i18n';
import { useEffect, useState } from 'react';
import { Brain, Heart, Lightbulb, Plus } from 'lucide-react';
import {
  HYPER_BOT_MEMORY_CATEGORIES, HYPER_BOT_PREFERENCE_LENGTH, HYPER_BOT_SOUL_FIELDS, HyperBotPreferenceDraft,
  type HyperBotPersonalizationUpdate, type HyperBotPersonalizationView, type HyperBotPreference, type HyperBotPreferenceSuggestion,
} from '@shared/HyperBotPersonalization';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { HyperBotNotesEditor } from './HyperBotNotesEditor';

const selectClass = 'w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm';

type Editing = { revision: number; draft: HyperBotPreferenceDraft; entry?: HyperBotPreference; suggestion?: HyperBotPreferenceSuggestion };
type Save = (change: HyperBotPersonalizationUpdate['change'], revision?: number) => Promise<boolean>;

function HyperBotPreferenceEditor({ editing, busy, save, close }: { editing: Editing; busy: boolean; save: Save; close: () => void }) {
  const { tr } = useTr();
  const [draft, setDraft] = useState(editing.draft);
  const parsed = HyperBotPreferenceDraft.safeParse(draft);
  return <form className="w-full rounded-lg border border-border bg-card p-3" onSubmit={async event => {
    event.preventDefault();
    if (!parsed.success || busy) return;
    const value = parsed.data;
    const result = await save(editing.suggestion
      ? { type: 'accept', id: editing.suggestion.id, draft: value }
      : { type: 'save', id: editing.entry?.id, draft: value }, editing.revision);
    if (result) close();
  }}>
    <fieldset className="grid min-w-0 gap-3 text-sm" disabled={busy}>
      <legend className="mb-2 font-semibold">{draft.kind === 'soul' ? tr('hyperBots.personalization.fields.' + draft.field) : editing.entry ? tr('hyperBots.personalization.editMemory') : tr('hyperBots.personalization.saveMemory')}</legend>
      {editing.suggestion && <blockquote dir="auto" className="break-words border-s-2 border-border ps-2 text-muted-foreground">{editing.suggestion.source.quote}</blockquote>}
      {draft.kind === 'memory' && <>
        <label className="grid gap-1">{tr('hyperBots.personalization.category')}
          <select className={selectClass} value={draft.category} onChange={event => setDraft({ ...draft, category: event.target.value as typeof draft.category })}>
            {HYPER_BOT_MEMORY_CATEGORIES.map(category => <option key={category} value={category}>{tr('hyperBots.personalization.categories.' + category)}</option>)}
          </select>
        </label>
        <label className="grid gap-1">{tr('hyperBots.personalization.topic')}
          <Input autoFocus dir="auto" required maxLength={60} value={draft.topic} placeholder={tr('hyperBots.personalization.taskExample')} onChange={event => setDraft({ ...draft, topic: event.target.value })} />
        </label>
      </>}
      <label className="grid gap-1">{tr('hyperBots.personalization.preference')}
        <Textarea autoFocus={draft.kind === 'soul'} dir="auto" required rows={3} maxLength={HYPER_BOT_PREFERENCE_LENGTH} value={draft.value}
          placeholder={draft.kind === 'soul' ? tr('hyperBots.personalization.examples.' + draft.field) : tr('hyperBots.personalization.criteriaExample')}
          onChange={event => setDraft({ ...draft, value: event.target.value })} />
      </label>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={close}>{tr('button.cancel')}</Button>
        <Button type="submit" size="sm" disabled={!parsed.success || busy}>{busy ? tr('hyperBots.common.saving') : tr('hyperBots.personalization.savePreference')}</Button>
      </div>
    </fieldset>
  </form>;
}

const sections = [
  { id: 'memory', icon: Brain },
  { id: 'soul', icon: Heart },
  { id: 'review', icon: Lightbulb },
] as const;

export function HyperBotPersonalization({ botId }: { botId: string }) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const number = new Intl.NumberFormat(locale);
  const preferenceLabel = (draft: HyperBotPreferenceDraft) =>
    draft.kind === 'soul' ? tr('hyperBots.personalization.fields.' + draft.field) : draft.topic;
  const [profile, setProfile] = useState<HyperBotPersonalizationView>();
  const [section, setSection] = useState<(typeof sections)[number]['id']>('memory');
  const [editing, setEditing] = useState<Editing>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [confirmClear, setConfirmClear] = useState(false);
  const [removing, setRemoving] = useState<string>();
  const api = typeof window === 'undefined' ? undefined : window.hypertask?.hyperBots;
  useEffect(() => {
    let request = 0;
    const refresh = async () => {
      const id = ++request;
      try {
        if (!api?.personalization) throw new Error('hyperBots.personalization.unavailable');
        const result = await api.personalization({ botId });
        if (id !== request) return;
        if (result.ok) setProfile(current => !current || result.value.revision >= current.revision ? result.value : current);
        else setError(result.message);
      } catch {
        if (id === request) setError('hyperBots.personalization.loadError');
      }
    };
    void refresh();
    const off = api?.onEvent?.(event => { if (event.type === 'personalization' && event.botId === botId) void refresh(); });
    return () => { request++; off?.(); };
  }, [api, botId, retry]);

  const save: Save = async (change, revision = profile?.revision) => {
    if (!api || !profile || busy) return false;
    setBusy(true);
    setError('');
    try {
      const result = await api.savePersonalization({ botId, revision: revision ?? profile.revision, change });
      if (!result.ok) {
        setError(result.message);
        setRetry(value => value + 1);
        return false;
      }
      setProfile(current => !current || result.value.revision > current.revision ? result.value : current);
      return true;
    } catch {
      setError('hyperBots.personalization.saveError');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const entryActions = (entry: HyperBotPreference) => <div className="flex shrink-0 flex-wrap items-center gap-1">
    {removing === entry.id ? <>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setRemoving(undefined)}>{tr('hyperBots.common.keep')}</Button>
      <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={async () => {
        if (await save({ type: 'remove', id: entry.id })) setRemoving(undefined);
      }}>{tr('hyperBots.personalization.confirmForget')}</Button>
    </> : <>
      <Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={tr('hyperBots.personalization.editNamed', { namedArgs: { name: preferenceLabel(entry.draft) } })}
        onClick={() => profile && setEditing({ revision: profile.revision, draft: entry.draft, entry })}>{tr('button.edit')}</Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={tr('hyperBots.personalization.forgetNamed', { namedArgs: { name: preferenceLabel(entry.draft) } })}
        onClick={() => setRemoving(entry.id)}>{tr('hyperBots.personalization.forget')}</Button>
    </>}
  </div>;
  const sourceLabel = (entry: HyperBotPreference) => entry.source
    ? tr('hyperBots.personalization.fromChat', { namedArgs: { date: new Date(entry.source.at).toLocaleDateString(locale) } }) : tr('hyperBots.personalization.added');

  return <div className="grid w-full min-w-0 gap-4">
    {error && <div className="flex flex-wrap items-center gap-2"><p role="alert" className="text-sm text-destructive">{tr(error)}</p>
      {!profile && <Button type="button" size="sm" variant="outline" onClick={() => { setError(''); setRetry(value => value + 1); }}>{tr('hyperBots.common.retry')}</Button>}
    </div>}
    {!profile && !error && <p role="status" className="text-sm text-muted-foreground">{tr('hyperBots.personalization.loading')}</p>}
    {profile && (
      <div className="grid gap-2 rounded-lg border border-border bg-muted/35 p-3">
        <label className="grid gap-1.5 text-sm font-medium">{tr('hyperBots.personalization.learning')}
          <select className={selectClass} value={profile.mode} disabled={busy || !!editing} aria-describedby="hyper-bot-personalization-scope"
            onChange={event => void save({ type: 'mode', mode: event.target.value as HyperBotPersonalizationView['mode'] })}>
            <option value="off">{tr('hyperBots.personalization.off')}</option>
            <option value="manual">{tr('hyperBots.personalization.manual')}</option>
            <option value="learn">{tr('hyperBots.personalization.automatic')}</option>
          </select>
        </label>
        <p id="hyper-bot-personalization-scope" className="text-xs leading-relaxed text-muted-foreground">
          {profile.mode === 'learn' ? tr('hyperBots.personalization.automaticDetail')
            : profile.mode === 'manual' ? tr('hyperBots.personalization.manualDetail')
            : tr('hyperBots.personalization.offDetail')}
        </p>
      </div>
    )}
    <HyperBotNotesEditor botId={botId} />
    {profile && <details className="details__fold">
      <summary className="details__summary">{tr('hyperBots.personalization.structured')}</summary>
      <div className="details__fold-body grid gap-4">
      <div role="group" aria-label={tr('hyperBots.personalization.section')} className="grid grid-cols-3 gap-1 rounded-lg bg-muted/60 p-1">
        {sections.map(({ id, icon: Icon }) => <Button key={id} type="button" size="sm" aria-pressed={section === id}
          variant={section === id ? 'secondary' : 'ghost'} className="min-w-0 px-1.5" disabled={busy}
          onClick={() => { setSection(id); setEditing(undefined); setRemoving(undefined); }}>
          <Icon aria-hidden="true" />{tr('hyperBots.personalization.' + id)}{id === 'review' && profile.suggestions.length > 0 && ` (${number.format(profile.suggestions.length)})`}
        </Button>)}
      </div>
      {editing ? <HyperBotPreferenceEditor editing={editing} busy={busy} save={save} close={() => setEditing(undefined)} />
        : section === 'memory' ? <section className="grid min-w-0 gap-2" aria-label={tr('hyperBots.personalization.memory')}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">{tr('hyperBots.personalization.memoryDetail')}</p>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setEditing({ revision: profile.revision, draft: { kind: 'memory', category: 'general', topic: '', value: '' } })}>
              <Plus aria-hidden="true" />{tr('hyperBots.personalization.addMemory')}
            </Button>
          </div>
          {profile.entries.every(entry => entry.draft.kind !== 'memory') && <p className="rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground">{tr('hyperBots.personalization.noMemories')}</p>}
          {profile.entries.map(entry => entry.draft.kind === 'memory' && <article key={entry.id} className="grid min-w-0 gap-1 rounded-lg border border-border bg-card p-3">
            <div className="flex flex-wrap items-center justify-between gap-x-2"><h3 dir="auto" className="min-w-0 break-words text-sm font-medium">{entry.draft.topic}</h3>{entryActions(entry)}</div>
            <p dir="auto" className="whitespace-pre-wrap break-words text-sm">{entry.draft.value}</p>
            <p className="text-xs text-muted-foreground">{tr('hyperBots.personalization.categories.' + entry.draft.category)} · {sourceLabel(entry)}</p>
          </article>)}
        </section> : section === 'soul' ? <section className="grid min-w-0 gap-2" aria-label={tr('hyperBots.personalization.soul')}>
          <p className="text-xs text-muted-foreground">{tr('hyperBots.personalization.soulDetail')}</p>
          {HYPER_BOT_SOUL_FIELDS.map(field => {
            const entry = profile.entries.find(item => item.draft.kind === 'soul' && item.draft.field === field);
            return <article key={field} className="grid min-w-0 gap-1 rounded-lg border border-border bg-card p-3">
              <div className="flex flex-wrap items-center justify-between gap-x-2">
                <h3 className="text-sm font-medium">{tr('hyperBots.personalization.fields.' + field)}</h3>
                {entry ? entryActions(entry) : <Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={tr('hyperBots.personalization.setField', { namedArgs: { field: tr('hyperBots.personalization.fields.' + field) } })}
                  onClick={() => setEditing({ revision: profile.revision, draft: { kind: 'soul', field, value: '' } })}>{tr('hyperBots.personalization.set')}</Button>}
              </div>
              <p dir="auto" className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{entry?.draft.value ?? tr('hyperBots.personalization.default')}</p>
              {entry && <p className="text-xs text-muted-foreground">{sourceLabel(entry)}</p>}
            </article>;
          })}
        </section> : <section className="grid min-w-0 gap-2" aria-label={tr('hyperBots.personalization.reviewSuggestions')}>
          <p className="text-xs text-muted-foreground">{tr('hyperBots.personalization.reviewDetail')}</p>
          {!profile.suggestions.length && <p className="rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground">{tr('hyperBots.personalization.noSuggestions')}</p>}
          {profile.suggestions.map(suggestion => <article key={suggestion.id} className="grid min-w-0 gap-2 rounded-lg border border-border bg-card p-3">
            <h3 dir="auto" className="break-words text-sm font-medium">{preferenceLabel(suggestion.draft)}</h3>
            <p dir="auto" className="whitespace-pre-wrap break-words text-sm">{suggestion.draft.value}</p>
            <blockquote dir="auto" className="break-words border-s-2 border-border ps-2 text-xs text-muted-foreground">{suggestion.source.quote}</blockquote>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">{suggestion.source.signal === 'stated' ? tr('hyperBots.personalization.stated') : tr('hyperBots.personalization.inferred')} · {new Date(suggestion.source.at).toLocaleDateString(locale)}</span>
              <div className="flex gap-1">
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void save({ type: 'dismiss', id: suggestion.id })}>{tr('hyperBots.personalization.dismiss')}</Button>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setEditing({ revision: profile.revision, draft: suggestion.draft, suggestion })}>{tr('hyperBots.personalization.reviewSave')}</Button>
              </div>
            </div>
          </article>)}
        </section>}
      {!editing &&
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
          {confirmClear ? <>
            <p className="w-full text-xs text-muted-foreground">{tr('hyperBots.personalization.clearDetail')}</p>
            <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={async () => {
              if (await save({ type: 'clear' })) setConfirmClear(false);
            }}>{tr('hyperBots.personalization.confirmClear')}</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmClear(false)}>{tr('button.cancel')}</Button>
          </> : <Button type="button" size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => setConfirmClear(true)}>{tr('hyperBots.personalization.clear')}</Button>}
        </div>}
      </div>
    </details>}
  </div>;
}
