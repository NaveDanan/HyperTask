import { describe, expect, it, vi } from 'vitest';
import type { HyperAssistantPerson } from '@shared/HyperAssistant';
import {
  HyperPeopleResolver,
  hyperCleanPersonQuery,
  hyperPersonNameOrders,
  hyperPersonQueryVariants,
  scorePersonAgainstQuery,
} from './HyperPeopleResolver';

const AARON: HyperAssistantPerson = {
  name: 'Aaron Mitchell',
  email: 'aaron.mitchell@corp.example',
  title: 'Staff Engineer',
  department: 'Platform',
  phone: '+1-555-0100',
  office: 'NYC',
  company: 'HyperTask',
  source: 'ad',
};

const AARON_B: HyperAssistantPerson = {
  name: 'Aaron Miller',
  email: 'aaron.miller@corp.example',
  title: 'Product Designer',
  department: 'Design',
  phone: '',
  office: '',
  company: 'HyperTask',
  source: 'ad',
};

const ISRAEL: HyperAssistantPerson = {
  name: 'ישראל ישראלי',
  email: 'israel.israeli@corp.example',
  title: 'מנהל מוצר',
  department: 'מוצר',
  phone: '050-0000000',
  office: 'תל אביב',
  company: 'HyperTask',
  source: 'outlook',
};

const MOSHE: HyperAssistantPerson = {
  name: 'משה כהן',
  email: 'moshe.cohen@corp.example',
  title: 'ר"צ פיתוח',
  department: 'הנדסה',
  phone: '',
  office: '',
  company: 'HyperTask',
  source: 'ad',
};

function makeResolver(directory: HyperAssistantPerson[], opts: { fail?: string } = {}) {
  const queries: string[] = [];
  const request = vi.fn(async (op: string, args: any) => {
    if (opts.fail) throw new Error(opts.fail);
    if (op === 'people.lookup') {
      return directory.find((p) => p.email.toLowerCase() === String(args.email).toLowerCase()) ?? null;
    }
    if (op === 'people.searchBatch') {
      const match = (queries: string[]) => directory.filter(person => {
        const tokens = (person.name + ' ' + person.email).toLowerCase().split(/[\s.@_-]+/);
        return queries.some(query => query.toLowerCase().split(/\s+/).every(word => tokens.some(token => token.startsWith(word))));
      });
      const supplements = args.supplementaryQueries ?? [];
      queries.push(...args.queries, ...supplements, ...args.fallbackQueries);
      const direct = match([...args.queries, ...supplements]);
      return { people: direct.length ? direct : match(args.fallbackQueries), cutShort: false };
    }
    return [];
  });
  return { resolver: new HyperPeopleResolver({ request } as never), request, queries };
}

