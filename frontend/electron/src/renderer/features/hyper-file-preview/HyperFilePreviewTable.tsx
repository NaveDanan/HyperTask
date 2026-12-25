import { useEffect, useMemo, useRef } from 'react';
import { measureElement, useVirtualizer } from '@tanstack/react-virtual';
import { useI18nStore, useTr } from '@/i18n';
import { textDirection } from '@/lib/HyperTextDirection';
import { HyperFilePreviewNotice } from './HyperFilePreviewChrome';
import { hyperIndexDelimited } from './HyperFilePreviewKind';
import { useHyperPreviewScroll } from './HyperFilePreviewScroll';

// About a million 28px rows fit under Chromium's ~33 million pixel limit on a scroll height; that is a 16 MB file of
// rows longer than 16 characters. Cells are read only when shown, so a long cell costs nothing until then.
/** 750,000 rows of 28px, plus what wrapped cells add, stay under the ~33 million pixels Chromium can scroll. */
const LIMITS = { maxRows: 750_000, maxColumns: 200, maxCellLength: 20_000 };
const ROW_HEIGHT = 28;
const SAMPLE_ROWS = 200;
/** Measured row heights by preview, so a tab opened again puts rows where they were. */
const measuredRows = new Map<string, Map<number | string | bigint, number>>();
const MAX_MEASURED = 20;

/** Column widths in ch from the first rows: wide enough for most cells, never wider than 44ch; a longer cell wraps. */
export function hyperTableColumnWidths(rows: readonly (readonly string[])[], columns: number) {
  return Array.from({ length: columns }, (_, column) => {
    let longest = 0;
    for (const row of rows.slice(0, SAMPLE_ROWS)) {
      for (const line of (row[column] ?? '').split('\n')) longest = Math.max(longest, line.length);
    }
    return Math.min(44, Math.max(6, longest + 2));
  });
}

/**
 * A CSV or TSV file as a table: the first row is the header, rows are virtualised and grow to fit wrapped cells,
 * cells keep their own direction and can be selected.
 */
export default function HyperFilePreviewTable({ text, delimiter, label, positionKey }: { text: string; delimiter: ',' | '\t'; label: string; positionKey?: string }) {
  const { tr, plural } = useTr();
  const locale = useI18nStore(state => state.locale);
  const index = useMemo(() => hyperIndexDelimited(text, delimiter, LIMITS), [text, delimiter]);
  const header = useMemo(() => index.row(0), [index]);
  const columns = index.columns;
  const template = useMemo(() => {
    const sample = Array.from({ length: Math.min(SAMPLE_ROWS, index.rows) }, (_, row) => index.row(row));
    // The row number column fits the last row's number.
    const numbers = `max(4rem, calc(${String(index.rows).length}ch + 17px))`;
    return [numbers, ...hyperTableColumnWidths(sample, columns).map(width => width + 'ch')].join(' ');
  }, [index, columns]);
  const scroll = useRef<HTMLDivElement>(null);
  const key = positionKey && positionKey + ':table';
  const saved = key ? measuredRows.get(key) : undefined;
  const virtual = useVirtualizer({
    count: Math.max(0, index.rows - 1),
    getScrollElement: () => scroll.current,
    estimateSize: row => saved?.get(row) ?? ROW_HEIGHT,
    overscan: 12,
    // A row not laid out (a hidden panel) measures 0, which would mount every row; it keeps its estimate instead.
    measureElement: (element, entry, instance) => measureElement(element, entry, instance) || ROW_HEIGHT,
  });
  useEffect(() => () => {
    if (!key) return;
    measuredRows.delete(key);
    // The virtualizer keeps only sizes that differ from the estimate, so the earlier ones are merged in.
    measuredRows.set(key, new Map([...(saved ?? []), ...virtual.itemSizeCache]));
    while (measuredRows.size > MAX_MEASURED) measuredRows.delete(measuredRows.keys().next().value!);
  }, [key, virtual]);
  useHyperPreviewScroll(scroll, key, index.rows > 0);
  // A sheet whose header reads right to left is laid out right to left, as a spreadsheet app would.
  const direction = textDirection(header.join(' ')) === 'rtl' ? 'rtl' : 'ltr';
  if (!index.rows) return <div className="hfp-center text-xs text-muted-foreground">{tr('hyperBots.preview.emptySheet')}</div>;
  const format = new Intl.NumberFormat(locale);
  const bodyRows = index.rows - 1;
  const cells = (row: number, role: 'cell' | 'columnheader' = 'cell') => Array.from({ length: columns }, (_, column) =>
    <span key={column} role={role} className="hfp-table__cell" dir="auto">{index.cell(row, column)}</span>);
  return <>
    <div className="hfp-table__count" role="status">
      {plural('hyperBots.preview.tableRows', bodyRows, { namedArgs: { count: format.format(bodyRows) } })}
      {' · '}
      {plural('hyperBots.preview.tableColumns', columns, { namedArgs: { count: format.format(columns) } })}
    </div>
    {index.truncated && <HyperFilePreviewNotice>{tr('hyperBots.preview.tableTruncated', { namedArgs: { rows: format.format(LIMITS.maxRows), columns: format.format(LIMITS.maxColumns) } })}</HyperFilePreviewNotice>}
    <div ref={scroll} className="hfp-table" dir={direction} role="table" aria-label={label} aria-rowcount={index.rows} tabIndex={0}
      onKeyDown={event => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || !(event.code === 'KeyA' || event.key.toLowerCase() === 'a') || event.target !== scroll.current) return;
        // Select All takes the whole file, not only the rows now mounted (or the page around the table).
        event.preventDefault();
        const content = scroll.current.firstElementChild;
        if (content) document.getSelection()?.setBaseAndExtent(content, 0, content, content.childNodes.length);
      }}
      onCopy={event => {
        // Only a selection still spanning the whole table, as Select All left it, copies the file; a smaller one copies itself.
        const content = scroll.current?.firstElementChild;
        const range = document.getSelection()?.rangeCount ? document.getSelection()!.getRangeAt(0) : null;
        if (!content || !range || range.startContainer !== content || range.startOffset !== 0 || range.endContainer !== content || range.endOffset !== content.childNodes.length) return;
        event.clipboardData.setData('text/plain', text);
        event.preventDefault();
      }}>
      <div className="hfp-table__content">
        <div className="hfp-table__row hfp-table__head" role="row" aria-rowindex={1} style={{ gridTemplateColumns: template }}>
          <span className="hfp-table__index" aria-hidden="true" />
          {cells(0, 'columnheader')}
        </div>
        <div className="hfp-table__body" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map(item => <div key={item.key} ref={virtual.measureElement} data-index={item.index}
            className="hfp-table__row" role="row" aria-rowindex={item.index + 2}
            style={{ gridTemplateColumns: template, transform: `translateY(${item.start}px)` }}>
            <span className="hfp-table__index" role="rowheader">{item.index + 1}</span>
            {cells(item.index + 1)}
          </div>)}
        </div>
      </div>
    </div>
  </>;
}
