// Presentation-only model catalogue for HyperModelPicker. IDs stay exactly as the endpoint lists them;
// this module only decides names, grouping, order and which aliases are shown.
import { hyperDecode, hyperEncode, type HyperModel, type HyperModelGroup } from '@shared/HyperModels';

export type HyperModelVendor = 'openai' | 'anthropic' | 'microsoft' | 'google' | 'other';
export const hyperModelVendors: readonly HyperModelVendor[] = ['openai', 'anthropic', 'microsoft', 'google', 'other'];
export const hyperVendorLabels: Record<Exclude<HyperModelVendor, 'other'>, string> = {
  openai: 'OpenAI', anthropic: 'Anthropic', microsoft: 'Microsoft', google: 'Google',
};

/** IDs whose names can't be derived from their parts. */
const overrides = new Map([
  ['gpt-4-o-preview', 'GPT-4o (preview)'],
  ['chatgpt-4o-latest', 'ChatGPT-4o'],
]);

const bare = (id: string) => id.replace(/^[^/]+\//, '').toLowerCase();

export function hyperModelVendor(id: string): HyperModelVendor {
  const name = bare(id);
  if (name.startsWith('claude-')) return 'anthropic';
  if (name.startsWith('mai-') || name.startsWith('phi-')) return 'microsoft';
  if (/^(gpt-|chatgpt-|codex-|o\d(?:-|$))/.test(name)) return 'openai';
  if (/^(gemini|gemma)-/.test(name)) return 'google';
  return 'other';
}

type Parts = { base: string; snapshot?: string; preview: boolean };

/** Splits release qualifiers: -preview, -YYYY-MM-DD, -YYYYMMDD and OpenAI's -MMDD snapshots. */
function hyperModelParts(id: string): Parts {
  let base = bare(id);
  let preview = false;
  let snapshot: string | undefined;
  const dropPreview = () => { if (base.endsWith('-preview')) { preview = true; base = base.slice(0, -8); } };
  dropPreview();
  const date = /-(\d{4})-(\d{2})-(\d{2})$/.exec(base) ?? /-(20\d{2})(\d{2})(\d{2})$/.exec(base);
  // OpenAI-only MMDD snapshots (gpt-4-0613); other vendors use 4-digit suffixes for context sizes.
  const short = date || !base.startsWith('gpt-') ? null : /-(\d{4})$/.exec(base);
  if (date) { snapshot = `${date[1]}-${date[2]}-${date[3]}`; base = base.slice(0, date.index); }
  else if (short) { snapshot = short[1]; base = base.slice(0, short.index); }
  dropPreview();
  return { base, snapshot, preview };
}

const word = (text: string) => /^\d/.test(text) ? text : text.length <= 2 ? text.toUpperCase() : text[0].toUpperCase() + text.slice(1);
// OpenAI writes size tiers in lower case ("GPT-4o mini").
const gptWord = (text: string) => ['mini', 'nano'].includes(text) ? text : word(text);

function hyperFamilyName(base: string): string | undefined {
  let match = /^gpt-(\d+(?:\.\d+)?)(o?)(?:-(.+))?$/.exec(base);
  if (match) {
    const variants = match[3]?.split('-') ?? [];
    const omni = match[2] || (variants[0] === 'o' ? 'o' : '');
    if (variants[0] === 'o') variants.shift();
    return ['GPT-' + match[1] + omni, ...variants.map(gptWord)].join(' ');
  }
  if (/^o\d(?:-[a-z]+)*$/.test(base)) return base;
  match = /^claude-([a-z]+)-(\d+)(?:[-.](\d))?(?:-(.+))?$/.exec(base);
  if (match) return ['Claude', word(match[1]), match[2] + (match[3] ? '.' + match[3] : ''), ...(match[4]?.split('-').map(word) ?? [])].join(' ');
  match = /^claude-(\d)(?:[-.](\d))?-([a-z]+)$/.exec(base);
  if (match) return `Claude ${match[1]}${match[2] ? '.' + match[2] : ''} ${word(match[3])}`;
  match = /^mai-(.+)$/.exec(base);
  if (match) return ['MAI', ...match[1].split('-').map(word)].join(' ');
  match = /^(gemini|gemma)-(\d+(?:\.\d+)?)(?:-(.+))?$/.exec(base);
  if (match) return [word(match[1]), match[2], ...(match[3]?.split('-').map(word) ?? [])].join(' ');
}

/** Human name for a model ID. Unknown IDs keep their raw spelling. */
export function hyperModelName(id: string): string {
  const known = overrides.get(bare(id));
  if (known) return known;
  const { base, snapshot, preview } = hyperModelParts(id);
  const family = hyperFamilyName(base);
  if (!family) return id;
  const qualifiers = [preview && 'preview', snapshot].filter(Boolean);
  return qualifiers.length ? `${family} (${qualifiers.join(', ')})` : family;
}

/** Numeric version used to order models newest first; empty when the ID carries none. */
export function hyperModelVersion(id: string): number[] {
  const { base } = hyperModelParts(id);
  // GPT-4o sits between GPT-4 and GPT-4.1.
  const omni = /^gpt-(\d+)(?:-?o)(?:-|$)/.exec(base);
  if (omni) return [Number(omni[1]), .5];
  const match = /^gpt-(\d+)(?:\.(\d+))?/.exec(base) ?? /^o(\d)/.exec(base)
    ?? /^claude-[a-z]+-(\d+)(?:[-.](\d)(?!\d))?/.exec(base) ?? /^claude-(\d)(?:[-.](\d))?-/.exec(base)
    ?? /^mai-[a-z-]*?(\d+)(?:\.(\d+))?/.exec(base) ?? /^(?:gemini|gemma)-(\d+)(?:\.(\d+))?/.exec(base);
  return match ? [Number(match[1]), Number(match[2] ?? 0)] : [];
}

/**
 * Only the version separator in known Claude aliases varies (claude-opus-5.5 vs claude-opus-5-5).
 * Namespaces, deployment suffixes and other providers' IDs stay literal.
 */
function hyperAliasId(id: string) {
  const start = id.lastIndexOf('/') + 1;
  const model = id.slice(start);
  const alias = model.replace(/^(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)(?=-|$)/i, '$1-$2')
    .replace(/^(claude-\d+)\.(\d+)(?=-(?:opus|sonnet|haiku)(?:-|$))/i, '$1-$2');
  return id.slice(0, start) + alias;
}

/**
 * Stable favorite identity for an encoded selection: endpoint plus alias spelling, without effort
 * or Fast. Every spelling of one model shares it; requests still use the exact listed ID.
 */
export function hyperFavoriteKey(key: string) {
  const { endpoint, id } = hyperDecode(key);
  return hyperEncode({ endpoint, id: hyperAliasId(id) });
}

export type HyperPickerEntry = {
  /** Encoded endpoint and ID: the value the picker sends. */
  key: string; endpoint: string; endpointName: string; id: string; name: string;
  /** Favorite identity shared by this model's alias spellings. */
  favorite: string;
  vendor: HyperModelVendor; legacy: boolean; aliases: string[]; model: HyperModel;
};

export type HyperPickerSection = {
  /** One endpoint and vendor. */
  id: string;
  /** Tab that owns this section: a vendor, or `endpoint:<id>` for unrecognised models. */
  tab: string; label: string; hint?: string; vendor: HyperModelVendor;
  current: HyperPickerEntry[]; older: HyperPickerEntry[];
};

const compareVersions = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const delta = (b[i] ?? -1) - (a[i] ?? -1);
    if (delta) return delta;
  }
  return 0;
};
const claudeTier = (id: string) => ['opus', 'sonnet', 'haiku'].findIndex(tier => bare(id).startsWith('claude-' + tier));
const family = (base: string) => base.replace(/^gpt-(\d+)-o(?=-|$)/, 'gpt-$1o');
const release = ({ snapshot, preview }: Parts) => preview ? 2 : snapshot ? 1 : 0;
/**
 * Newest first; within a version Opus › Sonnet › Haiku and the base model before its variants.
 * Each model leads its own snapshots (newest first) and previews.
 */
