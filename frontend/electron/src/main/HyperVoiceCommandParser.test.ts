import { describe, expect, it, vi } from 'vitest';
import type { HyperAssistantPerson } from '@shared/HyperAssistant';
import { hyperApplyConfirmedPeople, hyperConfirmedVoicePeople, hyperRemoveAssistantPerson } from '@shared/HyperAssistantPeople';
import { hyperBotsWithDirectRooms, type HyperBotsSettings } from '@shared/HyperBots';
import { DEFAULT_HYPER_VOICE_REPLACEMENTS } from '@shared/HyperVoiceReplacements';
import { HyperPeopleResolver } from './HyperPeopleResolver';
import { HyperVoiceCommandParser, hyperOutlookPersonArguments } from './HyperVoiceCommandParser';

const AARON: HyperAssistantPerson = {
  name: 'Aaron Mitchell',
  email: 'aaron.mitchell@corp.example',
  title: 'Staff Engineer',
  department: 'Platform',
  phone: '',
  office: '',
  company: 'HyperTask',
  source: 'ad',
};

const AARON_B: HyperAssistantPerson = {
  name: 'Aaron Miller',
  email: 'aaron.miller@corp.example',
  title: 'Designer',
  department: 'Design',
  phone: '',
  office: '',
  company: 'HyperTask',
  source: 'ad',
};

const DANA: HyperAssistantPerson = {
  name: 'Dana Cohen',
  email: 'dana.cohen@corp.example',
  title: 'PM',
  department: 'Product',
  phone: '',
  office: '',
  company: 'HyperTask',
  source: 'ad',
};

const LEE: HyperAssistantPerson = {
  name: 'Lee Levi',
  email: 'lee.levi@corp.example',
  title: 'Finance Lead',
  department: 'Finance',
  phone: '',
  office: '',
  company: 'HyperTask',
  source: 'ad',
};

const ISRAEL: HyperAssistantPerson = {
  name: 'ישראל ישראלי',
  email: 'israel.israeli@corp.example',
  title: 'מהנדס תוכנה',
  department: 'פיתוח',
  phone: '',
  office: 'תל אביב',
  company: 'HyperTask',
  source: 'outlook',
};

const DANA_HE: HyperAssistantPerson = {
  name: 'דנה כהן',
  email: 'dana.he@corp.example',
  title: 'מנהלת מוצר',
  department: 'מוצר',
  phone: '',
  office: '',
  company: 'HyperTask',
  source: 'ad',
};

const DIRECTORY = [AARON, AARON_B, DANA, LEE, ISRAEL, DANA_HE];

const SETTINGS: HyperBotsSettings = hyperBotsWithDirectRooms({
  version: 1,
  bots: [
    {
      id: 'abby',
      name: 'Abby',
      mode: 'personal',
      instructions: 'You are Abby.',
      model: '',
      tools: ['outlook_list_events', 'outlook_get_event', 'outlook_list_messages', 'outlook_read_message'],
    },
    {
      id: 'bot',
      name: 'משה',
      mode: 'personal',
      instructions: 'אתה משה.',
      model: '',
      tools: ['outlook_list_events', 'outlook_get_event', 'outlook_create_event', 'outlook_list_messages', 'outlook_read_message', 'outlook_search_people', 'outlook_send_message'],
    },
    {
      id: 'bot-2',
      name: 'אבי',
      mode: 'personal',
      instructions: 'אתה אבי.',
      model: '',
      tools: ['outlook_list_events', 'outlook_list_messages', 'outlook_search_people'],
    },
  ],
  rooms: [{ id: 'ops', name: 'Ops', kind: 'group', botIds: ['abby', 'bot', 'bot-2'] }],
  policy: { outlook_list_events: 'ask', outlook_get_event: 'ask', outlook_list_messages: 'ask', outlook_read_message: 'ask', outlook_search_people: 'allow' },
});

function makeParser(opts: { directory?: HyperAssistantPerson[]; refineWithLlm?: (prompt: string, signal: AbortSignal) => Promise<string | null> } = {}) {
  const dir = opts.directory ?? DIRECTORY;
  const bridge = {
    request: vi.fn(async (op: string, args: any) => {
      if (op === 'people.lookup') {
        return dir.find((p) => p.email.toLowerCase() === String(args.email).toLowerCase()) ?? null;
      }
      if (op === 'people.searchBatch') {
        const match = (queries: string[]) => dir.filter(person => {
          const tokens = (person.name + ' ' + person.email).toLowerCase().split(/[\s.@_-]+/);
          return queries.some(query => query.toLowerCase().split(/\s+/).every(word => tokens.some(token => token.startsWith(word))));
        });
        const direct = match(args.queries);
        return { people: direct.length ? direct : match(args.fallbackQueries), cutShort: false };
      }
      return [];
    }),
  };
  return new HyperVoiceCommandParser({
    peopleResolver: new HyperPeopleResolver(bridge as never),
    refineWithLlm: opts.refineWithLlm,
  });
}

