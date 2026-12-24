import { describe, expect, it } from 'vitest';
import { hyperOfficeBlankFrame, hyperOfficeBlankLineFilled, hyperOfficeOpenBlanks, hyperOfficeValueFills, hyperOfficeBlankSpans, hyperOfficeFillLine, hyperOfficeFillOnly, hyperOfficeFrameValue, hyperOfficePlaceholders } from './HyperOfficeBlanks';

const blanks = (text: string) => hyperOfficeBlankSpans(text).map(span => span.text);

describe('template blanks', () => {
  it('finds a role word and its field in any case, but not a title-case table header', () => {
    expect(hyperOfficePlaceholders('Owner’s Name')).toEqual(['Owner’s Name']);
    expect(hyperOfficePlaceholders('Your Title')).toEqual(['Your Title']);
    expect(hyperOfficePlaceholders("Client's first and last name")).toEqual(["Client's first and last name"]);
    expect(hyperOfficePlaceholders('Dear Customer Name,')).toEqual(['Customer Name']);
    for (const kept of ['Phone Number', 'Street Address', 'Thank you for your name and title, which we keep on file today.', 'Your order number'])
      expect(hyperOfficePlaceholders(kept)).toEqual([]);
    // A role word inside a bracketed blank is that one blank.
    expect(hyperOfficePlaceholders('Signed by [Your Name] on ____')).toEqual(['[Your Name]', '____']);
  });
  it('keeps the text around and between blanks, and treats a short date line as one blank', () => {
    expect(blanks('STREET ADDRESS | CITY NAME, STATE NAME ZIP CODE')).toEqual(['STREET ADDRESS', 'CITY NAME', 'STATE NAME ZIP CODE']);
    expect(hyperOfficeBlankFrame('STREET ADDRESS | CITY NAME')).toEqual(['', ' | ', '']);
    expect(hyperOfficeFillLine('STREET ADDRESS | CITY NAME', ['4 Elm Street', 'Leeds'])).toBe('4 Elm Street | Leeds');
    expect(hyperOfficeFillLine('STREET ADDRESS | CITY NAME', ['4 Elm Street, Leeds'])).toBeUndefined();
    expect(blanks('Town, 16, 20XX')).toEqual(['16, 20XX']);
    expect(blanks('NAME | 16 June 20XX')).toEqual(['NAME', '16 June 20XX']);
    expect(blanks('Marketing Plan 20XX')).toEqual(['20XX']);
    expect(blanks('Date: 16 June 20XX')).toEqual(['16 June 20XX']);
    expect(blanks('The figures for 20XX are in the appendix that follows this page.')).toEqual(['20XX']);
  });
  it('fills a whole value into a one-blank line, unless the value already holds the line', () => {
    expect(hyperOfficeFrameValue('Dear CLIENT NAME,', 'Mia Stone')).toBe('Dear Mia Stone,');
    expect(hyperOfficeFrameValue('Dear CLIENT NAME,', 'Dear Mia,')).toBe('Dear Mia,');
    expect(hyperOfficeFrameValue('PHONE NUMBER', '555-0101')).toBe('555-0101');
    expect(hyperOfficeFrameValue('STREET ADDRESS | CITY NAME', '4 Elm Street, Leeds')).toBeUndefined();
  });
  it('knows a request that asks only for the blanks', () => {
    expect(hyperOfficeFillOnly('Just fill in the names and phone numbers and keep everything else in the template as it is.')).toBe(true);
    expect(hyperOfficeFillOnly('Only fill the blanks, please.')).toBe(true);
    expect(hyperOfficeFillOnly('רק למלא את השמות ולהשאיר את כל השאר')).toBe(true);
    expect(hyperOfficeFillOnly('Write a new letter about the partnership for Mia Stone.')).toBe(false);
  });
  it('takes a whole blank over a part of it, and a double-delimited blank whole', () => {
    expect(blanks("Sender's NAME")).toEqual(["Sender's NAME"]);
    expect(hyperOfficeFillLine("SENDER'S Name", ['Mia Stone'])).toBe('Mia Stone');
    expect(hyperOfficeFillLine('Dear {{Name}},', ['Mia Stone'])).toBe('Dear Mia Stone,');
    expect(hyperOfficePlaceholders('Dear <<Client>>,')).toEqual(['<<Client>>']);
  });
  it('makes a whole short line one blank only for a sample date', () => {
    expect(hyperOfficeFillLine('Dear XX,', ['Mia'])).toBe('Dear Mia,');
    expect(blanks('NAME | XX')).toEqual(['NAME', 'XX']);
    expect(blanks('16 בספטמבר 20XX')).toEqual(['16 בספטמבר 20XX']);
  });
  it('accepts a filled line only when all fixed text stays in order and every blank changed', () => {
    expect(hyperOfficeBlankLineFilled('Dear CLIENT NAME,', 'Dear Mia Stone,')).toBe(true);
    expect(hyperOfficeBlankLineFilled('Dear CLIENT NAME,', 'Dearest Mia,')).toBe(false);
    expect(hyperOfficeBlankLineFilled('STREET ADDRESS | CITY NAME', '4 Elm Street, Leeds |')).toBe(false);
    expect(hyperOfficeBlankLineFilled('STREET ADDRESS | CITY NAME', '4 Elm Street | CITY NAME')).toBe(false);
    expect(hyperOfficeFillOnly('Fill in the name, reword the opening paragraph, and keep everything else unchanged.')).toBe(false);
    expect(hyperOfficeFillOnly('Make the greeting more formal and keep everything else unchanged.')).toBe(false);
    expect(hyperOfficeFillOnly('Just fill the blanks. Do not rewrite anything.')).toBe(true);
    expect(hyperOfficeFillOnly('Fill only the blanks.')).toBe(true);
    expect(hyperOfficeBlankLineFilled("Sender's Name", "Sender's Noa Levin")).toBe(false);
    expect(hyperOfficeBlankLineFilled('STREET ADDRESS', '12 Main Street')).toBe(true);
    // A field name used as a label is fixed text, not a second blank.
    expect(blanks('Your Name: ____')).toEqual(['____']);
    expect(blanks('Dear RECIPIENT NAME:')).toEqual(['RECIPIENT NAME']);
  });
  it('refuses a value that keeps part of its blank in any case or apostrophe, and finds blanks left after a quoted pair', () => {
    expect(hyperOfficeValueFills('Sender’s Name', "Sender's Name")).toBe(false);
    expect(hyperOfficeValueFills('Sender’s Name', 'SENDER’S NAME')).toBe(false);
    expect(hyperOfficeValueFills('Sender’s Name', 'Noa Levin Name')).toBe(false);
    expect(hyperOfficeValueFills('Sender’s Name', 'Noa Levin')).toBe(true);
    expect(hyperOfficeValueFills('STREET ADDRESS', '12 Main Street')).toBe(true);
    expect(hyperOfficeOpenBlanks('STREET ADDRESS | Recipient Name', '123 West Elm Street | Recipient Name').map(blank => blank.text)).toEqual(['Recipient Name']);
  });
  it('places open blanks by the fixed text around them, and refuses the last field word alone', () => {
    expect(hyperOfficeOpenBlanks('123 CITY ROAD | CITY', '123 CITY ROAD | CITY').map(blank => blank.start)).toEqual([16]);
    expect(hyperOfficeOpenBlanks('STREET ADDRESS | CITY NAME', 'CITY NAME Road 4 | CITY NAME').map(blank => blank.start)).toEqual([19]);
    const twin = 'Dear [First Name] [Last Name],';
    expect(hyperOfficeOpenBlanks(twin, twin).map(blank => blank.text)).toEqual(['[First Name]', '[Last Name]']);
    expect(hyperOfficeOpenBlanks(twin, 'Dear Mia Rose [Last Name],').map(blank => blank.text)).toEqual(['[Last Name]']);
    expect(hyperOfficeBlankLineFilled(twin, twin)).toBe(false);
    // A value that holds its blank's words is still that blank's value, never a reason to open fixed text.
    expect(hyperOfficeOpenBlanks('123 CITY ROAD | CITY', '123 CITY ROAD | NEW YORK CITY')).toEqual([]);
    expect(hyperOfficeBlankLineFilled('123 CITY ROAD | CITY', '123 CITY ROAD | New York City')).toBe(true);
    expect(hyperOfficeBlankLineFilled(twin, 'Dear Mia [Last Name],')).toBe(false);
    expect(hyperOfficeValueFills('Sender’s Name', 'Name')).toBe(false);
    expect(hyperOfficeValueFills('Sender’s Name', 'name')).toBe(false);
    expect(hyperOfficeFillOnly('Just fill the blanks. Don’t rewrite anything.')).toBe(true);
  });
});
