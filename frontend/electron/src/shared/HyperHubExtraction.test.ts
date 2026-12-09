import { describe, expect, it } from 'vitest';
import { hyperHubAuthoredText, hyperHubExtract, hyperHubFixturePrecision, type HyperHubAuthoredMail } from './HyperHubExtraction';

const mail: HyperHubAuthoredMail = { aliases: ['Yael', 'יעל', 'José'], to: ['Yael'], authoredAt: '2026-11-29T23:00:00Z',
  zone: 'Asia/Jerusalem', folder: 'inbox', body: '', distributionList: false };
const extract = (body: string, overrides: Partial<HyperHubAuthoredMail> = {}) => hyperHubExtract({ ...mail, ...overrides, body });
describe('authored mail', () => {
  it.each([
    ['FYI, please review the deck.', 'לידיעה, נא לשלוח מחר.'],
    ["Please don't send the invoice.", 'אין צורך, נא לשלוח רק בשבוע הבא.'],
    ['Accepted: please review.', 'קיבלתי, נא לבדוק.'],
    ['Hello\nOn Monday Amit wrote:\nPlease send the file.', 'שלום\nמאת: עמית\nנא לשלוח את הקובץ.'],
    ['Thanks,\nPlease call my office.', 'בברכה,\nנא להתקשר למשרד.'],
    ['Hello\nConfidentiality notice: please delete.', 'שלום\nהודעת סודיות: נא למחוק.'],
    ['> Please reply today.', '> נא להשיב היום.'],
    ['She wrote “please send the file”.', 'הוא כתב "נא לשלוח מחר".'],
    ['Looks good?', 'מעניין?'],
  ])('suppresses %s and its Hebrew counterpart', (en, he) => {
    expect(extract(en)).toEqual([]); expect(extract(he)).toEqual([]);
  });
  it.each(['Please send the file.', 'נא לשלוח את הקובץ.'])('suppresses Cc-only, lists and unknown distribution for %s', body => {
    expect(extract(body, { to: ['Bob'] })).toEqual([]);
    expect(extract(body, { distributionList: true })).toEqual([]);
    expect(extract(body, { distributionList: null })).toEqual([]);
  });
  it('preserves decomposed Latin, pointed Hebrew, ownership boundaries and original UTF-16 offsets', () => {
    const body = '🙂 Hello\nJose\u0301, please review ENG-9 tomorrow, Dan: please archive it.\r\nיָעֵל, נָא לִשְׁלוֹחַ מחר.';
    const result = extract(body);
    expect(result.map(r => r.excerpt)).toEqual(['Jose\u0301, please review ENG-9 tomorrow', 'יָעֵל, נָא לִשְׁלוֹחַ מחר.']);
    for (const r of result) {
      expect(body.slice(r.start, r.end)).toBe(r.excerpt);
      expect(r.resolvedDate?.date).toBe('2026-12-01');
    }
    expect(new Set(result.map(r => r.fingerprint)).size).toBe(2);
  });
  it('uses Sent promises and never guesses the order in a numeric date', () => {
    for (const body of ["I'll send the file on 03/04.", 'אשלח את הקובץ ב-03/04.']) {
      expect(extract(body)).toEqual([]);
      const [promise] = extract(body, { folder: 'sent' });
      expect(promise.rule).toBe('Promise in Sent'); expect(promise.resolvedDate).toBeUndefined();
    }
  });
  it.each(['When is the release?', 'מתי מועד המסירה?'])('requires explicit reply coverage for %s', body => {
    expect(extract(body)).toEqual([]);
    expect(extract(body, { unanswered: true })[0].rule).toBe('Unanswered direct question');
  });
  it('extracts a direct imperative and drops an incomplete trailing request', () => {
    const [task] = extract('Yael: review the budget. Please send the', { truncated: true });
    expect(task.excerpt).toBe('Yael: review the budget.');
    expect(extract('Yael: review the budget. Please send the', { truncated: true })).toHaveLength(1);
  });
  it('preserves configured URL text and measures labelled cohort fixtures', () => {
    const text = 'Please review https://jira.example/context/browse/ENG-9.';
    expect(extract(text)[0].excerpt).toBe(text);
    expect(hyperHubFixturePrecision).toEqual({ en: 1, he: 1, mixed: 1 });
  });
  it('reads "Could you", "Also" and polite Hebrew openers as requests, not as the name of someone else', () => {
    expect(extract('Hi Yael,\nCould you please send me the Q4 budget by Thursday? Finance needs it.').map(r => r.excerpt))
      .toEqual(['Could you please send me the Q4 budget by Thursday?']);
    expect(extract('Hi Yael,\nAlso, please send the deck.')).toHaveLength(1);
    expect(extract("Yael, I'd appreciate it if you could prepare the release notes.")).toHaveLength(1);
    expect(extract('היי יעל,\nאשמח אם תשלחי את הדוח עד מחר.')[0].resolvedDate?.date).toBe('2026-12-01');
    // A request to someone else still belongs to them.
    expect(extract('Dan, please send the deck.')).toEqual([]);
    expect(extract('דן, אשמח אם תשלח את הדוח.')).toEqual([]);
  });
  it('does not read the relative pronoun "אשר" or a noun phrase as a command', () => {
    expect(extract('יעל, בהמשך לשיחתנו על הכלי שאת מפתחת, אשר אמור להקל על הצוות.')).toEqual([]);
    expect(extract('Yael, forward test from the bots.')).toEqual([]);
    expect(extract('יעל, אשרי את ההזמנה.')).toHaveLength(1);
  });
  it('returns only the passage the sender wrote', () => {
    expect(hyperHubAuthoredText('Please send the file.\n\nOn Mon, Dec 7, 2026 Amit wrote:\n> Please restart the service.').trim()).toBe('Please send the file.');
    expect(hyperHubAuthoredText('נא לשלוח את הקובץ.\nבברכה,\nעמית').trim()).toBe('נא לשלוח את הקובץ.');
  });
});

