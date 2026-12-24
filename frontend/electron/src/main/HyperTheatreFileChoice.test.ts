import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { hyperAppFileTypeOf } from '@shared/HyperAppFileTypes';
import { HYPER_THEATRE_SAMPLE_FILES, hyperTheatreFileChooser, hyperTheatrePick, type HyperTheatreChoosable } from './HyperTheatreFileChoice';

const file = (name: string): HyperTheatreChoosable => ({ name, type: hyperAppFileTypeOf(name), bytes: () => new TextEncoder().encode(name) });
const names = (files: HyperTheatreChoosable[]) => files.map(item => item.name);
const samples = [...HYPER_THEATRE_SAMPLE_FILES];

describe('hyperTheatrePick', () => {
  const attached = [file('costs.xlsx'), file('photo.JPG'), file('people.csv'), file('more.csv'), file('extra.csv'), file('last.csv')];
  it('answers with attachments that fit the accept list first, by extension, exact type or type family', () => {
    expect(names(hyperTheatrePick('.xlsx,.csv', false, attached, samples))).toEqual(['costs.xlsx']);
    expect(names(hyperTheatrePick('text/csv', true, attached, samples))).toEqual(['people.csv', 'more.csv', 'extra.csv']);
    expect(names(hyperTheatrePick('image/*', false, attached, samples))).toEqual(['photo.JPG']);
    expect(names(hyperTheatrePick('', false, attached, samples))).toEqual(['costs.xlsx']);
  });
  it('falls back to one sample that fits, or to nothing', () => {
    expect(names(hyperTheatrePick('.csv', true, [], samples))).toEqual(['sample.csv']);
    expect(names(hyperTheatrePick('image/png, image/jpeg', false, [file('a.csv')], samples))).toEqual(['sample.png']);
    expect(names(hyperTheatrePick('application/pdf', false, [], samples))).toEqual(['sample.pdf']);
    expect(names(hyperTheatrePick('', false, [], samples))).toEqual(['sample.csv']);
    expect(names(hyperTheatrePick('.heic', false, [], samples))).toEqual([]);
  });
});

describe('hyperTheatreFileChooser', () => {
  it('writes each chosen file once under its own name and removes them all on dispose', async () => {
    const chooser = hyperTheatreFileChooser([file('Q1 costs.csv'), file('a:b.csv')]);
    const [first] = await chooser.choose({ accept: '.csv', multiple: false });
    const again = await chooser.choose({ accept: '.csv', multiple: true });
    expect(path.basename(first!)).toBe('Q1 costs.csv');
    expect(again[0]).toBe(first);
    expect(path.basename(again[1]!)).toBe('a-b.csv');
    expect(readFileSync(first!, 'utf8')).toBe('Q1 costs.csv');
    const [png] = await chooser.choose({ accept: 'image/*', multiple: false });
    // A real picture: PNG signature and a 96 x 64 header whose pixels inflate.
    const bytes = readFileSync(png!);
    expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([96, 64]);
    expect(inflateSync(bytes.subarray(41, 41 + bytes.readUInt32BE(33))).length).toBe((96 * 3 + 1) * 64);
    await chooser.dispose();
    expect([first, again[1], png].some(target => existsSync(target!))).toBe(false);
    expect(existsSync(path.dirname(path.dirname(first!)))).toBe(false);
  });
  it('the sample sheet matches the readSheet stand-in, so text and parsed rows agree', async () => {
    const { hyperAppDocuments } = await import('@shared/HyperAppCapabilities/HyperAppDocumentsContract');
    const stand = hyperAppDocuments.mock['documents.readSheet']({}, {}, 'documents.readSheet') as { sheets: { columns: string[] }[] };
    const csv = new TextDecoder().decode(HYPER_THEATRE_SAMPLE_FILES.find(item => item.name === 'sample.csv')!.bytes());
    expect(csv.split('\r\n')[0]!.split(',')).toEqual(stand.sheets[0]!.columns);
  });
});
