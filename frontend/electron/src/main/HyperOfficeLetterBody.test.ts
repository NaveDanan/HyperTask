import { describe, expect, it } from 'vitest';
import { hyperOfficeAsksForMessage, hyperOfficeLetterBody, hyperOfficeSampleText } from './HyperOfficeLetterBody';

const blocks = (texts: string[]) => texts.map((text, i) => ({ id: 'b' + (i + 1), text, body: true }));

describe('the instruction text in the body of a template letter', () => {
  it('is every instruction paragraph between the greeting and the closing, on each copy, never standing text', () => {
    const copy = ['Ada Moss', 'Dear Ada Moss,', 'This is where your letter goes: select the text and start typing.', 'PHONE NUMBER',
      'Thank you for choosing our garden service this spring.', 'To change the fonts, open the Home tab and pick a font pair.', 'Warm regards,', 'Ben Hale'];
    expect(hyperOfficeLetterBody(blocks([...copy, ...copy]))).toEqual(['b3', 'b6', 'b11', 'b14']);
    expect(hyperOfficeLetterBody(blocks(['שלום נועה,', 'כאן כותבים את גוף המכתב. בחרו את הטקסט והקלידו.', 'בברכה חמה,']))).toEqual(['b2']);
    expect(hyperOfficeLetterBody(blocks(['Dear Ada,', 'This is where the body of your letter goes.', 'Thank you,', 'Ben']))).toEqual(['b2']);
    // No closing after the greeting: nothing is taken.
    expect(hyperOfficeLetterBody(blocks(['Dear Ada,', 'Type your message here.']))).toEqual([]);
    // "לכבוד" opens the recipient's address block, not the body.
    expect(hyperOfficeLetterBody(blocks(['לכבוד', 'יוסי לוי', 'הנדון: פגישה', 'תודה על הפגישה אתמול.', 'בכבוד רב,']))).toEqual([]);
  });

  it('tells the template\'s instruction text from the standing text of a finished letter', () => {
    expect(hyperOfficeSampleText('Want to change the colors? Open the Design tab and choose a theme.')).toBe(true);
    expect(hyperOfficeSampleText('Type your message here.')).toBe(true);
    expect(hyperOfficeSampleText('Lorem ipsum dolor sit amet, consectetur adipiscing elit.')).toBe(true);
    expect(hyperOfficeSampleText('This is where your letter body goes. To change a detail, select the text and type it in.')).toBe(true);
    for (const standing of ['We are glad to confirm our partnership for the coming year and look forward to the launch.',
      'Our new color palette and style guide are attached for your review.', 'Please type your answers on the enclosed form and return it by Friday.',
      'We invite you to the launch on Thursday.', 'We look forward to working with [Company Name] next year.', 'Deep carpet cleaning', '120 USD',
      'Thank you for visiting our studio last week; it was a real pleasure to show you around.'])
      expect(hyperOfficeSampleText(standing)).toBe(false);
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
});
