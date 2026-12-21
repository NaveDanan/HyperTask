import { describe, expect, it, vi } from 'vitest';
import type { HyperAssistantPerson } from '@shared/HyperAssistant';
import { hyperBotsWithDirectRooms, type HyperBotsSettings } from '@shared/HyperBots';
import { DEFAULT_HYPER_VOICE_REPLACEMENTS } from '@shared/HyperVoiceReplacements';
import { HyperPeopleResolver } from './HyperPeopleResolver';
import { HyperVoiceCommandParser } from './HyperVoiceCommandParser';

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