describe('HyperPeopleResolver helpers', () => {
  it('cleans punctuation and generates Hebrew proclitic variants safely', () => {
    expect(hyperCleanPersonQuery('  @Aaron Mitchel, ')).toBe('Aaron Mitchel');
    expect(hyperCleanPersonQuery('ל-Aaron Mitchel')).toBe('Aaron Mitchel');
    expect(hyperCleanPersonQuery('את ישראל ישראלי')).toBe('ישראל ישראלי');
    expect(hyperPersonQueryVariants('לישראל ישראלי')).toEqual(['לישראל ישראלי', 'ישראל ישראלי']);
  });

  it('generates all distinct orders with a fixed maximum of six', () => {
    expect(hyperPersonNameOrders('נווה דנן')).toEqual(['נווה דנן', 'דנן נווה']);
    expect(hyperPersonNameOrders('Mary Ann Lee')).toEqual([
      'Mary Ann Lee', 'Mary Lee Ann', 'Ann Mary Lee', 'Ann Lee Mary', 'Lee Mary Ann', 'Lee Ann Mary',
    ]);
    expect(hyperPersonNameOrders('Mary Ann Ann')).toEqual(['Mary Ann Ann', 'Ann Mary Ann', 'Ann Ann Mary']);
    expect(hyperPersonNameOrders('Mary Ann Van Lee')).toEqual(['Mary Ann Van Lee', 'Ann Van Lee Mary', 'Van Lee Mary Ann', 'Lee Mary Ann Van']);
    expect(hyperPersonNameOrders('בן דוד כהן נווה דנן')).toContain('נווה דנן בן דוד כהן');
    expect(hyperPersonNameOrders(AARON.email)).toEqual([AARON.email]);
  });

  it('scores phonetic English & Hebrew typos accurately', () => {
    expect(scorePersonAgainstQuery('בן דוד נווה', { ...MOSHE, name: 'נווה בן־דוד' })).toMatchObject({ exact: true, score: 1 });
    expect(scorePersonAgainstQuery('בן בן דוד', { ...MOSHE, name: 'דוד בן בן' })).toMatchObject({ exact: true, score: 1 });
    expect(scorePersonAgainstQuery('Aaron Mitchell', { ...AARON, name: 'Aaron Miller' }).exact).toBe(false);
    expect(scorePersonAgainstQuery('Aaron Mitchell', AARON)).toMatchObject({ exact: true, score: 1 });
    expect(scorePersonAgainstQuery('Aaron Mitchel', AARON).score).toBeGreaterThan(0.9);
    expect(scorePersonAgainstQuery('Aron Mitchell', AARON).score).toBeGreaterThan(0.8);
    expect(scorePersonAgainstQuery('לישראל ישראלי', ISRAEL).score).toBeGreaterThan(0.95);
    expect(scorePersonAgainstQuery('ישראל ישראלי', AARON).score).toBe(0);
  });
});

