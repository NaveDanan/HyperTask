import { describe, expect, it } from 'vitest';
import { HYPER_BOT_LEAVE_THE_REST, hyperBotLineLanguage, hyperBotLinePage, hyperBotMentionsFile, hyperBotNamedFiles, hyperBotTranslationFiles, hyperBotUntranslatedLines, hyperBotWordIntent, type HyperBotOfficeLine } from './HyperBotWordIntent';

describe('hyperBotWordIntent: what the owner asked for an attached Word file', () => {
  it('reads the recorded request (W-design): a Hebrew translation that keeps the design is an edit in place', () => {
    expect(hyperBotWordIntent('Please turn the whole attached English Word letter into a Hebrew letter about the same partnership. '
      + 'Translate all the paragraphs, greeting and closing into natural Hebrew. Keep the design and use right-to-left paragraphs.'))
      .toEqual({ translate: 'he', keepDesign: true, change: true, newDocument: false, editInPlace: true });
  });

  it('reads Hebrew requests', () => {
    expect(hyperBotWordIntent('תתרגם את המכתב המצורף לעברית ותשמור על העיצוב')).toMatchObject({ translate: 'he', keepDesign: true, editInPlace: true });
    expect(hyperBotWordIntent('תרגם את המסמך לאנגלית')).toMatchObject({ translate: 'en', editInPlace: true });
    // A change alone is not refused: a misread one would block the owner, and a new document is still disclosed.
    expect(hyperBotWordIntent('תעדכן את התאריך במכתב המצורף')).toMatchObject({ change: true, editInPlace: false });
    expect(hyperBotWordIntent('כתוב מכתב חדש לדנה בעברית')).toMatchObject({ newDocument: true, editInPlace: false });
  });

  it('treats reusing or translating the attached file as an edit, and a change alone as no refusal', () => {
    expect(hyperBotWordIntent('Fix the typos in the attached letter.')).toMatchObject({ change: true, editInPlace: false });
    expect(hyperBotWordIntent('Use the attached letter as a template for Dana.')).toMatchObject({ keepDesign: true, editInPlace: true });
    expect(hyperBotWordIntent('Translate this memo into English.')).toMatchObject({ translate: 'en', editInPlace: true });
    // Saving the result under a new name is not a request for a new design.
    expect(hyperBotWordIntent('Translate the attached letter into Hebrew and save it as a new file.')).toMatchObject({ translate: 'he', newDocument: false, editInPlace: true });
  });

  it('lets a request for a new, separate document create one, unless it also asks to keep the design', () => {
    expect(hyperBotWordIntent('Write a new, separate Hebrew thank-you note for Dana; the attached letter is only background.'))
      .toMatchObject({ newDocument: true, editInPlace: false });
    expect(hyperBotWordIntent('Translate it into Hebrew as a brand new document from scratch.')).toMatchObject({ translate: 'he', newDocument: true, editInPlace: false });
    // No new document can keep the original's design.
    expect(hyperBotWordIntent('Write a new letter to Dana in the same design.')).toMatchObject({ newDocument: true, keepDesign: true, editInPlace: true });
  });

  it('reads a negated request the way it is meant', () => {
    // "Do not create a new document" is not a request for one; "Do not keep the design" is not a request to keep it.
    expect(hyperBotWordIntent('Translate the attached letter into Hebrew. Do not create a new document.'))
      .toMatchObject({ translate: 'he', newDocument: false, editInPlace: true });
    expect(hyperBotWordIntent("Don't make a new file, edit the attached one into Hebrew.")).toMatchObject({ newDocument: false, editInPlace: true });
    expect(hyperBotWordIntent('Create a separate Word document summarizing the figures in the attached report. Do not keep the design.'))
      .toMatchObject({ keepDesign: false, newDocument: true, editInPlace: false });
    expect(hyperBotWordIntent('Translate the attached letter into Hebrew without changing the design.')).toMatchObject({ keepDesign: true, editInPlace: true });
    expect(hyperBotWordIntent('תרגם את המכתב המצורף לעברית, בלי מסמך חדש')).toMatchObject({ translate: 'he', newDocument: false, editInPlace: true });
    expect(hyperBotWordIntent('צור מסמך חדש על סמך המכתב המצורף, לא צריך לשמור על העיצוב')).toMatchObject({ keepDesign: false, newDocument: true, editInPlace: false });
    expect(hyperBotWordIntent('תרגם לעברית בלי לשנות את העיצוב')).toMatchObject({ keepDesign: true, editInPlace: true });
    // A list of words for a new document stays negated; a clause after a comma that asks for one is not.
    expect(hyperBotWordIntent('Translate the attached letter into Hebrew. Do not create a new, separate document.')).toMatchObject({ newDocument: false, editInPlace: true });
    expect(hyperBotWordIntent("Don't make a new and separate file; translate the attached one to Hebrew.")).toMatchObject({ newDocument: false, editInPlace: true });
    expect(hyperBotWordIntent('תרגם את המכתב המצורף לעברית, בלי מסמך חדש ונפרד')).toMatchObject({ newDocument: false, editInPlace: true });
    expect(hyperBotWordIntent("Translate the attached letter into Hebrew. Don't keep the design, make a new document instead.")).toMatchObject({ keepDesign: false, newDocument: true, editInPlace: false });
    expect(hyperBotWordIntent('Translate the attached letter into Hebrew. No new document.')).toMatchObject({ newDocument: false, editInPlace: true });
  });

  it('takes the language after "into" as the target, whatever language the request names after it', () => {
    expect(hyperBotWordIntent('Translate the attached letter into Hebrew from English.')).toMatchObject({ translate: 'he' });
    expect(hyperBotWordIntent('Translate it from Hebrew into English.')).toMatchObject({ translate: 'en' });
    expect(hyperBotWordIntent('תרגם את המכתב מאנגלית לעברית')).toMatchObject({ translate: 'he' });
  });

  it('reads a request naming an attached file by its name as one about that file', () => {
    expect(hyperBotWordIntent('בבקשה תרגם את letter.docx לאנגלית', ['letter.docx'])).toMatchObject({ translate: 'en', editInPlace: true });
    expect(hyperBotWordIntent('Translate letter.docx into Hebrew.', ['letter.docx'])).toMatchObject({ translate: 'he', editInPlace: true });
    expect(hyperBotWordIntent('Translate letter.docx into Hebrew.')).toMatchObject({ editInPlace: false });
    // Another file of a similar name is not this one.
    expect(hyperBotWordIntent('Translate newsletter.docx into Hebrew.', ['letter.docx'])).toMatchObject({ editInPlace: false });
    // A name without its extension that reads as a file name counts; a plain word does not.
    expect(hyperBotWordIntent('Translate Offer-letter into Hebrew.', ['Offer-letter.docx'])).toMatchObject({ translate: 'he', editInPlace: true });
    expect(hyperBotWordIntent('Write a new letter based on the attached one.', ['letter.docx'])).toMatchObject({ newDocument: true, editInPlace: false });
    // A Hebrew preposition joined with a hyphen.
    expect(hyperBotMentionsFile('תרגם את הטקסט ב-letter.docx לאנגלית', 'letter.docx')).toBe(true);
    expect(hyperBotMentionsFile('תרגם את הטקסט בletter.docx לאנגלית', 'letter.docx')).toBe(true);
    expect(hyperBotMentionsFile('Translate Offer-letter.docx', 'letter.docx')).toBe(false);
  });

  it('reads new content for the attached file as a change, not a request for a new document', () => {
    expect(hyperBotWordIntent('Translate the attached letter into Hebrew and add a new closing to the letter.'))
      .toMatchObject({ translate: 'he', newDocument: false, editInPlace: true });
    expect(hyperBotWordIntent('Create a new Word document with a summary of the attached letter.')).toMatchObject({ newDocument: true });
    expect(hyperBotWordIntent('Write a new, separate Hebrew thank-you note for Dana.')).toMatchObject({ newDocument: true });
  });

  it('leaves requests about the file\'s content alone', () => {
    expect(hyperBotWordIntent('Summarize the attached report in three bullet points.')).toMatchObject({ editInPlace: false });
    expect(hyperBotWordIntent('Answer in Hebrew: what does the attached letter ask for?')).toMatchObject({ editInPlace: false });
    expect(hyperBotWordIntent('Write to דנה לוי and thank her.')).toMatchObject({ editInPlace: false });
  });

  // PR 117 independent check: every wording it quoted. Precision first: a request for a different document made from
  // the attached file must never be refused.
  it('lets every request for a different document made from the attached file create one', () => {
    for (const request of [
      'Write a cover note to send with the attached letter. Do not change the attached letter.',
      "Don't edit the attached file. Summarize it in a Word document.",
      'אל תשנה את הקובץ המצורף. כתוב לי סיכום שלו בקובץ וורד.',
      'Create a Word document with a table comparing the changes proposed in the attached letter.',
      'Write a Word memo to update my manager about the attached letter.',
      'Make a Word checklist of what we need to change before we sign the attached contract.',
      'Translate the main points of the attached letter into Hebrew in a short Word memo.',
      'Write a reply to the attached letter. Keep it in the same style.',
      'Please write a summary of the attached letter as a Word file.',
      'Use the attached letter only as reference and write me a summary document.',
      'Draft a reply to the attached letter as a Word file.',
      'סכם את המכתב המצורף בקובץ וורד',
      'Summarize the key points in the attached letter in a Word document.',
      'Make a Word document listing the dates mentioned in the attached letter.',
      'Summarize the attached letter into Hebrew as a Word file',
      'Translate the main points of the attached letter into a Hebrew summary',
      'סכם את המכתב המצורף ותרגם את הסיכום לעברית',
      'Prepare minutes from the notes in the attached file',
      'Using the information in the attached file, prepare an invoice',
      'Turn the attached contract into a checklist',
      'Write a cover note to go with the letter in the attached file',
      'Summarize the attached letter. Keep the formatting simple.',
      'Write me a new letter like this one for Dana.',
    ]) expect(hyperBotWordIntent(request, ['English-letter.docx']), request).toMatchObject({ editInPlace: false });
  });

  it('reads every plainly worded request to translate the attached file or keep its design as an edit of it', () => {
    for (const request of [
      'Make a copy of the attached Word file named Maya.docx. Use simple find and replace for the names, preserving the text, logo, borders and formatting.',
      'I need the attached Word letter in Hebrew.',
      'Can you make this letter Hebrew?',
      'אני צריך את המכתב הזה בעברית',
      'I need this letter in Hebrew.',
      'Can you put this letter in Hebrew?',
      'I need the attached Word letter in Hebrew, including every heading and the signature.',
      'You did not keep the design. Please do it again and keep the original design.',
      'Now translate that letter into Hebrew and keep the design.',
      'לא שמרת על העיצוב. תעשה את זה שוב ותשמור על העיצוב המקורי.',
      'Translate the English-letter into Hebrew and keep the design.',
    ]) expect(hyperBotWordIntent(request, ['English-letter.docx']), request).toMatchObject({ editInPlace: true });
    expect(hyperBotWordIntent('I need the attached Word letter in Hebrew.')).toMatchObject({ translate: 'he' });
    expect(hyperBotWordIntent('אני צריך את המכתב הזה בעברית')).toMatchObject({ translate: 'he' });
    expect(hyperBotWordIntent('Can you put this letter in English?')).toMatchObject({ translate: 'en' });
  });

  it('reads a change alone as a change, never as a request HyperTask refuses a new document for', () => {
    for (const request of [
      'Add a paragraph about pricing to this letter.',
      'הוסף פסקה על מחירים למכתב המצורף',
      'החלף במכתב המצורף את השם בנועה',
      'Make it shorter',
      'Shorten the letter',
      'Change the date to 24 December 2026',
      'Fill in the blanks with my details',
      'שנה את התאריך ל-24 בדצמבר',
      'תקצר את המכתב',
      'מלא את הפרטים',
      'Update the address in letter.docx.',
    ]) expect(hyperBotWordIntent(request, ['English-letter.docx', 'letter.docx']), request).toMatchObject({ change: true, editInPlace: false });
  });

  // PR 117 re-check: a translation of the file itself, or keeping its design, is still one beside extra deliverables,
  // things to keep, or the name the owner gives the result.
  const recorded = 'Please turn the whole attached English Word letter into a Hebrew letter. Translate all the paragraphs, greeting and closing into natural Hebrew. '
    + 'Keep the design and use right-to-left paragraphs. Please give me the finished Word file';
  it('keeps an owner\'s choice of a new look beside extra deliverables', () => {
    // From the review: "List the changes" does not take back "don't keep the design".
    for (const request of [
      'Translate the attached letter into Hebrew. Don\'t keep the design, make a new document instead. List the changes.',
      'Translate the attached letter into Hebrew from scratch and write a summary of the changes.',
      // From the PR review: a new design is a new look too.
      'Translate the attached letter into Hebrew with a new design and list the changes.',
    ]) expect({ request, editInPlace: hyperBotWordIntent(request).editInPlace }).toEqual({ request, editInPlace: false });
  });

  it('keeps a translation of the attached file an edit beside extra deliverables and things to keep', () => {
    for (const request of [
      `${recorded} and a short note on what you changed.`,
      `${recorded}. Make sure the table stays, keep the design.`,
      `${recorded}. Then send me a short summary of what you changed.`,
      'Turn the attached letter into Hebrew, including the table.',
      'תרגם את המכתב המצורף לעברית, שמור על העיצוב, וכתוב לי רשימה של מה ששינית',
      'Translate the attached letter into Hebrew and list the changes you made. Keep the design.',
      'Translate the attached letter into Hebrew and send me an email when done.',
      // From the review: "separate" names the note, not a rebuilt letter.
      'Translate the attached letter into Hebrew and give me a separate note about your edits.',
      'Translate the attached letter into Hebrew and keep the email address as it is.',
      'Translate this letter into Hebrew and make sure the header, the table and the logo stay where they are.',
      'Please translate the attached letter into Hebrew. Keep the design. Send me the answer when you are done.',
      'Turn the attached letter into Hebrew and keep the table.',
      'Translate the attached letter into Hebrew and keep the design, and give me the file with a short note on what you changed',
      'Translate the attached letter into Hebrew and keep the design. Then give me a short summary of what it says',
      'תכין לי גרסה בעברית של המכתב עם רשימת אנשי הקשר למטה ותשמור על העיצוב',
    ]) expect(hyperBotWordIntent(request, ['English-letter.docx']), request).toMatchObject({ editInPlace: true });
  });

  it('does not read the name the owner gives the result as another file', () => {
    for (const request of [
      'Translate this letter into Hebrew, keep the design, and call it Yael.docx.',
      'תרגם את המכתב לעברית, שמור על העיצוב ושמור בשם Yael.docx',
      'Translate this letter into Hebrew, keep the design, and save it as Yael.docx.',
      'תרגם את המכתב לעברית ושמור אותו בשם yael.docx',
      'Fill in the letter for Dana Levi. Keep the design. Name it dana.docx.',
    ]) expect(hyperBotWordIntent(request, ['English-letter.docx']), request).toMatchObject({ editInPlace: true });
    expect(hyperBotWordIntent('Translate newsletter.docx into Hebrew.', ['English-letter.docx'])).toMatchObject({ editInPlace: false });
  });

  it('lets an explanation or analysis of the attached file, and an unrelated new document, create one', () => {
    for (const request of [
      'Explain the attached letter in Hebrew in a Word file.',
      'כתוב הסבר על המכתב המצורף בעברית',
      'Write a NDA for our new partner. Fill in the company name from the attached letter.',
      'Write an analysis of the attached contract in Hebrew, as a Word file.',
      'כתוב ניתוח של המסמך המצורף בעברית',
      'Write a letter to the bank asking for a loan. Please add my phone number at the bottom.',
      'Create a Word file with the team phone numbers. Remove Ron, he left.',
      'Fill me in on the project status in a Word document.',
    ]) expect(hyperBotWordIntent(request, ['English-letter.docx']), request).toMatchObject({ editInPlace: false });
  });

  it('still reads a translation that follows "keep the design" (from the PR review)', () => {
    for (const request of ['Keep the design and translate the attached letter in Hebrew.', 'שמור על העיצוב ותרגם את המכתב בעברית'])
      expect(hyperBotWordIntent(request), request).toMatchObject({ translate: 'he', keepDesign: true, editInPlace: true });
  });

  it('does not read the part the owner keeps in its language as a translation', () => {
    // Made-up versions of the two recorded mixed-language requests: two lines in Hebrew, the rest left in English.
    const english = 'Please make a bilingual copy of this English Word letter called Greeting.docx. Use simple find and replace. '
      + 'Replace “RECIPIENT NAME” with “דנה לוי” and “Dear RECIPIENT NAME,” with “דנה היקרה,”. Leave the rest of the letter in English. Keep the design.';
    const hebrew = 'בבקשה צור עותק דו־לשוני של הקובץ English-letter.docx שכבר צירפתי. החלף רק את "RECIPIENT NAME" ב"דנה לוי". '
      + 'שמור את שאר הטקסט באנגלית ואת העיצוב המקורי. החזר לי קובץ וורד בשם Shalom.docx.';
    for (const request of [english, hebrew]) {
      const intent = hyperBotWordIntent(request, ['English-letter.docx']);
      expect(intent.translate, request).toBeUndefined();
      expect(intent, request).toMatchObject({ keepDesign: true, editInPlace: true });
      expect(HYPER_BOT_LEAVE_THE_REST.test(request), request).toBe(true);
    }
    expect(hyperBotWordIntent('Translate the attached letter into Hebrew, keeping the names in English.')).toMatchObject({ translate: 'he' });
  });
});

