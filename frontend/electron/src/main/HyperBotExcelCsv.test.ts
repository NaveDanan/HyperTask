import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { expect, it } from 'vitest';

it('round-trips ExcelJS CSV streams with delimiters, quotes, Unicode, and multiline cells', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('CSV');
  sheet.addRows([
    ['Name', 'Notes', 'Amount'],
    ['שלום', 'quoted;"value"\nnext line', 12.5],
    ['Path', 'folder\\', 0],
  ]);

  const csv = await workbook.csv.writeBuffer({
    sheetName: 'CSV',
    formatterOptions: { delimiter: ';', rowDelimiter: '\r\n' },
  });
  expect(csv.toString()).toContain('"quoted;""value""\nnext line"');

  const parsed = await new ExcelJS.Workbook().csv.read(Readable.from([Buffer.from(csv)]), {
    sheetName: 'Parsed',
    parserOptions: { delimiter: ';' },
  });
  expect(parsed.rowCount).toBe(3);
  expect(parsed.getRow(1).values).toEqual([undefined, 'Name', 'Notes', 'Amount']);
  expect(parsed.getRow(2).values).toEqual([undefined, 'שלום', 'quoted;"value"\nnext line', 12.5]);
  expect(parsed.getRow(3).values).toEqual([undefined, 'Path', 'folder\\', 0]);
});
