import { useMemo, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useTr } from '@/i18n';
import { textDirection } from '@/lib/HyperTextDirection';
import { HyperFilePreviewNotice } from './HyperFilePreviewChrome';
import { hyperParseDelimited } from './HyperFilePreviewKind';

const LIMITS = { maxRows: 50_000, maxColumns: 200, maxCellLength: 2000 };
const ROW_HEIGHT = 28;
const SAMPLE_ROWS = 200;

/** Column widths in ch from the first rows: wide enough for most cells, never wider than 32ch. */
export function hyperTableColumnWidths(rows: readonly (readonly string[])[], columns: number) {
  return Array.from({ length: columns }, (_, column) => {
    let longest = 0;
    for (const row of rows.slice(0, SAMPLE_ROWS)) longest = Math.max(longest, row[column]?.length ?? 0);
    return Math.min(32, Math.max(6, longest + 2));
  });
}

/** A CSV or TSV file as a table: the first row is the header, rows are virtualised, cells keep their own direction. */
export default function HyperFilePreviewTable({ text, delimiter, label }: { text: string; delimiter: ',' | '\t'; label: string }) {
  const { tr } = useTr();
  const { rows, truncated } = useMemo(() => hyperParseDelimited(text, delimiter, LIMITS), [text, delimiter]);
  const header = rows[0] ?? [];
  const body = rows.slice(1);
  const columns = useMemo(() => rows.slice(0, SAMPLE_ROWS).reduce((most, row) => Math.max(most, row.length), 0), [rows]);
  const template = useMemo(() => ['4rem', ...hyperTableColumnWidths(rows, columns).map(width => width + 'ch')].join(' '), [rows, columns]);
  const scroll = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({ count: body.length, getScrollElement: () => scroll.current, estimateSize: () => ROW_HEIGHT, overscan: 12 });
  // A sheet whose header reads right to left is laid out right to left, as a spreadsheet app would.
  const direction = textDirection(header.join(' ')) === 'rtl' ? 'rtl' : 'ltr';
  if (!rows.length) return <div className="hfp-center text-xs text-muted-foreground">{tr('hyperBots.preview.emptySheet')}</div>;
  const cells = (row: readonly string[], role: 'cell' | 'columnheader' = 'cell') => Array.from({ length: columns }, (_, column) => {
    const value = row[column] ?? '';
    return <span key={column} role={role} className="hfp-table__cell" dir="auto" title={value.length > 30 ? value : undefined}>{value}</span>;
  });
  return <>
    {truncated && <HyperFilePreviewNotice>{tr('hyperBots.preview.tableTruncated', { namedArgs: { rows: LIMITS.maxRows.toLocaleString(), columns: LIMITS.maxColumns } })}</HyperFilePreviewNotice>}
    <div ref={scroll} className="hfp-table" dir={direction} role="table" aria-label={label} aria-rowcount={rows.length} tabIndex={0}>
      <div className="hfp-table__content">
        <div className="hfp-table__row hfp-table__head" role="row" aria-rowindex={1} style={{ gridTemplateColumns: template }}>
          <span className="hfp-table__index" aria-hidden="true" />
          {cells(header, 'columnheader')}
        </div>
        <div className="hfp-table__body" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map(item => <div key={item.key} className="hfp-table__row" role="row" aria-rowindex={item.index + 2}
            style={{ gridTemplateColumns: template, transform: `translateY(${item.start}px)` }}>
            <span className="hfp-table__index" role="rowheader">{item.index + 1}</span>
            {cells(body[item.index]!)}
          </div>)}
        </div>
      </div>
    </div>
  </>;
}