describe('HyperPeopleResolver.resolveSlot', () => {
  it('requests a bounded whole-name alef/ayin variant in the existing batch and never fabricates an address', async () => {
    const contact = { ...MOSHE, name: 'עדי לוי' };
    const request = vi.fn(async (_op: string, { queries }: { queries: string[] }) => ({
      people: queries.includes(contact.name) ? [contact] : [], cutShort: false,
    }));
    const slot = await new HyperPeopleResolver({ request } as never).resolveSlot('stable-id', 'אדי לוי', 'from');
    expect(slot).toMatchObject({ id: 'stable-id', query: 'אדי לוי', status: 'fuzzy', selected: contact });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]![1].queries.length).toBeLessThanOrEqual(80);
    expect(request.mock.calls[0]![1].queries).toContain('לוי עדי');
  });

  it('resolves exact English and Hebrew names', async () => {
    const { resolver } = makeResolver([AARON, ISRAEL]);
    expect(await resolver.resolveSlot('p1', 'Aaron Mitchell', 'attendee')).toMatchObject({
      status: 'exact',
      selected: AARON,
    });
    expect(await resolver.resolveSlot('p2', 'ישראל ישראלי', 'attendee')).toMatchObject({
      status: 'exact',
      selected: ISRAEL,
    });
  });

  it('resolves STT typos like "Aaron Mitchel" and first-name typos like "Aron Mitchell" via multi-token fallback', async () => {
    const { resolver, queries } = makeResolver([AARON, AARON_B]);
    // "Aaron Mitchel" hits AD ANR prefix directly and ranks Aaron Mitchell far above Aaron Miller
    const singleL = await resolver.resolveSlot('p1', 'Aaron Mitchel', 'attendee');
    expect(singleL).toMatchObject({ status: 'fuzzy', selected: AARON });

    // "Aron Mitchell" misses full ANR ("aron" not prefix of "aaron"), falls back to searching "Mitchell"
    const typo = await resolver.resolveSlot('p2', 'Aron Mitchell', 'attendee');
    expect(typo).toMatchObject({ status: 'fuzzy', selected: AARON });
    expect(queries).toContain('Mitchell');
  });

  it('strips Hebrew prefix "לישראל ישראלי" as fallback while NOT mis-stripping real מ-names like "משה כהן"', async () => {
    const { resolver } = makeResolver([ISRAEL, MOSHE]);
    const prefixed = await resolver.resolveSlot('p1', 'לישראל ישראלי', 'to');
    expect(prefixed).toMatchObject({ status: 'exact', selected: ISRAEL });

    const realMemName = await resolver.resolveSlot('p2', 'משה כהן', 'attendee');
    expect(realMemName).toMatchObject({ status: 'exact', selected: MOSHE });
  });

  it('marks multiple close candidates as ambiguous with selected=null so the user must choose', async () => {
    const { resolver } = makeResolver([AARON, AARON_B]);
    const ambig = await resolver.resolveSlot('p1', 'Aaron', 'attendee');
    expect(ambig.status).toBe('ambiguous');
    expect(ambig.selected).toBeNull();
    expect(ambig.candidates.map((c) => c.email).sort()).toEqual([
      'aaron.miller@corp.example',
      'aaron.mitchell@corp.example',
    ]);
  });

  it('queries both full-name orders and merges every relevant match by SMTP address', async () => {
    const second = { ...AARON, name: 'Mitchell Aaron', email: 'mitchell@corp.example' };
    const others = Array.from({ length: 8 }, (_, index) => ({
      ...AARON,
      email: `aaron.${index}@corp.example`,
    }));
    const first = { ...AARON, source: 'outlook' as const };
    const request = vi.fn(async (_op: string, { queries }: { queries: string[] }) => ({
      people: queries.flatMap(query => query === 'Aaron Mitchell' ? [first, ...others] :
        query === 'Mitchell Aaron' ? [second, { ...AARON, email: AARON.email.toUpperCase() }] : []),
      cutShort: false,
    }));
    const resolver = new HyperPeopleResolver({ request } as never);
    const slot = await resolver.resolveSlot('p1', 'Aaron Mitchell');
    expect(request.mock.calls.map(([, { queries }]) => queries)).toEqual([['Aaron Mitchell', 'Mitchell Aaron']]);
    expect(slot).toMatchObject({ status: 'ambiguous', selected: null });
    expect(slot.candidates).toHaveLength(10);
    expect(slot.candidates).toEqual(expect.arrayContaining([second, ...others]));
    expect(slot.candidates.filter((p) => p.email.toLowerCase() === AARON.email)).toMatchObject([{ source: 'ad' }]);
  });

  it('uses the longest resolving prefix for a mention', async () => {
    const { resolver } = makeResolver([ISRAEL, AARON]);
    expect(await resolver.resolveMention('p1', 'ישראלי ישראל עכשיו', 'person')).toMatchObject({
      rawName: 'ישראלי ישראל', selected: ISRAEL,
    });
    expect(await resolver.resolveMention('p2', 'Aaron', 'person')).toMatchObject({
      rawName: 'Aaron', selected: AARON,
    });
  });

  it('ranks direct Hebrew above transliterations, keeps alternate matches and filters surname-only hits', async () => {
    const exact = { ...MOSHE, name: 'דוד כהן', email: 'exact@corp.example' };
    const first = { ...MOSHE, name: 'Cohen David', email: 'david@corp.example' };
    const second = { ...MOSHE, name: 'Dovid Kohen', email: 'dovid@corp.example' };
    const spelling = { ...MOSHE, name: 'Cohen Davud', email: 'davud@corp.example' };
    const irrelevant = { ...MOSHE, name: 'Rachel Cohen', email: 'rachel@corp.example' };
    const request = vi.fn(async () => ({
      people: [irrelevant, second, first, spelling, exact, { ...first, email: first.email.toUpperCase(), source: 'outlook' }],
      cutShort: false,
    }));
    const resolver = new HyperPeopleResolver({ request } as never);
    const firstSearch = await resolver.search('דוד כהן');
    expect(firstSearch.ranked.map(({ person, exact }) => [person.email, exact])).toEqual([
      [exact.email, true], [first.email, false], [second.email, false], [spelling.email, false],
    ]);
    const slot = await resolver.resolveSlot('p', 'דוד כהן');
    expect(slot).toMatchObject({ status: 'exact', selected: exact, candidates: [exact, first, second, spelling] });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('people.searchBatch', expect.objectContaining({
      queries: expect.arrayContaining(['דוד כהן', 'כהן דוד', 'david cohen', 'cohen david']),
      surnamePrefixes: expect.arrayContaining([{ surname: 'cohen', given: expect.arrayContaining(['da']) }]),
    }), undefined, expect.anything());
  });

  it('searches Cohen before stripped variants and ranks the original surname matches first', async () => {
    const cohen = { ...MOSHE, name: 'Dana Cohen', email: 'dana@corp.example' };
    const hen = { ...MOSHE, name: 'הן', email: 'hebrew-hen@corp.example' };
    const latinHen = { ...MOSHE, name: 'Dan Hen', email: 'latin-hen@corp.example' };
    const { resolver, request } = makeResolver([hen, latinHen, cohen]);

    const ranked = await resolver.searchPeople('כהן');
    expect(ranked[0]).toEqual(cohen);
    expect(ranked).toEqual(expect.arrayContaining([hen, latinHen]));
    const args = request.mock.calls[0]?.[1];
    expect(args.queries[0]).toBe('כהן');
    expect(args.queries).toContain('cohen');
    expect(args.queries).not.toContain('הן');
    expect(args.supplementaryQueries).toEqual(expect.arrayContaining(['הן', 'hen']));
  });

  it('returns streamed people at the deadline, aborts the directory read and retries a partial result', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const match = { ...AARON, name: 'Danan Nave', email: 'match@corp.example' };
      let signal: AbortSignal | undefined;
      const request = vi.fn((_op, _args, _before, options: { signal: AbortSignal; onPeople: (people: HyperAssistantPerson[]) => void }) => {
        signal = options.signal;
        options.onPeople([match]);
        return new Promise(() => {});
      });
      const resolver = new HyperPeopleResolver({ request } as never, 50);
      const pending = resolver.resolveSlot('p', 'נווה דנן');
      await vi.advanceTimersByTimeAsync(50);
      expect(await pending).toMatchObject({ cutShort: true, selected: match });
      expect(signal?.aborted).toBe(true);
      const retry = resolver.resolveSlot('p', 'נווה דנן');
      await vi.advanceTimersByTimeAsync(50);
      expect(await retry).toMatchObject({ cutShort: true });
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the same deadline for all mention prefixes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const request = vi.fn()
        .mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve({ people: [], cutShort: false }), 30)))
        .mockImplementation(() => new Promise(() => {}));
      const resolver = new HyperPeopleResolver({ request } as never, 50);
      const pending = resolver.resolveMention('p', 'נווה דנן עכשיו', 'person');
      await vi.advanceTimersByTimeAsync(50);
      expect(await pending).toMatchObject({ cutShort: true, status: 'unresolved' });
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a cached directory miss after expiry or reconnection', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const directory: HyperAssistantPerson[] = [];
      const { resolver } = makeResolver(directory);
      expect(await resolver.searchPeople('Aaron Mitchell')).toEqual([]);
      directory.push(AARON);
      expect(await resolver.searchPeople('Aaron Mitchell')).toEqual([]);
      vi.setSystemTime(Date.now() + 5 * 60_000);
      expect(await resolver.searchPeople('Aaron Mitchell')).toEqual([AARON]);

      expect(await resolver.searchPeople('ישראל ישראלי')).toEqual([]);
      directory.push(ISRAEL);
      resolver.clearCache();
      expect(await resolver.searchPeople('ישראל ישראלי')).toEqual([ISRAEL]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks 0-match queries as unresolved and surfaces directory errors gracefully', async () => {
    const { resolver } = makeResolver([AARON]);
    expect(await resolver.resolveSlot('p1', 'Nobody Here', 'to')).toMatchObject({
      status: 'unresolved',
      selected: null,
      candidates: [],
    });

    const failing = makeResolver([], { fail: 'Employee directory is unavailable.' });
    expect(await failing.resolver.resolveSlot('p2', 'Aaron Mitchel', 'attendee')).toMatchObject({
      status: 'unresolved',
      selected: null,
      error: 'Employee directory is unavailable.',
    });
  });
});
