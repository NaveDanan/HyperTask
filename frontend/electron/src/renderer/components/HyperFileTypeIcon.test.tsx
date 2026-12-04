import { describe, expect, it } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { renderToStaticMarkup } from 'react-dom/server';
import { MediaFilePBSchema, MediaFileTypePB } from '@shared/protobuf/hyper-database2/media_entities_pb';
import { hyperMediaFileMime } from '@/features/hyper-database/views/HyperMediaFileMime';
import { FieldPBSchema, FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { FieldSettingsPBSchema } from '@shared/protobuf/hyper-database2/field_settings_entities_pb';
import { RowMetaPBSchema } from '@shared/protobuf/hyper-database2/row_entities_pb';
import { HyperGridCellDisplay } from '@/features/hyper-database/views/grid/HyperGridCell';
import { HyperBoardCard } from '@/features/hyper-database/views/board/HyperBoardCard';
import type { HyperDatabaseState, HyperField } from '@/features/hyper-database/HyperDatabaseTypes';
import { HyperMeetingBriefRow, HyperMeetingBriefSections } from '@/features/hyper-task-hub/brief/HyperMeetingBriefSheet';
import { HyperMeetingBriefSample } from '@/features/hyper-task-hub/brief/HyperMeetingBrief.sample';
import { HyperFileTypeIcon, hyperFileTypeMeta, type HyperFileTypeKind } from './HyperFileTypeIcon';

describe('hyperFileTypeMeta', () => {
  const cases: Array<[string, HyperFileTypeKind, string]> = [
    ['סיכום-ישיבה (2).docx', 'word', 'DOCX'],
    ['letter.doc', 'word', 'DOC'],
    ['notes.rtf', 'word', 'RTF'],
    ['doc.odt', 'word', 'ODT'],
    ['budget-2027.xlsx', 'spreadsheet', 'XLSX'],
    ['legacy.xls', 'spreadsheet', 'XLS'],
    ['sheet.ods', 'spreadsheet', 'ODS'],
    ['export.csv', 'csv', 'CSV'],
    ['data.tsv', 'csv', 'TSV'],
    ['kickoff-deck.pptx', 'presentation', 'PPTX'],
    ['slides.ppt', 'presentation', 'PPT'],
    ['talk.key', 'presentation', 'KEY'],
    ['inspection-report.pdf', 'pdf', 'PDF'],
    ['image (2).png', 'image', 'PNG'],
    ['photo.jpg', 'image', 'JPG'],
    ['diagram.svg', 'image', 'SVG'],
    ['hero.webp', 'image', 'WEBP'],
    ['README.md', 'markdown', 'MD'],
    ['page.mdx', 'markdown', 'MDX'],
    ['index.html', 'markup', 'HTML'],
    ['styles.css', 'markup', 'CSS'],
    ['feed.xml', 'markup', 'XML'],
    ['config.json', 'json', 'JSON'],
    ['deploy.yaml', 'json', 'YAML'],
    ['Cargo.toml', 'json', 'TOML'],
    ['.env', 'json', 'ENV'],
    ['.env.local', 'json', 'ENV'],
    ['app.tsx', 'code', 'TSX'],
    ['main.py', 'code', 'PY'],
    ['lib.rs', 'code', 'RS'],
    ['build.ps1', 'shell', 'PS1'],
    ['deploy.sh', 'shell', 'SH'],
    ['schema.sql', 'database', 'SQL'],
    ['cache.sqlite', 'database', 'SQLIT'],
    ['bundle.zip', 'archive', 'ZIP'],
    ['backup.tar.gz', 'archive', 'GZ'],
    ['archive.7z', 'archive', '7Z'],
    ['voice-note.mp3', 'audio', 'MP3'],
    ['recording.wav', 'audio', 'WAV'],
    ['demo.mp4', 'video', 'MP4'],
    ['clip.webm', 'video', 'WEBM'],
    ['notes.txt', 'text', 'TXT'],
    ['server.log', 'text', 'LOG'],
    ['README', 'file', 'FILE'],
    ['unknown.bin', 'file', 'BIN'],
  ];

  it.each(cases)('classifies %s as %s (%s)', (name, expectedKind, expectedBadge) => {
    const meta = hyperFileTypeMeta(name);
    expect(meta.kind).toBe(expectedKind);
    expect(meta.badge).toBe(expectedBadge);
    expect(meta.label.length).toBeGreaterThan(0);
    expect(meta.colorClass.length).toBeGreaterThan(0);
  });

  it('uses distinct colors/icons across common office, media, markup, and archive types', () => {
    const samples = ['a.docx', 'b.xlsx', 'c.pptx', 'd.pdf', 'e.png', 'f.md', 'g.html', 'h.json', 'i.csv', 'j.ts', 'k.zip', 'l.mp3', 'm.mp4', 'n.txt'];
    const kinds = new Set(samples.map(file => hyperFileTypeMeta(file).kind));
    expect(kinds.size).toBe(samples.length);
  });

  it.each(['report.constructor', 'report.__proto__', 'report.toString', 'report.hasOwnProperty', 'report.valueOf'])(
    'treats the inherited-property extension of %s as a plain file instead of throwing',
    name => {
      const meta = hyperFileTypeMeta(name);
      expect(meta.kind).toBe('file');
      expect(meta.icon).toBeTruthy();
      expect(() => renderToStaticMarkup(<HyperFileTypeIcon name={name} variant="badge" />)).not.toThrow();
    },
  );

  it('falls back to mimeType when the file name has no extension', () => {
    expect(hyperFileTypeMeta('download', 'application/pdf').kind).toBe('pdf');
    expect(hyperFileTypeMeta('download', 'image/webp').kind).toBe('image');
    expect(hyperFileTypeMeta('download', 'audio/mpeg').kind).toBe('audio');
    expect(hyperFileTypeMeta('download', 'video/mp4').kind).toBe('video');
    expect(hyperFileTypeMeta('download', 'application/json; charset=utf-8').kind).toBe('json');
    expect(hyperFileTypeMeta('download', 'text/csv').kind).toBe('csv');
    expect(hyperFileTypeMeta('download', 'text/plain').kind).toBe('text');
  });
});

describe('HyperFileTypeIcon', () => {
  it('renders an inline lucide icon with data-file-kind and color class', () => {
    const pdfHtml = renderToStaticMarkup(<HyperFileTypeIcon name="inspection-report.pdf" size={18} />);
    expect(pdfHtml).toContain('data-file-kind="pdf"');
    expect(pdfHtml).toContain('text-red-600');
    expect(pdfHtml).toContain('width="18"');

    const xlsxHtml = renderToStaticMarkup(<HyperFileTypeIcon name="budget-2027.xlsx" />);
    expect(xlsxHtml).toContain('data-file-kind="spreadsheet"');
    expect(xlsxHtml).toContain('text-emerald-600');
  });

  it('renders a badge tile with an uppercase extension pill', () => {
    const html = renderToStaticMarkup(<HyperFileTypeIcon name="kickoff-deck.pptx" variant="badge" size={48} />);
    expect(html).toContain('data-file-kind="presentation"');
    expect(html).toContain('data-file-badge="PPTX"');
    expect(html).toContain('>PPTX<');
    expect(html).toContain('width:48px;height:48px');
  });
});

describe('Unique file type icons across database and brief surfaces', () => {
  it('renders file-type icons for media cells in HyperGridCellDisplay', () => {
    const html = renderToStaticMarkup(
      <HyperGridCellDisplay
        cell={{
          kind: 'media',
          files: [
            create(MediaFilePBSchema, { id: 'f1', name: 'budget-2027.xlsx' }),
            create(MediaFilePBSchema, { id: 'f2', name: 'inspection-report.pdf' }),
          ],
          display: 'budget-2027.xlsx, inspection-report.pdf',
        }}
      />,
    );
    expect(html).toContain('data-file-kind="spreadsheet"');
    expect(html).toContain('data-file-kind="pdf"');
    expect(html).toContain('budget-2027.xlsx');
    expect(html).toContain('inspection-report.pdf');
  });

  it('renders file-type icon for media metadata in HyperBoardCard', () => {
    const field = (id: string, type: FieldType, isPrimary = false): HyperField => ({
      id,
      name: id,
      type,
      isPrimary,
      options: [],
      settings: create(FieldSettingsPBSchema),
      proto: create(FieldPBSchema, { id, name: id, fieldType: type, isPrimary }),
    });
    const fields = [field('title', FieldType.RichText, true), field('files', FieldType.Media)];
    const state: HyperDatabaseState = {
      status: 'ready',
      error: null,
      databaseId: 'db',
      viewId: 'board',
      view: null,
      views: [],
      settings: null,
      fields,
      groups: [],
      rowIds: ['r1'],
      rows: { r1: { id: 'r1', icon: null, cover: null, isDocumentEmpty: true, documentId: null, meta: create(RowMetaPBSchema) } },
      cells: {
        r1: {
          title: { kind: 'text', text: 'Deliverables', display: 'Deliverables' },
          files: {
            kind: 'media',
            files: [create(MediaFilePBSchema, { id: 'f1', name: 'notes.docx' })],
            display: 'notes.docx',
          },
        },
      },
      revision: 0,
      dataRevision: 0,
    };
    const html = renderToStaticMarkup(<HyperBoardCard state={state} rowId="r1" fields={fields} overlay />);
    expect(html).toContain('data-file-kind="word"');
    expect(html).toContain('title="notes.docx"');

    // A stored Image type wins over a name without an extension.
    state.cells.r1!.files = { kind: 'media', files: [create(MediaFilePBSchema, { id: 'f2', name: 'scan', fileType: MediaFileTypePB.Image })], display: 'scan' };
    const scanHtml = renderToStaticMarkup(<HyperBoardCard state={state} rowId="r1" fields={fields} overlay />);
    expect(scanHtml).toContain('data-file-kind="image"');
  });

  it('uses the stored media file type when an attachment name has no telling extension', () => {
    const html = renderToStaticMarkup(
      <HyperGridCellDisplay
        cell={{
          kind: 'media',
          files: [
            create(MediaFilePBSchema, { id: 'f1', name: 'scan', fileType: MediaFileTypePB.Image }),
            create(MediaFilePBSchema, { id: 'f2', name: 'interview', fileType: MediaFileTypePB.Audio }),
          ],
          display: 'scan, interview',
        }}
      />,
    );
    expect(html).toContain('data-file-kind="image"');
    expect(html).toContain('data-file-kind="audio"');
    expect(html).not.toContain('data-file-kind="file"');
    expect(hyperMediaFileMime(MediaFileTypePB.Video)).toMatch(/^video\//);
    expect(hyperMediaFileMime(MediaFileTypePB.Other)).toBeUndefined();
  });

  it('renders file-type icons for attachment chips in HyperMeetingBriefSections', () => {
    const html = renderToStaticMarkup(
      <HyperMeetingBriefSections
        brief={HyperMeetingBriefSample}
        expandThreads
        row={(item, extra) => <HyperMeetingBriefRow key={item.id} item={item} nowMs={Date.parse('2026-11-29T11:35:00+02:00')} extra={extra} />}
      />,
    );
    expect(html).toContain('rollback-plan.pdf');
    expect(html).toContain('data-file-kind="pdf"');
  });
});

describe('HyperFileTypeIcon glyphs', () => {
  it('gives every file kind its own icon glyph', () => {
    const samples = ['a.docx', 'a.xlsx', 'a.csv', 'a.pptx', 'a.pdf', 'a.png', 'a.md', 'a.html', 'a.json', 'a.ts', 'a.sh', 'a.sql', 'a.zip', 'a.mp3', 'a.mp4', 'a.txt', 'a.bin'];
    const icons = new Set(samples.map(name => hyperFileTypeMeta(name).icon));
    expect(icons.size).toBe(samples.length);
  });
});
