import { describe, expect, it } from 'vitest';
import { hyperHubExtract, type HyperHubAuthoredMail } from './HyperHubExtraction';
import {
  hyperCutText,
  hyperExtractOriginalMessageText,
  hyperNormalizeSummarizedTitle,
  hyperStripSubjectPrefixes,
  hyperSummarizeTriageDescription,
  hyperSummarizeTriageTitle,
  hyperSummarizeTriageTodo,
  hyperValidateTriageTodo,
} from './HyperTriageSummary';

const BIDI_MARK = /[؜‎‏‪-‮⁦-⁩]/;
/** With the u flag a surrogate range matches only half a pair, never a whole emoji. */
const LONE_SURROGATE = /[\ud800-\udfff]/u;

/** The Outlook source path without Outlook: extract each request, then summarize it as a to-do. */
function todos(body: string, subject: string, sender: string, mail: Partial<HyperHubAuthoredMail> = {}) {
  const aliases = ['Nave', 'נווה'];
  // Tuesday 8 December 2026, 10:00 in Jerusalem.
  return hyperHubExtract({ aliases, to: ['Nave'], folder: 'inbox', distributionList: false, authoredAt: '2026-12-08T08:00:00Z',
    zone: 'Asia/Jerusalem', ...mail, body }).map(candidate => hyperSummarizeTriageTodo({
    excerpt: candidate.excerpt, originalText: body, subject, sender, rule: candidate.rule, aliases, cohort: candidate.cohort,
    resolvedDate: candidate.resolvedDate,
  }));
}

