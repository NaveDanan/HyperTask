import type {
  HyperAssistantPerson,
  HyperAssistantPersonSlot,
} from '@shared/HyperAssistant';
import {
  hyperLevenshtein,
  hyperNormalizeBotToken,
  hyperPhoneticFold,
  hyperStripDiacritics,
  hyperStripHebrewPrefixes,
} from '@shared/HyperBotResolver';
import type { HyperOutlookBridge } from './HyperOutlookBridge';
import { HYPER_HEBREW_LETTER, hyperHebrewNameCombinations, hyperHebrewNameSpellings } from './HyperHebrewNames';
import { hyperVoiceNameAliasKey, type HyperVoiceNameAlias } from '@shared/HyperVoiceNameAliases';

// Bilingual (English + Hebrew) employee directory & Outlook people resolver.
// Wraps HyperOutlookBridge's `people.search` / `people.lookup` with Hebrew preposition
// stripping, multi-token fallback for STT typos, and fuzzy/phonetic candidate ranking.

export type HyperPeopleBridge = Pick<HyperOutlookBridge, 'request'>;

export interface HyperRankedPerson {
  person: HyperAssistantPerson;
  score: number;
  exact: boolean;
  transliterated: boolean;
}

const EMAIL_RE = /^[^\s@<>()[\]\\]+@[^\s@<>()[\]\\]+\.[^\s@<>()[\]\\]+$/u;
const EXPLICIT_PREFIX_RE = /^(?:(?:את|אל|עם|עבור|בשביל|ל|מ|ב)\s+|[למבהושכ][-–—])/u;
const HEBREW_CHAR = /[\u0590-\u05FF]/;
const MISS_TTL_MS = 5 * 60_000;
export const HYPER_PERSON_NAME_WORD_LIMIT = 5;
export const HYPER_PERSON_SEARCH_BUDGET_MS = 4000;
const VOICE_DIRECTORY_BUDGET_CAP_MS = 10_000;

/** Up to six queries. For long names swap given/family groups at each possible boundary. */
export function hyperPersonNameOrders(query: string): string[] {
  const words = query.split(/\s+/u);
  if (words.length < 2 || words.length > HYPER_PERSON_NAME_WORD_LIMIT) return [query];

  const orders = new Set<string>();
  if (words.length > 3) {
    for (let i = 0; i < words.length; i++) orders.add([...words.slice(i), ...words.slice(0, i)].join(' '));
    return [...orders];
  }
  for (const [index, first] of words.entries()) {
    const rest = words.filter((_, position) => position !== index);
    orders.add([first, ...rest].join(' '));
    if (rest.length === 2) orders.add([first, ...rest.reverse()].join(' '));
  }
  return [...orders];
}

/** A spoken comma can separate a surname from a given name. Require complete display-name
 * tokens, in either order, not approximate spelling, a prefix hit or an address fragment. */
export function hyperMatchesNamePair(left: string, right: string, person: HyperAssistantPerson): boolean {
  const words = hyperNormalizeBotToken(person.name).split(' ');
  if (words.length !== 2) return false;
  const matches = (word: string, target: string) => word === target || hyperHebrewNameSpellings(word).includes(target);
  return (matches(left, words[0]!) && matches(right, words[1]!)) || (matches(left, words[1]!) && matches(right, words[0]!));
}

