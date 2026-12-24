import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import type { HyperBotsApprovalRecord } from './HyperBotsStore';
import { hyperBotFileChecks, hyperBotFileCheckText } from './HyperBotFileChecks';
import { hyperBotGenerateFile } from './HyperBotGenerateFiles';
import { hyperWordDesign, hyperWordDesignFindings, hyperWordDesignLost } from './HyperWordDesign';
import { hyperWordReviewWith, type HyperWordReviewReceipt } from './HyperWordReview';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

async function plain(lines: string[]) {
  return (await hyperBotGenerateFile({ name: 'a.docx', format: 'docx', blocks: lines.map(text => ({ type: 'paragraph' as const, text })) })).bytes;
}

describe('hyperWordDesign: the design a copy must keep', () => {
  it('counts pictures, headers and footers that show something, tables, frames, borders and the styles text uses', async () => {
    const zip = await JSZip.loadAsync(await plain(['Hello']));
    const xml = await zip.file('word/document.xml')!.async('string');
    zip.file('word/document.xml', xml.replace('<w:body>', '<w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/><w:framePr w:w="3000"/><w:pBdr/></w:pPr></w:p>'
      + '<w:p><w:r><w:drawing><a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:embed="x"/></w:drawing></w:r></w:p><w:tbl></w:tbl>'));
    zip.file('word/header1.xml', `<w:hdr ${W}><w:p><w:r><w:t>Studio</w:t></w:r></w:p></w:hdr>`);
    // An empty footer part shows nothing on the page.
    zip.file('word/footer1.xml', `<w:ftr ${W}><w:p/></w:ftr>`);
    const design = await hyperWordDesign(await zip.generateAsync({ type: 'nodebuffer' }));
    expect(design).toMatchObject({ pictures: 1, headers: 1, footers: 0, tables: 1, frames: 1, borders: 1, styles: ['Heading1'] });
    expect(await hyperWordDesign(Buffer.from('not a zip'))).toBeNull();
  });

  it('counts a table whose tag has attributes, and table borders, so losing either is found', async () => {
    const zip = await JSZip.loadAsync(await plain(['Hello']));
    const xml = await zip.file('word/document.xml')!.async('string');
    const table = (borders: string) => '<w:tbl xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:tblPr>' + borders + '</w:tblPr><w:tr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single"/></w:tcBorders></w:tcPr><w:p/></w:tc></w:tr></w:tbl>';
    const withBorders = async (borders: string) => {
      zip.file('word/document.xml', xml.replace('<w:body>', '<w:body>' + table(borders)));
      return (await hyperWordDesign(await zip.generateAsync({ type: 'nodebuffer' })))!;
    };
    const original = await withBorders('<w:tblBorders><w:top w:val="single"/></w:tblBorders>');
    expect(original).toMatchObject({ tables: 1, borders: 2 });
    expect(hyperWordDesignLost(original, await withBorders(''))).toEqual([{ item: 'borders', original: 2, copy: 1 }]);
  });

  it('reports only what the copy lost, as faults naming the item', async () => {
    const original = { pictures: 1, shapes: 2, headers: 1, footers: 1, tables: 1, frames: 4, borders: 1, styles: ['LetterAddress', 'Title'] };
    expect(hyperWordDesignLost(original, { ...original, frames: 5, styles: ['Title', 'LetterAddress', 'Extra'] })).toEqual([]);
    const lost = hyperWordDesignLost(original, { ...original, pictures: 0, headers: 0, styles: ['Title'] });
    expect(lost).toEqual([
      { item: 'pictures', original: 1, copy: 0 }, { item: 'headers', original: 1, copy: 0 },
      { item: 'styles', original: 2, copy: 1, missing: ['LetterAddress'] },
    ]);
    expect(hyperWordDesignFindings('letter.docx', lost).map(finding => [finding.level, finding.code, finding.value, finding.text]))
      .toEqual([['fault', 'design_missing', 'pictures', '1 → 0'], ['fault', 'design_missing', 'headers', '1 → 0'], ['fault', 'design_missing', 'styles', 'LetterAddress']]);
  });
});

const receipt = (over: Partial<HyperWordReviewReceipt> = {}): HyperWordReviewReceipt => ({
  version: 1, status: 'checked', sha256: 'a'.repeat(64), checks: { request: 'not_checked', file: 'checked', pages: 'not_checked' },
  counts: { fault: 0, unsure: 0, note: 0 }, findings: [], more: 0, ...over,
});