const line = (id: string, text: string, extra: Partial<HyperBotOfficeLine> = {}): HyperBotOfficeLine =>
  ({ id, part: 'word/document.xml', text, body: true, backup: false, ...extra });

describe('hyperBotNamedFiles: the attached files a request is about', () => {
  const files = [{ name: 'letter.docx' }, { name: 'newsletter.docx' }];
  it('matches whole names first, then names without their extension, each as a whole word', () => {
    expect(hyperBotNamedFiles(files, 'Translate newsletter.docx into Hebrew')).toEqual([{ name: 'newsletter.docx' }]);
    expect(hyperBotNamedFiles(files, 'Translate LETTER.DOCX into Hebrew')).toEqual([{ name: 'letter.docx' }]);
    expect(hyperBotNamedFiles(files, 'Translate both attached letters into Hebrew')).toEqual(files);
    expect(hyperBotNamedFiles(files, 'Translate the newsletter into Hebrew')).toEqual([{ name: 'newsletter.docx' }]);
    expect(hyperBotNamedFiles([{ name: 'Letter-A.docx' }, { name: 'Letter-B.docx' }], 'Translate Letter-B into Hebrew')).toEqual([{ name: 'Letter-B.docx' }]);
    // A longer name holding a shorter one names only itself.
    const offer = [{ name: 'letter.docx' }, { name: 'Offer letter.docx' }];
    expect(hyperBotNamedFiles(offer, 'Translate Offer letter.docx into Hebrew.')).toEqual([{ name: 'Offer letter.docx' }]);
    expect(hyperBotNamedFiles(offer, 'Translate Offer letter.docx and letter.docx into Hebrew.')).toEqual(offer);
  });
});

