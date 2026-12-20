const wordsOf = (text: string) => text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’_-]*/gu) ?? [];
const participle = /\b(?:am|is|are|was|were|be|being|been)\s+(?:(?:not|\w+ly)\s+){0,2}(?:\w+ed|made|held|sent|written|built|bought|sold|seen|given|shown|taken|done|found|known|chosen|told|read|put|set|run|brought|lost|kept|paid|led|left|met|won|broken|drawn|spent|cut|caught|taught|said|thought|understood|driven|grown|begun|gone|thrown|signed)\b/gi;
const fillers = /\b(?:very|really|basically|actually|just|quite|literally|obviously|simply|somewhat|in order to|at the end of the day)\b/gi;

function syllables(word: string) {
  const stem = word.toLowerCase().replace(/(?:[^laeiouy]e[ds]?|[^aeiouy]e)$/, match =>
    /[^aeiouy]le$/.test(word) ? match : match[0]!);
  return Math.max(1, stem.match(/[aeiouy]+/g)?.length ?? 0);
}
export function hyperWriting(text: string, target: number) {
  const words = wordsOf(text);
  const count = words.length;
  const sentences = (text.match(/[^.!?。！？\r\n]+[.!?。！？]*/gu) ?? []).map(s => s.trim()).filter(s => wordsOf(s).length);
  const paragraphs = text.split(/\r?\n/).filter(s => s.trim()).length;
  const average = count / (sentences.length || 1);
  const english = /[a-z]/i.test(text) && !/(?!\p{Script=Latin})\p{L}/u.test(text);
  const density = english ? words.reduce((n, word) => n + syllables(word), 0) / count : 0;
  const repeats = new Set<string>();
  const seen = new Map<string, number>();
  words.forEach((word, i) => {
    const lower = word.toLowerCase();
    const last = seen.get(lower);
    if (last !== undefined && (last === i - 1 || (lower.length >= 4 && i - last <= 8))) repeats.add(lower);
    seen.set(lower, i);
  });
  return {
    count, characters: Array.from(text).length, compact: Array.from(text.replace(/\s/gu, '')).length,
    sentences: sentences.length, paragraphs, average, read: Math.ceil(count * 60 / 238), speak: Math.ceil(count * 60 / 130),
    ease: english ? 206.835 - 1.015 * average - 84.6 * density : undefined,
    grade: english ? 0.39 * average + 11.8 * density - 15.59 : undefined,
    long: sentences.filter(s => wordsOf(s).length > 25),
    passive: text.match(participle) ?? [], fillers: text.match(fillers) ?? [], repeats: [...repeats],
    difference: count - target,
  };
}