describe('HyperVoiceCommandParser', () => {
  const yael = { ...DANA_HE, name: 'יעל בן שבת', email: 'yael.shabbat@corp.example' };
  const similar = { ...DANA_HE, name: 'יעל בן דוד', email: 'yael.david@corp.example' };
  const nave = { ...DANA_HE, name: 'נווה דנן', email: 'nave@corp.example' };

  it.each([
    ['יעל בן שבת', 'בבוקר של יום ראשון', yael, similar],
    ['יעל בן שבת', 'בבוקר יום ראשון', yael, similar],
    ['אבי בקשי', 'על הדוח', { ...DANA_HE, name: 'אבי בקשי' }, { ...similar, name: 'אבי כהן' }],
    ['דני מסורי', 'על הפגישה', { ...DANA_HE, name: 'דני מסורי' }, { ...similar, name: 'דני לוי' }],
    ['יעל בן שבת', 'בערב', yael, similar],
    ['דנה שבת', 'על המצגת', { ...DANA_HE, name: 'דנה שבת' }, { ...similar, name: 'דנה כהן' }],
    ['שבת דנה', 'בבוקר יום ראשון', { ...DANA_HE, name: 'דנה שבת' }, { ...similar, name: 'דנה כהן' }],
    ['דנה שבת', 'בבוקר יום ראשון', { ...DANA_HE, name: 'דנה שבת' }, { ...similar, name: 'דנה כהן' }],
  ] as const)('protects the complete surname in %s %s even when only a shorter match exists', async (query, tail, target, other) => {
    const search = 'חפש מיילים מ' + query + ' ' + tail + ' שלא נקראו';
    const unread = tail.startsWith('על') ? {} : { unreadOnly: true };
    for (const filter of [{}, { from: query }]) {
      expect(hyperOutlookPersonArguments('outlook_list_messages', filter, search)).toEqual({ from: query, ...unread });
    }
    for (const text of [search, 'שלח מייל ל' + query + ' ' + tail, 'שלח מייל אל @' + query + ' ' + tail]) {
      const parse = (directory: HyperAssistantPerson[]) => makeParser({ directory }).parse({ text, settings: SETTINGS, signedIn: true });
      const missing = await parse([other]);
      expect(missing.people).toMatchObject([{ query, selected: null }]);
      expect(missing.canonicalText).not.toContain('mailto:');
      const found = await parse([other, target]);
      expect(found.people).toMatchObject([{ query, selected: target }]);
      expect(found.canonicalText).toContain('(mailto:' + target.email + ') ' + tail);
    }
  });

  it.each(['אבי בקשי', 'דני מסורי'])('keeps %s as a sender before an unread filter', name => {
    expect(hyperOutlookPersonArguments('outlook_list_messages', {}, 'חפש מיילים מ' + name + ' שלא נקראו'))
      .toEqual({ from: name, unreadOnly: true });
  });

  it.each(['בבוקר', 'בערב', 'בצהריים', 'בלילה'])('retains a compound meeting surname before %s', async time => {
    const text = 'קבע פגישה עם יעל בן שבת ' + time;
    const parse = (directory: HyperAssistantPerson[]) => makeParser({ directory }).parse({ text, settings: SETTINGS, signedIn: true });
    expect((await parse([similar])).people).toMatchObject([{ query: yael.name, selected: null }]);
    expect((await parse([similar, yael])).canonicalText).toContain('(mailto:' + yael.email + ') ' + time);
  });

  it.each(['בקשי ממנו לאשר', 'מסור לו תודה'])('recognizes a bare instruction after a comma (%s)', async action => {
    const text = 'שלח מייל לדנן נווה, ' + action;
    const plan = await makeParser({ directory: [nave] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ query: 'דנן נווה', selected: nave }]);
    expect(plan.canonicalText).toContain('(mailto:' + nave.email + '), ' + action);
  });

  it.each(['שלח מייל לדנה שבת בבוקר', 'חפש מיילים מדנה שבת בערב', 'שלח מייל לדנה שני בלילה'])(
    'requires clarification for a plausible surname or weekday in %s', async text => {
      const name = text.includes('שבת') ? 'דנה שבת' : 'דנה שני';
      const person = { ...DANA_HE, name };
      const directory = [person, { ...similar, name: 'דנה כהן' }];
      const plan = await makeParser({ directory }).parse({ text, settings: SETTINGS, signedIn: true });
      expect(plan.people).toMatchObject([{ query: name, status: 'ambiguous', selected: null, candidates: directory }]);
      expect(plan.canonicalText).not.toContain('mailto:');
      expect(plan.requiresConfirmation).toBe(true);
      const day = name.split(' ')[1]!;
      const time = text.split(' ').at(-1)!;
      for (const selected of directory) {
        const confirmation = hyperConfirmedVoicePeople([{ ...plan.people[0]!, selected }]);
        const expectedTail = selected === person ? time : day + ' ' + time;
        expect(hyperApplyConfirmedPeople(plan.cleanedCommand, confirmation)).toContain('(mailto:' + selected.email + ') ' + expectedTail);
        expect(hyperApplyConfirmedPeople(plan.cleanedCommand, confirmation, true)).toEqual(hyperApplyConfirmedPeople(plan.cleanedCommand, confirmation));
      }
    });

  it.each(['קבע פגישה עם דנה שני בבוקר', 'שלח מייל לדנה שבת בבוקר', 'חפש מיילים מדנה שבת בערב'])(
    'keeps the day when the directory has no surname match for %s', async text => {
      const parse = (directory: HyperAssistantPerson[]) => makeParser({ directory }).parse({ text, settings: SETTINGS, signedIn: true });
      const plan = await parse([DANA_HE]);
      expect(plan.people).toMatchObject([{ query: 'דנה', status: 'ambiguous', selected: null, candidates: [DANA_HE], sourceSpan: { text: 'דנה' } }]);
      const people = hyperConfirmedVoicePeople([{ ...plan.people[0]!, selected: DANA_HE }]);
      expect(hyperApplyConfirmedPeople(plan.cleanedCommand, people)).toContain('(mailto:' + DANA_HE.email + ')' + text.split('דנה')[1]);
      expect((await parse([])).people).toMatchObject([{ query: 'דנה', status: 'unresolved', selected: null, candidates: [] }]);
    });

  it.each(['שבת בערב', 'שני בבוקר'])('keeps %s out of unconfirmed sender filters', tail => {
    const text = 'חפש מיילים מדנה ' + tail + ' שלא נקראו';
    for (const args of [{}, { from: 'דנה' }, { from: 'מדנה' }]) {
      expect(hyperOutlookPersonArguments('outlook_list_messages', args, text)).toEqual({ from: 'דנה', unreadOnly: true });
    }
    const whole = 'דנה ' + tail.split(' ')[0];
    expect(hyperOutlookPersonArguments('outlook_list_messages', { from: whole }, text)).toEqual({ from: whole, unreadOnly: true });
    expect(hyperOutlookPersonArguments('outlook_search_people', { query: 'דנה' }, text)).toEqual({ query: 'דנה' });
  });

  it.each(['דנה שניר', 'דנה שבתי'])('keeps a weekday that is only a fuzzy match for %s', async name => {
    const day = name.endsWith('שניר') ? 'שני' : 'שבת';
    const text = 'חפש מיילים מדנה ' + day + ' בבוקר שלא נקראו';
    const candidate = { ...DANA_HE, name };
    const literal = { ...similar, name: 'דנה ' + day };
    for (const directory of [[candidate], [candidate, literal]]) {
      const plan = await makeParser({ directory }).parse({ text, settings: SETTINGS, signedIn: true });
      expect(plan.people).toHaveLength(1);
      const slot = plan.people[0]!;
      expect(slot.selected).toBeNull();
      expect(slot.candidates).toHaveLength(directory.length);
      for (const selected of directory) {
        expect(slot.candidates).toContainEqual(selected);
        const people = hyperConfirmedVoicePeople([{ ...slot, selected }]);
        const expected = '(mailto:' + selected.email + ') ' + (selected === literal ? '' : day + ' ') + 'בבוקר שלא נקראו';
        for (const preview of [false, true]) {
          const command = hyperApplyConfirmedPeople(plan.cleanedCommand, people, preview);
          expect(command).toContain(expected);
          expect(hyperOutlookPersonArguments('outlook_list_messages', {}, command)).toEqual({ from: selected.email, unreadOnly: true });
        }
      }
    }
  });

  it.each([', ', ' ו ', ' and ', ' & ', ', ו ', ', and ', ' ו', ' ול', ' ול ', ' וגם '])(
    'protects a second explicit recipient after "%s" when their first name matches a bot', async separator => {
      const avi = { ...similar, name: 'אבי בקשי' };
      const text = 'שלח מייל אל @דנה כהן' + separator + '@אבי בקשי על הדוח';
      const plan = await makeParser({ directory: [DANA_HE, avi] }).parse({ text, settings: SETTINGS, signedIn: true });
      expect(plan.people).toMatchObject([{ selected: DANA_HE }, { selected: avi }]);
      expect(plan.resolvedBot?.confidence).toBe('default');
      expect(plan.canonicalText).toContain('(mailto:' + avi.email + ') על הדוח');
      expect(hyperRemoveAssistantPerson(text, plan.people, plan.people[1]!.id).text).toBe('שלח מייל אל @דנה כהן על הדוח');
    });

  it('resolves both names with attached Hebrew prepositions and explicit mentions', async () => {
    const avi = { ...similar, name: 'אבי בקשי' };
    const text = 'שלח מייל ל@דנה כהן ו@אבי בקשי על הדוח';
    const plan = await makeParser({ directory: [DANA_HE, avi] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ selected: DANA_HE }, { selected: avi }]);
    expect(plan.resolvedBot?.confidence).toBe('default');
  });

  it('checks a spoken בין against the complete compound surname, without silently changing the transcript', async () => {
    const text = 'חפש מיילים מבין שבת יעל שלא נקראו';
    const parse = (directory: HyperAssistantPerson[]) => makeParser({ directory }).parse({ text, settings: SETTINGS, signedIn: true });
    const plan = await parse([similar, yael]);
    expect(plan.people).toMatchObject([{ query: 'בין שבת יעל', status: 'fuzzy', selected: yael, sourceSpan: { text: 'בין שבת יעל' } }]);
    expect(plan.requiresConfirmation).toBe(true);
    expect(hyperOutlookPersonArguments('outlook_list_messages', {}, plan.canonicalText)).toEqual({ from: yael.email, unreadOnly: true });
    expect((await parse([similar])).people).toMatchObject([{ selected: null }]);
    const both = await parse([yael, { ...similar, name: 'יעל בין שבת' }]);
    expect(both.people).toMatchObject([{ status: 'ambiguous', selected: null }]);
  });

  it.each(['בן שבת יעל', 'יעל בן שבת'])('keeps the complete surname in typed and spoken unread searches for %s', async query => {
    const text = 'חפש מיילים מ' + query + ' שלא נקראו';
    const filters = { folder: 'inbox', max: 12, subject: 'דוח', since: '2026-12-01' };
    expect(hyperOutlookPersonArguments('outlook_list_messages', filters, text)).toEqual({ ...filters, from: query, unreadOnly: true });
    const shortened = query.split(' שבת')[0]!;
    expect(hyperOutlookPersonArguments('outlook_list_messages', { from: shortened }, text)).toEqual({ from: query, unreadOnly: true });
    expect(hyperOutlookPersonArguments('outlook_search_people', {}, text)).toEqual({ query });
    const plan = await makeParser({ directory: [similar, yael] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ id: 'person-1', role: 'from', query, selected: yael, sourceSpan: { text: query } }]);
    expect(plan.canonicalText).toContain('(mailto:' + yael.email + ') שלא נקראו');
    expect(hyperOutlookPersonArguments('outlook_list_messages', filters, plan.canonicalText)).toEqual({
      ...filters, from: yael.email, unreadOnly: true,
    });
  });

  it.each(['בן שבת יעל', 'יעל בן שבת'])('never substitutes the shorter name or a different surname when sending to %s', async query => {
    const text = 'שלח מייל ל' + query + ' על הפגישה';
    const parse = (directory: HyperAssistantPerson[]) => makeParser({ directory }).parse({ text, settings: SETTINGS, signedIn: true });
    const plan = await parse([similar, yael]);
    expect(plan.people).toMatchObject([{ id: 'person-1', role: 'to', query, selected: yael, sourceSpan: { text: query } }]);
    expect(plan.requiresConfirmation).toBe(true);
    expect(plan.canonicalText).toContain('(mailto:' + yael.email + ') על הפגישה');
    expect(hyperOutlookPersonArguments('outlook_search_people', {}, text)).toEqual({ query });
    const missing = await parse([similar]);
    expect(missing.people).toMatchObject([{ query, selected: null }]);
    expect(missing.canonicalText).not.toContain('mailto:');
  });

  it('uses the complete name with English directories and preserves uncertainty between matching spellings', async () => {
    const text = 'שלח מייל לבן שבת יעל ותבקש ממנה לעדכן אותי';
    const latin = { ...yael, name: 'Yael Ben Shabbat' };
    const other = { ...similar, name: 'Yael Ben David' };
    const plan = await makeParser({ directory: [other, latin] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ query: 'בן שבת יעל', selected: latin }]);
    const ambiguous = await makeParser({ directory: [latin, { ...other, name: 'Yael Ben Shabat' }] })
      .parse({ text, settings: SETTINGS, signedIn: true });
    expect(ambiguous.people).toMatchObject([{ selected: null, status: 'ambiguous' }]);
    expect(ambiguous.canonicalText).not.toContain('mailto:');
  });

  it('keeps a repeated preposition before a recipient named Shani distinct from a weekday', async () => {
    const shani = { ...DANA_HE, name: 'שני כהן' };
    const plan = await makeParser({ directory: [nave, shani] }).parse({
      text: 'שלח מייל לנווה דנן ולשני כהן ותבקש מהם לשלוח את המצגת', settings: SETTINGS, signedIn: true,
    });
    expect(plan.people).toMatchObject([{ selected: nave }, { selected: shani }]);
  });

  it.each([
    [similar, 'ביום שבת בשבע'], [similar, 'בשבת בבוקר'], [similar, 'שבת הבאה'],
    [yael, 'ביום שבת בשבע'], [yael, 'מחר בשעה תשע'],
  ] as const)('separates the meeting date from a compound surname (%s, %s)', async (person, tail) => {
    const text = 'קבע פגישה עם ' + person.name + ' ' + tail;
    const plan = await makeParser({ directory: [similar, yael] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ role: 'attendee', query: person.name, selected: person, sourceSpan: { text: person.name } }]);
    expect(plan.canonicalText).toContain('(mailto:' + person.email + ') ' + tail);
  });

  it.each([
    'ותבקש ממנו לשלוח לי את המצגת שבוע הבא', 'ותבקשי ממנו לשלוח לי את הדוח',
    'ותזכיר לו לשלוח את הקובץ', 'ותשאל אותו אם יש עדכון', 'ובקש ממנו לאשר',
    'ותעדכן אותו לגבי הפגישה', 'ותגיד לו תודה', 'ותצרף את המצגת', 'ותשלח לו את הדוח',
  ])('keeps a follow-up instruction out of the recipient list (%s)', async tail => {
    const text = 'שלח מייל תזכורת לדנן נווה ' + tail;
    const plan = await makeParser({ directory: [nave, DANA_HE] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ id: 'person-1', role: 'to', query: 'דנן נווה', selected: nave, sourceSpan: { text: 'דנן נווה' } }]);
    expect(plan.requiresConfirmation).toBe(true);
    expect(plan.canonicalText.match(/mailto:/g)).toHaveLength(1);
    expect(plan.canonicalText).toContain('(mailto:' + nave.email + ') ' + tail);
    expect(hyperOutlookPersonArguments('outlook_search_people', {}, text)).toEqual({ query: 'דנן נווה' });
  });

  it.each(['ודנה כהן', 'ולדנה כהן'])('keeps an actual second recipient before a follow-up (%s)', async second => {
    const text = 'שלח מייל לדנן נווה ' + second + ' ותבקש מהם לשלוח לי את המצגת';
    const plan = await makeParser({ directory: [nave, DANA_HE] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([
      { id: 'person-1', role: 'to', selected: nave, sourceSpan: { text: 'דנן נווה' } },
      { id: 'person-2', role: 'to', selected: DANA_HE, sourceSpan: { text: 'דנה כהן' } },
    ]);
    expect(plan.canonicalText.match(/mailto:/g)).toHaveLength(2);
    expect(plan.canonicalText).toContain('ותבקש מהם לשלוח לי את המצגת');
    expect(hyperOutlookPersonArguments('outlook_search_people', {}, text)).toEqual({});
  });

  it.each([
    ['כהן בת שבע', 'בת שבע כהן', 'בת כהן'],
    ['כהן שני', 'שני כהן', 'כהן'],
    ['בן דוד בת שבע', 'בת שבע בן דוד', 'בת בן דוד'],
  ])('keeps surname-first given names intact when a shorter contact exists (%s)', async (query, name, shorter) => {
    const recipient = { ...DANA_HE, name };
    const other = { ...recipient, name: shorter, email: 'wrong@corp.example' };
    const text = 'שלח מייל ל' + query + ' על הפגישה';
    const plan = await makeParser({ directory: [other, recipient] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ id: 'person-1', role: 'to', query, sourceSpan: { text: query }, selected: recipient }]);
    expect(plan.canonicalText).not.toContain(other.email);
    expect(plan.canonicalText).toContain('על הפגישה');
    expect(plan.requiresConfirmation).toBe(true);
    expect(hyperOutlookPersonArguments('outlook_search_people', {}, text)).toEqual({ query });
    expect(hyperOutlookPersonArguments('outlook_search_people', { query: query.split(' ').slice(0, -1).join(' ') }, text)).toEqual({ query });
    const onlyShort = await makeParser({ directory: [other] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(onlyShort.people).toMatchObject([{ query, selected: null }]);
  });

  it.each(['ביום שני', 'שני הבא', 'שני בבוקר', 'בשבע', 'בעוד שני שבועות'])('keeps the date outside a meeting name (%s)', async tail => {
    const plan = await makeParser({ directory: [DANA_HE] }).parse({
      text: 'קבע פגישה עם דנה כהן ' + tail, settings: SETTINGS, signedIn: true,
    });
    expect(plan.people).toMatchObject([{ query: 'דנה כהן', selected: DANA_HE }]);
    expect(plan.canonicalText).toContain(tail);
  });

  it.each(['נווה דנן', 'Nave Danan'])('reconciles a surname-first Whisper pause only with evidence for %s', async name => {
    const recipient = { ...DANA_HE, name };
    const text = 'שלח מייל תזכורת לדנן, נווה על המצגת שהוא צריך לשלוח לי שבוע הבא';
    const plan = await makeParser({ directory: [recipient] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ id: 'person-1', role: 'to', query: 'דנן נווה', rawName: 'דנן, נווה',
      sourceSpan: { text: 'דנן, נווה' }, selected: recipient }]);
    const span = plan.people[0]!.sourceSpan!;
    expect(plan.cleanedCommand.slice(span.start, span.end)).toBe(span.text);
    expect(plan.canonicalText.match(/mailto:/g)).toHaveLength(1);
    expect(plan.canonicalText).toContain('על המצגת שהוא צריך לשלוח לי שבוע הבא');
    expect(plan.requiresConfirmation).toBe(true);
  });

  it('keeps explicit lists separate and never chooses between duplicate names across a spoken comma', async () => {
    const shared = { ...DANA_HE, name: 'נווה דנן' };
    const duplicate = { ...shared, email: 'other@corp.example' };
    const text = 'שלח מייל לדנן, נווה על המצגת';
    const uncertain = await makeParser({ directory: [shared, duplicate] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(uncertain.people).toMatchObject([{ query: 'דנן נווה', selected: null, status: 'ambiguous' }]);
    expect(uncertain.canonicalText).not.toContain('mailto:');
    const request = vi.fn(async () => ({ people: [shared], cutShort: true }));
    const partial = await new HyperVoiceCommandParser({ peopleResolver: new HyperPeopleResolver({ request } as never) })
      .parse({ text, settings: SETTINGS, signedIn: true });
    expect(partial.people).toMatchObject([{ query: 'דנן נווה', cutShort: true, selected: null }]);
    expect(partial.canonicalText).not.toContain('mailto:');
    for (const names of ['ישראל, דנה', 'ישראל ישראלי, דנה כהן', 'ישראל ישראלי ודנה כהן']) {
      const list = await makeParser({ directory: [ISRAEL, DANA_HE] }).parse({
        text: 'שלח מייל ל' + names + ' על התקציב', settings: SETTINGS, signedIn: true,
      });
      expect(list.people).toMatchObject([{ id: 'person-1', selected: ISRAEL }, { id: 'person-2', selected: DANA_HE }]);
    }
  });

  it.each([
    'חפש מיילים מערן בזל שלא נקראו',
    'חפש מיילים מערן בזל, שטרם נקראו',
    'חפש את המיילים מערן בזל שעדיין לא קראתי',
    'חפש מיילים מערן בזל לא קרואים',
    'חפש הודעות מערן בזל שרק לא נקראו',
    'חפש הודעות לא קרואות מאת ערן בזל',
    'חפש מיילים שלא נקראו מערן בזל',
    'חפש מיילים מערן בזל משלשום שטרם קראתי',
  ])('separates the unread filter and sender in typed and confirmed voice mail (%s)', async text => {
    const sender = { ...DANA_HE, name: 'ערן בזל' };
    const plan = await makeParser({ directory: [sender] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ id: 'person-1', query: sender.name, selected: sender, role: 'from', sourceSpan: { text: sender.name } }]);
    const filters = { max: 12, cursor: 'stable-page', folder: 'AA21', subject: 'תקציב', since: '2026-12-18', before: '2026-12-21' };
    const apply = (command: string, input: object) => hyperOutlookPersonArguments('outlook_list_messages', input, command);
    expect(apply(text, filters)).toEqual({ ...filters, from: sender.name, unreadOnly: true });
    expect(apply(text, { ...filters, from: 'resolved@corp.example' })).toEqual({ ...filters, from: 'resolved@corp.example', unreadOnly: true });
    expect(apply(plan.canonicalText, { ...filters, unreadOnly: false })).toEqual({ ...filters, from: sender.email, unreadOnly: true });
    expect(hyperOutlookPersonArguments('outlook_search_people', {}, text)).toEqual({ query: sender.name });
  });

  it('repairs a trailing unread clause in the model sender without treating the subject as a filter', () => {
    const input = { max: 4, from: 'מערן בזל שלא נקראו' };
    expect(hyperOutlookPersonArguments('outlook_list_messages', input, 'חפש מיילים מערן בזל שלא נקראו')).toEqual({
      max: 4, from: 'ערן בזל', unreadOnly: true,
    });
    expect(hyperOutlookPersonArguments('outlook_list_messages', input, 'חפש מיילים מערן בזל, שלא נקראו')).toEqual({
      max: 4, from: 'ערן בזל', unreadOnly: true,
    });
    expect(hyperOutlookPersonArguments('outlook_list_messages', {}, 'חפש מיילים מערן בזל בנושא מיילים שלא נקראו')).toEqual({ from: 'ערן בזל' });
  });

  it('keeps senders whose names start like the pronouns ממנו and ממנה', () => {
    expect(hyperOutlookPersonArguments('outlook_list_messages', {}, 'חפש מיילים ממנור כהן')).toEqual({ from: 'מנור כהן' });
    expect(hyperOutlookPersonArguments('outlook_list_messages', {}, 'חפש מיילים ממנו')).toEqual({});
    expect(hyperOutlookPersonArguments('outlook_list_messages', {}, 'חפש מיילים ממנו.')).toEqual({});
    expect(hyperOutlookPersonArguments('outlook_list_messages', {}, 'חפש מיילים ממנה, מהשבוע')).toEqual({});
  });

  it('uses actual directory addresses for alef/ayin variants while keeping uncertainty visible', async () => {
    const text = 'חפש מיילים מארן בזל ותראה אם יש לי משימות ממנו';
    const sender = { ...DANA_HE, name: 'ערן בזל' };
    const plan = await makeParser({ directory: [sender] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ role: 'from', query: 'ארן בזל', status: 'fuzzy', selected: sender, sourceSpan: { text: 'ארן בזל' } }]);
    expect(plan.requiresConfirmation).toBe(true);
    expect(hyperOutlookPersonArguments('outlook_list_messages', {}, plan.canonicalText)).toEqual({ from: sender.email });
    const other = { ...sender, email: 'other@corp.example' };
    const ambiguous = await makeParser({ directory: [sender, other] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(ambiguous.people).toMatchObject([{ status: 'ambiguous', selected: null }]);
    expect(ambiguous.canonicalText).not.toContain('mailto:');
    const homophone = await makeParser({ directory: [sender, { ...other, name: 'ארן בזל' }] })
      .parse({ text, settings: SETTINGS, signedIn: true });
    expect(homophone.people).toMatchObject([{ status: 'ambiguous', selected: null }]);
    expect(homophone.canonicalText).not.toContain('mailto:');
    const missing = await makeParser({ directory: [] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(missing.people).toMatchObject([{ query: 'ארן בזל', selected: null }]);
  });

  it.each([
    ['שלח מייל תזכורת קצרה לבן דוד נווה על המצגת', 'נווה בן דוד', 'בן דוד נווה'],
    ['שלחי מייל לבת שבע בן דוד בנושא הכנס', 'בת שבע בן דוד', 'בת שבע בן דוד'],
    ['תשלח מייל תזכורת לבן־דוד נווה דנן לגבי הכנס', 'נווה דנן בן דוד', 'בן דוד נווה דנן'],
    ['שלח מייל תזכורת לדנן נווה על המצגת', 'Nave Danan', 'דנן נווה'],
    ['כתוב מייל אל בן דוד נווה דנן שהוא צריך לשלוח לי את הקובץ', 'Nave Danan Ben David', 'בן דוד נווה דנן'],
    ['תכתוב לשני כהן מייל על ישיבת הצוות', 'שני כהן', 'שני כהן'],
  ])('preserves compound and mixed-script directory names in %s', async (text, name, query) => {
    const recipient = { ...DANA_HE, name };
    const plan = await makeParser({ directory: [recipient] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ query, selected: recipient, role: 'to' }]);
  });

  it('keeps ambiguous senders unselected and ignores replacement at-signs before the mail noun', async () => {
    const sender = { ...DANA_HE, name: 'ערן בזל' };
    const plan = await makeParser({ directory: [sender, { ...sender, email: 'other@corp.example' }] }).parse({
      text: 'חפש את המיילים שקיבלתי מערן בזל ותראה אם יש לי משימות ממנו',
      voiceReplacements: DEFAULT_HYPER_VOICE_REPLACEMENTS, settings: SETTINGS, signedIn: true,
    });
    expect(plan.intent).toBe('mail-search');
    expect(plan.people).toMatchObject([{ query: 'ערן בזל', selected: null, status: 'ambiguous', role: 'from' }]);
    expect(plan.missingTools).toEqual([]);
  });

  it('never appends a recipient invented by optional refinement', async () => {
    const plan = await makeParser({ refineWithLlm: async () => JSON.stringify({ intent: 'email', people: ['Aaron Mitchell'] }) })
      .parse({ text: 'כתוב מייל על הכנס הקרוב', settings: SETTINGS, signedIn: true });
    expect(plan.people).toHaveLength(0);
    expect(plan.canonicalText).not.toContain('mailto:');
  });

  it('extracts the recipient in spoken reminder mail, preserving the topic outside the name', async () => {
    const recipient = { ...DANA_HE, name: 'נווה דנן' };
    const plan = await makeParser({ directory: [recipient] }).parse({
      text: 'שלח מייל תזכורת לדנן נווה על המצגת שהוא צריך לשלוח לי שבוע הבא', settings: SETTINGS, signedIn: true,
    });
    expect(plan.people).toMatchObject([{ query: 'דנן נווה', selected: recipient, role: 'to' }]);
    expect(plan.canonicalText).toContain('על המצגת שהוא צריך לשלוח לי שבוע הבא');
  });

  it('distinguishes a sender lookup from an instruction to send mail', async () => {
    const sender = { ...DANA_HE, name: 'ערן בזל' };
    const plan = await makeParser({ directory: [sender] }).parse({
      text: 'חפש מיילים מערן בזל, ותראה אם יש לי משימות ממנו', settings: SETTINGS, signedIn: true,
    });
    expect(plan.people).toMatchObject([{ query: 'ערן בזל', selected: sender, role: 'from' }]);
    expect(plan.missingTools).not.toContain('outlook_send_message');
  });

  it.each([
    'בשלושת הימים האחרונים', 'משני השבועות האחרונים', 'בשתי השעות האחרונות',
    'בארבעת החודשים האחרונים', 'במהלך השבוע שעבר', 'מאתמול', 'בשבועיים האחרונים',
    'ב-30 הימים האחרונים', 'בחצי השעה האחרונה', 'שבוע הבא', 'ובנושא התקציב',
  ])('keeps "%s" outside the spoken sender and preserves typed mail filters', async tail => {
    const sender = { ...DANA_HE, name: 'ערן בזל' };
    const text = `חפש מיילים מערן בזל ${tail}`;
    const plan = await makeParser({ directory: [sender] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ query: sender.name, selected: sender, role: 'from', sourceSpan: { text: sender.name } }]);
    expect(plan.canonicalText).toContain(`(mailto:${sender.email}) ${tail}`);

    const filters = { since: '2026-12-18', before: '2026-12-21', subject: 'תקציב', unreadOnly: true, max: 10 };
    for (const args of [filters, { ...filters, from: `מערן בזל ${tail}` }]) {
      expect(hyperOutlookPersonArguments('outlook_list_messages', args, text)).toEqual({ ...filters, from: sender.name });
    }
    expect(hyperOutlookPersonArguments('outlook_search_people', { query: `ערן בזל ${tail}` }, text)).toEqual({ query: sender.name });
  });

  it.each([
    ['שלח מייל לנווה דנן וייס על הפגישה', 'נווה דנן וייס', 'נווה דנן וייס', 'to'],
    ['שלח מייל לדנן וייס נווה על הפגישה', 'דנן וייס נווה', 'נווה דנן וייס', 'to'],
    ['שלח מייל לדנן וייס נווה על הפגישה', 'דנן וייס נווה', 'Nave Danan Weiss', 'to'],
    ['שלח מייל לשני ורדי כהן בנושא הדוח', 'שני ורדי כהן', 'שני ורדי כהן', 'to'],
    ['חפש מיילים מיעל כהן וינר בשלושת הימים האחרונים', 'יעל כהן וינר', 'יעל כהן וינר', 'from'],
  ])('preserves a ו in a compound name in %s', async (text, query, name, role) => {
    const person = { ...DANA_HE, name };
    const plan = await makeParser({ directory: [person] }).parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ query, role, selected: person, sourceSpan: { text: query } }]);
    expect(hyperOutlookPersonArguments('outlook_search_people', {}, text)).toEqual({ query });
    if (role === 'from') expect(hyperOutlookPersonArguments('outlook_list_messages', {}, text)).toEqual({ from: query });
  });

  it('resolves the entire name before a possible list and keeps duplicate matches unselected', async () => {
    const name = 'יעל כהן וולף לוי';
    const matches = ['one', 'two'].map(id => ({ ...DANA_HE, name, email: `${id}@corp.example` }));
    const request = vi.fn(async (_op: string, { queries }: { queries: string[] }) => ({
      people: queries[0] === name ? matches : [], cutShort: false,
    }));
    const plan = await new HyperVoiceCommandParser({ peopleResolver: new HyperPeopleResolver({ request } as never) })
      .parse({ text: `שלח מייל ל${name} על התקציב`, settings: SETTINGS, signedIn: true });
    expect(request.mock.calls.map(([, args]) => args.queries[0])).toEqual([name]);
    expect(plan.people).toMatchObject([{ query: name, status: 'ambiguous', selected: null }]);
    expect(plan.canonicalText).not.toContain('mailto:');
  });

  it('does not select a shorter contact when the compound surname is unknown', async () => {
    const plan = await makeParser({ directory: [{ ...DANA_HE, name: 'נווה דנן' }] })
      .parse({ text: 'שלח מייל לנווה דנן וייס על הפגישה', settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ query: 'נווה דנן וייס', status: 'unresolved', selected: null }]);
  });

  it('does not split an inconclusive directory lookup into separate recipients', async () => {
    const request = vi.fn(async () => ({ people: [], cutShort: true }));
    const plan = await new HyperVoiceCommandParser({ peopleResolver: new HyperPeopleResolver({ request } as never) })
      .parse({ text: 'שלח מייל לנווה דנן וייס על הפגישה', settings: SETTINGS, signedIn: true });
    expect(request).toHaveBeenCalledOnce();
    expect(plan.people).toMatchObject([{ query: 'נווה דנן וייס', cutShort: true, selected: null }]);
  });

  it('keeps a compound surname intact inside a list with a plain mention', async () => {
    const person = { ...DANA_HE, name: 'נווה דנן וייס', email: 'nave@corp.example' };
    const plan = await makeParser({ directory: [person, DANA_HE] }).parse({
      text: 'קבע פגישה עם @נווה דנן וייס ודנה כהן בשבוע הבא', settings: SETTINGS, signedIn: true,
    });
    expect(plan.people).toMatchObject([
      { id: 'person-1', selected: person, sourceSpan: { text: '@נווה דנן וייס' } },
      { id: 'person-2', selected: DANA_HE, sourceSpan: { text: 'דנה כהן' } },
    ]);
    expect(plan.normalizedText).toBe('@abby קבע פגישה עם @נווה דנן וייס ו @דנה כהן בשבוע הבא');
  });

  it('keeps an ambiguous short second recipient for confirmation', async () => {
    const plan = await makeParser().parse({ text: 'שלח מייל לישראל ישראלי ודנה על הפגישה', settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ selected: ISRAEL }, { query: 'דנה', status: 'ambiguous', selected: null }]);
  });

  it('distinguishes two given names from a two-word name using the directory', async () => {
    const parser = makeParser({ directory: [ISRAEL, DANA_HE, { ...AARON, name: 'ישראל וייס' }] });
    const parse = (names: string) => parser.parse({ text: `שלח מייל ל${names} על הפגישה`, settings: SETTINGS, signedIn: true });
    expect((await parse('ישראל וייס')).people).toMatchObject([{ query: 'ישראל וייס', status: 'exact' }]);
    expect((await parse('ישראל ודנה')).people).toMatchObject([{ query: 'ישראל' }, { query: 'דנה', selected: DANA_HE }]);
  });

  it.each([
    ['שלח מייל לישראל ישראלי ודנה כהן על התקציב', 'to'],
    ['שלח מייל לישראל ישראלי ולדנה כהן על התקציב', 'to'],
    ['חפש מיילים מישראל ישראלי ומדנה כהן בשלושת הימים האחרונים', 'from'],
  ])('keeps distinct people in %s', async (text, role) => {
    const plan = await makeParser().parse({ text, settings: SETTINGS, signedIn: true });
    expect(plan.people).toMatchObject([{ selected: ISRAEL, role }, { selected: DANA_HE, role }]);
    expect(hyperOutlookPersonArguments('outlook_search_people', {}, text)).toEqual({});
    expect(hyperOutlookPersonArguments('outlook_list_messages', {}, text)).toEqual({});
  });

  it('parses the signature English meeting command, resolves Abby + Aaron Mitchel, and flags missing write tools', async () => {
    const parser = makeParser();
    const plan = await parser.parse({
      text: 'Tell Abby to set meeting with Aaron Mitchel tomorrow at six PM',
      settings: SETTINGS,
      signedIn: true,
    });

    expect(plan.language).toBe('en');
    expect(plan.intent).toBe('meeting');
    expect(plan.resolvedBot).toMatchObject({ id: 'abby', handle: '@abby', confidence: 'exact' });
    expect(plan.targetRoomId).toBe('dm-abby');
    expect(plan.people).toHaveLength(1);
    expect(plan.people[0]).toMatchObject({
      rawName: 'Aaron Mitchel',
      query: 'Aaron Mitchel',
      role: 'attendee',
      status: 'fuzzy',
      selected: AARON,
    });
    expect(plan.normalizedText).toBe('@abby set meeting with @Aaron Mitchell tomorrow at six PM');
    expect(plan.canonicalText).toBe('@abby set meeting with @[Aaron Mitchell](mailto:aaron.mitchell@corp.example) tomorrow at six PM');
    expect(plan.missingTools).toEqual(['outlook_create_event', 'outlook_search_people']);
    expect(plan.requiresConfirmation).toBe(true);
  });

  it('extracts multiple people and CC recipients in English email commands without capturing topic words', async () => {
    const parser = makeParser();
    const plan = await parser.parse({
      text: 'Ask Abby to send an email to Aaron Mitchell and Dana Cohen cc Lee Levi about the budget',
      settings: SETTINGS,
      signedIn: true,
    });

    expect(plan.intent).toBe('email');
    expect(plan.resolvedBot?.id).toBe('abby');
    expect(plan.people.map((p) => [p.selected?.email, p.role])).toEqual([
      ['aaron.mitchell@corp.example', 'to'],
      ['dana.cohen@corp.example', 'to'],
      ['lee.levi@corp.example', 'cc'],
    ]);
    expect(plan.normalizedText).toContain('@Aaron Mitchell');
    expect(plan.normalizedText).toContain('@Dana Cohen');
    expect(plan.normalizedText).toContain('@Lee Levi');
    expect(plan.normalizedText).toContain('about the budget');
    expect(plan.missingTools).toContain('outlook_send_message');
  });

  it('parses Hebrew meeting command with Hebrew bot (@משה) and Hebrew employee (@ישראל ישראלי)', async () => {
    const parser = makeParser();
    const plan = await parser.parse({
      text: 'תגיד למשה לקבוע פגישה עם ישראל ישראלי מחר בשש בערב',
      settings: SETTINGS,
      signedIn: true,
    });

    expect(plan.language).toBe('he');
    expect(plan.intent).toBe('meeting');
    expect(plan.resolvedBot).toMatchObject({ id: 'bot', name: 'משה', handle: '@משה', confidence: 'exact' });
    expect(plan.targetRoomId).toBe('dm-bot');
    expect(plan.people).toHaveLength(1);
    expect(plan.people[0]).toMatchObject({
      query: 'ישראל ישראלי',
      status: 'exact',
      selected: ISRAEL,
    });
    expect(plan.normalizedText).toBe('@משה לקבוע פגישה עם @ישראל ישראלי מחר בשש בערב');
    expect(plan.canonicalText).toBe('@משה לקבוע פגישה עם @[ישראל ישראלי](mailto:israel.israeli@corp.example) מחר בשש בערב');
    expect(plan.missingTools).toEqual([]);
  });

  it('parses Hebrew email command with glued ל prefix on both bot (לאבי) and employee (לישראל ישראלי)', async () => {
    const parser = makeParser();
    const plan = await parser.parse({
      text: 'תגידי לאבי לשלוח מייל לישראל ישראלי על הדוח השבועי',
      settings: SETTINGS,
      signedIn: true,
    });

    expect(plan.language).toBe('he');
    expect(plan.intent).toBe('email');
    expect(plan.resolvedBot).toMatchObject({ id: 'bot-2', name: 'אבי', handle: '@אבי' });
    expect(plan.people).toHaveLength(1);
    expect(plan.people[0]).toMatchObject({
      query: 'ישראל ישראלי',
      role: 'to',
      status: 'exact',
      selected: ISRAEL,
    });
    expect(plan.canonicalText).toContain('@אבי');
    expect(plan.canonicalText).toContain('@[ישראל ישראלי](mailto:israel.israeli@corp.example)');
    expect(plan.canonicalText).toContain('על הדוח השבועי');
    expect(plan.missingTools).toEqual(['outlook_send_message']);
  });

  it('splits multiple Hebrew co-workers joined by attached ו (ישראל ישראלי ודנה כהן)', async () => {
    const parser = makeParser();
    const plan = await parser.parse({
      text: 'תגיד למשה לקבוע פגישה עם ישראל ישראלי ודנה כהן מחר',
      settings: SETTINGS,
      signedIn: true,
    });

    expect(plan.people.map((p) => p.selected?.email)).toEqual([
      'israel.israeli@corp.example',
      'dana.he@corp.example',
    ]);
  });

  it('routes replacement mentions to the directory even when they start with a bot name', async () => {
    const abbyJones = { ...AARON, name: 'Abby Jones', email: 'abby.jones@corp.example' };
    const parser = makeParser({ directory: [abbyJones] });
    const input = {
      settings: SETTINGS,
      signedIn: true,
      voiceReplacements: DEFAULT_HYPER_VOICE_REPLACEMENTS,
    };
    const plan = await parser.parse({ ...input, text: 'look for Abby Jones' });
    expect(plan.resolvedBot?.confidence).toBe('default');
    expect(plan.people).toMatchObject([{ selected: abbyJones, sourceSpan: { text: '@Abby Jones' } }]);

    const group = await parser.parse({ ...input, text: '@abby and @משה look for Abby Jones' });
    expect(group.groupBotIds).toEqual(['abby', 'bot']);
    expect(group.people).toMatchObject([{ selected: abbyJones, sourceSpan: { text: '@Abby Jones' } }]);

    const people = await parser.parse({ ...input, text: 'open a chat with find person Abby and משה',
      voiceReplacements: [{ phrase: 'find person', kind: 'mention' }] });
    expect(people.groupBotIds).toBeUndefined();
    expect(people.people[0]).toMatchObject({ selected: abbyJones });
  });

  it('falls back to the explicit first name when the words after it do not match', async () => {
    const shani = { ...DANA_HE, name: 'שני כהן', email: 'shani@corp.example' };
    const plan = await makeParser({ directory: [shani] }).parse({
      text: 'חפש את שני אצלנו',
      settings: SETTINGS,
      signedIn: true,
      voiceReplacements: DEFAULT_HYPER_VOICE_REPLACEMENTS,
    });

    expect(plan.people).toMatchObject([{ query: 'שני', selected: shani, sourceSpan: { text: '@שני' } }]);
    expect(plan.canonicalText).toBe('@abby חפש @[שני כהן](mailto:shani@corp.example) אצלנו');
  });

  it('keeps the Hebrew meeting time outside the attendee name', async () => {
    const batSheva = { ...DANA_HE, name: 'בת שבע כהן', email: 'batsheva@corp.example' };
    const request = vi.fn(async () => ({ people: [batSheva], cutShort: false }));
    const parser = new HyperVoiceCommandParser({
      peopleResolver: new HyperPeopleResolver({ request } as never),
    });
    const plan = await parser.parse({
      text: 'קבע פגישה עם כהן בשבע',
      settings: SETTINGS,
      signedIn: true,
    });

    expect(plan.people).toMatchObject([{ query: 'כהן', selected: batSheva, sourceSpan: { text: 'כהן' } }]);
    expect(plan.canonicalText).toBe('@abby קבע פגישה עם @[בת שבע כהן](mailto:batsheva@corp.example) בשבע');
  });

  it('uses the directory deadline to look up דוד before the email time cue', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const david = { ...DANA_HE, name: 'דוד כהן', email: 'david@corp.example' };
      const request = vi.fn(async (_op: string, { queries }: { queries: string[] }) => {
        if (queries[0] === 'דוד') return { people: [david], cutShort: false };
        return new Promise(() => {});
      });
      const parser = new HyperVoiceCommandParser({
        peopleResolver: new HyperPeopleResolver({ request } as never, 500),
      });
      const pending = parser.parse({
        text: 'שלח מייל לדוד מחר',
        settings: SETTINGS,
        signedIn: true,
      });

      await vi.advanceTimersByTimeAsync(500);
      const plan = await pending;
      expect(plan.people).toMatchObject([{ role: 'to', query: 'דוד', selected: david }]);
      expect(request.mock.calls.map(([, { queries }]) => queries[0])).toEqual(['דוד']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('limits a plain mention to the longest resolved name and preserves the rest of the command', async () => {
    const parser = makeParser();
    const plan = await parser.parse({
      text: 'look @Mitchell Aaron quickly',
      settings: SETTINGS,
      signedIn: true,
    });
    expect(plan.people).toMatchObject([
      { selected: AARON, sourceSpan: { text: '@Mitchell Aaron' } },
    ]);
    expect(plan.canonicalText).toContain('@[Aaron Mitchell](mailto:aaron.mitchell@corp.example) quickly');
  });

  it('keeps additional Hebrew recipients after replacing a meeting phrase', async () => {
    const parser = makeParser();
    const plan = await parser.parse({
      text: 'קבע פגישה עם @ישראלי ישראל ודנה כהן מחר',
      settings: SETTINGS,
      signedIn: true,
    });
    expect(plan.people.map(({ selected }) => selected?.email)).toEqual([
      'israel.israeli@corp.example',
      'dana.he@corp.example',
    ]);
  });

  it('parses mixed English+Hebrew voice commands in both directions', async () => {
    const parser = makeParser();

    const heBotEnPerson = await parser.parse({
      text: 'תגיד ל-Abby לקבוע פגישה עם Aaron Mitchel מחר ב-10',
      settings: SETTINGS,
      signedIn: true,
    });
    expect(heBotEnPerson.language).toBe('mixed');
    expect(heBotEnPerson.intent).toBe('meeting');
    expect(heBotEnPerson.resolvedBot?.id).toBe('abby');
    expect(heBotEnPerson.people[0]?.selected).toEqual(AARON);

    const enBotHePerson = await parser.parse({
      text: 'Tell אבי to email ישראל ישראלי about the Q4 release',
      settings: SETTINGS,
      signedIn: true,
    });
    expect(enBotHePerson.language).toBe('mixed');
    expect(enBotHePerson.intent).toBe('email');
    expect(enBotHePerson.resolvedBot?.id).toBe('bot-2');
    expect(enBotHePerson.people[0]?.selected).toEqual(ISRAEL);
  });

  it('surfaces ambiguous and unresolved person slots cleanly for Step 1 confirmation', async () => {
    const parser = makeParser();

    const ambiguous = await parser.parse({
      text: 'Tell Abby to set meeting with Aaron tomorrow at 5 PM',
      settings: SETTINGS,
      signedIn: true,
    });
    expect(ambiguous.people[0]).toMatchObject({ status: 'ambiguous', selected: null });
    expect(ambiguous.people[0]!.candidates).toHaveLength(2);
    expect(ambiguous.normalizedText).toContain('@Aaron');

    const unresolved = await parser.parse({
      text: 'Tell Abby to email Unknown Person about the roadmap',
      settings: SETTINGS,
      signedIn: true,
    });
    expect(unresolved.people[0]).toMatchObject({ status: 'unresolved', selected: null, candidates: [] });
  });

  it('refines an email recipient after an approximate group size', async () => {
    const dana = { ...DANA, name: 'Dana Levy', email: 'dana.levy@corp.example' };
    const refineWithLlm = vi.fn(async () => JSON.stringify({ intent: 'email', people: ['Dana Levy'] }));
    const plan = await makeParser({ directory: [dana], refineWithLlm }).parse({
      text: 'Send an email to about ten people including Dana Levy',
      settings: SETTINGS,
      signedIn: true,
    });

    expect(refineWithLlm).toHaveBeenCalledOnce();
    expect(plan.people).toMatchObject([{ role: 'to', selected: dana, sourceSpan: { text: 'Dana Levy' } }]);
  });

  it('uses optional LLM refinement for unusual phrasing and never fails when LLM throws', async () => {
    const withLlm = makeParser({
      refineWithLlm: vi.fn(async () => JSON.stringify({ intent: 'meeting', people: ['Aaron Mitchel'] })),
    });
    const plan = await withLlm.parse({
      text: 'Tell Abby Aaron Mitchel needs an invite for 3pm tomorrow',
      settings: SETTINGS,
      signedIn: true,
    });
    expect(plan.intent).toBe('meeting');
    expect(plan.people[0]?.selected).toEqual(AARON);

    const brokenLlm = makeParser({
      refineWithLlm: vi.fn(async () => { throw new Error('endpoint offline'); }),
    });
    const safe = await brokenLlm.parse({
      text: 'Tell Abby what meetings I have tomorrow',
      settings: SETTINGS,
      signedIn: true,
    });
    expect(safe.intent).toBe('general');
    expect(safe.resolvedBot?.id).toBe('abby');
  });

  it('handles unsigned-in state gracefully without throwing', async () => {
    const parser = makeParser();
    const plan = await parser.parse({
      text: 'Set a meeting with Aaron Mitchel tomorrow',
      settings: null,
      signedIn: false,
    });
    expect(plan.signedIn).toBe(false);
    expect(plan.resolvedBot).toBeNull();
    expect(plan.warnings[0]).toMatch(/Sign in/i);
    expect(plan.people[0]?.selected).toEqual(AARON);
  });
});
