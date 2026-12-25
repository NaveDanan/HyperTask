import { describe, expect, it } from 'vitest';
import { hyperOfficeBlankKinds, hyperOfficeMissingValues, hyperOfficeOwnerValues } from './HyperOfficeOwnerValues';

const request = 'Make a letter for Ada Moss, 41 Birch Road, Salem, OR 97301, phone 503-555-0142. Sign as Ben Hale of Brightside Co, 8 Cedar Lane, Reno, NV 89501, phone 775-555-0177, ben@brightside.test.';

describe('the concrete values an owner gives for a template fill', () => {
  it('finds street addresses, postcodes, phones and emails in the order written', () => {
    expect(hyperOfficeOwnerValues(request)).toEqual([
      { kind: 'street', text: '41 Birch Road' }, { kind: 'postal', text: '97301' }, { kind: 'phone', text: '503-555-0142' },
      { kind: 'street', text: '8 Cedar Lane' }, { kind: 'postal', text: '89501' }, { kind: 'phone', text: '775-555-0177' },
      { kind: 'email', text: 'ben@brightside.test' },
    ]);
    expect(hyperOfficeOwnerValues('Send it to 12 Hill Street, Leeds LS1 4AP.')).toEqual([{ kind: 'street', text: '12 Hill Street' }, { kind: 'postal', text: 'LS1 4AP' }]);
  });

  it('skips dates, years, page counts, file names and a value the owner asks to replace', () => {
    expect(hyperOfficeOwnerValues('Like the 2025 letter, 3 pages, dated 2026-12-24 or 24/12/2026, from Report-5550142.docx.')).toEqual([]);
    expect(hyperOfficeOwnerValues('Use 775-555-0177 instead of 775-555-0100, and replace the old address 9 Oak Row with 8 Cedar Lane.')).toEqual([
      { kind: 'phone', text: '775-555-0177' }, { kind: 'street', text: '8 Cedar Lane' },
    ]);
  });

  it('finds a value across separators, line splits and phone formatting, and names the ones that are not there', () => {
    const values = hyperOfficeOwnerValues(request);
    const filled = ['Ada Moss', '41 Birch Road', 'Salem, OR 97301', '(503) 555 0142', 'Ben Hale', '8 Cedar', 'Lane | Reno, NV 89501', '775.555.0177', 'ben@brightside.test'];
    expect(hyperOfficeMissingValues(values, filled)).toEqual([]);
    const wrong = ['Ada Moss', '41 Birch Road', 'Salem, OR 97301', '503-555-0142', 'Ben Hale', '41 Birch Road | Salem, OR 97301', '775-555-0177'];
    expect(hyperOfficeMissingValues(values, wrong).map(value => value.text)).toEqual(['8 Cedar Lane', '89501', 'ben@brightside.test']);
  });

  it('reads which kinds of value a blank is for', () => {
    expect(hyperOfficeBlankKinds('STREET ADDRESS')).toEqual(['street', 'postal']);
    expect(hyperOfficeBlankKinds('CITY, STATE AND ZIP CODE')).toEqual(['postal']);
    expect(hyperOfficeBlankKinds('PHONE NUMBER')).toEqual(['phone']);
    expect(hyperOfficeBlankKinds('COMPANY NAME')).toEqual([]);
  });
});
