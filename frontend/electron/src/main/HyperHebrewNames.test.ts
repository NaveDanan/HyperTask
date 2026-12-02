import { describe, expect, it } from 'vitest';
import { hyperHebrewNameCombinations, hyperHebrewNameSpellings } from './HyperHebrewNames';

describe('Hebrew name spellings', () => {
  it.each([
    ['נווה', ['nave', 'naveh', 'neve']],
    ['דנן', ['danan', 'dannan']],
    ['כהן', ['cohen', 'kohen']],
    ['דוד', ['david', 'dvid']],
    ['נָוֶה', ['nave', 'naveh', 'neve']],
  ])('prefers common spellings of %s', (name, spellings) => {
    expect(hyperHebrewNameSpellings(name).slice(0, spellings.length)).toEqual(spellings);
  });

  it('handles Hebrew letters and final forms even without a dictionary entry', () => {
    expect(hyperHebrewNameSpellings('עך')).toEqual(expect.arrayContaining(['ach', 'akh', 'ech']));
    expect(hyperHebrewNameSpellings('צף')).toEqual(expect.arrayContaining(['tzaf', 'tsaf']));
    expect(hyperHebrewNameSpellings('יום')).toEqual(expect.arrayContaining(['yom', 'yvam', 'yum']));
    expect(hyperHebrewNameSpellings('איה׳')).toContain('aya');
  });

  it('bounds combinations and handles invalid or mixed-script input', () => {
    const words = ['דוד', 'דנן', 'כצעה'].map(hyperHebrewNameSpellings);
    const combinations = hyperHebrewNameCombinations(words);
    expect(combinations.length).toBe(9);
    expect(new Set(combinations).size).toBe(9);
    expect(combinations[0]).toMatch(/^david danan /);
    expect(hyperHebrewNameSpellings('Jose')).toEqual(['jose']);
    expect(hyperHebrewNameSpellings('abcא')).toEqual([]);
    expect(hyperHebrewNameSpellings('א'.repeat(25))).toEqual([]);
  });
});
