const MAX_SPELLINGS = 8;
const BEAM_WIDTH = 24;
export const HYPER_HEBREW_LETTER = /[\u05d0-\u05ea]/u;

const commonSpellings: Record<string, readonly string[]> = {
  אברהם: ['Avraham', 'Abraham'], אבי: ['Avi', 'Avy'], אהרן: ['Aharon', 'Aaron'],
  אהרון: ['Aharon', 'Aaron'], אור: ['Or', 'Ohr'], אורן: ['Oren', 'Oran'],
  אלון: ['Alon', 'Allon'], אסף: ['Asaf', 'Assaf'], אריאל: ['Ariel'],
  בזל: ['Bazel', 'Basel', 'Bezel'], בן: ['Ben'], ברק: ['Barak', 'Barack'], גל: ['Gal'], דן: ['Dan'],
  דנה: ['Dana', 'Danah'], דנן: ['Danan', 'Dannan'], דוד: ['David', 'Dvid', 'Dovid'],
  דויד: ['David', 'Dovid'], דרור: ['Dror'], הדס: ['Hadas'], זיו: ['Ziv'],
  וייס: ['Weiss', 'Weis', 'Vais'], ויס: ['Weiss', 'Weis', 'Vis'],
  חן: ['Chen', 'Hen'], חנה: ['Hana', 'Hanna', 'Chana'],
  טל: ['Tal'], יאיר: ['Yair', 'Yaer'], יובל: ['Yuval', 'Youval'],
  יוסי: ['Yossi', 'Yosi'], יוסף: ['Yosef', 'Joseph'], יעל: ['Yael'],
  יעקב: ['Yaakov', 'Yakov', 'Jacob'], יצחק: ['Yitzhak', 'Itzhak', 'Isaac'],
  ישראל: ['Israel', 'Yisrael'], ישראלי: ['Israeli', 'Yisraeli'],
  כהן: ['Cohen', 'Kohen', 'Kohn'], לוי: ['Levi', 'Levy'],
  ליאור: ['Lior', 'Leor'], מאיר: ['Meir', 'Mayer'], מיכל: ['Michal', 'Mikhal'],
  מיכאל: ['Michael', 'Mikhael'], מור: ['Mor', 'Moor'],
  משה: ['Moshe', 'Moses'], נאוה: ['Nava', 'Navah'], ניב: ['Niv', 'Neev'],
  נועם: ['Noam'], נווה: ['Nave', 'Naveh', 'Neve', 'Neveh'],
  נוה: ['Nave', 'Naveh', 'Neve', 'Neveh'], נועה: ['Noa', 'Noah'], ניר: ['Nir', 'Neer'],
  סגל: ['Segal', 'Seagal'], עדי: ['Adi', 'Ady'], עומר: ['Omer', 'Omar'],
  עידו: ['Ido', 'Edo'], עמית: ['Amit', 'Amith'], ערן: ['Eran', 'Iran'],
  פרץ: ['Peretz', 'Perez'], צבי: ['Tzvi', 'Zvi', 'Tsvi'], רון: ['Ron', 'Ronn'],
  רות: ['Ruth', 'Rut'], רועי: ['Roi', 'Roy', 'Roey'], רחל: ['Rachel', 'Rahel'],
  שבת: ['Shabat', 'Shabbat', 'Sabat', 'Sabbath'], שבע: ['Sheva', 'Sheba'], בת: ['Bat', 'Bath'],
  שרון: ['Sharon', 'Sharron'], שירה: ['Shira', 'Shirah'], שלום: ['Shalom', 'Sholom'],
  שמעון: ['Shimon', 'Simon'], שפירא: ['Shapira', 'Shapiro', 'Shapirah'],
  שפירו: ['Shapiro', 'Shapira'], תמר: ['Tamar', 'Thamar'],
};

const letters: Record<string, readonly string[]> = {
  א: ['', 'a', 'e'], ב: ['b', 'v'], ג: ['g'], ד: ['d'], ה: ['h', ''],
  ו: ['v', 'o', 'u', 'w'], ז: ['z'], ח: ['ch', 'h', 'kh'], ט: ['t'],
  י: ['y', 'i', 'e'], כ: ['k', 'ch', 'kh'], ך: ['ch', 'kh', 'k'],
  ל: ['l'], מ: ['m'], ם: ['m'], נ: ['n'], ן: ['n'], ס: ['s'],
  ע: ['', 'a', 'e'], פ: ['p', 'f'], ף: ['f', 'ph'], צ: ['tz', 'ts', 'z'],
  ץ: ['tz', 'ts', 'z'], ק: ['k', 'q'], ר: ['r'], ש: ['sh', 's'], ת: ['t', 'th'],
};

export function hyperHebrewNameSpellings(raw: string): string[] {
  const word = raw.normalize('NFKD').replace(/\p{M}/gu, '').replace(/['’״׳]/gu, '');
  if (!HYPER_HEBREW_LETTER.test(word)) return /^[a-z-]+$/iu.test(word) ? [word.toLowerCase()] : [];
  if (!/^[\u05d0-\u05ea-]+$/u.test(word) || word.length > 24) return [];
  const common = commonSpellings[word] ?? [];
  let candidates = new Map([['', 0]]);
  for (const [index, letter] of [...word].entries()) {
    const last = index === word.length - 1;
    const spellings = letter === '-' ? ['-']
      : letter === 'ה' && last ? ['a', 'ah', 'e', 'eh', 'h', '']
      : (letter === 'א' || letter === 'ע') && index === 0 ? ['a', 'e', 'o', '']
      : letters[letter]!;
    const expanded = new Map<string, number>();
    for (const [prefix, cost] of candidates) {
      for (const [order, spelling] of spellings.entries()) {
        const adjacentConsonants = /[bcdfghjklmnpqrstvwxyz]$/u.test(prefix) &&
          /^[bcdfghjklmnpqrstvwxyz]/u.test(spelling);
        for (const [vowel, penalty] of adjacentConsonants
          ? [['a', 0.1], ['e', 0.25], ['', 0.3], ['i', 0.45], ['o', 0.55], ['u', 0.65]] as const
          : [['', 0]] as const) {
          const value = prefix + vowel + spelling;
          const weight = cost + order * 0.22 + penalty;
          if (weight < (expanded.get(value) ?? Infinity)) expanded.set(value, weight);
        }
      }
    }
    candidates = new Map([...expanded].sort((a, b) => a[1] - b[1]).slice(0, BEAM_WIDTH));
  }
  return [...new Set([...common.map(name => name.toLowerCase()), ...candidates.keys()])]
    .filter(spelling => spelling.length >= 2).slice(0, MAX_SPELLINGS);
}

/** Keep all word orders for the most likely combinations, with a fixed total query count. */
export function hyperHebrewNameCombinations(words: readonly string[][]): string[] {
  let names: { value: string; cost: number }[] = [{ value: '', cost: 0 }];
  for (const spellings of words) {
    names = names.flatMap(({ value, cost }) => spellings.map((spelling, index) => ({
      value: value ? [value, spelling].join(' ') : spelling,
      cost: cost + index,
    }))).sort((a, b) => a.cost - b.cost).slice(0, 9);
  }
  return names.map(({ value }) => value);
}
