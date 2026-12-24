import { describe, expect, it } from 'vitest';
import { hyperIsTheatreSource, hyperParseAppCode } from '@shared/HyperAppCode';
import { HYPER_THEATRE_ERROR_LIMIT, HYPER_THEATRE_FOCUS_CHARS } from '@shared/HyperTheatre/HyperTheatreMessages';
import {
  hyperTheatreErrors, hyperTheatreFocus, hyperTheatreFocusLabel, hyperTheatreHueTrack, hyperTheatrePromote, hyperTheatreRestyle, hyperTheatreStack,
  hyperTheatreStackStart, hyperTheatreStyle,
} from './HyperTheatreStudio';

const source = JSON.stringify({ format: 'hyper-app-code', version: 3, name: 'Habits', subtitle: 'Grow', icon: 'leaf', color: 'mint',
  files: { 'App.tsx': 'export default function App() { return null; }\n', 'parts/List.tsx': 'export const x = 1;\n' },
  schema: { habits: { name: 'text', done: 'boolean' } } });

describe('world and hue', () => {
  it('reads a missing world as paper and keeps files and schema on restyle', () => {
    expect(hyperTheatreStyle(source)).toEqual({ world: 'paper' });
    const next = hyperTheatreRestyle(source, { world: 'midnight' });
    expect(hyperIsTheatreSource(next)).toBe(true);
    const app = hyperParseAppCode(next);
    expect(app).toMatchObject({ world: 'midnight', name: 'Habits', schema: { habits: { name: 'text', done: 'boolean' } } });
    expect(app.files).toEqual(hyperParseAppCode(source).files);
    expect(hyperTheatreStyle(hyperTheatreRestyle(next, { hue: 400.4 }))).toEqual({ world: 'midnight', hue: 40 });
    expect(hyperTheatreStyle(hyperTheatreRestyle(hyperTheatreRestyle(next, { hue: 200 }), { hue: null }))).toEqual({ world: 'midnight' });
  });
  it('refuses classic apps, so their saved record cannot gain version 3 fields', () => {
    const classic = JSON.stringify({ format: 'hyper-app-code', version: 1, name: 'A', subtitle: '', files: { 'index.html': '<main></main>' } });
    expect(() => hyperTheatreRestyle(classic, { world: 'ink' })).toThrow();
  });
  it('mirrors the hue track in RTL', () => {
    expect(hyperTheatreHueTrack('ink', 'ltr')).toMatch(/^linear-gradient\(to right,/);
    expect(hyperTheatreHueTrack('ink', 'rtl')).toMatch(/^linear-gradient\(to left,/);
  });
});

describe('composer attachments', () => {
  it('labels a pointed element as file:line, tag and short text', () => {
    expect(hyperTheatreFocusLabel({ at: 'App.tsx:31', tag: 'button', text: '  Add\n habit ' })).toBe('App.tsx:31 · button "Add habit"');
    expect(hyperTheatreFocusLabel({ at: 'App.tsx:4', tag: 'div', text: '' })).toBe('App.tsx:4 · div');
    expect(hyperTheatreFocusLabel({ at: 'a.tsx:1', tag: 'p', text: 'x'.repeat(80) })).toHaveLength('a.tsx:1 · p ""'.length + 40);
  });
  it('clamps errors to the request contract', () => {
    const errors = hyperTheatreErrors(['a', 'a', ' ', ...Array.from({ length: 9 }, (_, i) => String(i).repeat(900))]);
    expect(errors).toHaveLength(HYPER_THEATRE_ERROR_LIMIT);
    expect(errors[0]).toBe('a');
    expect(Math.max(...errors.map(error => error.length))).toBe(200);
  });
  it('keeps only the Point text its chip shows in full', () => {
    const focus = hyperTheatreFocus({ at: 'App.tsx:4', tag: 'button', text: 'Save\u034F changes' + ' x'.repeat(30) + ' saved data' });
    expect(focus.text).toHaveLength(HYPER_THEATRE_FOCUS_CHARS);
    expect(focus.text).not.toContain('saved data');
    expect(hyperTheatreFocusLabel(focus)).toBe('App.tsx:4 · button "' + focus.text + '"');
  });
  it('keeps only the error text a person can see', () => {
    const hidden = 'Oops' + '\u200b\u200c\u200d\u2060\ufeff\u202e\u{E0041}\uFE0F\u3164'.repeat(20) + '\n\t done';
    expect(hyperTheatreErrors([hidden])).toEqual(['Oops done']);
    expect(hyperTheatreErrors(['\u200b\u200b'])).toEqual([]);
    expect(hyperTheatreErrors(['Oops' + '\u034F\u17B4\u17B5\u180B\u115F'.repeat(30) + ' done'])).toEqual(['Oops done']);
    // Hebrew points stay; a stack of marks used to hide data is cut to two.
    expect(hyperTheatreErrors(['שָׁלוֹם', 'a' + '\u0301'.repeat(40)])).toEqual(['שָׁלוֹם', 'a\u0301\u0301']);
  });
});

describe('layer stack', () => {
  it('double-buffers only while streaming and promotes the newest take', () => {
    let stack = hyperTheatreStackStart('A', false);
    stack = hyperTheatreStack(stack, 'B', false);
    expect(stack.shown.source).toBe('A');
    expect(stack.next).toEqual({ id: 1, source: 'B' });
    stack = hyperTheatreStack(stack, 'C', false);
    expect(stack.next).toEqual({ id: 2, source: 'C' });
    expect(hyperTheatrePromote(stack, 1)).toBe(stack);
    stack = hyperTheatrePromote(stack, 2);
    expect(stack).toMatchObject({ shown: { id: 2, source: 'C' } }); expect(stack.next).toBeUndefined();
    stack = hyperTheatreStack(hyperTheatreStack(stack, 'D', false), 'E', true);
    expect(stack).toMatchObject({ shown: { id: 2, source: 'E' }, writable: true }); expect(stack.next).toBeUndefined();
    expect(hyperTheatreStack(stack, 'E', true).shown).toBe(stack.shown);
  });
});
