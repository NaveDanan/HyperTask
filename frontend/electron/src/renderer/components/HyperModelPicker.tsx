// The list layout (provider rail, favorites, folded older models, one-line rows with a star) and the
// separate effort control follow t3code's ModelPickerContent, ModelListRow, ModelPickerSidebar and
// EffortGlyph (apps/web/src/components/chat), Copyright (c) 2026 T3 Tools Inc., MIT License.
// See features/settings/appearance/NOTICE.md.
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { Brain, Check, ChevronDown, Image, Search, Star, Wrench, Zap } from 'lucide-react';
import { hyperDecode, hyperEncode, hyperResolveModel, type HyperEffort, type HyperModel, type HyperModelGroup } from '@shared/HyperModels';
import { useTr } from '@/i18n';
import { useHomeStore } from '@/features/home/home-store';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from './ui/select';
import { hyperFavoriteKey, hyperModelName, hyperModelVendor, hyperPickerEntries, hyperPickerSections, hyperSearchEntries, hyperVendorLabels,
  type HyperModelVendor, type HyperPickerEntry, type HyperPickerSection } from './HyperModelCatalog';
import { HyperModelLogo } from './HyperModelLogos';
import './HyperModelPicker.css';

export const hyperModelsChanged = 'hyper-models-changed';

export function useHyperCatalog(enabled = true) {
  return useHyperCatalogState(enabled).catalog;
}

// Apps can start with the saved registry, including LAN models, without contacting every provider.
// A user-requested refresh uses the same discovery path as the other model pickers.
export function useHyperCatalogState(enabled = true, autoDiscover = true) {
  const [catalog, setCatalog] = useState<HyperModelGroup[]>();
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    setFailed(false);
    setRefreshing(false);
    if (!enabled) return setCatalog(undefined);
    let generation = 0;
    const reload = async (discover: boolean) => {
      const current = ++generation;
      const api = window.hypertask?.aiEndpoint;
      // An older bridge can supply a primary model list without implementing the catalog.
      // Keep that list usable. A successful, empty catalog still means no configured models.
      if (!api?.catalog) { setCatalog(undefined); setFailed(true); return; }
      setRefreshing(discover);
      setFailed(false);
      try {
        const result = await api.catalog();
        if (current !== generation) return;
        if (!result.ok) throw new Error();
        setCatalog(result.value);
        if (!discover || !result.value.length) return;
        const fresh = await api.catalog(true).catch(() => undefined);
        if (current !== generation) return;
        if (fresh?.ok) setCatalog(fresh.value);
        else setFailed(true);
      } catch {
        if (current === generation) { setCatalog([]); setFailed(true); }
      } finally { if (current === generation) setRefreshing(false); }
    };
    const load = () => { void reload(autoDiscover); };
    refresh.current = () => { void reload(true); };
    load();
    window.addEventListener(hyperModelsChanged, load);
    return () => {
      generation++;
      refresh.current = () => {};
      window.removeEventListener(hyperModelsChanged, load);
    };
  }, [enabled, autoDiscover]);
  return { catalog: enabled ? catalog : emptyCatalog, refresh: () => refresh.current(), refreshing, failed };
}

const emptyCatalog: HyperModelGroup[] = [];

export function HyperModelBadges({ model, compact }: { model: HyperModel; compact?: boolean }) {
  const { tr } = useTr();
  const badges = [
    { icon: Brain, key: 'thinking', show: model.efforts?.length },
    { icon: Zap, key: 'fast', show: model.fast },
    { icon: Image, key: 'images', show: model.images },
    { icon: Wrench, key: 'tools', show: model.tools },
  ];
  return <span className="hyper-model-badges">{badges.map(({ icon: Icon, key, show }) => {
    const label = tr('hyperSettings.models.' + key);
    const detail = key === 'thinking' ? model.efforts?.map(level => tr('hyperSettings.models.' + level)).join(' · ') : label;
    return show ? <span key={key} title={detail}><Icon aria-hidden="true" size={13} />
      <span className={compact ? 'sr-only' : undefined}>{label}</span></span> : null;
  })}</span>;
}

