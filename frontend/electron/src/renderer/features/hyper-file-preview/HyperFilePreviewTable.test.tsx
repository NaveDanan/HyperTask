// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { hyperIndexDelimited, hyperParseDelimited } from './HyperFilePreviewKind';
import HyperFilePreviewTable, { hyperTableColumnWidths } from './HyperFilePreviewTable';

const css = readFileSync('src/renderer/features/hyper-file-preview/HyperFilePreview.css', 'utf8');
const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
const LONG = 'A long note that wraps over several lines in its column. '.repeat(6).trim();

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // happy-dom lays nothing out: the table is 280px tall, and a row with the long note wraps to 84px.
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('hfp-table') ? 280 : 0; } });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get(this: HTMLElement) {
    return this.classList.contains('hfp-table__row') ? (this.textContent?.includes(LONG) ? 84 : 28) : 0;
  } });
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
  if (offsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeight);
});
afterEach(() => { document.body.innerHTML = ''; });

async function render(text: string, positionKey?: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<HyperFilePreviewTable text={text} delimiter="," label="data.csv" positionKey={positionKey} />));
  return { container, table: container.querySelector<HTMLElement>('.hfp-table')!, unmount: () => act(() => root.unmount()) };
}

it('wraps a long cell in full and lets its row grow to the measured height', async () => {
  const view = await render(`name,note\nDana,"${LONG}"\nNoa,short\nOri,short\n`);
  const rows = [...view.container.querySelectorAll<HTMLElement>('.hfp-table__body .hfp-table__row')];
  expect(rows.map(row => row.dataset.index)).toEqual(['0', '1', '2']);
  // The whole note is in the cell, with no tooltip standing in for it.
  const cell = rows[0]!.querySelectorAll('[role="cell"]')[1]!;
  expect(cell.textContent).toBe(LONG);
  expect(cell.getAttribute('title')).toBeNull();
  // The first row was measured at 84px, so the next starts below it and the body holds all three.
  expect(rows[1]!.style.transform).toBe('translateY(84px)');
  expect(view.container.querySelector<HTMLElement>('.hfp-table__body')!.style.height).toBe(`${84 + 28 + 28}px`);
  expect(css).toMatch(/\.hfp-table__cell \{[^}]*white-space: pre-wrap;[^}]*overflow-wrap: anywhere;/);
  expect(css).toMatch(/\.hfp-table__row \{[^}]*min-height: 28px;/);
  expect(css).not.toMatch(/\.hfp-table__row \{[^}]*[^-]height: 28px/);
  view.unmount();
});

it('caps a column at 44ch so a wide cell wraps instead of widening it', () => {
  expect(hyperTableColumnWidths([['id', LONG], ['1', 'a\nb']], 2)).toEqual([6, 44]);
  expect(hyperTableColumnWidths([['x', 'first line\nsecond']], 2)).toEqual([6, 12]);
});

it('counts rows and columns in the locale’s numbers, in English and Hebrew', async () => {
  const csv = 'a,b,c\n' + Array.from({ length: 1_234 }, (_, index) => `${index},x,y`).join('\n');
  await withHyperTestLocale('en-US', async () => {
    const view = await render(csv);
    expect(view.container.querySelector('.hfp-table__count')!.textContent).toBe('1,234 rows · 3 columns');
    view.unmount();
  });
  await withHyperTestLocale('he', async () => {
    const view = await render('שם,עיר\nדנה,חיפה\n');
    expect(view.container.querySelector('.hfp-table__count')!.textContent).toBe('שורה אחת · שתי עמודות');
    view.unmount();
    const more = await render(csv);
    expect(more.container.querySelector('.hfp-table__count')!.textContent).toBe('1,234 שורות · 3 עמודות');
    more.unmount();
  });
});

it('lets cell text be selected but not the row numbers', () => {
  expect(css).toMatch(/\.hfp-table__cell \{[^}]*user-select: text;/);
  expect(css).toMatch(/\.hfp-table__index \{[^}]*user-select: none;/);
});

it('keeps the table’s scroll position when its tab is shown again', async () => {
  const csv = 'n\n' + Array.from({ length: 500 }, (_, index) => String(index)).join('\n');
  const first = await render(csv, 'tab-1');
  first.table.scrollTop = 1_400;
  first.table.dispatchEvent(new Event('scroll'));
  first.unmount();
  const again = await render(csv, 'tab-1');
  expect(again.table.scrollTop).toBe(1_400);
  again.unmount();
  const other = await render(csv, 'tab-2');
  expect(other.table.scrollTop).toBe(0);
  other.unmount();
});

it('indexes a 16 MB CSV whole, reading each cell as the old parser did', () => {
  const parts = ['id,name,note\n'];
  for (let index = 0, size = 0; size < 16 * 1024 * 1024; index++) {
    const line = `${index},Name ${index},"Note ${index}, with ""quotes"""\n`;
    parts.push(line);
    size += line.length;
  }
  const index = hyperIndexDelimited(parts.join(''), ',', { maxRows: 1_000_000, maxColumns: 200, maxCellLength: 20_000 });
  expect(index.rows).toBe(parts.length);
  expect(index.truncated).toBe(false);
  expect(index.row(parts.length - 1)).toEqual([String(parts.length - 2), `Name ${parts.length - 2}`, `Note ${parts.length - 2}, with "quotes"`]);
  // Quotes open only at a cell's start; after a closed quote the rest is literal; a cut never splits a surrogate pair.
  expect(hyperParseDelimited('a"b,"x"y,""\n', ',').rows).toEqual([['a"b', 'xy', '']]);
  expect(hyperParseDelimited('ab😀c\n', ',', { maxRows: 5, maxColumns: 5, maxCellLength: 3 })).toEqual({ rows: [['ab']], truncated: true });
  expect(hyperParseDelimited('a,"open\n', ',')).toEqual({ rows: [['a', 'open\n']], truncated: true });
});

it('copies the whole file after Select All, although only some rows are mounted', async () => {
  const text = 'id,name\n' + Array.from({ length: 2_000 }, (_, index) => `${index},row ${index}`).join('\n') + '\n';
  const view = await render(text);
  const table = view.container.querySelector<HTMLElement>('.hfp-table')!;
  expect(view.container.querySelectorAll('.hfp-table__body [role=row]').length).toBeLessThan(200);
  table.focus();
  await act(async () => { table.dispatchEvent(new KeyboardEvent('keydown', { key: 'ש', code: 'KeyA', ctrlKey: true, bubbles: true, cancelable: true })); });
  let copied: string | undefined;
  const event = new Event('copy', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { setData: (_type: string, value: string) => { copied = value; } } });
  await act(async () => { table.querySelector('[role=cell]')!.dispatchEvent(event); });
  expect(copied).toBe(text);
  // A selection made smaller after Select All (Shift+arrow, a drag) copies only itself.
  const cell = table.querySelector('[role=cell]')!;
  document.getSelection()!.setBaseAndExtent(cell.firstChild ?? cell, 0, cell.firstChild ?? cell, 1);
  copied = undefined;
  const second = new Event('copy', { bubbles: true, cancelable: true });
  Object.defineProperty(second, 'clipboardData', { value: { setData: (_type: string, value: string) => { copied = value; } } });
  await act(async () => { cell.dispatchEvent(second); });
  expect(copied).toBeUndefined();
  expect(second.defaultPrevented).toBe(false);
  view.unmount();
});