describe('who a mail addresses', () => {
  const owner = { aliases: ['Nave', 'נווה'], to: ['Nave'] };
  it.each([
    'Hello Nave,\nPlease send the budget.', 'Hey Nave,\nCould you send the budget?', 'Good morning Nave,\nPlease send the budget.',
    'Hi Nave,\nQuick question, could you send the budget?', 'Hi Nave,\nAs discussed, could you send the budget?',
    'Hi Nave,\nFollowing up, please send the budget.', 'Hello,\nPlease send the budget.',
    'אהלן נוה,\nנא לשלוח את התקציב.', 'הי נווה,\nנא לשלוח את התקציב.', 'בוקר טוב נווה,\nנא לשלוח את התקציב.', 'ערב טוב נווה,\nנא לשלוח את התקציב.',
    'צהריים טובים נווה,\nנא לשלוח את התקציב.', 'היי נווה,\nבהמשך לשיחה, אשמח אם תשלח את התקציב.', 'שלום,\nנא לשלוח את התקציב.',
  ])('reads a greeting or a discourse opener in %j as a mail to the owner', body => {
    expect(extract(body, owner)).toHaveLength(1);
  });
  it.each([
    'Hello Dan,\nPlease send the budget.', 'Hi Nave,\nDan, please send the budget.', 'Hi Nave,\nDan Cohen, please send the budget.',
    'בוקר טוב נווה,\nדן, נא לשלוח את התקציב.', 'Hi team,\nPlease send the budget.',
  ])('still gives %j to the person it names', body => {
    expect(extract(body, owner)).toEqual([]);
  });
  it('reads the masculine "אשר את" as approve, but not "אשר אתה"', () => {
    expect(extract('נוה, אשר את ההזמנה', owner).map(r => r.excerpt)).toEqual(['נוה, אשר את ההזמנה']);
    expect(extract('נווה, הכלי אשר אתה מפתח עובד יפה.', owner)).toEqual([]);
  });
  it('skips notifications from no-reply senders and does not read "שאפשר" as a request', () => {
    const footer = 'Hi,\nRonen sent you a message.\nUpdate your email preferences in Teams.';
    expect(extract(footer, owner)).toHaveLength(1);
    expect(extract(footer, { ...owner, sender: 'no-reply@teams.mail.microsoft' })).toEqual([]);
    expect(extract(footer, { ...owner, sender: 'noreply_digest@engage.mail.microsoft' })).toEqual([]);
    expect(extract('שלום,\nזה כל מה שאפשר לצפות מהכלי ביום יום.', owner)).toEqual([]);
    expect(extract('שלום,\nאפשר לשלוח לי את הדוח?', owner)).toHaveLength(1);
  });
  it('stays linear on 20,000-character bodies', () => {
    const bodies = ['Nave, please send ' + '“'.repeat(20_000), 'Nave, please send it' + '\n'.repeat(20_000) + 'x',
      'Nave, please send' + ' '.repeat(20_000) + 'x', 'please send ' + '-,'.repeat(10_000), 'Nave, please send it' + ' \r\n'.repeat(7_000) + 'x'];
    for (const body of bodies) extract(body.slice(0, 200), owner);
    for (const body of bodies) {
      const started = performance.now();
      extract(body, owner);
      expect(performance.now() - started).toBeLessThan(50);
    }
  });
});