// Favorites are per signed-in user and shared by every picker in the window.
const favoritesEvent = 'hyper-model-favorites';
const favoriteShortcut = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘D' : 'Ctrl+D';
const favoritesKey = (user: string) => 'hypertask.hyperModels.favorites.v1.' + user;
const favoriteSnapshots = new Map<string, { raw: string | null; value: ReadonlySet<string> }>();
function readFavorites(key: string): ReadonlySet<string> {
  let raw: string | null = null;
  try { raw = localStorage.getItem(key); } catch { /* Storage may be disabled. */ }
  const cached = favoriteSnapshots.get(key);
  if (cached && cached.raw === raw) return cached.value;
  let value: ReadonlySet<string> = new Set();
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    if (Array.isArray(parsed)) value = new Set(parsed.filter((item): item is string => typeof item === 'string').slice(0, 200));
  } catch { /* Ignore a damaged list. */ }
  favoriteSnapshots.set(key, { raw, value });
  return value;
}
function useHyperModelFavorites() {
  const user = useHomeStore(state => state.user?.id);
  const key = favoritesKey(String(user ?? 'local'));
  const subscribe = (listener: () => void) => {
    window.addEventListener(favoritesEvent, listener);
    window.addEventListener('storage', listener);
    return () => { window.removeEventListener(favoritesEvent, listener); window.removeEventListener('storage', listener); };
  };
  const stored = useSyncExternalStore(subscribe, () => readFavorites(key), () => readFavorites(key));
  // Compared by alias identity, so a star survives the row switching between dot and dash spellings.
  const favorites = useMemo(() => new Set([...stored].map(hyperFavoriteKey)), [stored]);
  /** Stars or unstars the entry's model under any spelling; returns whether it is now a favorite. */
  const toggle = (entry: HyperPickerEntry) => {
    const list = [...readFavorites(key)];
    const kept = list.filter(item => hyperFavoriteKey(item) !== entry.favorite);
    const added = kept.length === list.length;
    try { localStorage.setItem(key, JSON.stringify(added ? [...kept, entry.key] : kept)); } catch { /* Keep the current list. */ }
    window.dispatchEvent(new Event(favoritesEvent));
    return added;
  };
  return { favorites, toggle };
}

interface Props {
  model: string;
  onModel: (value: string) => void;
  models?: string[];
  groups?: HyperModelGroup[];
  label?: string;
  defaultLabel?: string;
  fallback?: string;
  modelRef?: RefObject<HTMLButtonElement | null>;
  disabled?: boolean;
}

export function HyperBotModelPicker(props: Props) {
  const catalog = useHyperCatalog();
  return <HyperModelPicker {...props} groups={catalog} />;
}

type Tab = 'all' | 'favorites' | string;
type Row =
  | { kind: 'header'; id: string; label: string; hint?: string; vendor?: HyperModelVendor | 'favorites' }
  | { kind: 'model'; id: string; entry: HyperPickerEntry; hint?: string }
  | { kind: 'older'; id: string; section: string; count: number; expanded: boolean }
  | { kind: 'default'; id: string }
  | { kind: 'missing'; id: string };

