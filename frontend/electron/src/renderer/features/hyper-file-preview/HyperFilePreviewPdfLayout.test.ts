import { describe, expect, it } from 'vitest';
import {
  currentPdfPage,
  pdfFindIncludes,
  pdfFindMatchRuns,
  pdfPageOffsets,
  pdfPageScrollTop,
  pdfPageText,
  pdfPageWidth,
  pdfResizedScrollTop,
  pdfRestoredScrollTop,
  PDF_MAX_ZOOM,
  PDF_MIN_ZOOM,
  stepPdfZoom,
  visiblePdfPages,
} from './HyperFilePreviewPdfLayout';

describe('PDF page layout', () => {
  it('fits the page to the viewport minus the gaps, or scales it by the zoom', () => {
    expect(pdfPageWidth(632, 600, null)).toEqual({ scale: 1, width: 600 });
    expect(pdfPageWidth(632, 600, 2)).toEqual({ scale: 2, width: 1200 });
  });

  it('steps zoom by 25% within 25%..300%', () => {
    expect(stepPdfZoom(1, 1)).toBe(1.25);
    expect(stepPdfZoom(1, -1)).toBe(0.75);
    expect(stepPdfZoom(PDF_MAX_ZOOM, 1)).toBe(PDF_MAX_ZOOM);
    expect(stepPdfZoom(PDF_MIN_ZOOM, -1)).toBe(PDF_MIN_ZOOM);
  });

  it('stacks pages with a 16px gap and finds the current page', () => {
    const offsets = pdfPageOffsets([1, 2, 1], 100);
    expect(offsets).toEqual([16, 132, 348, 464]);
    expect(currentPdfPage(offsets, 3, 0)).toBe(0);
    expect(currentPdfPage(offsets, 3, 120)).toBe(1);
    expect(currentPdfPage(offsets, 3, 340)).toBe(2);
    expect(pdfPageScrollTop(offsets, 1)).toBe(116);
    expect(pdfPageScrollTop(offsets, 0)).toBe(0);
  });

  it('keeps pages one viewport above and two below mounted', () => {
    const ratios = Array.from({ length: 20 }, () => 1);
    const offsets = pdfPageOffsets(ratios, 100);
    const visible = visiblePdfPages(ratios, offsets, 1160, 116).map(page => page.index);
    expect(visible[0]).toBe(8);
    expect(visible.at(-1)).toBe(12);
  });

  it('restores a saved place at another width', () => {
    const ratios = [1, 1, 1];
    expect(pdfRestoredScrollTop(ratios, 200, { page: 1, offset: 50 }, 100)).toBe(232 - 16 + 100);
    // A page that no longer exists lands on the last page.
    expect(pdfRestoredScrollTop(ratios, 100, { page: 9, offset: 0 })).toBe(232);
    expect(pdfResizedScrollTop(ratios, { top: 116 + 50, width: 100 }, 200)).toBe(232 - 16 + 100);
  });
});

describe('PDF find', () => {
  it('joins text items and line ends', () => {
    expect(pdfPageText([{ str: 'Hello', hasEOL: true }, { type: 'beginMarkedContent' }, { str: 'World', hasEOL: false }])).toBe('Hello\nWorld');
  });

  it('matches across whitespace runs, line-end hyphens and curly quotes', () => {
    expect(pdfFindIncludes('The quick\n  brown fox', 'quick brown')).toBe(true);
    expect(pdfFindIncludes('infor-\nmation', 'information')).toBe(true);
    expect(pdfFindIncludes('It\u2019s \u201cfine\u201d', 'it\'s "fine"')).toBe(true);
    expect(pdfFindIncludes('anything', '   ')).toBe(false);
  });

  it('marks every run holding part of a match', () => {
    expect(pdfFindMatchRuns(['The qu', 'ick', ' brown', ' fox'], 'quick brown')).toEqual([true, true, true, false]);
    expect(pdfFindMatchRuns(['infor-', '\n', 'mation'], 'information')).toEqual([true, false, true]);
    expect(pdfFindMatchRuns(['Don\u2019t'], "don't")).toEqual([true]);
    expect(pdfFindMatchRuns(['abc'], '')).toEqual([false]);
  });
});