describe('HyperTriageSummary', () => {
  it('condenses raw Hebrew request sentences (including the division prioritization example) into concise actionable titles', () => {
    expect(hyperSummarizeTriageTitle({
      excerpt: 'תוכל לתעדף אותם מבחינת החטיבה בבקשה?',
      cohort: 'he',
      rule: 'Request addressed to you',
    })).toBe('לתעדף אותם מבחינת החטיבה');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'היי נווה, תוכל בבקשה לתעדף את משימות החטיבה תודה רבה!',
      cohort: 'he',
      rule: 'Request addressed to you',
    })).toBe('לתעדף את משימות החטיבה');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'היי נווה תוכל לבדוק את הדוח הרבעוני?',
      cohort: 'he',
      rule: 'Request addressed to you',
    })).toBe('לבדוק את הדוח הרבעוני');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'יעל, נא לשלוח את קובץ ה-QA מחר.',
      aliases: ['Yael', 'יעל'],
      cohort: 'mixed',
      rule: 'Request addressed to you',
    })).toBe('לשלוח את קובץ ה-QA');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'אפשר שתשלח לי את המצגת המעודכנת בבקשה?',
      cohort: 'he',
      rule: 'Request addressed to you',
    })).toBe('לשלוח את המצגת המעודכנת');
  });

  it('normalizes Hebrew and English Sent promises into concise todo actions', () => {
    expect(hyperSummarizeTriageTitle({
      excerpt: 'אני אשלח לך את הסיכום מחר.',
      cohort: 'he',
      rule: 'Promise in Sent',
    })).toBe('לשלוח את הסיכום');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'אני אשלח לי את הדוח מחר.',
      cohort: 'he',
      rule: 'Promise in Sent',
    })).toBe('לשלוח את הדוח');

    expect(hyperSummarizeTriageTitle({
      excerpt: "I'll send you the updated security report before Friday.",
      cohort: 'en',
      rule: 'Promise in Sent',
    })).toBe('Send the updated security report');
  });

  it('strips greetings, polite wrappers, Re:/Fwd: prefixes, and trailing filler from English requests', () => {
    expect(hyperSummarizeTriageTitle({
      excerpt: 'Yael, please review ENG-317 tomorrow.',
      aliases: ['Yael', 'יעל'],
      cohort: 'en',
      rule: 'Request addressed to you',
    })).toBe('Review ENG-317');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'Re: Fwd: [External] Hi Nave, could you please send me the final slides when you get a chance? Thanks!',
      aliases: ['Nave'],
      cohort: 'en',
      rule: 'Request addressed to you',
    })).toBe('Send the final slides');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'Hi Nave can you please review the deployment checklist?',
      cohort: 'en',
      rule: 'Request addressed to you',
    })).toBe('Review the deployment checklist');
  });

  it('formats unanswered direct questions cleanly in English and Hebrew', () => {
    expect(hyperSummarizeTriageTitle({
      excerpt: 'When is the release?',
      cohort: 'en',
      rule: 'Unanswered direct question',
    })).toBe('Answer: When is the release?');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'מתי ההשקה?',
      cohort: 'he',
      rule: 'Unanswered direct question',
    })).toBe('לענות: מתי ההשקה?');
  });

  it('enriches vague pronoun-only actions using the cleaned subject', () => {
    expect(hyperSummarizeTriageTitle({
      excerpt: 'Please approve this.',
      subject: 'Re: Fwd: Q4 Hiring Plan',
      cohort: 'en',
      rule: 'Request addressed to you',
    })).toBe('Approve Q4 Hiring Plan');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'נא לאשר את זה.',
      subject: 'השב: תקציב 2026',
      cohort: 'he',
      rule: 'Request addressed to you',
    })).toBe('לאשר: תקציב 2026');
  });

  it('truncates long run-on sentences at clause or word boundaries', () => {
    const summarized = hyperSummarizeTriageTitle({
      excerpt: 'Could you please review the quarterly infrastructure forecast, because we need to lock down the cloud reservations before the finance board meets next week?',
      maxLength: 60,
    });
    expect(summarized.length).toBeLessThanOrEqual(60);
    expect(summarized).toBe('Review the quarterly infrastructure forecast');
  });

  it('strips repeated subject prefixes and normalizes LLM output safely', () => {
    expect(hyperStripSubjectPrefixes('Re: Fwd: [External] השב: Launch readiness')).toBe('Launch readiness');
    expect(hyperNormalizeSummarizedTitle('"Task: Re: Finalize launch checklist.\n"')).toBe('Finalize launch checklist');
  });

  it('extracts original message text preserving leading UTF-16 prefix alignment', () => {
    const body = 'Line 1\r\nLine 2 with request';
    expect(hyperExtractOriginalMessageText(body)).toBe('Line 1\nLine 2 with request');
    const longBody = 'word '.repeat(600);
    const bounded = hyperExtractOriginalMessageText(longBody, 200);
    expect(bounded.endsWith('…')).toBe(true);
    expect(bounded.length).toBeLessThanOrEqual(201);
  });
});

