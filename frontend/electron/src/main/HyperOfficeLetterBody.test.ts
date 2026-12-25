import { describe, expect, it } from 'vitest';
import { hyperOfficeAsksForMessage, hyperOfficeLetterBody, hyperOfficeRepeatsSample } from './HyperOfficeLetterBody';

const blocks = (texts: string[]) => texts.map((text, i) => ({ id: 'b' + (i + 1), text, body: true }));

describe('the body of a template letter', () => {
  it('is every paragraph between the greeting and the closing, on each copy, without blank lines', () => {
    const copy = ['Ada Moss', 'Dear Ada Moss,', 'Sample paragraph one.', 'PHONE NUMBER', 'Sample paragraph two.', 'Warm regards,', 'Ben Hale'];
    expect(hyperOfficeLetterBody(blocks([...copy, ...copy]))).toEqual(['b3', 'b5', 'b10', 'b12']);
    expect(hyperOfficeLetterBody(blocks(['שלום נועה,', 'פסקה לדוגמה.', 'בברכה חמה,']))).toEqual(['b2']);
    // A sentence with a field in it is body text; a field line is not.
    expect(hyperOfficeLetterBody(blocks(['Dear NAME,', 'Type the details of your visit to [Company Name] here.', 'PHONE NUMBER', 'Sincerely,']))).toEqual(['b2']);
    // No closing after the greeting: nothing is taken as the body.
    expect(hyperOfficeLetterBody(blocks(['Dear Ada,', 'Some text.']))).toEqual([]);
  });

  it('is asked to carry a message only when the owner asks the letter to say something', () => {
    expect(hyperOfficeAsksForMessage('Thank him in Hebrew for visiting our studio and invite him back next month.')).toBe(true);
    expect(hyperOfficeAsksForMessage('כתוב לה מכתב להודות לה על הביקור.')).toBe(true);
    expect(hyperOfficeAsksForMessage('Make a new Word letter about the same partnership for Ada Moss. Thank you!')).toBe(false);
    expect(hyperOfficeAsksForMessage('Thank her for the visit, but keep the text of the body.')).toBe(false);
    expect(hyperOfficeAsksForMessage('Write a thank you letter to Noa.')).toBe(true);
    expect(hyperOfficeAsksForMessage('כתוב מכתב תודה לנועה.')).toBe(true);
    expect(hyperOfficeAsksForMessage('Use the same letter template to invite her.')).toBe(true);
    // A noun or a file name is not a message.
    expect(hyperOfficeAsksForMessage('Just fill in the recipient information and keep everything else as it is.')).toBe(false);
    expect(hyperOfficeAsksForMessage('Fill Invitation.docx for Ada Moss.')).toBe(false);
    expect(hyperOfficeAsksForMessage('Use "Invite Letter.docx" for Mia.')).toBe(false);
    expect(hyperOfficeAsksForMessage('Send the same invitation to Mia.')).toBe(false);
    expect(hyperOfficeAsksForMessage('Use my letter for Mia and say thank you for visiting.')).toBe(true);
    // Keeping the look of the body is not keeping its wording.
    expect(hyperOfficeAsksForMessage('Thank her for visiting. Keep the body font and margins.')).toBe(true);
    expect(hyperOfficeAsksForMessage('Invite her back. Keep the text formatting.')).toBe(true);
    expect(hyperOfficeAsksForMessage('Thank her. Keep the same text formatting.')).toBe(true);
    expect(hyperOfficeAsksForMessage('Use the same invitation template to invite Mia to the new store opening.')).toBe(true);
    // Keeping the wording wins over a message word.
    expect(hyperOfficeAsksForMessage('Fill in my thank-you letter for Mia. Leave the wording unchanged.')).toBe(false);
    expect(hyperOfficeAsksForMessage('Use my thank-you letter for Mia. Do not change the body.')).toBe(false);
  });

  it('knows a draft that says the sample again in other words', () => {
    const sample = 'This is where the body of your letter goes. To change any detail, select the text and start typing.';
    expect(hyperOfficeRepeatsSample(sample, 'This is where your letter body goes. To change a detail, select the text and type.')).toBe(true);
    expect(hyperOfficeRepeatsSample(sample, 'Thank you for visiting our studio last week; it was a pleasure to show you our new work.')).toBe(false);
  });
});