export function HyperModelPicker({ model, onModel, label, defaultLabel, fallback, modelRef, disabled, groups, models = [] }: Props) {
  const { tr } = useTr();
  const t = (key: string) => tr('hyperSettings.models.' + key);
  const listId = useId();
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<Tab>('all');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [highlight, setHighlight] = useState('');
  const remembered = useRef(new Map<string, HyperEffort | undefined>());
  const opening = useRef(false);
  const [announcement, setAnnouncement] = useState('');
  const { favorites, toggle: toggleFavorite } = useHyperModelFavorites();
  const isFavorite = (entry: HyperPickerEntry) => favorites.has(entry.favorite);
  const star = (entry: HyperPickerEntry) => {
    const added = toggleFavorite(entry);
    setAnnouncement(tr('hyperSettings.models.' + (added ? 'favoriteAdded' : 'favoriteRemoved'), { namedArgs: { name: entry.name } }));
  };

  const options: HyperModelGroup[] = groups ?? [{ id: 'primary', name: '', defaultModel: '', models: models.map(id => hyperResolveModel(id)) }];
  const explicit = model ? hyperDecode(model) : undefined;
  const choice = hyperDecode(model || fallback || '');
  const listed = options.find(g => g.id === choice.endpoint)?.models.find(m => m.id === choice.id);
  const current = listed?.hidden ? undefined : listed;
  const selectedKey = explicit ? hyperEncode({ endpoint: explicit.endpoint, id: explicit.id }) : '';
  const entries = hyperPickerEntries(options, selectedKey, t('primary'));
  const sections = hyperPickerSections(entries, t('otherModels'));
  const byKey = new Map(entries.map(entry => [entry.key, entry]));
  const selectedEntry = selectedKey ? byKey.get(selectedKey) : undefined;
  const fallbackChoice = fallback ? hyperDecode(fallback) : undefined;
  const fallbackKey = fallbackChoice && hyperEncode({ endpoint: fallbackChoice.endpoint, id: fallbackChoice.id });
  const defaultEntry = fallbackKey ? byKey.get(fallbackKey) ?? entries.find(e => e.endpoint === fallbackChoice?.endpoint && e.aliases.includes(fallbackChoice.id)) : undefined;
  const defaultName = defaultEntry?.name ?? (fallbackChoice && hyperModelName(fallbackChoice.id));
  const shownName = selectedEntry?.name ?? (explicit ? hyperModelName(explicit.id) : defaultName ?? defaultLabel ?? t('chooseModel'));
  const shownVendor = selectedEntry?.vendor ?? (explicit ? hyperModelVendor(explicit.id) : defaultEntry?.vendor ?? (fallbackChoice && hyperModelVendor(fallbackChoice.id)));
  const triggerTitle = explicit ? [selectedEntry?.endpointName, explicit.id].filter(Boolean).join(' · ')
    : [defaultLabel, defaultName].filter(Boolean).join(' · ');

  const tabs = [...new Map(sections.map(section => [section.tab, section])).values()];
  const showRail = tabs.length > 1;
  const searching = !!query.trim();
  const favoriteEntries = sections.flatMap(section => [...section.current, ...section.older]).filter(isFavorite);
  const matches = (text?: string) => !!text && text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());

  const rows: Row[] = [];
  // Row ids carry a kind prefix, so a model listed as "default" or "missing" never collides with the fixed rows.
  const header = (id: string, label: string, hint?: string, vendor?: HyperModelVendor | 'favorites') => rows.push({ kind: 'header', id: 'h:' + id, label, hint, vendor });
  const modelRow = (entry: HyperPickerEntry, hint?: string) => rows.push({ kind: 'model', id: 'm:' + entry.key, entry, hint });
  const sectionRows = (section: HyperPickerSection, skipFavorites: boolean) => {
    const keep = (entry: HyperPickerEntry) => !skipFavorites || !isFavorite(entry);
    const pinned = skipFavorites ? [] : [...section.current, ...section.older].filter(isFavorite);
    const current = section.current.filter(entry => keep(entry) && !pinned.includes(entry));
    const older = section.older.filter(entry => keep(entry) && !pinned.includes(entry));
    for (const entry of [...pinned, ...current]) modelRow(entry);
    if (!older.length) return;
    const isExpanded = expanded.has(section.id);
    rows.push({ kind: 'older', id: 'o:' + section.id, section: section.id, count: older.length, expanded: isExpanded });
    if (isExpanded) for (const entry of older) modelRow(entry);
  };
  const leading = () => {
    if (defaultLabel !== undefined && (!searching || matches(defaultLabel) || matches(defaultName))) rows.push({ kind: 'default', id: 'x:default' });
    if (explicit && !selectedEntry && (!searching || matches(explicit.id) || matches(shownName))) rows.push({ kind: 'missing', id: 'x:missing' });
  };
  const endpointHint = (entry: HyperPickerEntry) => new Set(entries.map(e => e.endpoint)).size > 1 ? entry.endpointName : undefined;
  if (searching) {
    leading();
    for (const entry of hyperSearchEntries(entries, query, favorites)) modelRow(entry, [endpointHint(entry), entry.legacy ? t('older') : ''].filter(Boolean).join(' · ') || undefined);
  } else if (tab === 'favorites') {
    for (const entry of favoriteEntries) modelRow(entry, endpointHint(entry));
  } else if (tab === 'all') {
    leading();
    if (favoriteEntries.length) {
      header('favorites', t('favorites'), undefined, 'favorites');
      for (const entry of favoriteEntries) modelRow(entry, endpointHint(entry));
    }
    for (const section of sections) {
      // A section whose models are all favorites has nothing left to show here.
      if (![...section.current, ...section.older].some(entry => !isFavorite(entry))) continue;
      if (sections.length > 1 || favoriteEntries.length) header(section.id, section.label, section.hint, section.vendor);
      sectionRows(section, true);
    }
  } else {
    const own = sections.filter(section => section.tab === tab);
    for (const section of own) {
      if (own.length > 1) header(section.id, section.hint ?? section.label);
      sectionRows(section, false);
    }
  }
  const active = rows.filter(row => row.kind !== 'header');
  const selectedRow = explicit ? (selectedEntry ? 'm:' + selectedKey : 'x:missing') : 'x:default';
  const highlighted = active.some(row => row.id === highlight) ? highlight : active.find(row => row.id === selectedRow)?.id ?? active[0]?.id ?? '';
  const optionId = (id: string) => listId + '-' + active.findIndex(row => row.id === id);

  useEffect(() => {
    if (!open || !highlighted) return;
    // The popup mounts a frame or two after opening; keep trying briefly.
    let frame = 0, tries = 0;
    const reveal = () => {
      const node = document.getElementById(optionId(highlighted));
      // Centre the current model when the list opens; keyboard moves only nudge it into view.
      if (node) { node.scrollIntoView?.({ block: opening.current ? 'center' : 'nearest' }); opening.current = false; }
      else if (++tries < 6) frame = requestAnimationFrame(reveal);
    };
    reveal();
    return () => cancelAnimationFrame(frame);
  }, [open, highlighted, tab, query, favorites]);

  const openPicker = (next: boolean) => {
    if (next) {
      setQuery(''); setTab('all'); setHighlight(selectedRow); setAnnouncement(''); opening.current = true;
      const section = selectedEntry?.legacy && !isFavorite(selectedEntry) ? sections.find(s => s.older.includes(selectedEntry)) : undefined;
      setExpanded(new Set(section ? [section.id] : []));
    }
    setOpen(next);
  };
  const choose = (key: string) => {
    setOpen(false);
    if (!key) return onModel('');
    const next = hyperDecode(key);
    const entry = byKey.get(key)?.model;
    if (explicit && explicit.endpoint === next.endpoint && explicit.id === next.id) return onModel(model);
    if (selectedKey) remembered.current.set(selectedKey, explicit?.effort);
    const effort = remembered.current.get(key);
    // An unchosen effort stays "Default", so the model decides.
    onModel(hyperEncode({ ...next, effort: effort && entry?.efforts?.includes(effort) ? effort : undefined }));
  };
  const activate = (row: Row | undefined) => {
    if (!row) return;
    if (row.kind === 'older') {
      const next = new Set(expanded);
      if (!next.delete(row.section)) next.add(row.section);
      setExpanded(next);
    } else if (row.kind === 'default') choose('');
    else if (row.kind === 'missing') choose(selectedKey);
    else if (row.kind === 'model') choose(row.entry.key);
  };
  const move = (step: number, edge?: 'first' | 'last') => {
    if (!active.length) return;
    const index = active.findIndex(row => row.id === highlighted);
    const next = edge === 'first' ? 0 : edge === 'last' ? active.length - 1 : (index + step + active.length) % active.length;
    setHighlight(active[next].id);
  };
  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    // Ctrl+D (Cmd+D on macOS) stars the highlighted model, as the row's star button does.
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'd') {
      event.preventDefault();
      event.stopPropagation();
      const row = active.find(item => item.id === highlighted);
      if (row?.kind === 'model') star(row.entry);
      return;
    }
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(1), ArrowUp: () => move(-1), PageDown: () => move(8), PageUp: () => move(-8),
      Enter: () => activate(active.find(row => row.id === highlighted)),
      Escape: () => setOpen(false),
      ...(!query && { Home: () => move(0, 'first'), End: () => move(0, 'last') }),
    };
    const action = Object.hasOwn(keys, event.key) ? keys[event.key] : undefined;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  };
  const pickTab = (next: Tab) => {
    setTab(next); setQuery(''); setHighlight('');
    requestAnimationFrame(() => search.current?.focus({ preventScroll: true }));
  };
  const railTabs: { id: Tab; label: string; vendor: HyperModelVendor | 'all' | 'favorites' }[] = [
    { id: 'all', label: t('allModels'), vendor: 'all' },
    { id: 'favorites', label: t('favorites'), vendor: 'favorites' },
    ...tabs.map(section => ({ id: section.tab, label: section.vendor === 'other' ? section.label : hyperVendorLabels[section.vendor as keyof typeof hyperVendorLabels], vendor: section.vendor })),
  ];
  const onRailKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      search.current?.focus(); // Typing anywhere in the picker searches.
    }
  };

  const renderRow = (row: Row) => {
    if (row.kind === 'header') return <div key={row.id} className="hyper-model-heading" role="presentation">
      <bdi>{row.label}</bdi>{row.hint && <span><bdi>{row.hint}</bdi></span>}
    </div>;
    const isHighlighted = row.id === highlighted;
    const common = {
      key: row.id, id: optionId(row.id), role: 'option' as const, 'data-highlighted': isHighlighted || undefined,
      onMouseMove: () => { if (!isHighlighted) setHighlight(row.id); },
      onMouseDown: (event: MouseEvent) => event.preventDefault(),
      onClick: () => activate(row),
    };
    if (row.kind === 'older') return <div {...common} className="hyper-model-row hyper-model-older" aria-expanded={row.expanded} aria-selected={false}>
      <ChevronDown aria-hidden="true" className="hyper-model-older-chevron" data-expanded={row.expanded || undefined} />
      <span className="hyper-model-name">{t(row.expanded ? 'hideOlder' : 'older')}</span>
      <span className="hyper-model-count">{row.count}</span>
    </div>;
    const isSelected = row.id === selectedRow;
    if (row.kind === 'default' || row.kind === 'missing') {
      const vendor = row.kind === 'default' ? defaultEntry?.vendor ?? (fallbackChoice ? hyperModelVendor(fallbackChoice.id) : undefined) : explicit && hyperModelVendor(explicit.id);
      return <div {...common} className="hyper-model-row" aria-selected={isSelected} title={row.kind === 'default' ? fallbackChoice?.id : explicit?.id}>
        <span className="hyper-model-row-logo">{vendor && <HyperModelLogo vendor={vendor} />}</span>
        <span className="hyper-model-name"><bdi>{row.kind === 'default' ? defaultLabel : shownName}</bdi></span>
        {isSelected && <Check aria-hidden="true" className="hyper-model-check" />}
        {row.kind === 'default' && defaultName && <span className="hyper-model-hint"><bdi>{defaultName}</bdi></span>}
      </div>;
    }
    const favorite = isFavorite(row.entry);
    const favoriteLabel = t(favorite ? 'removeFavorite' : 'addFavorite');
    const entry = row.entry;
    return <div {...common} className="hyper-model-row" aria-selected={isSelected} title={row.entry.id}>
      <span className="hyper-model-row-logo"><HyperModelLogo vendor={row.entry.vendor} /></span>
      <span className="hyper-model-name"><bdi>{row.entry.name}</bdi></span>
      {isSelected && <Check aria-hidden="true" className="hyper-model-check" />}
      {row.hint && <span className="hyper-model-hint"><bdi>{row.hint}</bdi></span>}
      <button type="button" tabIndex={-1} className="hyper-model-star" data-favorite={favorite || undefined}
        aria-label={favoriteLabel} title={favoriteLabel + ' (' + favoriteShortcut + ')'}
        onMouseDown={event => { event.preventDefault(); event.stopPropagation(); }}
        onClick={event => { event.stopPropagation(); star(entry); }}>
        <Star aria-hidden="true" />
      </button>
    </div>;
  };

  // Both controls read the effective choice: the explicit pick, else the inherited one.
  const effort = choice.effort && current?.efforts?.includes(choice.effort) ? choice.effort : undefined;
  const fast = !!current?.fast && !!choice.fast;
  return <div className="hyper-model-picker">
    <Popover open={open} onOpenChange={openPicker} modal={false}>
      <PopoverTrigger ref={modelRef} disabled={disabled} className="hyper-model-trigger" aria-label={label ?? tr('hyperBots.composer.messageModel')} title={triggerTitle}>
        {shownVendor && <HyperModelLogo vendor={shownVendor} size={14} />}
        <span className="hyper-model-trigger-name" dir="auto">{shownName}</span>
        <ChevronDown aria-hidden="true" className="hyper-model-trigger-chevron" />
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={8} initialFocus={search} className="hyper-model-popover">
        <div className="hyper-model-body">
          {showRail && <div className="hyper-model-rail" role="toolbar" aria-orientation="vertical" aria-label={t('providers')} onKeyDown={onRailKey}>
            {railTabs.map((item, index) => <div key={item.id} className="contents">
              <button type="button" className="hyper-model-rail-button" aria-pressed={!searching && tab === item.id}
                aria-label={item.label} title={item.label} onClick={() => pickTab(item.id)}>
                <HyperModelLogo vendor={item.vendor} size={18} />
              </button>
              {index === 1 && <span className="hyper-model-rail-divider" aria-hidden="true" />}
            </div>)}
          </div>}
          <div className="hyper-model-main">
            <label className="hyper-model-search">
              <Search aria-hidden="true" />
              <input ref={search} value={query} placeholder={t('searchModels')} aria-label={t('searchModels')} autoComplete="off" spellCheck={false}
                role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-keyshortcuts="Control+D Meta+D"
                aria-activedescendant={highlighted ? optionId(highlighted) : undefined}
                onChange={event => { setQuery(event.target.value); setHighlight(''); }} onKeyDown={onSearchKey} />
            </label>
            <div ref={list} id={listId} className="hyper-model-list" role="listbox" aria-label={label ?? t('models')}>
              {rows.map(renderRow)}
              {!active.length && <p className="hyper-model-empty" role="status">{t(!searching && tab === 'favorites' ? 'noFavorites' : 'noMatches')}</p>}
            </div>
            <p className="hyper-model-announce sr-only" role="status" aria-live="polite">{announcement}</p>
          </div>
        </div>
      </PopoverContent>
    </Popover>
    {!!current?.efforts?.length && <HyperEffortControl model={current} effort={effort} disabled={disabled}
      onEffort={next => {
        if (selectedKey) remembered.current.set(selectedKey, next);
        onModel(hyperEncode({ ...choice, effort: next, fast }));
      }} />}
    {current?.fast && <button type="button" className="hyper-model-fast" aria-label={t('fast')} title={t('fast')} aria-pressed={fast} disabled={disabled}
      onClick={() => onModel(hyperEncode({ ...choice, effort, fast: !fast }))}><Zap aria-hidden="true" /></button>}
  </div>;
}