export function hyperCompareEntries(a: HyperPickerEntry, b: HyperPickerEntry) {
  const [pa, pb] = [hyperModelParts(a.id), hyperModelParts(b.id)];
  const [fa, fb] = [family(pa.base), family(pb.base)];
  return compareVersions(hyperModelVersion(a.id), hyperModelVersion(b.id))
    || claudeTier(a.id) - claudeTier(b.id)
    || fa.split('-').length - fb.split('-').length
    || (fa === fb ? 0 : a.name.localeCompare(b.name, 'en', { numeric: true }))
    || release(pa) - release(pb)
    || (pb.snapshot ?? '').localeCompare(pa.snapshot ?? '')
    || a.name.localeCompare(b.name, 'en', { numeric: true });
}

/**
 * Flattens endpoint groups into picker entries. Dot/dash aliases of one model on one endpoint
 * collapse to one row: the selected ID, else the dotted spelling, else the first listed.
 * Hidden models stay out unless they are the current selection.
 */
export function hyperPickerEntries(groups: HyperModelGroup[], selected?: string, primaryName = 'Primary'): HyperPickerEntry[] {
  const entries: HyperPickerEntry[] = [];
  const byAlias = new Map<string, HyperPickerEntry>();
  for (const group of groups) {
    for (const model of group.models) {
      const key = hyperEncode({ endpoint: group.id, id: model.id });
      if (model.hidden && key !== selected) continue;
      const favorite = hyperEncode({ endpoint: group.id, id: hyperAliasId(model.id) });
      const existing = byAlias.get(favorite);
      const entry: HyperPickerEntry = {
        key, favorite, endpoint: group.id, endpointName: group.name || primaryName, id: model.id,
        name: model.name || hyperModelName(model.id), vendor: hyperModelVendor(model.id), legacy: false,
        aliases: existing ? [...existing.aliases, existing.id] : [], model,
      };
      if (!existing) { byAlias.set(favorite, entry); entries.push(entry); continue; }
      const prefer = key === selected || (existing.key !== selected && key !== favorite);
      if (prefer) { entries[entries.indexOf(existing)] = entry; byAlias.set(favorite, entry); }
      else existing.aliases.push(model.id);
    }
  }
  return hyperMarkLegacy(entries);
}

