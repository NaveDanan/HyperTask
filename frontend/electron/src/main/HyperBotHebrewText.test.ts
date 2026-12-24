import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { hyperBotGenerateFile } from './HyperBotGenerateFiles';
import { hyperDirectionSegments, hyperLineDirection, hyperMostlyHebrew } from './HyperBotHebrewText';

const part = async (bytes: Buffer, name: string) => (await JSZip.loadAsync(bytes)).file(name)!.async('string');
const paragraphs = (xml: string, tag: string) => xml.match(new RegExp(`<${tag}>.*?</${tag}>|<${tag} .*?</${tag}>`, 'gs')) ?? [];

describe('Hebrew direction segments', () => {
  it('keeps digits with the Hebrew before them and resolves spaces by the paragraph direction', () => {
    expect(hyperDirectionSegments('פגישה עם David ב-14:00', true)).toEqual([
      { text: 'פגישה עם ', hebrew: true },
      { text: 'David', hebrew: false },
      { text: ' ב-14:00', hebrew: true },
    ]);
    expect(hyperDirectionSegments('Call ב-14:00, then David.', false)).toEqual([
      { text: 'Call ', hebrew: false },
      { text: 'ב-14:00', hebrew: true },
      { text: ', then David.', hebrew: false },
    ]);
    expect(hyperDirectionSegments('+972-3-555-1234', false)).toEqual([{ text: '+972-3-555-1234', hebrew: false }]);
  });

  it('keeps signed and percent numbers left to right and gives bracket pairs one direction', () => {
    expect(hyperDirectionSegments('טלפון +972-3-555-1234 מכירות (Q3) עלו 12.5% השנה', true)).toEqual([
      { text: 'טלפון ', hebrew: true },
      { text: '+972-3-555-1234', hebrew: false },
      { text: ' מכירות (', hebrew: true },
      { text: 'Q3', hebrew: false },
      { text: ') עלו ', hebrew: true },
      { text: '12.5%', hebrew: false },
      { text: ' השנה', hebrew: true },
    ]);
  });

  it('calls a paragraph Hebrew when Hebrew letters outnumber Latin ones', () => {
    expect(hyperMostlyHebrew('סיכום Q3')).toBe(true);
    expect(hyperMostlyHebrew('Quarterly סיכום')).toBe(false);
    expect(hyperMostlyHebrew('2025')).toBe(false);
  });

  it('gives a line that starts with a Latin word the direction of the rest of the document', () => {
    const english = hyperLineDirection(['Dear שרה כהן,', 'Your order ships on Tuesday.']);
    expect(english('Dear שרה כהן,')).toBe(false);
    expect(english('שלום שרה')).toBe(true);
    const hebrew = hyperLineDirection(['Microsoft הודיעה היום על גרסה חדשה.', 'ההתקנה תתבצע ביום שלישי.']);
    expect(hebrew('Microsoft הודיעה היום על גרסה חדשה.')).toBe(true);
    // A leading right-to-left mark makes the line start right to left, as in the Artifact Runtime.
    expect(english('\u200FMicrosoft הודיעה היום על גרסה חדשה.')).toBe(true);
    // Nothing else to go by: the line's own letters decide.
    expect(hyperLineDirection(['Dear שרה כהן,'])('Dear שרה כהן,')).toBe(true);
    // A Hebrew sign-off with an English name follows the document too.
    const signoff = 'בברכה, Sarah Levi';
    expect(hyperLineDirection([signoff, 'תודה רבה על ההזמנה שלכם מהשבוע.'])(signoff)).toBe(true);
    expect(hyperLineDirection([signoff, 'Thank you for your order last week.'])(signoff)).toBe(false);
  });

  it('puts a line without letters (a phone number) on the side of the document\'s text (W-design)', () => {
    expect(hyperLineDirection(['שלום דנה,', 'תודה רבה על הביקור.', '03-5550100'])('03-5550100')).toBe(true);
    expect(hyperLineDirection(['Dear Dana,', 'Thank you for visiting.', '03-5550100'])('03-5550100')).toBe(false);
    expect(hyperLineDirection(['03-5550100'])('03-5550100')).toBe(false);
  });
});