describe('hyperBotTranslationFiles: the attached files a translation is asked for', () => {
  const files = [{ name: 'English-letter.docx' }, { name: 'report.docx' }];
  it('takes the files named where the request asks to translate, not another file it keeps in its language', () => {
    expect(hyperBotTranslationFiles(files, 'Translate English-letter.docx into Hebrew and keep the design; also fix the typo in report.docx, keeping report.docx in English.'))
      .toEqual([{ name: 'English-letter.docx' }]);
    expect(hyperBotTranslationFiles(files, 'Fix the typo in report.docx. Then put English-letter.docx into Hebrew.')).toEqual([{ name: 'English-letter.docx' }]);
  });
  it('falls back to the files the request is about when no translating sentence names one', () => {
    expect(hyperBotTranslationFiles(files, 'Translate both attached files into Hebrew.')).toEqual(files);
    expect(hyperBotTranslationFiles(files, 'Fix report.docx and translate it into Hebrew.')).toEqual([{ name: 'report.docx' }]);
  });
  it('takes the attached file a translation names only generically, not another file named to be kept or quoted from', () => {
    expect(hyperBotTranslationFiles(files, 'Translate the attached letter into Hebrew and keep the design. Also fix the typo in report.docx, keeping report.docx in English.'))
      .toEqual([{ name: 'English-letter.docx' }]);
    expect(hyperBotTranslationFiles(files, 'Translate the attached letter into Hebrew and keep the design. Take the wording of the terms from report.docx.'))
      .toEqual([{ name: 'English-letter.docx' }]);
    expect(hyperBotTranslationFiles(files, 'Translate English-letter.docx into Hebrew, keeping report.docx in English.')).toEqual([{ name: 'English-letter.docx' }]);
  });
});