describe('hyperWordReviewWith: HyperTask\'s own checks on the receipt', () => {
  it('puts design and translation faults first, marks the file and tells the model not to claim the design was kept', () => {
    const merged = hyperWordReviewWith(receipt({ findings: [{ level: 'unsure', code: 'placeholder', block: 'b2', part: 'p', text: 'NAME', message: 'm' }], counts: { fault: 0, unsure: 1, note: 0 } }),
      'b'.repeat(64), { findings: hyperWordDesignFindings('letter.docx', [{ item: 'pictures', original: 1, copy: 0 }]), design: { source: 'letter.docx', lost: ['pictures'] } });
    expect(merged).toMatchObject({ status: 'needs_review', sha256: 'a'.repeat(64), checks: { file: 'needs_review' }, counts: { fault: 1, unsure: 1 }, design: { source: 'letter.docx', lost: ['pictures'] } });
    expect(merged.findings.map(finding => finding.code)).toEqual(['design_missing', 'placeholder']);
    expect(merged.nextStep).toMatch(/Do not say the design was kept/);
    // A new file gets a receipt of its own for these checks.
    const created = hyperWordReviewWith(undefined, 'c'.repeat(64), { findings: [], translation: { language: 'he', notDone: [] }, design: { source: 'letter.docx', lost: [] } });
    expect(created).toMatchObject({ status: 'checked', sha256: 'c'.repeat(64), counts: { fault: 0 }, design: { lost: [] } });
  });
});

const approval = (tool: string, args: Record<string, unknown>, result: unknown, status: HyperBotsApprovalRecord['status'] = 'done') =>
  ({ tool, args, status, result: JSON.stringify(result) }) as unknown as HyperBotsApprovalRecord;
const file = (name: string, digest: string) => ({ name, digest, size: 1, modifiedAt: '2026-12-24T00:00:00.000Z', botId: 'scribe', type: 'docx' });

describe('hyperBotFileChecks: what the reply says HyperTask checked', () => {
  it('takes each handed-over Word file\'s receipt, leaves out steps a later edit built on, and words faults in English', () => {
    const faulty = receipt({ status: 'needs_review', counts: { fault: 2, unsure: 0, note: 0 }, design: { source: 'letter.docx', lost: ['headers'] },
      findings: [
        { level: 'fault', code: 'design_missing', block: '', part: '', text: '1 → 0', value: 'headers', message: 'm' },
        { level: 'fault', code: 'untranslated', block: 'b4', part: 'word/document.xml', text: 'Kind regards,', message: 'm' },
      ] });
    const checks = hyperBotFileChecks([
      approval('bot_artifact_edit', { action: 'replace', inputName: 'letter.docx' }, { file: file('step.docx', 'd1'), review: receipt() }),
      approval('bot_artifact_edit', { action: 'replace', inputName: 'step.docx' }, { file: file('final.docx', 'd2'), review: faulty }),
      approval('bot_create_file', { name: 'notes.txt' }, { file: { ...file('notes.txt', 'd3'), type: 'text' } }),
    ], [file('step.docx', 'd1'), file('final.docx', 'd2'), file('notes.txt', 'd3')]);
    expect(checks).toEqual([{ name: 'final.docx', digest: 'd2', faults: [
      { code: 'design_missing', text: '1 → 0', value: 'headers' }, { code: 'untranslated', block: 'b4', text: 'Kind regards,' }], more: 0, designSource: 'letter.docx' }]);
    expect(hyperBotFileCheckText(checks)).toBe([
      'HyperTask checked the Word files of this answer and found problems. A file with problems is attached marked for your review.', '',
      'final.docx:', '- It is missing the page headers that the original, letter.docx, has (1 → 0).', '- Not translated: line b4 "Kind regards,".',
    ].join('\n'));
    // The draft a later edit built on is checked on its own ('steps'), so a faulty one is never handed over unmarked.
    expect(hyperBotFileChecks([
      approval('bot_artifact_edit', { action: 'replace', inputName: 'letter.docx' }, { file: file('step.docx', 'd1'), review: faulty }),
      approval('bot_artifact_edit', { action: 'replace', inputName: 'step.docx' }, { file: file('final.docx', 'd2'), review: receipt() }),
    ], [file('step.docx', 'd1'), file('final.docx', 'd2')], 'steps').map(check => [check.name, check.faults.length])).toEqual([['step.docx', 2]]);
  });

  it('says no changed copy was saved when that is the only fault', () => {
    expect(hyperBotFileCheckText([{ name: 'letter.docx', digest: 'd0', faults: [{ code: 'not_edited' }], more: 0 }])).toBe([
      'HyperTask checked this answer: no changed copy of the attached Word file was saved.', '',
      'letter.docx:', '- No changed copy of this attached file was made, so nothing in it was translated or changed.',
    ].join('\n'));
  });
});