describe('generated Office files with Hebrew', () => {
  it('writes Word Hebrew in right-to-left runs with Hebrew proofing', async () => {
    const { bytes } = await hyperBotGenerateFile({ name: 'he.docx', format: 'docx', blocks: [
      { type: 'heading', text: 'סיכום Q3' },
      { type: 'paragraph', text: 'English only.' },
    ] });
    const xml = await part(bytes, 'word/document.xml');
    const [heading, english] = paragraphs(xml, 'w:p');
    expect(heading).toContain('<w:bidi/>');
    expect(heading).toMatch(/<w:rPr><w:rtl\/><w:lang w:val="he-IL" w:bidi="he-IL"\/><\/w:rPr><w:t xml:space="preserve">סיכום <\/w:t>/);
    expect(heading).toMatch(/<w:r><w:t xml:space="preserve">Q3<\/w:t><\/w:r>/);
    expect(english).not.toContain('w:bidi');
    expect(english).not.toContain('w:rtl');
  });

  it('keeps a Word greeting with a Hebrew name left to right in an English letter', async () => {
    const write = (blocks: { type: 'paragraph'; text: string }[]) =>
      hyperBotGenerateFile({ name: 'letter.docx', format: 'docx', blocks }).then(({ bytes }) => part(bytes, 'word/document.xml'));
    const english = paragraphs(await write([
      { type: 'paragraph', text: 'Dear שרה כהן,' }, { type: 'paragraph', text: 'Your order ships on Tuesday.' },
    ]), 'w:p').find(p => p.includes('Dear'))!;
    expect(english).not.toContain('<w:bidi/>');
    expect(english).toMatch(/<w:r><w:t xml:space="preserve">Dear <\/w:t><\/w:r>/);
    expect(english).toMatch(/<w:rPr><w:rtl\/><w:lang w:val="he-IL" w:bidi="he-IL"\/><\/w:rPr><w:t xml:space="preserve">שרה כהן<\/w:t>/);
    const hebrew = paragraphs(await write([
      { type: 'paragraph', text: 'Microsoft הודיעה היום על גרסה חדשה.' }, { type: 'paragraph', text: 'ההתקנה תתבצע ביום שלישי.' },
    ]), 'w:p').find(p => p.includes('Microsoft'))!;
    expect(hebrew).toContain('<w:bidi/>');
  });

  it('keeps a PowerPoint greeting with a Hebrew name left to right on an English slide', async () => {
    const { bytes } = await hyperBotGenerateFile({ name: 'greet.pptx', format: 'pptx', slides: [
      { title: 'Welcome to the team', bullets: ['Dear שרה כהן,', 'Your desk is on the second floor.'] },
    ] });
    const greeting = paragraphs(await part(bytes, 'ppt/slides/slide1.xml'), 'a:p').find(p => p.includes('Dear'))!;
    expect(greeting).not.toMatch(/rtl="1"/);
    expect(greeting).toMatch(/<a:rPr lang="he-IL"[^>]*>.*?<a:t>שרה כהן<\/a:t>/s);
  });

  it('writes PowerPoint Hebrew with Hebrew proofing in right-to-left, right-aligned paragraphs', async () => {
    const { bytes } = await hyperBotGenerateFile({ name: 'he.pptx', format: 'pptx', slides: [
      { title: 'סקירה רבעונית', bullets: ['פגישה עם David', 'Budget approved'] },
    ] });
    const xml = await part(bytes, 'ppt/slides/slide1.xml');
    const all = paragraphs(xml, 'a:p');
    const title = all.find(p => p.includes('סקירה'))!;
    const hebrew = all.find(p => p.includes('פגישה'))!;
    const english = all.find(p => p.includes('Budget'))!;
    expect(title).toMatch(/<a:pPr[^>]*rtl="1"[^>]*algn="r"|<a:pPr[^>]*algn="r"[^>]*rtl="1"/);
    expect(title).toContain('lang="he-IL"');
    expect(hebrew).toMatch(/rtl="1"/);
    expect(hebrew).toMatch(/<a:rPr lang="he-IL"[^>]*>.*?<a:t>פגישה עם <\/a:t>/s);
    expect(hebrew).toMatch(/<a:rPr lang="en-US"[^>]*>.*?<a:t>David<\/a:t>/s);
    expect(english).not.toContain('rtl="1"');
    expect(english).not.toContain('he-IL');
    expect(all.filter(p => p.includes('<a:buChar') || p.includes('<a:buAutoNum')).length).toBe(2);
  });

  it('proofs each language in mixed PowerPoint table cells', async () => {
    const { bytes } = await hyperBotGenerateFile({ name: 'cells.pptx', format: 'pptx', slides: [
      { title: 'Table', table: [['סקירת מכירות Q3', 'Budget שלום'], ['Plain', '12']] },
    ] });
    const xml = await part(bytes, 'ppt/slides/slide1.xml');
    const runs = Object.fromEntries((xml.match(/<a:r>.*?<\/a:r>/gs) ?? []).map(run =>
      [run.match(/<a:t>(.*?)<\/a:t>/s)?.[1], run.match(/<a:rPr lang="([^"]+)"/)?.[1]]));
    expect(runs).toMatchObject({ 'סקירת מכירות ': 'he-IL', 'Q3': 'en-US', 'Budget ': 'en-US', 'שלום': 'he-IL' });
    const cell = paragraphs(xml, 'a:p').find(p => p.includes('סקירת'))!;
    expect(cell).toMatch(/rtl="1"/);
  });

  it('writes one paragraph-properties element per PowerPoint paragraph, one paragraph per line', async () => {
    const { bytes } = await hyperBotGenerateFile({ name: 'lines.pptx', format: 'pptx', slides: [
      { title: 'סיכום רבעון\nQ3 Summary', bullets: ['', 'שלום David', 'Next'] },
    ] });
    const xml = await part(bytes, 'ppt/slides/slide1.xml');
    const all = paragraphs(xml, 'a:p');
    for (const paragraph of all) expect(paragraph.match(/<a:pPr\b/g)?.length ?? 0).toBeLessThanOrEqual(1);
    const texts = all.map(paragraph => (paragraph.match(/<a:t>(.*?)<\/a:t>/gs) ?? []).join('').replace(/<\/?a:t>/g, ''));
    expect(texts).toEqual(['סיכום רבעון', 'Q3 Summary', '', 'שלום David', 'Next']);
    expect(all[0]).toMatch(/rtl="1"/);
    expect(all[1]).not.toMatch(/rtl="1"/);
    expect(all[2]).toMatch(/<a:buChar/);
  });

  it('writes no control characters into PowerPoint slides, tables or notes (PowerPoint refuses them)', async () => {
    const { bytes } = await hyperBotGenerateFile({ name: 'controls.pptx', format: 'pptx', slides: [
      { title: 'שלום\u000bעולם \u0001 done', bullets: ['line\u0002 one'], table: [['cell\u0004', 'שלום\u0005']], notes: 'note \u0003 here' },
    ] });
    const zip = await JSZip.loadAsync(bytes);
    // XML 1.0 allows only tab, line feed and carriage return below U+0020.
    for (const name of Object.keys(zip.files).filter(name => name.startsWith('ppt/') && name.endsWith('.xml'))) {
      expect(await zip.file(name)!.async('string'), name).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
    }
    const xml = await part(bytes, 'ppt/slides/slide1.xml');
    const texts = paragraphs(xml, 'a:p').map(paragraph => (paragraph.match(/<a:t>(.*?)<\/a:t>/gs) ?? []).join('').replace(/<\/?a:t>/g, ''));
    // The vertical tab, PowerPoint's own line break, starts a new line.
    expect(texts.slice(0, 2)).toEqual(['שלום', 'עולם  done']);
    expect(texts).toContain('line one');
    expect(texts).toContain('cell');
    expect(await part(bytes, 'ppt/notesSlides/notesSlide1.xml')).toContain('note  here');
  });
});