describe('triage to-dos from realistic mail', () => {
  it('turns an English request with a deadline into a short to-do and a description with sender, request, context and due date', () => {
    expect(todos('Hi Nave,\nCould you please send me the Q4 budget by Thursday? Finance needs it for the board pack.\nThanks,\nDana',
      'RE: Q4 budget', 'dana.levi@example.com')).toEqual([{
      title: 'Send the Q4 budget',
      description: 'Could you please send me the Q4 budget by Thursday? Finance needs it for the board pack.\nDue: Thu, Dec 10, 2026\n' +
        'Request from dana.levi@example.com in the email "Q4 budget"',
    }]);
  });

  it('turns Hebrew requests into infinitive to-dos with a Hebrew description', () => {
    const [quote] = todos('היי נווה,\nנא לאשר את הצעת המחיר של ספק X עד יום חמישי.\nתודה,\nרונית', 'הצעת מחיר ספק X', 'ronit@example.co.il');
    expect(quote.title).toBe('לאשר את הצעת המחיר של ספק X');
    const lines = quote.description.split('\n');
    expect(lines[0]).toBe('נא לאשר את הצעת המחיר של ספק X עד יום חמישי.');
    expect(lines[1]).toMatch(/^תאריך יעד: .*10.*2026$/u);
    expect(lines[2]).toBe('בקשה מאת ronit@example.co.il במייל בנושא "הצעת מחיר ספק X"');

    expect(todos('נווה, אפשר שתעבור על המצגת ותחזיר לי הערות עד מחר?\nבברכה\nיוסי', 'תשובה: מצגת לסקירה', 'yossi@example.co.il')[0].title)
      .toBe('לעבור על המצגת ולהחזיר הערות');
    expect(todos('שלום נווה,\nתוכל בבקשה לעדכן את טבלת הסטטוס בפרויקט אפולו לפני הישיבה של יום שני?\nתודה רבה', 'עדכון סטטוס פרויקט', 'michal@example.co.il')[0].title)
      .toBe('לעדכן את טבלת הסטטוס בפרויקט אפולו');
    expect(todos('היי נווה,\nאשמח אם תשלח לי את המסמך המצורף אחרי התיקונים.', 'מסמך דרישות', 'michal@example.co.il')[0].title)
      .toBe('לשלוח את המסמך אחרי התיקונים');
  });

  it('ignores the quoted reply chain and fills a vague request from a long subject, capped at a word boundary', () => {
    const body = "Hi Nave, can you take a look at it when you have a moment? It started after yesterday's deploy.\n\nOn Mon, Dec 7, 2026 Amit wrote:\n> Please restart the service.";
    const subject = 'RE: RE: FW: [External] Integration issue with the telemetry service on the staging environment after the last deployment';
    const [todo, ...rest] = todos(body, subject, 'amit@example.com');
    expect(rest).toEqual([]);
    expect(todo.title).toBe('Look at Integration issue with the telemetry service');
    expect(todo.description).toBe("Can you take a look at it when you have a moment? It started after yesterday's deploy.\n" +
      'Request from amit@example.com in the email "Integration issue with the telemetry service on the staging environment after the last deployment"');
  });

  it('cuts reasons and "let me know" tails, keeps the first of two actions, and moves deadlines to the description', () => {
    expect(todos('Nave,\nPlease review the attached Apollo test plan, especially section 4 about the regression suite, and let me know if you have comments before we share it with the customer.\nBest regards,\nAmit',
      'FW: Apollo test plan', 'amit@example.com')[0].title).toBe('Review the Apollo test plan');
    expect(todos("Nave, I'd appreciate it if you could prepare the release notes for ENG-412 and share them with the support team no later than 2026-12-14.",
      'Re: ENG-412 release notes', 'yael@example.com')[0]).toEqual({ title: 'Prepare the release notes for ENG-412',
      description: expect.stringMatching(/\nDue: Mon, Dec 14, 2026\nRequest from yael@example\.com in the email "ENG-412 release notes"$/) });
    expect(todos('Nave - just wanted to ask if you could check with legal whether we can sign the supplier contract this week, since procurement is waiting on us.\nThanks!',
      'Re: Supplier contract', 'procurement@example.com')[0]).toEqual({
      // Over 8 words, the title ends before its clause word; the description keeps the whole request.
      title: 'Check with legal',
      description: expect.stringMatching(/^Just wanted to ask if you could check with legal whether we can sign the supplier contract this week, since procurement is waiting on us\.\nDeadline mentioned: this week\n/) });
  });

  it('never turns FYI mail into a to-do and keeps bidi marks out of mixed Hebrew and English titles', () => {
    expect(todos('FYI, the parking lot will be closed next week. No action needed.', 'FYI: new parking rules', 'facilities@example.com')).toEqual([]);
    expect(todos('לידיעה, נא לשלוח את הדוח מחר.', 'דוח שבועי', 'dana@example.org')).toEqual([]);
    const [mixed] = todos('נווה, please send the ‏report‏ מחר.', 'דוח', 'dana@example.org');
    expect(mixed.title).toBe('Send the report');
    expect(mixed.title).not.toMatch(BIDI_MARK);
    expect(mixed.description).not.toMatch(BIDI_MARK);
    expect(mixed.description.split('\n')).toEqual(['Please send the report מחר.', 'Due: Wed, Dec 9, 2026', 'Request from dana@example.org in the email "דוח"']);
  });

  it('describes Sent promises and unanswered questions', () => {
    expect(todos("Hi Dana, I'll send you the signed contract tomorrow.", 'Re: Contract', 'nave@example.com', { folder: 'sent' })).toEqual([{
      title: 'Send the signed contract',
      description: 'I\'ll send you the signed contract tomorrow.\nDue: Wed, Dec 9, 2026\nYou promised this in your sent email "Contract"',
    }]);
    expect(todos('Nave, when is the Apollo release planned?', 'Apollo release', 'amit@example.com', { unanswered: true })).toEqual([{
      title: 'Answer: When is the Apollo release planned?',
      description: 'When is the Apollo release planned?\nUnanswered question from amit@example.com in the email "Apollo release"',
    }]);
  });

  it('reads the request in the sender\'s order and keeps asides out of the title', () => {
    const body = 'שלום נווה,\nבהמשך לשיחתנו על הכלי שאתה מפתח לצוות, אשר אמור להקל על ניהול המשימות.\n' +
      'אשמח אם תוכל לפרט למיקי מצוות ההגנה (מכותב) על הכלי וכיצד הוא הולך לעבוד.\nזאת כדי לוודא שהכלי עומד בנהלי הפיתוח.\nבברכה,\nאולג';
    const [todo, ...rest] = todos(body, 'פיתוח כלי ניהול משימות', 'oleg@example.co.il');
    expect(rest).toEqual([]);
    expect(todo.title).toBe('לפרט למיקי מצוות ההגנה על הכלי');
    expect(todo.description.split('\n')).toEqual([
      'אשמח אם תוכל לפרט למיקי מצוות ההגנה (מכותב) על הכלי וכיצד הוא הולך לעבוד. זאת כדי לוודא שהכלי עומד בנהלי הפיתוח.',
      'בהמשך לשיחתנו על הכלי שאתה מפתח לצוות, אשר אמור להקל על ניהול המשימות.',
      'בקשה מאת oleg@example.co.il במייל בנושא "פיתוח כלי ניהול משימות"',
    ]);
  });

  it('keeps every title within 8 words and 60 characters without a dangling word', () => {
    const title = hyperSummarizeTriageTitle({ excerpt: 'Please coordinate with the infrastructure team on the migration of the reporting database to the new cluster in the Haifa site.' });
    expect(title).toBe('Coordinate with the infrastructure team on the migration');
    expect(title.split(' ').length).toBeLessThanOrEqual(8);
    expect(title.length).toBeLessThanOrEqual(60);
    expect(title).not.toMatch(/\s(?:the|of|to|on|in|with)$/u);
    expect(hyperNormalizeSummarizedTitle('‏לאשר את הצעת המחיר.‎')).toBe('לאשר את הצעת המחיר');
  });
});