/**
 * Older models: dated or numbered snapshots, previews, GPT-3.5, and any recognised family more than
 * one major version behind the newest model of its vendor on the same endpoint.
 */
function hyperMarkLegacy(entries: HyperPickerEntry[]) {
  const newest = new Map<string, number>();
  for (const entry of entries) {
    const major = hyperModelVersion(entry.id)[0];
    if (entry.vendor === 'other' || major === undefined) continue;
    const scope = entry.endpoint + entry.vendor;
    newest.set(scope, Math.max(newest.get(scope) ?? 0, major));
  }
  for (const entry of entries) {
    const { snapshot, preview } = hyperModelParts(entry.id);
    const major = hyperModelVersion(entry.id)[0];
    const latest = newest.get(entry.endpoint + entry.vendor);
    entry.legacy = !entry.model.custom && (!!snapshot || preview || /^gpt-3\.5/.test(bare(entry.id))
      || (latest !== undefined && major !== undefined && major < latest - 1));
  }
  return entries;
}

export function hyperPickerSections(entries: HyperPickerEntry[], otherLabel = 'Other models'): HyperPickerSection[] {
  const endpoints = new Set(entries.map(entry => entry.endpoint));
  const sections = new Map<string, HyperPickerSection>();
  for (const entry of entries) {
    const id = entry.endpoint + '\n' + entry.vendor;
    let section = sections.get(id);
    if (!section) {
      const known = entry.vendor !== 'other';
      section = {
        id,
        tab: known ? entry.vendor : 'endpoint:' + entry.endpoint, vendor: entry.vendor,
        label: known ? hyperVendorLabels[entry.vendor as keyof typeof hyperVendorLabels] : endpoints.size > 1 || entry.endpoint !== 'primary' ? entry.endpointName : otherLabel,
        hint: known && (endpoints.size > 1 || entry.endpoint !== 'primary') ? entry.endpointName : undefined,
        current: [], older: [],
      };
      sections.set(id, section);
    }
    (entry.legacy ? section.older : section.current).push(entry);
  }
  const endpointOrder = [...endpoints];
  return [...sections.values()].map(section => ({
    ...section, current: section.current.sort(hyperCompareEntries), older: section.older.sort(hyperCompareEntries),
  })).sort((a, b) => hyperModelVendors.indexOf(a.vendor) - hyperModelVendors.indexOf(b.vendor)
    || endpointOrder.indexOf(a.current[0]?.endpoint ?? a.older[0].endpoint) - endpointOrder.indexOf(b.current[0]?.endpoint ?? b.older[0].endpoint));
}

/** Search across names, IDs, aliases, vendors and endpoints, older models included. */
export function hyperSearchEntries(entries: HyperPickerEntry[], query: string, favorites: ReadonlySet<string> = new Set()) {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return entries;
  const starred = new Set([...favorites].map(hyperFavoriteKey));
  const score = (entry: HyperPickerEntry) => {
    const name = entry.name.toLocaleLowerCase();
    if (name.startsWith(needle)) return 0;
    if (name.split(/[\s(]+/).some(part => part.startsWith(needle))) return 1;
    if (name.includes(needle)) return 2;
    if ([entry.id, ...entry.aliases].some(id => id.toLowerCase().includes(needle))) return 3;
    const vendor = entry.vendor === 'other' ? '' : hyperVendorLabels[entry.vendor];
    return [vendor, entry.endpointName].some(text => text.toLocaleLowerCase().includes(needle)) ? 4 : -1;
  };
  return entries.map(entry => ({ entry, rank: score(entry) })).filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank || Number(starred.has(b.entry.favorite)) - Number(starred.has(a.entry.favorite))
      || Number(a.entry.legacy) - Number(b.entry.legacy) || hyperCompareEntries(a.entry, b.entry))
    .map(({ entry }) => entry);
}
