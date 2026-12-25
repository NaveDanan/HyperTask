import { describe, expect, it } from 'vitest';
import { hyperOfficeAsksForMessage, hyperOfficeInstructionLeft, hyperOfficeInstructionText, hyperOfficeLetterBody } from './HyperOfficeLetterBody';

const blocks = (texts: string[]) => texts.map((text, i) => ({ id: 'b' + (i + 1), text, body: true }));

describe('the instruction text in the body of a template letter', () => {
  it('is every instruction paragraph between the greeting and the closing, on each copy, never standing text', () => {
    const copy = ['Ada Moss', 'Dear Ada Moss,', 'This is where the body of your letter goes: select the text and start typing.', 'PHONE NUMBER',
      'Thank you for choosing our garden service this spring.', 'Want to change the fonts? Pick a pair from the Home tab.', 'Warm regards,', 'Ben Hale'];
    expect(hyperOfficeLetterBody(blocks([...copy, ...copy]))).toEqual(['b3', 'b6', 'b11', 'b14']);
    expect(hyperOfficeLetterBody(blocks(['שלום נועה,', 'כאן כותבים את גוף המכתב.', 'רוצים לשנות גופנים? עוברים לכרטיסייה „בית”.', 'בברכה חמה,']))).toEqual(['b2', 'b3']);
    // No closing after the greeting: nothing is taken. "לכבוד" opens the recipient's block, not the body.
    expect(hyperOfficeLetterBody(blocks(['Dear Ada,', 'Select the text and start typing.']))).toEqual([]);
    expect(hyperOfficeLetterBody(blocks(['לכבוד', 'כאן כותבים את גוף המכתב.', 'בכבוד רב,']))).toEqual([]);
  });

  it('is told only by distinctive editing phrases, never by single words', () => {
    for (const text of ['Select the text and start typing.', 'Type the body of your letter here.', 'Lorem ipsum dolor sit amet.', 'בוחרים את הטקסט ומתחילים להקליד.'])
      expect(hyperOfficeInstructionText(text)).toBe(true);
    for (const text of ['Our autumn menu is served in the Design room from the Home tab of our site.', 'Please type your answers on the enclosed form.',
      'Pay the deposit of 300 EUR to IBAN DE89 3704 0044 0532 0130 00.', 'Our typing course teaches you to choose the right fonts and colours.',
      'כרטיסיית ניקוב: כל ביקור עשירי חינם.', 'לחצי כאן לקישור לאתר שלנו.',
      'To pay online, click Invoices in the menu, type reference INV-2231 and send 240 GBP to IBAN GB29 NWBK 6016 1331 9268 19.',
      'To book leave, open the Time tab and click Request.', 'Set menu with a drink on tap: 18 GBP', 'Please sign this document to confirm the paint colour (Sage 12).',
      'הכרטיסייה שלך כוללת 10 כניסות ותקפה לחצי שנה מיום הרכישה.', 'נא להחזיר את התבנית עד יום חמישי, ודמי הפיקדון בסך 50 ש"ח יוחזרו.',
      'לחצו על הקישור כדי לאשר הגעה עד 3 במאי.',
      // Word's content-control prompts also stand in finished letters: an RSVP line, a booking phone, a form field.
      'Click here to book your table, or call 555-0142.', 'Number of guests: Click or tap here to enter text.', 'לחץ או הקש כאן כדי להזין טקסט.'])
      expect(hyperOfficeInstructionText(text)).toBe(false);
  });

  it('counts a style tip only in a body that also holds a core editing phrase', () => {
    const tips = ['To change the fonts of the menu cards, our designer will send three samples.', 'רוצים לשנות גופנים? עוברים לכרטיסייה „בית”.'];
    expect(hyperOfficeLetterBody(blocks(['Dear Ada,', ...tips, 'Kind regards,']))).toEqual([]);
    expect(hyperOfficeLetterBody(blocks(['Dear Ada,', 'Select the text and start typing.', ...tips, 'Kind regards,']))).toEqual(['b2', 'b3', 'b4']);
    // The core phrase must be in the same letter body, not in another copy.
    expect(hyperOfficeLetterBody(blocks(['Dear Ada,', 'Select the text and start typing.', 'Kind regards,', 'Dear Ben,', ...tips, 'Kind regards,']))).toEqual(['b2']);
  });

  it('is still left when a draft keeps its own phrase or most of its wording, never judged by the list otherwise', () => {
    const sample = 'This is where the body of your letter goes. To change any detail, select the text and start typing.';
    expect(hyperOfficeInstructionLeft(sample, 'This is where your letter body goes. To change a detail, select the text and type.')).toBe(true);
    expect(hyperOfficeInstructionLeft(sample, sample)).toBe(true);
    expect(hyperOfficeInstructionLeft(sample, 'Thank you for visiting our studio last week; it was a pleasure to show you our work.')).toBe(false);
    // New text that happens to use a listed phrase is not the sample's.
    expect(hyperOfficeInstructionLeft('Lorem ipsum dolor sit amet.', 'Start typing your ideas into our new app today.')).toBe(false);
  });

  it('is asked to carry a message only when the owner asks the letter to thank or invite', () => {
    expect(hyperOfficeAsksForMessage('Thank him in Hebrew for visiting our studio and invite him back next month.')).toBe(true);
    expect(hyperOfficeAsksForMessage('כתוב לה מכתב להודות לה על הביקור.')).toBe(true);
    expect(hyperOfficeAsksForMessage('הודה לו על הביקור בהוצאה לאור שלנו והזמן אותו לחזור בחודש הבא.')).toBe(true);
    expect(hyperOfficeAsksForMessage('מלא את התאריך ואת השם. הזמן שנשאר קצר.')).toBe(false);
    expect(hyperOfficeAsksForMessage('Make a new Word letter about the same partnership for Ada Moss. Thank you!')).toBe(false);
    expect(hyperOfficeAsksForMessage('Thank her for the visit, but keep the text of the body.')).toBe(false);
    expect(hyperOfficeAsksForMessage('Fill Invitation.docx for Ada Moss.')).toBe(false);
  });
});
