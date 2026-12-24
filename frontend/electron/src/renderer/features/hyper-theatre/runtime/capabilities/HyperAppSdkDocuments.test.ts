// @vitest-environment happy-dom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentView, hyperDocumentHtml, makeDocument, makeSheet, readDocument, readSheet } from './HyperAppSdkDocuments';

type Call = { method: string; args: unknown };
function host(reply: (call: Call) => unknown) {
  const calls: Call[] = [];
  vi.stubGlobal('hyper', { invoke: async (method: string, args: unknown) => { calls.push({ method, args }); return reply({ method, args }); } });
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe('documents SDK', () => {
  it('sends record rows as arrays in column order, the union of keys, with dates as text', async () => {
    const out = new Blob(['x']);
    const calls = host(() => ({ data: out }));
    expect(await makeSheet('report.xlsx', [{ a: 1, b: new Date(2026, 2, 1) }, { b: null, c: true, a: undefined }])).toBe(out);
    expect(calls[0]).toEqual({ method: 'documents.makeSheet', args: { format: 'xlsx', sheets: [{ name: 'Sheet1', columns: ['a', 'b', 'c'], rows: [[1, '2026-03-01', null], [null, null, true]] }] } });
    await makeSheet('people.CSV', [{ name: 'Tabs', rows: [['x', 2]], columns: ['A', 'B'], rtl: true }, { rows: [] }]);
    expect(calls[1]!.args).toEqual({ format: 'csv', sheets: [{ name: 'Tabs', columns: ['A', 'B'], rows: [['x', 2]], rtl: true }, { name: 'Sheet2', columns: [], rows: [] }] });
    await expect(makeSheet('report.pdf', [])).rejects.toMatchObject({ code: 'unsupportedType' });
  });

  it('gives rows keyed by column and errors with a ready sentence and the host code', async () => {
    host(() => ({ sheets: [{ name: 'S', columns: ['Name', 'Sum'], rows: [['Dana', 3], ['Noam']], rtl: false }] }));
    expect(await readSheet(new File(['a'], 'x.csv'))).toEqual([{ name: 'S', columns: ['Name', 'Sum'], rtl: false, rows: [{ Name: 'Dana', Sum: 3 }, { Name: 'Noam', Sum: null }] }]);
    vi.stubGlobal('hyper', { invoke: async () => { throw Object.assign(new Error('x'), { code: 'documentTooLarge' }); } });
    await expect(readDocument(new Blob(['a']))).rejects.toMatchObject({ code: 'documentTooLarge', message: expect.stringContaining('too large') });
    vi.stubGlobal('hyper', undefined);
    await expect(readSheet(new Blob(['a']))).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('turns images into Blobs and keeps only known block fields', async () => {
    const calls = host(() => ({ data: new Blob(['d']) }));
    await makeDocument('letter.docx', ['plain', { heading: 'T', level: 2, extra: 1 }, { image: new Blob(['i'], { type: 'image/png' }), width: 50 }, { table: [['a', 1]], header: false }, { nope: 1 }], { rtl: true });
    const args = calls[0]!.args as { blocks: Record<string, unknown>[]; rtl: boolean };
    expect(args.rtl).toBe(true);
    expect(args.blocks.map(block => Object.keys(block).join(','))).toEqual(['text', 'heading,level', 'image,width', 'table,header']);
    expect(args.blocks[2]!.image).toBeInstanceOf(Blob);
    await expect(makeDocument('letter.pdf', [])).rejects.toMatchObject({ code: 'unsupportedType' });
  });

  it('shows document HTML through the same allowlist, with each block in the direction of its first letter', () => {
    expect(hyperDocumentHtml('<p onclick="x()">שלום <a href="https://x">קישור</a><script>x()</script></p><img src="https://x/a.png"><table><tr><td><p dir="ltr">שם</p></td></tr></table><form><input></form>'))
      .toBe('<p dir="rtl">שלום קישור</p><table dir="rtl"><tbody><tr><td dir="rtl"><p dir="rtl">שם</p></td></tr></tbody></table>');
  });

  it('lays a document out in the direction of its first letter, so a picture follows a Hebrew document', () => {
    const image = '<p><img src="data:image/png;base64,AAAA"></p>';
    expect(renderToStaticMarkup(createElement(DocumentView, { html: '<h1>דוח</h1>' + image }))).toMatch(/^<div dir="rtl" class="hy-document">/);
    expect(renderToStaticMarkup(createElement(DocumentView, { html: '<h1>Report</h1>' + image, dir: 'rtl' }))).toMatch(/^<div dir="rtl"/);
    expect(renderToStaticMarkup(createElement(DocumentView, { html: image }))).toMatch(/^<div class="hy-document">/);
  });
});