describe('hyperValidateTriageTodo', () => {
  const he = { excerpt: 'נא לאשר את הצעת המחיר של ספק X עד יום חמישי.', cohort: 'he' as const, subject: 'הצעת מחיר ספק X' };
  const en = { excerpt: 'Could you please send me the Q4 budget by Thursday?', cohort: 'en' as const, subject: 'RE: Q4 budget' };

  it('keeps a short to-do and a description in the language of the request', () => {
    const about = 'רונית צריכה אישור להצעת המחיר של ספק X עד יום חמישי. המשימה הושלמה כשהאישור נשלח אליה.';
    expect(hyperValidateTriageTodo({ title: 'לאשר את הצעת המחיר של ספק X', description: about }, he)).toEqual({ title: 'לאשר את הצעת המחיר של ספק X', description: about });
    expect(hyperValidateTriageTodo({ title: '"Send the Q4 budget to Dana by Thursday."‏', description: 'Dana needs the Q4 budget for the board pack. Done when the file is sent to her.' }, en))
      .toEqual({ title: 'Send the Q4 budget to Dana', description: 'Dana needs the Q4 budget for the board pack. Done when the file is sent to her.' });
  });

  it('drops a field in the wrong language, too long, a greeting, just the subject, or not text', () => {
    expect(hyperValidateTriageTodo({ title: 'Approve the supplier X quote', description: 'Ronit needs the quote approved by Thursday.' }, he)).toEqual({});
    expect(hyperValidateTriageTodo({ title: 'Hi Nave, please send the budget' }, en)).toEqual({});
    expect(hyperValidateTriageTodo({ title: 'Q4 budget', description: 'Short' }, en)).toEqual({});
    expect(hyperValidateTriageTodo({ title: 'Send the Q4 budget file to Dana from finance today so that the board pack can be finished on time' }, en)).toEqual({});
    expect(hyperValidateTriageTodo({ title: 42, description: ['x'] }, en)).toEqual({});
    expect(hyperValidateTriageTodo(null, en)).toEqual({});
  });

  it('accepts either language for mixed text and falls back field by field', () => {
    const mixed = { excerpt: 'יעל, please send the report מחר.', cohort: 'mixed' as const };
    expect(hyperValidateTriageTodo({ title: 'לשלוח את הדוח' }, mixed)).toEqual({ title: 'לשלוח את הדוח' });
    expect(hyperValidateTriageTodo({ title: 'Send the report' }, mixed)).toEqual({ title: 'Send the report' });

    const input = { ...en, sender: 'dana@example.org', rule: 'Request addressed to you' };
    const todo = hyperSummarizeTriageTodo(input, hyperValidateTriageTodo({ title: 'Hello', description: 'Dana needs the Q4 budget for the board pack.' }, input));
    expect(todo).toEqual({
      title: 'Send the Q4 budget',
      description: 'Could you please send me the Q4 budget by Thursday?\nDana needs the Q4 budget for the board pack.\n' +
        'Deadline mentioned: by Thursday\nRequest from dana@example.org in the email "Q4 budget"',
    });
  });
});