describe('hyperBotUntranslatedLines: lines a translation did not change', () => {
  it('lists lines still in the other language, apart from names the owner typed, addresses, acronyms and number lines', () => {
    const lines = [
      line('b1', 'שלום דנה,'),
      line('b2', 'Thank you for visiting our studio.'),
      line('b3', '03-5550100'),
      line('b4', 'GreenLeaf Studio'),
      line('b5', 'info@greenleaf.example, www.greenleaf.example'),
      line('b6', 'נשמח לשלוח לך את תוכנית ה-PDF.'),
      line('b7', 'Kind regards,', { body: false, part: 'word/footer1.xml' }),
      line('b8', 'Thank you for visiting our studio.', { backup: true }),
    ];
    expect(hyperBotUntranslatedLines(lines, 'he', 'Translate it into Hebrew and keep GreenLeaf Studio as is.').map(row => row.id)).toEqual(['b2', 'b7']);
    expect(hyperBotUntranslatedLines([line('b1', 'Hello Dana,'), line('b2', 'תודה רבה')], 'en', 'into English').map(row => row.id)).toEqual(['b2']);
  });

  it('still checks an ordinary word the owner asked to translate; only names and brands they typed stay as typed', () => {
    const lines = [line('b1', 'Date'), line('b2', 'GreenLeaf Studio')];
    expect(hyperBotUntranslatedLines(lines, 'he', 'Translate it into Hebrew. Keep GreenLeaf Studio. Translate the date too.').map(row => row.id)).toEqual(['b1']);
    // A request written in Hebrew names Hebrew words to translate, not to keep.
    expect(hyperBotUntranslatedLines([line('b1', 'תאריך'), line('b2', 'Dear Dana,')], 'en', 'תרגם את המכתב לאנגלית, כולל המילה תאריך').map(row => row.id)).toEqual(['b1']);
  });

  it('checks uppercase headings: only short codes stay as they are', () => {
    const lines = ['SENDER NAME', 'CITY AND POSTAL CODE', 'ORDER TOTAL', 'DATE', 'VAT', 'HTML', 'Q3', 'B.SC', 'סה"כ VAT'].map((text, index) => line(`b${index + 1}`, text));
    expect(hyperBotUntranslatedLines(lines, 'he', 'Translate it into Hebrew').map(row => row.text)).toEqual(['SENDER NAME', 'CITY AND POSTAL CODE', 'ORDER TOTAL', 'DATE']);
  });

  it('leaves out lines Word never shows (glossary building blocks) and bare web domains', () => {
    const lines = [line('b1', 'nodpublishers.com'), line('b2', 'Visit nodpublishers.com today', { part: 'word/document.xml' }),
      line('b3', 'Insert the recipient name here', { part: 'word/glossary/document.xml', body: false })];
    expect(hyperBotUntranslatedLines(lines, 'he', 'Translate it into Hebrew.').map(row => row.id)).toEqual(['b2']);
    expect(hyperBotLinePage(lines).lines.map(row => row.id)).toEqual(['b1', 'b2']);
  });

  it('names the language of a line by its letters', () => {
    expect(hyperBotLineLanguage('שלום Dana')).toBe('he');
    expect(hyperBotLineLanguage('Hello דנה')).toBe('en');
    expect(hyperBotLineLanguage('03-5550100')).toBeUndefined();
  });
});