/** The selected model's reasoning levels, after T3 Code's ComposerModelEffort. Unset reads "Default". */
function HyperEffortControl({ model, effort, disabled, onEffort }: { model: HyperModel; effort?: HyperEffort; disabled?: boolean; onEffort: (effort?: HyperEffort) => void }) {
  const { tr } = useTr();
  const t = (key: string) => tr('hyperSettings.models.' + key);
  const levels = model.efforts ?? [];
  const shown = effort ?? model.defaultEffort;
  const word = effort ? t(effort) : t('defaultEffort');
  return <Select value={effort ?? ''} onValueChange={next => { if (next !== null) onEffort(levels.find(level => level === next)); }} modal={false} disabled={disabled}>
    <SelectTrigger type="button" size="sm" className="hyper-effort-trigger" aria-label={t('effort')}
      title={t('effort') + ' · ' + word + (!effort && model.defaultEffort ? ' (' + t(model.defaultEffort) + ')' : '')}>
      <HyperEffortGlyph effort={shown} levels={levels} muted={!effort} /><SelectValue>{word}</SelectValue>
    </SelectTrigger>
    <SelectContent side="top" align="end" alignItemWithTrigger={false} className="hyper-effort-menu">
      <SelectGroup>
        <SelectLabel>{t('effort')}</SelectLabel>
        <SelectItem value="" label={t('defaultEffort')}>
          <HyperEffortGlyph effort={model.defaultEffort} levels={levels} muted />{t('defaultEffort')}
          {model.defaultEffort && <span className="hyper-effort-hint">{t(model.defaultEffort)}</span>}
        </SelectItem>
        {levels.map(level => <SelectItem key={level} value={level} label={t(level)}>
          <HyperEffortGlyph effort={level} levels={levels} />{t(level)}
        </SelectItem>)}
      </SelectGroup>
    </SelectContent>
  </Select>;
}

/**
 * Rising bars on whole pixels, one per level of this model (an off level fills none), after
 * T3 Code's EffortGlyph. Colour follows the text.
 */
export function HyperEffortGlyph({ effort, levels, muted }: { effort?: HyperEffort; levels?: readonly HyperEffort[]; muted?: boolean }) {
  const scale = (levels?.length ? levels : ['low', 'medium', 'high', 'xhigh', 'max'] as HyperEffort[]).filter(level => level !== 'none');
  const count = Math.max(scale.length, 2);
  const filled = effort && effort !== 'none' ? scale.indexOf(effort) + 1 : 0;
  const height = 14, maxBar = 12;
  const step = Math.max(1, Math.round(maxBar / 2 / (count - 1)));
  const width = count * 4 - 2;
  return <svg aria-hidden="true" className="hyper-effort-glyph" data-muted={muted || undefined} width={width} height={height}
    viewBox={`0 0 ${width} ${height}`} style={{ width, height }}>
    {Array.from({ length: count }, (_, index) => {
      const bar = maxBar - (count - 1 - index) * step;
      return <rect key={index} x={index * 4} y={maxBar - bar} width="2" height={bar} fill="currentColor" opacity={index < filled ? 1 : .32} />;
    })}
  </svg>;
}