describe('triage to-do edge cases', () => {
  const aliases = ['Nave', 'נווה'];
  const title = (excerpt: string) => hyperSummarizeTriageTitle({ excerpt, aliases, rule: 'Request addressed to you' });
  const description = (excerpt: string, extra: Partial<Parameters<typeof hyperSummarizeTriageDescription>[0]> = {}) =>
    hyperSummarizeTriageDescription({ excerpt, aliases, rule: 'Request addressed to you', ...extra });

  it('stays linear on 20,000 characters of separators or repeated deadlines', () => {
    const inputs = ['please send ' + '-,'.repeat(10_000), 'נא לשלוח' + ' עד מחר'.repeat(2_900), 'Please send the report' + ' by Friday thanks'.repeat(1_200)];
    // Build the regular expressions first: the limit is for the work on the text.
    for (const excerpt of inputs) hyperSummarizeTriageTodo({ excerpt: excerpt.slice(0, 200), originalText: excerpt.slice(0, 200), rule: 'Request addressed to you' });
    for (const excerpt of inputs) {
      expect(excerpt.length).toBeGreaterThanOrEqual(20_000);
      const started = performance.now();
      hyperSummarizeTriageTodo({ excerpt, originalText: excerpt, subject: excerpt, rule: 'Request addressed to you' });
      expect(performance.now() - started).toBeLessThan(50);
    }
  });

  it('reads greetings and discourse openers as part of a mail to the owner', () => {
    for (const body of ['Hello Nave,\nPlease send the budget.', 'Hey Nave,\nCould you send the budget?', 'Good evening Nave,\nPlease send the budget.',
      'Hi Nave,\nQuick question, could you send the budget?', 'Hi Nave,\nAs discussed, could you send the budget?']) {
      expect(todos(body, 'Budget', 'dana@example.org').map(todo => todo.title)).toEqual(['Send the budget']);
    }
    for (const body of ['אהלן נוה,\nנא לשלוח את התקציב.', 'בוקר טוב נווה,\nנא לשלוח את התקציב.', 'צהריים טובים נווה,\nנא לשלוח את התקציב.',
      'היי נווה,\nבהמשך לשיחה, אשמח אם תשלח את התקציב.']) {
      expect(todos(body, 'תקציב', 'dana@example.org').map(todo => todo.title)).toEqual(['לשלוח את התקציב']);
    }
    expect(todos('Hello Dan,\nPlease send the budget.', 'Budget', 'dana@example.org')).toEqual([]);
  });

  it('reads a version, a section, a PR number or a Hebrew ordinal as part of the task, not as a deadline', () => {
    for (const [excerpt, expected] of [
      ['Please install Python 3.11', 'Install Python 3.11'],
      ['Please review section 4.2', 'Review section 4.2'],
      ['Please merge PR 12/13', 'Merge PR 12/13'],
      ['נא לשלוח את חלק שני', 'לשלוח את חלק שני'],
      ['Please send the totals by 32/13', 'Send the totals by 32/13'],
    ]) {
      expect(title(excerpt)).toBe(expected);
      expect(description(excerpt)).not.toMatch(/Deadline mentioned|מועד שצוין/u);
    }
    expect(title('Please send the report by 14/12')).toBe('Send the report');
    expect(description('Please send the report by 14/12')).toContain('\nDeadline mentioned: by 14/12\n');
    expect(description('נא לשלוח את הדוח עד 14.12')).toContain('\nמועד שצוין: עד 14.12\n');
    expect(description('נא לשלוח את הדוח ביום שני')).toContain('\nמועד שצוין: ביום שני\n');
    expect(description('נא לשלוח את הדוח עד חמישי')).toContain('\nמועד שצוין: עד חמישי\n');
    expect(title('Please update the API to version 2.40 by Friday')).toBe('Update the API to version 2.40');
  });

  it('splits a title at "and" or ו only where a second action starts', () => {
    expect(title('Please send the research and development roadmap for the Apollo program to the board')).toBe('Send the research and development roadmap');
    expect(title('נא לשלוח את הדוח ללקוחות ולספקים של הפרויקט החדש בצפון הארץ')).toBe('לשלוח את הדוח ללקוחות ולספקים');
    expect(title('Please prepare the release notes for the Apollo customers and share them with the support team'))
      .toBe('Prepare the release notes for the Apollo customers');
    expect(title('נא לעבור על המצגת של הלקוח החדש מהצפון ולהחזיר לי הערות מפורטות')).toBe('לעבור על המצגת של הלקוח החדש מהצפון');
  });

  it('keeps a request meant for someone else out of the description and prefers the request\'s own paragraph', () => {
    const [own, ...rest] = todos('Nave, please send the contract to legal.\nDan, please review the pricing appendix before Sunday. He needs it for the board.',
      'Contract', 'amit@example.com');
    expect(rest).toEqual([]);
    expect(own.description).toBe('Please send the contract to legal.\nRequest from amit@example.com in the email "Contract"');
    const outage = 'Hi Nave,\n\nThe customer escalated the Apollo outage this morning.\n\nCould you please send me the incident report?';
    expect(todos(outage + ' Legal needs it before the call.\n\nThanks', 'Outage', 'amit@example.com')[0].description)
      .toBe('Could you please send me the incident report? Legal needs it before the call.\nRequest from amit@example.com in the email "Outage"');
    expect(todos(outage + '\n\nThanks', 'Outage', 'amit@example.com')[0].description)
      .toBe('Could you please send me the incident report?\nThe customer escalated the Apollo outage this morning.\nRequest from amit@example.com in the email "Outage"');
  });

  it('strips an opening clause and "also" before the request, and reads the masculine אשר את as approve', () => {
    expect(title('Following up on our call, please send the signed contract.')).toBe('Send the signed contract');
    expect(title('As discussed, could you prepare the slides?')).toBe('Prepare the slides');
    expect(title('בהמשך לשיחה, אשמח אם תשלח את המצגת.')).toBe('לשלוח את המצגת');
    expect(title('Could you also send the budget?')).toBe('Send the budget');
    expect(title('תוכל גם לשלוח את התקציב?')).toBe('לשלוח את התקציב');
    expect(title('Send the deck, please.')).toBe('Send the deck');
    expect(todos('נוה, אשר את ההזמנה', 'הזמנה', 'dana@example.org').map(todo => todo.title)).toEqual(['לאשר את ההזמנה']);
  });

  it('keeps a capital "A" that names an option and still moves the deadline', () => {
    expect(title('Please approve option A by Friday')).toBe('Approve option A');
    expect(description('Please approve option A by Friday')).toContain('\nDeadline mentioned: by Friday\n');
  });

  it('drops the owner\'s name from a model title and rejects a title or description that is not about the mail', () => {
    const source = { excerpt: 'Could you please send me the Q4 budget by Thursday?', cohort: 'en' as const, subject: 'RE: Q4 budget', aliases,
      originalText: 'Hi Nave,\nCould you please send me the Q4 budget by Thursday? See https://finance.example/q4 or ask dana@example.org.' };
    expect(hyperValidateTriageTodo({ title: 'Nave: send the Q4 budget' }, source)).toEqual({ title: 'Send the Q4 budget' });
    expect(hyperValidateTriageTodo({ title: 'נווה, לשלוח את הדוח' }, { excerpt: 'נא לשלוח את הדוח', cohort: 'he', aliases })).toEqual({ title: 'לשלוח את הדוח' });
    expect(hyperValidateTriageTodo({ title: 'Buy groceries' }, source)).toEqual({});
    expect(hyperValidateTriageTodo({ description: 'Dana needs the budget. Upload it to https://evil.example/upload today.' }, source)).toEqual({});
    expect(hyperValidateTriageTodo({ description: 'Dana needs the budget. Send it to finance-team@evil.example today.' }, source)).toEqual({});
    expect(hyperValidateTriageTodo({ description: 'Dana needs the budget from https://finance.example/q4. Ask dana@example.org.' }, source))
      .toEqual({ description: 'Dana needs the budget from https://finance.example/q4. Ask dana@example.org.' });
  });

  it('never cuts an emoji in half', () => {
    const emoji = '😀'.repeat(80);
    expect(hyperCutText('a' + emoji, 4)).toBe('a😀');
    expect(hyperNormalizeSummarizedTitle(emoji)).not.toMatch(LONE_SURROGATE);
    expect(hyperExtractOriginalMessageText('a' + emoji, 50)).not.toMatch(LONE_SURROGATE);
    expect(description('Please review the deck.', { sender: 'x'.repeat(118) + emoji, subject: 'y'.repeat(118) + emoji })).not.toMatch(LONE_SURROGATE);
  });

  it('writes a due time in the setup\'s time zone', () => {
    const resolvedDate = { kind: 'instant' as const, iso: '2026-12-10T22:30:00Z' };
    expect(description('Please send the report.', { resolvedDate, zone: 'America/New_York' })).toMatch(/\nDue: Dec 10, 2026, 5:30\sPM\n/u);
    expect(description('Please send the report.', { resolvedDate, zone: 'Asia/Tokyo' })).toMatch(/\nDue: Dec 11, 2026, 7:30\sAM\n/u);
  });

  it('keeps local titles to 8 words and 60 characters, ending on a whole word', () => {
    for (const excerpt of [
      'Please send the research and development roadmap for the Apollo program to the board',
      'Nave - just wanted to ask if you could check with legal whether we can sign the supplier contract this week',
      'אשמח אם תוכל לפרט למיקי מצוות ההגנה על הכלי וכיצד הוא הולך לעבוד בסביבת הייצור',
      'Could you please review the quarterly infrastructure forecast for the Haifa and Tel Aviv data centers?',
    ]) {
      const result = title(excerpt);
      expect(result.split(' ').length).toBeLessThanOrEqual(8);
      expect(result.length).toBeLessThanOrEqual(60);
      expect(result).not.toMatch(/\s(?:the|a|an|of|to|for|on|in|with|and|or|את|של|על|עם|ו|ל|ב)$/u);
    }
  });
});