describe('hyperBotLinePage: numbered lines in parts', () => {
  it('lists shown lines only, names the part off the main body, and continues where a part ends', () => {
    const lines = [line('b1', 'Body'), line('b2', ' '), line('b3', 'Header', { body: false, part: 'word/header1.xml' }), line('b4', 'Body', { backup: true })];
    expect(hyperBotLinePage(lines)).toEqual({ lines: [{ id: 'b1', text: 'Body' }, { id: 'b3', part: 'word/header1.xml', text: 'Header' }], total: 2, nextLineOffset: null });
    const many = Array.from({ length: 400 }, (_, index) => line(`b${index + 1}`, 'L'));
    const first = hyperBotLinePage(many);
    expect(first.lines).toHaveLength(300);
    expect(first.nextLineOffset).toBe(300);
    expect(hyperBotLinePage(many, 300)).toMatchObject({ total: 400, nextLineOffset: null, lines: expect.arrayContaining([{ id: 'b400', text: 'L' }]) });
  });

  it('keeps a part within its JSON budget and continues at the first line it left out', () => {
    const long = Array.from({ length: 300 }, (_, index) => line(`b${index + 1}`, `Line ${String(index + 1).padStart(3, '0')} ${'x'.repeat(30)}`));
    const first = hyperBotLinePage(long);
    expect(JSON.stringify(first.lines).length).toBeLessThanOrEqual(8_000);
    expect(first.nextLineOffset).toBe(first.lines.length);
    const second = hyperBotLinePage(long, first.nextLineOffset!);
    expect(second.lines[0]!.id).toBe(`b${first.lines.length + 1}`);
  });

  it('cuts a single line longer than a whole part to fit, says how much was left out, and goes on with the next line', () => {
    const page = hyperBotLinePage([line('b1', '<'.repeat(3_500)), line('b2', 'Next')]);
    expect(JSON.stringify(page.lines).replace(/</g, '\\u003c').length).toBeLessThanOrEqual(8_000);
    expect(page.lines[0]).toMatchObject({ id: 'b1', more: expect.any(Number) });
    expect(page.lines[0]!.text.length + page.lines[0]!.more!).toBe(3_500);
    expect(page.lines.map(row => row.id)).toEqual(['b1', 'b2']);
  });
});