/** Cleans a raw extracted person name into a lookup query while stripping explicit prepositions. */
export function hyperCleanPersonQuery(raw: string): string {
  let q = hyperStripDiacritics(raw.replace(/(?<=[א-ת])[-־–—](?=[א-ת])/gu, ' '))
    .trim()
    .replace(/^@+/, '')
    .replace(/^[\s,.;:!?'"()[\]{}<>–—-]+|[\s,.;:!?'"()[\]{}<>–—-]+$/g, '')
    .replace(/^@+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Strip explicit standalone Hebrew/English prepositions or hyphenated Hebrew prefixes (e.g. "ל-Aaron", "את ישראל")
  q = q.replace(EXPLICIT_PREFIX_RE, '').replace(/^(?:with|to|for|from|cc)\s+/iu, '').trim();
  return q;
}

/**
 * Generates ordered search queries to try against AD / Outlook directory:
 * 1. Exact cleaned query (e.g. "לישראל ישראלי" or "משה כהן")
 * 2. Hebrew proclitic-stripped first-word variant (e.g. "ישראל ישראלי") for attached ל/מ/ב/ו/ה/ש
 * Note: callers try #1 first so real names starting with מ/ל/ש (e.g. "משה", "ליאור", "שירה") match directly.
 */
export function hyperPersonQueryVariants(raw: string): string[] {
  const base = hyperCleanPersonQuery(raw);
  if (!base) return [];
  const out = new Set<string>([base]);
  const words = base.split(/\s+/u).filter(Boolean);
  if (words.length >= 1 && HEBREW_CHAR.test(words[0]!)) {
    for (const variant of hyperStripHebrewPrefixes(words[0]!)) {
      if (variant !== words[0] && variant.length >= 2) {
        out.add([variant, ...words.slice(1)].join(' '));
      }
    }
  }
  return [...out];
}

function tokenSimilarity(qToken: string, tToken: string): { score: number; exact: boolean } {
  if (!qToken || !tToken) return { score: 0, exact: false };
  if (qToken === tToken) return { score: 1, exact: true };

  // Prefix match (e.g. "mitchel" vs "mitchell" or "dan" vs "danan")
  const shorter = qToken.length <= tToken.length ? qToken : tToken;
  const longer = qToken.length <= tToken.length ? tToken : qToken;
  if (shorter.length >= 3 && longer.startsWith(shorter)) {
    const ratio = shorter.length / longer.length;
    if (ratio >= 0.75) return { score: 0.94, exact: false };
    return { score: 0.78 + ratio * 0.14, exact: false };
  }

  const qFold = hyperPhoneticFold(qToken);
  const tFold = hyperPhoneticFold(tToken);
  if (qFold && qFold === tFold) return { score: 0.96, exact: false };

  // Avoid cross-script edit distance comparisons
  if (HEBREW_CHAR.test(qToken) !== HEBREW_CHAR.test(tToken)) return { score: 0, exact: false };

  const maxLen = Math.max(qToken.length, tToken.length);
  const dist = hyperLevenshtein(qToken, tToken);
  const fDist = qFold && tFold ? hyperLevenshtein(qFold, tFold) : dist;
  const bestDist = Math.min(dist, fDist);
  const maxAllowed = maxLen >= 7 ? 2 : maxLen >= 3 ? 1 : 0;
  if (bestDist <= maxAllowed) {
    const sim = 1 - bestDist / maxLen;
    return { score: Math.max(0.65, 0.93 * sim), exact: false };
  }
  return { score: 0, exact: false };
}

/** Scores a candidate `HyperAssistantPerson` against a normalized query (or its Hebrew-prefix-stripped variant). */
export function scorePersonAgainstQuery(rawQuery: string, person: HyperAssistantPerson): { score: number; exact: boolean } {
  const { score, exact } = scorePersonAgainstVariants(hyperPersonQueryVariants(rawQuery), person);
  return { score, exact };
}

function scorePersonAgainstVariants(variants: readonly string[], person: HyperAssistantPerson) {
  const emailLower = person.email.trim().toLowerCase();
  const emailLocal = emailLower.split('@')[0] ?? '';
  const nameNorm = hyperNormalizeBotToken(person.name.replace(/־/g, ' '));
  const nameTokens = nameNorm.split(' ').filter(Boolean);
  const localTokens = emailLocal.split(/[._-]+/).filter((t) => t.length >= 2);
  const allTargetTokens = [...new Set([...nameTokens, ...localTokens])];

  let bestScore = 0;
  let bestExact = false;
  let unstrippedExact = false;

  for (let vi = 0; vi < variants.length; vi++) {
    const q = variants[vi]!;
    const qLower = q.toLowerCase();
    const prefixPenalty = vi === 0 ? 0 : 0.015;

    // 1. Exact email match
    if (EMAIL_RE.test(qLower) && qLower === emailLower) {
      return { score: 1, exact: true, unstrippedExact: vi === 0 };
    }

    const qNorm = hyperNormalizeBotToken(q);
    if (!qNorm) continue;

    // 2. Exact full display name, including surname-first and repeated name components.
    // A coincidental email local part can help ranking but never proves an exact name.
    const qTokens = qNorm.split(' ').filter(Boolean);
    if (nameNorm && (qNorm === nameNorm || (qTokens.length === nameTokens.length &&
        [...qTokens].sort().join(' ') === [...nameTokens].sort().join(' ')))) {
      unstrippedExact ||= vi === 0;
      const score = 1 - prefixPenalty;
      if (score > bestScore) { bestScore = score; bestExact = true; }
      continue;
    }

    // 3. Phonetic exact full name match (e.g. "Aaron Mitchel" -> "Aaron Mitchell" or "אביי כהן" -> "אבי כהן")
    if (nameNorm && hyperPhoneticFold(qNorm) === hyperPhoneticFold(nameNorm)) {
      const score = 0.96 - prefixPenalty;
      if (score > bestScore) { bestScore = score; bestExact = false; }
      continue;
    }

    // 4. Multi-token or single-token matching against name tokens + email local-part tokens
    if (!qTokens.length || !allTargetTokens.length) continue;

    let sum = 0;
    let matchedCount = 0;
    let allTokensExact = true;
    const usedTargets = new Set<number>();

    for (const qt of qTokens) {
      let tokenBest = 0;
      let tokenBestIdx = -1;
      let tokenExact = false;
      for (let ti = 0; ti < allTargetTokens.length; ti++) {
        if (usedTargets.has(ti)) continue;
        const sim = tokenSimilarity(qt, allTargetTokens[ti]!);
        if (sim.score > tokenBest) {
          tokenBest = sim.score;
          tokenBestIdx = ti;
          tokenExact = sim.exact;
        }
      }
      if (tokenBest >= 0.65 && tokenBestIdx >= 0) {
        usedTargets.add(tokenBestIdx);
        sum += tokenBest;
        matchedCount++;
        if (!tokenExact) allTokensExact = false;
      } else {
        allTokensExact = false;
      }
    }

    if (matchedCount === 0) continue;
    unstrippedExact ||= vi === 0 && allTokensExact && matchedCount === qTokens.length;

    // Coverage of query tokens is primary; coverage of full name breaks ties (prefer "Aaron Mitchell" over "Aaron Mitchell Jr." or single-name match)
    const queryCoverage = matchedCount / qTokens.length;
    const avgMatched = sum / matchedCount;
    let score = avgMatched * (0.45 + 0.55 * queryCoverage);

    // If user typed 2+ words and only 1 matched, penalize so full-name matches strongly win
    if (qTokens.length >= 2 && matchedCount < qTokens.length) {
      score *= 0.72;
    }

    if (qTokens.length === 1 && matchedCount === 1 && nameTokens.length > 1) {
      score = Math.min(score, 0.89);
    } else if (nameTokens.length > qTokens.length || allTokensExact) {
      score = Math.min(score, 0.85);
    }

    score = Math.max(0, score - prefixPenalty);
    if (score > bestScore) {
      bestScore = score;
      bestExact = false;
    }
  }

  return { score: bestScore, exact: bestExact, unstrippedExact };
}


type NameSpellings = string[][];

function transliteratedScore(names: readonly (NameSpellings | null)[], person: HyperAssistantPerson) {
  const tokenLists = [
    hyperNormalizeBotToken(person.name).split(' ').slice(0, 16),
    hyperNormalizeBotToken(person.email.split('@')[0] ?? '').split(' ').slice(0, 16),
  ];
  let best = 0;
  let unstrippedExact = false;
  for (const [variant, words] of names.entries()) {
    if (!words) continue;
    for (const tokens of tokenLists) {
      if (tokens.length < words.length) continue;
      // A bit per spoken word limits assignments to 32 states even for compound names.
      // Descending masks ensure a directory token can satisfy at most one spoken word.
      const full = (1 << words.length) - 1;
      const scores = new Float64Array(full + 1).fill(-Infinity);
      const exact = new Uint8Array(full + 1);
      scores[0] = 0;
      exact[0] = 1;
      for (const token of tokens) {
        const matches = words.map(spellings => Math.max(...spellings.map((spelling, rank) =>
          tokenSimilarity(spelling, token).score - rank * 0.012)));
        for (let mask = full - 1; mask >= 0; mask--) {
          if (scores[mask] === -Infinity) continue;
          for (let word = 0; word < words.length; word++) {
            const bit = 1 << word;
            if ((mask & bit) || matches[word]! < 0.65) continue;
            const next = mask | bit;
            scores[next] = Math.max(scores[next]!, scores[mask]! + matches[word]!);
            if (exact[mask] && words[word]!.includes(token)) exact[next] = 1;
          }
        }
      }
      unstrippedExact ||= variant === 0 && Boolean(exact[full]);
      best = Math.max(best, scores[full]! / words.length * 0.91 - variant * 0.012);
    }
  }
  return { score: best, unstrippedExact };
}

function preparePersonSearch(variants: string[]) {
  const transliterations = variants.map(variant => {
    const words = variant.split(' ');
    if (!HYPER_HEBREW_LETTER.test(variant) || words.length > HYPER_PERSON_NAME_WORD_LIMIT) return null;
    const spellings = words.map(hyperHebrewNameSpellings);
    return spellings.every(word => word.length) ? spellings : null;
  });
  const variantQueries = (variant: string, spellings: NameSpellings | null) => [
    ...hyperPersonNameOrders(variant),
    ...(spellings ? hyperHebrewNameCombinations(spellings).flatMap(hyperPersonNameOrders) : []),
  ].map(query => query.slice(0, 128)).filter(query => query.length >= 2);
  // Initial alef and ayin sound alike, and speech recognition may hear בן as בין.
  // Query whole names, changing one token at a time. Keep the original for ranking.
  const words = variants[0]!.split(' ');
  const alternatives = words.length > 1 && words.length <= HYPER_PERSON_NAME_WORD_LIMIT
    ? words.flatMap((word, i) => {
      const changed = [...words];
      if (word === 'בין' && words.length >= 3) changed[i] = 'בן';
      else if (/^[אע][א-ת]{2,}$/u.test(word)) changed[i] = (word.startsWith('א') ? 'ע' : 'א') + word.slice(1);
      else return [];
      return hyperPersonNameOrders(changed.join(' '));
    }) : [];
  const alternateNames = new Set(alternatives.filter(name => name.length <= 128));
  const queries = [...new Set([...variantQueries(variants[0]!, transliterations[0]!), ...alternateNames])].slice(0, 80);
  const supplementaryQueries = [...new Set(variants.slice(1).flatMap((variant, index) =>
    variantQueries(variant, transliterations[index + 1]!)))].filter(query => !queries.includes(query)).slice(0, 80 - queries.length);
  const tokens = [...new Set(variants[0]!.split(' ').filter(token => token.length >= 2))];
  const strippedTokens = variants.slice(1).map(variant => variant.split(' ')[0]!);
  const fallbackQueries = tokens.length > 1
    ? [...new Set([...tokens.sort((a, b) => b.length - a.length).slice(0, 3), ...strippedTokens])]
      .map(token => token.slice(0, 128))
    : [];
  const surnamePrefixes = new Map<string, Set<string>>();
  for (const words of transliterations) {
    if (words?.length !== 2) continue;
    for (const [index, surnameSpellings] of words.entries()) {
      // Spoken names can be surname-first. An indexed surname prefix plus a short
      // given-name prefix narrows common surnames before fuzzy ranking in JavaScript.
      const given = words[1 - index]!.slice(0, 4).map(name => name.slice(0, 2));
      for (const surname of surnameSpellings.slice(0, 3).filter(name => name.length >= 3)) {
        const previous = surnamePrefixes.get(surname) ?? new Set<string>();
        given.forEach(prefix => previous.add(prefix));
        surnamePrefixes.set(surname, previous);
      }
    }
  }
  return {
    transliterations,
    alternateNames,
    queries,
    supplementaryQueries,
    fallbackQueries,
    surnamePrefixes: [...surnamePrefixes].slice(0, 16).map(([surname, given]) => ({
      surname, given: [...given].slice(0, 8),
    })),
  };
}

interface HyperDirectoryBudget {
  // Starts at the command deadline and can shrink at the first dispatch for this recipient.
  deadline: number;
  lookupMs: number;
}

async function withinDirectoryBudget<T>(
  budget: HyperDirectoryBudget,
  work: (signal: AbortSignal, startBudget: () => number) => Promise<T>,
): Promise<T | undefined> {
  const remaining = Math.ceil(budget.deadline - performance.now());
  if (remaining <= 0) return undefined;
  const controller = new AbortController();
  let expire!: () => void;
  const timeout = new Promise<undefined>(resolve => {
    expire = () => {
      resolve(undefined);
      controller.abort();
    };
  });
  let timer = setTimeout(expire, remaining);
  const startBudget = () => {
    const now = performance.now();
    if (now >= budget.deadline) {
      expire();
      throw new Error('Directory search timed out.');
    }
    const lookupDeadline = now + budget.lookupMs;
    if (lookupDeadline < budget.deadline) {
      budget.deadline = lookupDeadline;
      clearTimeout(timer);
      timer = setTimeout(expire, Math.ceil(budget.lookupMs));
    }
    return budget.deadline - now;
  };
  try {
    return await Promise.race([timeout, work(controller.signal, startBudget)]);
  } finally {
    clearTimeout(timer);
  }
}

interface HyperPeopleSearchResult {
  ranked: HyperRankedPerson[];
  error?: string;
  cutShort?: boolean;
}

export class HyperPeopleResolver {
  private cache = new Map<string, { ranked: HyperRankedPerson[]; expiresAt: number }>();

  constructor(
    private readonly bridge: HyperPeopleBridge,
    private readonly budgetMs = HYPER_PERSON_SEARCH_BUDGET_MS,
  ) {}

  clearCache() {
    this.cache = new Map();
  }

  commandDirectoryDeadline(recipientCount: number): number {
    return performance.now() + Math.min(this.budgetMs * recipientCount, VOICE_DIRECTORY_BUDGET_CAP_MS);
  }

  directoryBudget(deadline = performance.now() + this.budgetMs): HyperDirectoryBudget {
    return { deadline, lookupMs: this.budgetMs };
  }

  async search(rawQuery: string, limit = 10, budget = this.directoryBudget()): Promise<HyperPeopleSearchResult> {
    const variants = hyperPersonQueryVariants(rawQuery);
    if (!variants.length) return { ranked: [] };
    const primary = variants[0]!;
    const key = primary.toLowerCase();
    const cache = this.cache;
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      if (cached.expiresAt > Date.now()) {
        cache.set(key, cached);
        return { ranked: cached.ranked.slice(0, limit) };
      }
    }

    const { transliterations, alternateNames, queries, supplementaryQueries, fallbackQueries, surnamePrefixes } = preparePersonSearch(variants);
    if (!queries.length) return { ranked: [] };
    const byEmail = new Map<string, HyperAssistantPerson>();
    const ingest = (people: HyperAssistantPerson[]) => {
      for (const person of people) {
        const smtp = person.email.trim().toLowerCase();
        if (!smtp) continue;
        const previous = byEmail.get(smtp);
        const exactPreference = previous && previous.name !== person.name
          ? Number(scorePersonAgainstQuery(primary, person).exact) - Number(scorePersonAgainstQuery(primary, previous).exact)
          : 0;
        if (!previous || exactPreference > 0 || (exactPreference === 0 &&
            ((previous.source === 'outlook' && person.source === 'ad') ||
              (previous.source === person.source && !previous.title && person.title)))) {
          byEmail.set(smtp, person);
        }
      }
    };

    let error: string | undefined;
    let cutShort = false;
    try {
      if (EMAIL_RE.test(primary)) {
        const hit = await this.lookupEmail(primary, budget);
        if (hit) ingest([hit]);
        else if (performance.now() >= budget.deadline) cutShort = true;
      }
      if (!byEmail.size && !cutShort) {
        const scriptBudgetMs = (remaining: number) => Math.max(1, Math.min(HYPER_PERSON_SEARCH_BUDGET_MS, Math.floor(remaining - 150)));
        const result = await withinDirectoryBudget(budget, (signal, startBudget) => this.bridge.request(
          'people.searchBatch',
          {
            queries, supplementaryQueries, fallbackQueries, surnamePrefixes,
            budgetMs: scriptBudgetMs(Math.min(budget.lookupMs, budget.deadline - performance.now())),
          },
          undefined,
          { signal, onPeople: ingest, budgetAtDispatch: () => scriptBudgetMs(startBudget()) },
        ));
        if (result) ingest(result.people);
        cutShort = !result || result.cutShort;
      }
    } catch (failure) {
      if (!byEmail.size) error = failure instanceof Error ? failure.message : String(failure);
    }

    const ranked = [...byEmail.values()].map(person => {
      const direct = scorePersonAgainstVariants(variants, person);
      const latin = transliteratedScore(transliterations, person);
      // A whole display name differing in one known spelling is a strong candidate.
      // If both spellings exist the close runner-up rule must ask the owner to choose.
      const phonetic = alternateNames.has(hyperNormalizeBotToken(person.name)) ? 0.94 : 0;
      return {
        person,
        score: Math.max(direct.score, latin.score, phonetic),
        exact: direct.exact && direct.score >= latin.score,
        transliterated: latin.score > direct.score,
        unstrippedExact: direct.unstrippedExact || latin.unstrippedExact,
      };
    }).filter(entry => entry.score >= 0.55).sort((a, b) => {
      if (a.unstrippedExact !== b.unstrippedExact) return a.unstrippedExact ? -1 : 1;
      if (a.exact !== b.exact) return a.exact ? -1 : 1;
      if (Math.abs(b.score - a.score) > 0.005) return b.score - a.score;
      if (a.person.source !== b.person.source) return a.person.source === 'ad' ? -1 : 1;
      return a.person.name.localeCompare(b.person.name);
    }).map(({ unstrippedExact: _unstrippedExact, ...entry }) => entry);

    if (!error && !cutShort) {
      cache.set(key, { ranked, expiresAt: ranked.length ? Infinity : Date.now() + MISS_TTL_MS });
      if (cache.size > 200) cache.delete(cache.keys().next().value!);
    }
    return { ranked: ranked.slice(0, limit), ...(error ? { error } : {}), ...(cutShort ? { cutShort } : {}) };
  }

  async searchPeople(rawQuery: string, limit = 10): Promise<HyperAssistantPerson[]> {
    const { ranked } = await this.search(rawQuery, limit);
    return ranked.map(entry => entry.person);
  }

  async resolveSlot(
    id: string,
    rawName: string,
    role: HyperAssistantPersonSlot['role'] = 'person',
    aliases: readonly HyperVoiceNameAlias[] = [],
    budget = this.directoryBudget(),
  ): Promise<HyperAssistantPersonSlot> {
    const query = hyperCleanPersonQuery(rawName);
    const base = { id, rawName, query, role };
    const alias = aliases.find(value => hyperVoiceNameAliasKey(value.spokenName) === hyperVoiceNameAliasKey(query));
    if (alias) {
      const person: HyperAssistantPerson = {
        name: alias.name, email: alias.email, source: alias.source,
        title: '', department: '', phone: '', office: '', company: '',
      };
      return { ...base, status: 'exact', selected: person, candidates: [person] };
    }

    const multiWord = /\s/u.test(query);
    const result = await this.search(rawName, multiWord ? Infinity : 8, budget);
    const ranked = multiWord ? result.ranked.filter(({ score }) => score >= 0.65) : result.ranked;
    const candidates = ranked.map(entry => entry.person);
    const info = {
      ...base, candidates,
      ...(result.error ? { error: result.error } : {}),
      ...(result.cutShort ? { cutShort: true } : {}),
    };
    const [top, second] = ranked;
    if (!top) return { ...info, status: 'unresolved', selected: null };
    const closeRunnerUp = second && (top.score - second.score < 0.1 ||
      (second.score >= 0.88 && top.score - second.score < 0.14));
    if (closeRunnerUp && !(top.exact && second.transliterated)) {
      return { ...info, status: 'ambiguous', selected: null };
    }
    if (top.exact && top.score >= 0.96) return { ...info, status: 'exact', selected: top.person };
    if (top.score >= 0.65) return { ...info, status: 'fuzzy', selected: top.person };
    return { ...info, status: 'unresolved', selected: null };
  }

  /** Resolve the longest viable prefix of a name after an explicit @ within one budget. */
  async resolveMention(
    id: string,
    rawName: string,
    role: HyperAssistantPersonSlot['role'],
    aliases: readonly HyperVoiceNameAlias[] = [],
    budget = this.directoryBudget(),
  ): Promise<HyperAssistantPersonSlot> {
    const words = [...rawName.matchAll(/\S+/gu)].slice(0, HYPER_PERSON_NAME_WORD_LIMIT);
    let unresolved: HyperAssistantPersonSlot | undefined;
    for (const word of words.reverse()) {
      const slot = await this.resolveSlot(id, rawName.slice(0, word.index + word[0].length), role, aliases, budget);
      if (slot.status !== 'unresolved') return slot;
      unresolved ??= slot;
      if (slot.cutShort) return { ...unresolved, cutShort: true };
    }
    return unresolved ?? this.resolveSlot(id, rawName, role, aliases, budget);
  }

  async lookupEmail(email: string, budget = this.directoryBudget()): Promise<HyperAssistantPerson | null> {
    const trimmed = email.trim().toLowerCase();
    if (!EMAIL_RE.test(trimmed)) return null;
    try {
      return await withinDirectoryBudget(budget, (_signal, startBudget) =>
        this.bridge.request('people.lookup', { email: trimmed }, startBudget),
      ) ?? null;
    } catch {
      return null;
    }
  }
}
