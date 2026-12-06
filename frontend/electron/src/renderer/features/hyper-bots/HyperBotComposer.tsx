// Ported from bot-hq (web/src/components/Composer.tsx), Copyright (c) 2026 Nick Vasilescu, MIT License. See features/hyper-bots/NOTICE.md.
import { useTr, useI18nStore, tr } from '@/i18n';
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type RefObject } from 'react';
import { ArrowUp, Bot, Cpu, LoaderCircle, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { textDirection } from '@/lib/HyperTextDirection';
import { HyperFileTypeIcon } from '@/components/HyperFileTypeIcon';
import { Select, SelectContent, SelectGroup, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { HYPER_BOT_FILE_ACCEPT, type HyperBotUpload } from '@shared/HyperBotFiles';
import { HYPER_BOT_PROMPT_LIMIT, hyperBotSkillInvocation } from '@shared/HyperBotPromptContext';
import { hyperBotUsesAsset, type HyperBotAsset } from '@shared/HyperBotSkills';
import { useHyperPeople } from '@/features/hyper-people/useHyperPeople';
import { HyperComposerDictationControls, HyperComposerDictationPreview, useHyperComposerDictation, type HyperComposerDictation } from '@/features/hyper-voice/chat/HyperComposerDictation';
import { localToolPlugin } from '@/features/tabs/plugin';
import { tabsActions } from '@/features/tabs/tabs-store';
import type { HyperBotsOutbox } from './HyperBotsController';
import {
  buildHyperBotMentionOptions,
  hyperBotComposerMentionQuery,
  HyperBotMentionPopover,
  insertHyperBotMention,
  type HyperBotMentionBot,
  type HyperBotPromptOption,
  type HyperBotMentionQueryRange,
} from './HyperBotMentionPopover';
import { HyperBotMenu } from './HyperBotMenu';
import { HyperBotPermissions } from './HyperBotPermissions';
import { HyperBotFileNameText } from './HyperBotFileCard';
import { HyperPromptEditor, type HyperPromptEditorHandle, type HyperPromptSelection } from './prompt/HyperPromptEditor';
import { detectComposerTrigger, replaceTextRange, type ComposerTriggerKind } from './prompt/HyperPromptTrigger';
import { HYPER_PROMPT_COMMANDS } from './prompt/HyperPromptTokens';
import { readHyperPromptUploads } from './prompt/HyperPromptFiles';

type PromptKey = Parameters<NonNullable<ComponentProps<typeof HyperPromptEditor>['onKeyDown']>>[0];
type PromptQuery = HyperBotMentionQueryRange & { kind: ComposerTriggerKind };
export interface HyperBotComposerMention {
  readonly listId: string;
  readonly open: boolean;
  readonly query: PromptQuery | null;
  readonly options: readonly HyperBotPromptOption[];
  readonly peopleLoading: boolean;
  readonly peopleError: string | null;
  readonly activeIndex: number;
  readonly onActiveChange: (index: number) => void;
  readonly onSelect: (option: HyperBotPromptOption) => void;
  readonly onUpdate: (nextValue: string, selection: HyperPromptSelection) => void;
  readonly onDismiss: () => void;
  readonly onKeyDown: (event: PromptKey) => boolean;
}
export interface HyperBotComposerProps {
  text: string; model: string; models: string[]; sending: boolean; hint: string; name?: string;
  onText: (text: string) => void; onModel: (model: string) => void; onSend: (text: string, model: string | null) => void;
  onGroup?: () => void; onSettings?: () => void; group?: boolean; permissionsDisabled?: boolean; permissionBotId?: string;
  /** HyperBotsComposerBox supplies the room's prompt completions. */
  mention?: HyperBotComposerMention;
  /** Dictation (t3code's voice input) bound to this composer's draft; HyperBotsComposerBox provides it. */
  dictation?: HyperBotsDictation;
  editorRef?: RefObject<HyperPromptEditorHandle | null>;
  pickerRef?: RefObject<HTMLInputElement | null>;
  modelRef?: RefObject<HTMLButtonElement | null>;
  skills?: ComponentProps<typeof HyperPromptEditor>['skills'];
  onFiles?: (files: File[]) => void;
  fileNotice?: string;
  uploads?: HyperBotUpload[];
  preparingFiles?: boolean;
  onRemoveFile?: (file: HyperBotUpload) => void;
}
type HyperBotsDictation = HyperComposerDictation & { formRef: RefObject<HTMLFormElement | null> };
function HyperBotComposerActions({ onGroup, onSettings, group, pickerRef }: Pick<HyperBotComposerProps, 'onGroup' | 'onSettings' | 'group' | 'pickerRef'>) {
  const { tr } = useTr();
  const [menu, setMenu] = useState(false);
  const items = [
    ...(pickerRef ? [{ id: 'add-files', label: tr('hyperBots.composer.addFiles'), onSelect: () => pickerRef.current?.click() }] : []),
    ...(onGroup ? [{ id: 'new-group', label: tr('hyperBots.common.newGroup'), onSelect: onGroup }] : []),
    ...(onSettings ? [{ id: 'settings', label: group ? tr('hyperBots.common.groupSettings') : tr('hyperBots.common.botSettings'), onSelect: onSettings }] : []),
  ];
  return <span className="composer__plus-anchor"><button type="button" className="composer__btn" aria-label={tr('hyperBots.composer.actions')} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(value => !value)}><Plus size={16} /></button>
    {menu && <HyperBotMenu above onClose={() => setMenu(false)} items={items} />}</span>;
}

function HyperBotComposerModelSelect({ model, models, onModel, modelRef }: Pick<HyperBotComposerProps, 'model' | 'models' | 'onModel' | 'modelRef'>) {
  const { tr } = useTr();
  const defaultLabel = tr('hyperBots.composer.botDefault');
  const options = model && !models.includes(model) ? [model, ...models] : models;
  const items = [{ value: '', label: defaultLabel }, ...options.map(id => ({ value: id, label: id }))];

  return (
    <Select value={model} items={items} onValueChange={value => onModel(value ?? '')} modal={false}>
      <SelectTrigger ref={modelRef} type="button" size="sm" className="composer__model" aria-label={tr('hyperBots.composer.messageModel')} title={model || defaultLabel}>
        <Cpu aria-hidden="true" className="composer__model-icon size-3.5" />
        <SelectValue dir="auto" />
      </SelectTrigger>
      <SelectContent side="top" align="end" sideOffset={14} alignItemWithTrigger={false} className="hyper-bot-model-options motion-reduce:transition-none">
        <SelectGroup>
          <SelectItem value="" label={defaultLabel}>
            <Bot aria-hidden="true" className="size-3.5" />
            <span>{defaultLabel}</span>
          </SelectItem>
          {options.length > 0 && <SelectSeparator className="mx-1" />}
          {options.map(id => (
            <SelectItem key={id} value={id} label={id}>
              <Cpu aria-hidden="true" className="size-3.5" />
              <span dir="ltr" className="font-mono">{id}</span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

/** Controlled composer; the outbox owns the draft and the per-message model, including unlisted model IDs. */
export function HyperBotsComposer({ text, model, models, sending, hint, name, onText, onModel, onSend, onGroup, onSettings, group, mention, dictation, permissionsDisabled, permissionBotId, editorRef, pickerRef, modelRef, skills, onFiles, fileNotice, uploads, preparingFiles, onRemoveFile }: HyperBotComposerProps) {
  const { tr } = useTr();
  const messageLabel = name === undefined ? tr('hyperBots.composer.messageBots') : tr('hyperBots.composer.message', { namedArgs: { name } });
  // Send while recording finishes dictation, then sends the transcript (t3code's submitAfterDictation).
  const dictating = dictation?.speech.blocksSubmission ?? false;
  const blocked = sending || preparingFiles || (dictation?.speech.preparing ?? false) || (!text.trim() && !uploads?.length && !dictating);
  const submit = () => { if (blocked) return; if (dictation) dictation.submit(text); else onSend(text, model || null); };
  const mentionQuery = mention?.open && !dictation?.speech.freezesEditor ? mention.query : null;
  const mentionOffset = mentionQuery?.start ?? 0;
  const lineStart = text.lastIndexOf('\n', mentionOffset - 1) + 1;
  const lineEnd = text.indexOf('\n', mentionOffset);
  const mentionDirection = mentionQuery && (textDirection(text.slice(lineStart, lineEnd < 0 ? undefined : lineEnd)) ?? textDirection(text.slice(0, lineStart)));

  return <form ref={dictation?.formRef} className="composer-area" onSubmit={event => { event.preventDefault(); submit(); }}
    onDragOver={event => { if (onFiles && event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
    onDrop={event => {
      if (!onFiles || !event.dataTransfer.files.length) return;
      event.preventDefault();
      onFiles(Array.from(event.dataTransfer.files));
    }}>
    {pickerRef && <input ref={pickerRef} type="file" accept={HYPER_BOT_FILE_ACCEPT} multiple hidden onChange={event => {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = '';
      if (files.length) onFiles?.(files);
    }} />}
    {!!uploads?.length && <ul className="hb-composer-files" aria-label={tr('hyperBots.composer.files')}>
      {uploads.map((file, index) => <li className="hb-file-chip" key={file.name + '-' + index}>
        <HyperFileTypeIcon name={file.name} size={14} variant="inline" /><HyperBotFileNameText name={file.name} />
        <button type="button" className="icon-btn" aria-label={tr('hyperBots.composer.remove', { namedArgs: { name: file.name } })} disabled={sending || preparingFiles} onClick={() => onRemoveFile?.(file)}><X size={14} /></button>
      </li>)}
    </ul>}
    {preparingFiles && <p className="composer__hint" role="status">{tr('hyperBots.composer.reading')}</p>}
    {fileNotice && <p className="notice is-warn composer__error" dir="auto" role="status">{fileNotice}</p>}
    {dictation && <HyperComposerDictationPreview dictation={dictation} className="mx-auto mb-2 flex max-h-32 max-w-[800px] flex-col-reverse overflow-y-auto rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap" />}
    <div className="composer__shell">
      {mention && mentionQuery && <div className="hb-mention-anchor" dir={mentionDirection ?? undefined}>
        <HyperBotMentionPopover
          id={mention.listId}
          kind={mentionQuery.kind}
          query={mentionQuery.query}
          options={mention.options}
          peopleLoading={mention.peopleLoading}
          peopleError={mention.peopleError}
          activeIndex={mention.activeIndex}
          onActiveChange={mention.onActiveChange}
          onSelect={mention.onSelect}
        />
      </div>}
      <div className="composer"><div className="composer__left"><HyperBotComposerActions onGroup={onGroup} onSettings={onSettings} group={group} pickerRef={pickerRef} />
        <HyperPromptEditor editorRef={editorRef} skills={skills}
          aria-label={messageLabel} placeholder={messageLabel} value={text} className="composer__prompt" maxLength={HYPER_BOT_PROMPT_LIMIT}
          suggestionId={mentionQuery ? mention?.listId : undefined}
          activeSuggestionId={mentionQuery && mention?.options[mention.activeIndex] ? mention.listId + '-' + mention.activeIndex : undefined}
          disabled={dictation?.speech.freezesEditor}
          onChange={(next, selection) => { if (next !== text) onText(next); mention?.onUpdate(next, selection); }}
          onBlur={() => mention?.onDismiss()}
          onFiles={onFiles}
          onKeyDown={(event, inList) => {
            if (event.nativeEvent.isComposing) return;
            if (mentionQuery && mention?.onKeyDown(event)) return;
            if (event.key === 'Enter' && !event.shiftKey && !inList) { event.preventDefault(); submit(); }
          }} />
      </div><div className="composer__right"><HyperBotComposerModelSelect model={model} models={models} onModel={onModel} modelRef={modelRef} />
        {dictation && <HyperComposerDictationControls dictation={dictation} />}
        <Button type="submit" size="icon-sm" className="composer__cta" aria-label={tr('hyperBots.composer.send')} disabled={blocked}>{sending ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <ArrowUp />}</Button>
      </div></div>
    </div>
    <div className="composer__footer">
      {hint && <p className="composer__hint">{hint}</p>}
      <HyperBotPermissions compact disabled={permissionsDisabled} botId={permissionBotId} />
    </div>
  </form>;
}
export function HyperBotsComposerBox({ outbox, roomId, models, sending, hint, onSend, bots, ...props }: {
  outbox: HyperBotsOutbox; roomId: string; models: string[]; sending: boolean; hint: string;
  onSend: (text: string, model: string | null, uploads?: HyperBotUpload[]) => Promise<boolean>;
  bots?: readonly HyperBotMentionBot[];
} & Pick<HyperBotComposerProps, 'name' | 'onGroup' | 'onSettings' | 'group' | 'permissionsDisabled' | 'permissionBotId'>) {
  const locale = useI18nStore(state => state.locale);
  const draft = () => outbox.draft(roomId);
  const text = useSyncExternalStore(outbox.subscribe, draft, draft);
  const staged = () => outbox.uploads(roomId);
  const uploads = useSyncExternalStore(outbox.subscribe, staged, staged);
  const model = useSyncExternalStore(outbox.subscribe, outbox.getModel, outbox.getModel);
  const editorRef = useRef<HyperPromptEditorHandle>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const modelRef = useRef<HTMLButtonElement>(null);
  const [loadedBots, setLoadedBots] = useState<HyperBotMentionBot[]>([]);
  const [assets, setAssets] = useState<HyperBotAsset[]>([]);
  const [fileNotice, setFileNotice] = useState('');
  const [preparingFiles, setPreparingFiles] = useState(false);
  const reading = useRef(false);
  const mentionListId = useId();
  const [mentionQuery, setMentionQuery] = useState<PromptQuery | null>(null);
  const [activeMentionIndex, setActiveMentionIndex] = useState(0);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let alive = true;
    const loadBots = () => {
      if (bots) return;
      void window.hypertask?.assistant?.listBots?.().then(list => {
        if (alive && Array.isArray(list)) setLoadedBots(list);
      }).catch(() => undefined);
    };
    const loadSkills = () => {
      void window.hypertask?.hyperBots?.skills?.().then(result => {
        if (alive && result.ok) setAssets(result.value.assets);
      }).catch(() => undefined);
    };
    loadBots();
    loadSkills();
    const off = window.hypertask?.hyperBots?.onEvent?.(event => {
      if (event.type === 'settings') loadBots();
      if (event.type === 'skills' || event.type === 'settings') loadSkills();
    });
    return () => { alive = false; off?.(); };
  }, [bots]);

  const effectiveBots = bots ?? loadedBots;
  const skills = useMemo(() => new Map(assets
    .filter(asset => asset.kind === 'skill' && (asset.scope.kind === 'global' || effectiveBots.some(bot => hyperBotUsesAsset(asset, bot.id))))
    .map(asset => [hyperBotSkillInvocation(asset), { label: asset.name, description: asset.description }])),
  [assets, effectiveBots]);
  const peopleResults = useHyperPeople(mentionQuery?.kind === 'path' ? mentionQuery.query : '');
  const mentionOptions = useMemo<HyperBotPromptOption[]>(() => {
    if (!mentionQuery) return [];
    const query = mentionQuery.query.toLowerCase();
    if (mentionQuery.kind === 'path') return buildHyperBotMentionOptions(mentionQuery.query, effectiveBots, peopleResults.people);
    if (mentionQuery.kind === 'skill') {
      return Array.from(skills).filter(([name, skill]) =>
        [name, skill.label, skill.description].some(value => value.toLowerCase().includes(query)),
      ).map(([name, skill]) => ({ kind: 'skill', token: '$' + name, ...skill }));
    }
    return HYPER_PROMPT_COMMANDS.filter(command => command.name.includes(query)).map(command => ({
      kind: 'command', token: '/' + command.name, label: '/' + command.name, description: tr('hyperBots.composer.command.' + command.name),
    }));
  }, [mentionQuery, effectiveBots, peopleResults.people, skills, locale]);

  const activeIndex = Math.min(activeMentionIndex, mentionOptions.length - 1);
  const applyDraft = (text: string, caret: number) => {
    if (text.length > HYPER_BOT_PROMPT_LIMIT) {
      setFileNotice(tr('hyperBots.composer.limit'));
      return;
    }
    if (editorRef.current) editorRef.current.replaceDraft(text, caret);
    else outbox.setDraft(roomId, text);
    setMentionQuery(null);
  };
  const selectMention = (option: HyperBotPromptOption) => {
    if (!mentionQuery) return;
    if (option.kind === 'bot' || option.kind === 'person') {
      const { nextValue, nextCaret } = insertHyperBotMention(draft(), mentionQuery, option);
      applyDraft(nextValue, nextCaret);
      return;
    }
    const switchModel = option.token === '/model';
    const next = replaceTextRange(draft(), mentionQuery.start, mentionQuery.end, switchModel ? '' : option.token + ' ');
    applyDraft(next.text, next.cursor);
    if (switchModel) modelRef.current?.click();
  };

  const mention: HyperBotComposerMention = {
    listId: mentionListId,
    open: Boolean(mentionQuery),
    query: mentionQuery,
    options: mentionOptions,
    peopleLoading: peopleResults.loading,
    peopleError: peopleResults.error,
    activeIndex,
    onActiveChange: setActiveMentionIndex,
    onSelect: selectMention,
    onUpdate: (value, selection) => {
      const { start, end, inCode } = selection;
      let next: PromptQuery | null = null;
      if (!inCode && start === end) {
        const token = detectComposerTrigger(value, start);
        if (token && token.kind !== 'path') {
          const before = value.slice(0, token.rangeStart);
          const allowed = token.kind === 'skill' || !before.trim() || /^@[\p{L}\p{N}_-]+\s+$/u.test(before);
          if (allowed) next = { kind: token.kind, query: token.query, start: token.rangeStart, end: token.rangeEnd };
        } else {
          const botMention = hyperBotComposerMentionQuery(value, start);
          if (botMention) next = { ...botMention, kind: 'path' };
        }
      }
      if (next?.kind === mentionQuery?.kind && next?.query === mentionQuery?.query &&
          next?.start === mentionQuery?.start && next?.end === mentionQuery?.end) return;
      setActiveMentionIndex(0);
      setMentionQuery(next);
    },
    onDismiss: () => setMentionQuery(null),
    onKeyDown: event => {
      if (event.shiftKey && event.key === 'Enter') return false;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMentionQuery(null);
        return true;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (!mentionOptions.length) return false;
        event.preventDefault();
        event.stopPropagation();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActiveMentionIndex((activeIndex + step + mentionOptions.length) % mentionOptions.length);
        return true;
      }
      const chosen = mentionOptions[activeIndex];
      if (chosen && (event.key === 'Enter' || event.key === 'Tab')) {
        event.preventDefault();
        event.stopPropagation();
        selectMention(chosen);
        return true;
      }
      return false;
    },
  };

  const addFiles = async (files: File[]) => {
    if (sending || reading.current) return;
    reading.current = true;
    setPreparingFiles(true);
    const owner = formRef.current;
    try {
      const result = await readHyperPromptUploads(staged(), files);
      if (owner !== formRef.current || !owner?.isConnected) return;
      outbox.setUploads(roomId, result.files);
      setFileNotice(result.notice);
    } finally {
      reading.current = false;
      setPreparingFiles(false);
    }
  };
  const submit = (value: string, model: string | null) => {
    const files = staged();
    if (value.trim() || files.length) { setFileNotice(''); void onSend(value, model, files); }
  };

  const dictation = useHyperComposerDictation({
    ownerKey: 'bot:' + roomId, label: props.name ?? 'Hyper-Bot', text, editorRef, formRef,
    onTextChange: value => outbox.setDraft(roomId, value),
    onSubmit: value => submit(value, outbox.getModel() || null),
    persistentDraft: { readStoredText: draft, commitStoredText: value => outbox.setDraft(roomId, value), open: () => tabsActions.openPlugin(localToolPlugin('bots')) },
  });
  return <HyperBotsComposer {...props} mention={mention} text={text} model={model} models={models} sending={sending} hint={hint}
    onText={value => outbox.setDraft(roomId, value)} onModel={outbox.setModel} onSend={submit}
    dictation={{ ...dictation, formRef }} editorRef={editorRef} pickerRef={pickerRef} modelRef={modelRef}
    skills={skills} onFiles={files => void addFiles(files)} fileNotice={fileNotice} uploads={uploads} preparingFiles={preparingFiles}
    onRemoveFile={file => { outbox.setUploads(roomId, staged().filter(entry => entry !== file)); setFileNotice(''); }} />;
}
