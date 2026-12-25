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

  it('matches whole numbers and words, and reads a phone across a line break', () => {
    const values = hyperOfficeOwnerValues(request);
    const recipientTwice = ['Ada Moss', '41 Birch Road', 'Salem, OR 97301', '503-555-0142', 'Ben Hale', '18 Cedar Lane | Reno, NV 89501', '775-555-0177', 'ben@brightside.test'];
    expect(hyperOfficeMissingValues(values, recipientTwice).map(value => value.text)).toEqual(['8 Cedar Lane']);
    expect(hyperOfficeMissingValues(values, ['41 Birch Road', 'Salem, OR 97301', '503-555-0142', '8 Cedar Lane', 'NV 89501', 'ben@brightside.test', 'Phone 775-555-', '0177'])).toEqual([]);
    expect(hyperOfficeMissingValues([{ kind: 'phone', text: '775-555-0177' }], ['1775-555-01770'])).toHaveLength(1);
  });

  it('skips the old value of a change and a date or file name next to a value', () => {
    expect(hyperOfficeOwnerValues('Change the phone from 775-555-0100 to 775-555-0177.')).toEqual([{ kind: 'phone', text: '775-555-0177' }]);
    expect(hyperOfficeOwnerValues('השתמש ב-775-555-0177 במקום 775-555-0100.')).toEqual([{ kind: 'phone', text: '775-555-0177' }]);
    expect(hyperOfficeOwnerValues('Dated 2026-12-24. 8 Cedar Lane, from letter-20261224-final.docx.')).toEqual([{ kind: 'street', text: '8 Cedar Lane' }]);
  });

  it('skips every part of an old value being changed, and reads a phone right after a ZIP', () => {
    expect(hyperOfficeOwnerValues('Change the address from 41 Birch Road, Salem, OR 97301 to 8 Cedar Lane, Reno, NV 89501.')).toEqual([
      { kind: 'street', text: '8 Cedar Lane' }, { kind: 'postal', text: '89501' }]);
    expect(hyperOfficeOwnerValues('Change the phone from "775-555-0100" to "775-555-0177".')).toEqual([{ kind: 'phone', text: '775-555-0177' }]);
    expect(hyperOfficeOwnerValues('Update my phone from (775) 555-0100 to (775) 555-0177.')).toEqual([{ kind: 'phone', text: '(775) 555-0177' }]);
    expect(hyperOfficeOwnerValues('Address the letter from ben@brightside.test to ada@moss.test.').map(value => value.text)).toEqual(['ben@brightside.test', 'ada@moss.test']);
    expect(hyperOfficeOwnerValues('Sign as Ben Hale, 8 Cedar Lane, Reno, NV 89501 (775) 555-0177.')).toEqual([
      { kind: 'street', text: '8 Cedar Lane' }, { kind: 'postal', text: '89501' }, { kind: 'phone', text: '(775) 555-0177' }]);
    expect(hyperOfficeOwnerValues('Use "Invite 20261224 final.docx" and 2026.12.24 for the date.')).toEqual([]);
  });

  it('skips the old value of "change X to Y" and "replace X with Y", and reads a labelled ZIP', () => {
    expect(hyperOfficeOwnerValues('Just fill the blanks. Change 775-555-0100 to 775-555-0177.')).toEqual([{ kind: 'phone', text: '775-555-0177' }]);
    expect(hyperOfficeOwnerValues('Replace the address 41 Birch Road, Salem, OR 97301 with 8 Cedar Lane, Reno, NV 89501.')).toEqual([
      { kind: 'street', text: '8 Cedar Lane' }, { kind: 'postal', text: '89501' }]);
    expect(hyperOfficeOwnerValues('Use ada@abc.test. Phone 775-555-0100 -> 775-555-0177.')).toEqual([
      { kind: 'email', text: 'ada@abc.test' }, { kind: 'phone', text: '775-555-0177' }]);
    expect(hyperOfficeOwnerValues('Just fill the blanks. Sign as Ben Hale, Reno, NV. ZIP code 89501.')).toEqual([{ kind: 'postal', text: '89501' }]);
  });

  it('skips a value the owner leaves out, an order number and the address the file is sent to', () => {
    expect(hyperOfficeOwnerValues('Just fill both phone lines with 775-555-0177. Leave out my personal number 775-555-0199.')).toEqual([{ kind: 'phone', text: '775-555-0177' }]);
    expect(hyperOfficeOwnerValues('Just fill in the name for order 12345678: Mia Stone. Email the result to ben@example.test.')).toEqual([]);
    expect(hyperOfficeOwnerValues('My mobile is 0501234567.')).toEqual([{ kind: 'phone', text: '0501234567' }]);
  });

  it('matches a street suffix by its short form and a postcode without its space', () => {
    expect(hyperOfficeMissingValues([{ kind: 'street', text: '8 Cedar Lane' }], ['8 Cedar Ln.'])).toEqual([]);
    expect(hyperOfficeMissingValues([{ kind: 'street', text: '8 Cedar Lane' }], ['18 Cedar Ln.'])).toHaveLength(1);
    expect(hyperOfficeMissingValues([{ kind: 'postal', text: 'LS1 4AP' }], ['Leeds LS14AP'])).toEqual([]);
  });

  it('skips a year read as a house number, a call-back number and a number with no phone shape or cue', () => {
    expect(hyperOfficeOwnerValues('Thank her for sponsoring our 2026 Food Drive.')).toEqual([]);
    expect(hyperOfficeOwnerValues('Sign as Ben Hale, phone 775-555-0177. If anything is unclear, call me on 617-555-0199.')).toEqual([{ kind: 'phone', text: '775-555-0177' }]);
    expect(hyperOfficeOwnerValues('For your reference this is order 4500123456, ID number 123456789, about 2500000 dollars.')).toEqual([]);
  });

  it('matches an email whole', () => {
    expect(hyperOfficeMissingValues([{ kind: 'email', text: 'mia+sales@example.test' }], ['mia.sales@example.test'])).toHaveLength(1);
    expect(hyperOfficeMissingValues([{ kind: 'email', text: 'mia+sales@example.test' }], ['Email: MIA+SALES@example.test'])).toEqual([]);
  });

  it('reads which kinds of value a blank is for', () => {
    expect(hyperOfficeBlankKinds('STREET ADDRESS')).toEqual(['street', 'postal']);
    expect(hyperOfficeBlankKinds('CITY, STATE AND ZIP CODE')).toEqual(['postal']);
    expect(hyperOfficeBlankKinds('PHONE NUMBER')).toEqual(['phone']);
    expect(hyperOfficeBlankKinds('COMPANY NAME')).toEqual([]);
  });
});
