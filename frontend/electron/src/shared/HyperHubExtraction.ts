import type { HyperHubCivilDate, HyperHubLanguageCohort } from './HyperTaskHub';

export interface HyperHubAuthoredMail {
  body: string; folder: 'inbox' | 'sent'; aliases: string[]; to: string[];
  distributionList: boolean | null; authoredAt: string; zone: string;
  /** The sender's address. Mail from a no-reply address is a notification, not a request. */
  sender?: string;
  /** Supplied only after a complete, store-bound Sent inventory covering this message. */
  unanswered?: boolean;
  truncated?: boolean;
}
export interface HyperHubCandidate {
  start: number; end: number; excerpt: string; inferredOwner: string;
  rule: string; confidence: number; cohort: HyperHubLanguageCohort;
  resolvedDate?: HyperHubCivilDate;
  /** Main hashes this scoped identity before persisting a ledger key. */
  fingerprint: string;
}

const unpoint = (s: string) => s.normalize('NFC').replace(/[\u0591-\u05bd\u05bf\u05c1-\u05c2\u05c4-\u05c5\u05c7]/gu, '');
const fold = (s: string) => unpoint(s).toLowerCase();
const escape = (s: string) => s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
// Indentation only, not blank lines: every line start is tried, and spanning blank lines made long gaps quadratic.
const boundary = /^[^\S\r\n]*(?:>|(?:from|sent|to|subject|מאת|נשלח|אל|נושא):|on .+ wrote:|בתאריך .+(?:כתב|כתבה)|[-_]{2,}|begin forwarded message|forwarded message|הודעה שהועברה|sent from my|נשלח מ|thanks[,!]?\s*$|regards[,!]?\s*$|(?:best|kind|warm) regards|best[,!]?\s*$|thank you[,!]?\s*$|unsubscribe\b|this (?:message|email) is confidential|תודה[,!]?\s*$|בברכה|confidentiality notice|הודעת סודיות|להסרה מרשימת התפוצה|הודעה זו מיועדת)/imu;
const suppressed = /(?:\bfyi\b|for your information|no (?:action|need)|(?:do|will|can)(?:n['’]t| not)|won['’]t|don['’]t|please ignore|accepted:|i accept|לידיעה|אין צורך|אל ת|לא צריך|לא נדרש|קיבלתי|אישרתי|התקבל:|לא א(?:שלח|בדוק|עדכן|אשר)|לא לשלוח)/iu;
// Bare "אשר" is far more often the relative pronoun "which" than "approve!", so only אשרי/אשרו, or אשר before the object marker את, count as the imperative.
const request = /(?:\b(?:please|kindly|can you|could you|would you)\s+(?:you\s+)?[\p{L}]+|\b(?:if|whether) you (?:could|can|would)\s+[\p{L}]+|\bi(?:['’]d| would) appreciate it if you\b|\b(?:i|we) need you to\s+[\p{L}]+|בבקשה\s+\S|(?:נא|אנא)\s+ל|תוכל(?:י|ו)?\s+ל|(?<!\p{L})אפשר\s+(?:שת|ל)|(?:אשמח|נשמח|אודה)(?:\s+לך)?\s+(?:אם\s+|ש)ת\p{L}|(?<!\p{L})(?:(?:(?:שלח|בדוק|עדכן)(?:י|ו)?|אשר[יו])\s|אשר\s+את(?!\p{L})))/iu;
const imperative = /^(?:(?:send|review|prepare|confirm|update|check|finish|approve|submit|deliver|schedule|publish|share|provide|complete)\b|(?:תשלח[יו]?|תבדק[יו]?|תאשר[יו]?|תכינ[יו]?|תעדכנ[יו]?))\s+\S/iu;
const greeting = '(?:(?:hi|hey|hello|dear|good\\s+(?:morning|afternoon|evening)|היי|הי|שלום|אהלן|בוקר\\s+טוב|ערב\\s+טוב|צהריים\\s+טובים)\\s+)?';
const vocative = new RegExp('^' + greeting + '([\\p{L}]+(?:\\s+[\\p{L}]+)?)(?:\\s*[:,]|\\s+(?=please\\b|kindly\\b|נא\\s))', 'iu');
/** Openers, discourse words and greetings. A sentence that starts with one before a comma names nobody. */
const discourse = new Set(('please kindly could can would will also and so then now ok okay plus btw additionally as quick following further ' +
  'furthermore regarding re per sure great thanks thank sorry yes no well first second finally lastly however meanwhile otherwise anyway ' +
  'actually unfortunately hopefully ideally basically just one another small short minor reminder update note ps fyi hello hi hey good ' +
  'morning afternoon evening in on at for with after before since today tomorrow attached separately again besides moreover overall ' +
  'apologies important urgent when once while if about last next this that my our ' +
  'בבקשה בנוסף ובנוסף גם אז אגב כמו כפי בהמשך ובהמשך לגבי ולגבי בנוגע בקשר בעקבות לאור במסגרת שאלה תזכורת עדכון רק טוב אוקיי אוקי ' +
  'מעולה יופי תודה סליחה בקיצור כאמור כזכור לסיכום בינתיים חוץ דבר עוד אחרי לפני בהתאם בהקשר כן לא היום מחר השבוע מה ראשית שנית ' +
  'לבסוף ובכן כלומר בעניין בנושא חשוב דחוף שלום היי הי אהלן בוקר ערב צהריים').split(' '));

/** Hebrew names are written with or without a doubled ו or י (נוה, נווה), so either spelling matches an alias. */
function aliasPattern(aliases: readonly string[]) {
  return [...new Set(aliases.map(alias => fold(alias).trim()).filter(Boolean))].sort((a, b) => b.length - a.length)
    .map(alias => escape(alias).replace(/ו+/gu, 'ו{1,2}').replace(/י+/gu, 'י{1,2}')).join('|');
}
const ownerName = (aliases: readonly string[]) => {
  const pattern = aliasPattern(aliases);
  return pattern ? new RegExp('^' + greeting + '(?:' + pattern + ')(?=[,:!\\s]|$)', 'u') : undefined;
};

/**
 * Who the start of a line addresses: one of the owner's names (with the length of that greeting), someone else by name,
 * or nobody. A vocative names someone only when it is one name-like word, or two capitalised ones, and not a discourse
 * opener such as "Quick question," or "בהמשך לשיחה,".
 */
function addressee(cased: string, owner: RegExp | undefined): { owner: number } | 'other' | undefined {
  const named = owner?.exec(cased.toLowerCase());
  if (named) return { owner: named[0].length };
  const words = vocative.exec(cased)?.[1].split(/\s+/u);
  if (!words || words.some(word => discourse.has(word.toLowerCase()))) return;
  return words.length > 1 && words.some(word => /^\p{Ll}/u.test(word)) ? undefined : 'other';
}
// A quotation ends at the next quotation mark of any kind, so unclosed “ marks cannot make this quadratic.
const quoted = /["“«][^"“”«»]*["”»]|(?:^|\s)'[^']+'/gu;
const casedLine = (text: string) => unpoint(text).replace(/\s+/gu, ' ').trim().replace(quoted, ' ').trim();

/** Whether a sentence asks the reader to do something: a polite request or a bare imperative. */
export function hyperHubIsRequest(text: string): boolean {
  const line = casedLine(text).toLowerCase();
  return request.test(line) || imperative.test(line);
}
/** Whether a sentence opens by addressing someone other than the owner, by name. */
export function hyperHubAddressesOther(text: string, aliases: readonly string[] = []): boolean {
  return addressee(casedLine(text), ownerName(aliases)) === 'other';
}
const promise = /(?:\bi(?:['’]ll| will| promise to)\s+\w+|(?:^|\s)(?:אני\s+)?(?:אשלח|אבדוק|אעדכן|אכין|אאשר|אטפל|אסיים|אעביר|אבצע)\s)/iu;
const question = /(?:\b(?:what|when|where|who|which|how|did you|are you|have you|is the)|(?:^|\s)(?:מתי|מה|איפה|כיצד|איך|האם|מי)\s)/iu;
const weekdays = [
  ['sunday', 'ראשון'], ['monday', 'שני'], ['tuesday', 'שלישי'], ['wednesday', 'רביעי'],
  ['thursday', 'חמישי'], ['friday', 'שישי'], ['saturday', 'שבת'],
];

function deadline(text: string, { authoredAt, zone }: HyperHubAuthoredMail): HyperHubCivilDate | undefined {
  if (/\d{1,2}\/\d{1,2}/.test(text) || !Number.isFinite(Date.parse(authoredAt))) return;
  const local = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(authoredAt));
  const day = new Date(local + 'T00:00:00Z');
  const iso = text.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  if (iso) {
    const value = Date.parse(iso);
    return Number.isFinite(value) && new Date(value).toISOString().startsWith(iso) ? { kind: 'civil-date', date: iso, zone } : undefined;
  }
  let delta: number;
  if (text.includes('מחרתיים') || text.includes('day after tomorrow')) delta = 2;
  else if (/\btomorrow\b|מחר/.test(text)) delta = 1;
  else if (/\btoday\b|\btonight\b|היום|הערב/.test(text)) delta = 0;
  else {
    const weekday = weekdays.findIndex(([en, he]) => new RegExp('\\b' + en + '\\b|(?:ב?יום|עד)\\s+' + he + '(?!\\p{L})', 'u').test(text));
    if (weekday < 0) return;
    delta = (weekday - day.getUTCDay() + 7) % 7;
  }
  day.setUTCDate(day.getUTCDate() + delta);
  return { kind: 'civil-date', date: day.toISOString().slice(0, 10), zone };
}

function* authoredSpans(body: string, truncated: boolean) {
  let start = 0;
  // Keep URLs, email addresses and decimal dates intact inside an assignment.
  // A space-led delimiter starts only where a run of spaces starts, so a long run is scanned once.
  const delimiters = /(?:[.!?]+(?=\s|$)|[;\r\n]+|,\s+(?=(?:and\s+)?[\p{L}\p{M}]+\s*[:,])|(?<!\s)\s+and\s+(?=(?:please|kindly|could you|i will|i'll)\b|[\p{L}\p{M}]+(?:\s*[:,]|\s+(?:please|kindly)\b))|(?<!\s)\s+ו(?=[\p{Script=Hebrew}\p{M}]+\s*[:,]))/giu;
  for (const delimiter of body.matchAll(delimiters)) {
    const punctuation = /^[.!?]/.test(delimiter[0]) ? delimiter[0].length : 0;
    yield { text: body.slice(start, delimiter.index + punctuation), start };
    start = delimiter.index + delimiter[0].length;
  }
  if (!truncated && start < body.length) yield { text: body.slice(start), start };
}

/** The text the sender wrote, before any quoted reply, forwarded message, sign-off or legal footer. */
export function hyperHubAuthoredText(body: string) {
  const quote = body.search(boundary);
  return quote < 0 ? body : body.slice(0, quote);
}

export function hyperHubExtract(mail: HyperHubAuthoredMail): HyperHubCandidate[] {
  if (mail.distributionList !== false) return [];
  // Teams, digest and system notifications come from no-reply addresses; their footers read as commands.
  if (mail.folder === 'inbox' && /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply)[^@\s]*@/iu.test(mail.sender?.trim() ?? '')) return [];
  const aliases = mail.aliases.map(fold).filter(Boolean);
  if (!aliases.length) return [];
  const direct = mail.to.some(person => aliases.includes(fold(person)));
  const quote = mail.body.search(boundary);
  const passage = hyperHubAuthoredText(mail.body);
  if (/^\s*(?:fyi\b|for your information\b|לידיעה|accepted:|התקבל:)/iu.test(fold(passage))) return [];
  const candidates: HyperHubCandidate[] = [];
  const counts = new Map<string, number>();
  const owner = ownerName(aliases);
  // Segment the original UTF-16 text first. Folding can change its length, but never changes these source offsets.
  let addressed: boolean | undefined;
  for (const part of authoredSpans(passage, !!mail.truncated && quote < 0)) {
    const excerpt = part.text.trim();
    const start = part.start + part.text.indexOf(excerpt);
    const canonical = fold(excerpt).replace(/\s+/gu, ' ').trim();
    const cased = casedLine(excerpt);
    const line = cased.toLowerCase();
    const to = addressee(cased, owner);
    if (to === 'other') addressed = false;
    else if (to) addressed = true;
    if (!excerpt || suppressed.test(line) || /^(?:["“„]|(?:you wrote|כתבת)\s*[:"])/u.test(line)) continue;
    const toOwner = addressed ?? direct;
    const instruction = (to && to !== 'other' ? line.slice(to.owner) : line).replace(/^[\s,:-]+/, '');
    const rule = mail.folder === 'sent' ? promise.test(line) && 'Promise in Sent'
      : toOwner && (request.test(line) || imperative.test(instruction)) ? 'Request addressed to you'
      : toOwner && mail.unanswered && line.endsWith('?') && question.test(line) && 'Unanswered direct question';
    if (!rule) continue;
    const repeat = counts.get(canonical) ?? 0;
    counts.set(canonical, repeat + 1);
    const he = /\p{Script=Hebrew}/u.test(excerpt), en = /[a-z]/i.test(excerpt);
    candidates.push({ excerpt, start, end: start + excerpt.length, inferredOwner: mail.aliases[0], rule,
      confidence: rule === 'Unanswered direct question' ? 0.8 : 0.95, cohort: he ? en ? 'mixed' : 'he' : 'en',
      resolvedDate: deadline(line, mail), fingerprint: JSON.stringify([mail.folder, canonical, repeat]) });
  }
  return candidates;
}

/** Labelled authored passages used to measure the fixture side of the preview gate. */
export const HyperHubPrecisionExamples = [
  { cohort: 'en', body: 'Please review the report tomorrow.', expected: true },
  { cohort: 'en', body: 'FYI, please review the old thread.', expected: false },
  { cohort: 'he', body: 'נא לשלוח את הדוח מחר.', expected: true },
  { cohort: 'he', body: 'אין צורך לשלוח את הדוח.', expected: false },
  { cohort: 'mixed', body: 'יעל, please send the report מחר.', expected: true },
  { cohort: 'mixed', body: 'לידיעה, please archive the report.', expected: false },
] as const;
export const hyperHubFixturePrecision = Object.fromEntries((['en', 'he', 'mixed'] as const).map(cohort => {
  const predicted = HyperHubPrecisionExamples.filter(e => e.cohort === cohort && hyperHubExtract({
    body: e.body, folder: 'inbox', aliases: ['Yael', 'יעל'], to: ['Yael'], distributionList: false,
    zone: 'Asia/Jerusalem', authoredAt: '2026-11-29T12:00:00Z',
  }).length);
  return [cohort, predicted.length ? predicted.filter(e => e.expected).length / predicted.length : 0];
})) as Record<HyperHubLanguageCohort, number>;
