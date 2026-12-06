import {
  File,
  FileArchive,
  FileAudio,
  FileBadge,
  FileCode,
  FileCode2,
  FileDatabase,
  FileImage,
  FileJson,
  FileSpreadsheet,
  FileTerminal,
  FileText,
  FileType,
  FileVideo,
  NotepadText,
  Presentation,
  Table2,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';

import { tr } from '@/i18n';

export type HyperFileTypeKind =
  | 'word'
  | 'spreadsheet'
  | 'csv'
  | 'presentation'
  | 'pdf'
  | 'image'
  | 'markdown'
  | 'markup'
  | 'json'
  | 'code'
  | 'shell'
  | 'database'
  | 'archive'
  | 'audio'
  | 'video'
  | 'text'
  | 'file';

export interface HyperFileTypeMeta {
  kind: HyperFileTypeKind;
  extension: string;
  badge: string;
  label: string;
  icon: LucideIcon;
  colorClass: string;
  surfaceClass: string;
  pillClass: string;
}

interface HyperFileTypeSpec {
  kind: HyperFileTypeKind;
  defaultBadge: string;
  label: string;
  icon: LucideIcon;
  colorClass: string;
  surfaceClass: string;
  pillClass: string;
}

const SPECS: Record<HyperFileTypeKind, HyperFileTypeSpec> = {
  word: {
    kind: 'word',
    defaultBadge: 'DOCX',
    label: 'hyperWorkspace.files.type.word',
    icon: FileText,
    colorClass: 'text-blue-600 dark:text-blue-400',
    surfaceClass: 'border-blue-500/25 bg-blue-500/10 text-blue-600 dark:text-blue-400',
    pillClass: 'bg-blue-600 text-white dark:bg-blue-500',
  },
  spreadsheet: {
    kind: 'spreadsheet',
    defaultBadge: 'XLSX',
    label: 'hyperWorkspace.files.type.spreadsheet',
    icon: FileSpreadsheet,
    colorClass: 'text-emerald-600 dark:text-emerald-400',
    surfaceClass: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    pillClass: 'bg-emerald-600 text-white dark:bg-emerald-500',
  },
  csv: {
    kind: 'csv',
    defaultBadge: 'CSV',
    label: 'hyperWorkspace.files.type.csv',
    icon: Table2,
    colorClass: 'text-green-600 dark:text-green-400',
    surfaceClass: 'border-green-500/25 bg-green-500/10 text-green-600 dark:text-green-400',
    pillClass: 'bg-green-600 text-white dark:bg-green-500',
  },
  presentation: {
    kind: 'presentation',
    defaultBadge: 'PPTX',
    label: 'hyperWorkspace.files.type.presentation',
    icon: Presentation,
    colorClass: 'text-orange-600 dark:text-orange-400',
    surfaceClass: 'border-orange-500/25 bg-orange-500/10 text-orange-600 dark:text-orange-400',
    pillClass: 'bg-orange-600 text-white dark:bg-orange-500',
  },
  pdf: {
    kind: 'pdf',
    defaultBadge: 'PDF',
    label: 'hyperWorkspace.files.type.pdf',
    icon: FileBadge,
    colorClass: 'text-red-600 dark:text-red-400',
    surfaceClass: 'border-red-500/25 bg-red-500/10 text-red-600 dark:text-red-400',
    pillClass: 'bg-red-600 text-white dark:bg-red-500',
  },
  image: {
    kind: 'image',
    defaultBadge: 'IMG',
    label: 'hyperWorkspace.files.type.image',
    icon: FileImage,
    colorClass: 'text-violet-600 dark:text-violet-400',
    surfaceClass: 'border-violet-500/25 bg-violet-500/10 text-violet-600 dark:text-violet-400',
    pillClass: 'bg-violet-600 text-white dark:bg-violet-500',
  },
  markdown: {
    kind: 'markdown',
    defaultBadge: 'MD',
    label: 'hyperWorkspace.files.type.markdown',
    icon: FileType,
    colorClass: 'text-sky-600 dark:text-sky-400',
    surfaceClass: 'border-sky-500/25 bg-sky-500/10 text-sky-600 dark:text-sky-400',
    pillClass: 'bg-sky-600 text-white dark:bg-sky-500',
  },
  markup: {
    kind: 'markup',
    defaultBadge: 'HTML',
    label: 'hyperWorkspace.files.type.markup',
    icon: FileCode,
    colorClass: 'text-amber-600 dark:text-amber-400',
    surfaceClass: 'border-amber-500/25 bg-amber-500/10 text-amber-600 dark:text-amber-400',
    pillClass: 'bg-amber-600 text-white dark:bg-amber-500',
  },
  json: {
    kind: 'json',
    defaultBadge: 'JSON',
    label: 'hyperWorkspace.files.type.json',
    icon: FileJson,
    colorClass: 'text-yellow-600 dark:text-yellow-400',
    surfaceClass: 'border-yellow-500/25 bg-yellow-500/10 text-yellow-600 dark:text-yellow-400',
    pillClass: 'bg-yellow-600 text-white dark:bg-yellow-500',
  },
  code: {
    kind: 'code',
    defaultBadge: 'CODE',
    label: 'hyperWorkspace.files.type.code',
    icon: FileCode2,
    colorClass: 'text-indigo-600 dark:text-indigo-400',
    surfaceClass: 'border-indigo-500/25 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400',
    pillClass: 'bg-indigo-600 text-white dark:bg-indigo-500',
  },
  shell: {
    kind: 'shell',
    defaultBadge: 'SH',
    label: 'hyperWorkspace.files.type.script',
    icon: FileTerminal,
    colorClass: 'text-teal-600 dark:text-teal-400',
    surfaceClass: 'border-teal-500/25 bg-teal-500/10 text-teal-600 dark:text-teal-400',
    pillClass: 'bg-teal-600 text-white dark:bg-teal-500',
  },
  database: {
    kind: 'database',
    defaultBadge: 'SQL',
    label: 'hyperWorkspace.files.type.database',
    icon: FileDatabase,
    colorClass: 'text-cyan-600 dark:text-cyan-400',
    surfaceClass: 'border-cyan-500/25 bg-cyan-500/10 text-cyan-600 dark:text-cyan-400',
    pillClass: 'bg-cyan-600 text-white dark:bg-cyan-500',
  },
  archive: {
    kind: 'archive',
    defaultBadge: 'ZIP',
    label: 'hyperWorkspace.files.type.archive',
    icon: FileArchive,
    colorClass: 'text-amber-700 dark:text-amber-300',
    surfaceClass: 'border-amber-600/25 bg-amber-600/10 text-amber-700 dark:text-amber-300',
    pillClass: 'bg-amber-700 text-white dark:bg-amber-600',
  },
  audio: {
    kind: 'audio',
    defaultBadge: 'AUDIO',
    label: 'hyperWorkspace.files.type.audio',
    icon: FileAudio,
    colorClass: 'text-pink-600 dark:text-pink-400',
    surfaceClass: 'border-pink-500/25 bg-pink-500/10 text-pink-600 dark:text-pink-400',
    pillClass: 'bg-pink-600 text-white dark:bg-pink-500',
  },
  video: {
    kind: 'video',
    defaultBadge: 'VIDEO',
    label: 'hyperWorkspace.files.type.video',
    icon: FileVideo,
    colorClass: 'text-rose-600 dark:text-rose-400',
    surfaceClass: 'border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-400',
    pillClass: 'bg-rose-600 text-white dark:bg-rose-500',
  },
  text: {
    kind: 'text',
    defaultBadge: 'TXT',
    label: 'hyperWorkspace.files.type.text',
    icon: NotepadText,
    colorClass: 'text-slate-600 dark:text-slate-400',
    surfaceClass: 'border-slate-500/25 bg-slate-500/10 text-slate-600 dark:text-slate-400',
    pillClass: 'bg-slate-600 text-white dark:bg-slate-500',
  },
  file: {
    kind: 'file',
    defaultBadge: 'FILE',
    label: 'hyperWorkspace.files.type.file',
    icon: File,
    colorClass: 'text-muted-foreground',
    surfaceClass: 'border-border bg-muted/60 text-muted-foreground',
    pillClass: 'bg-muted-foreground text-background',
  },
};

// A Map, not an object literal: a file name like "report.constructor" must not resolve to an
// inherited Object.prototype member (bot file names allow any extension).
const EXTENSION_KIND = new Map<string, HyperFileTypeKind>(Object.entries({
  doc: 'word', docx: 'word', rtf: 'word', odt: 'word',
  xls: 'spreadsheet', xlsx: 'spreadsheet', xlsm: 'spreadsheet', ods: 'spreadsheet',
  csv: 'csv', tsv: 'csv',
  ppt: 'presentation', pptx: 'presentation', odp: 'presentation', key: 'presentation',
  pdf: 'pdf',
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', svg: 'image',
  bmp: 'image', ico: 'image', avif: 'image', heic: 'image', tif: 'image', tiff: 'image',
  md: 'markdown', mdx: 'markdown',
  html: 'markup', htm: 'markup', xml: 'markup', css: 'markup', scss: 'markup', sass: 'markup', less: 'markup',
  json: 'json', jsonc: 'json', yaml: 'json', yml: 'json', toml: 'json', ini: 'json', env: 'json',
  ts: 'code', tsx: 'code', js: 'code', jsx: 'code', mjs: 'code', cjs: 'code',
  py: 'code', rs: 'code', go: 'code', java: 'code', c: 'code', cpp: 'code', cc: 'code',
  h: 'code', hpp: 'code', cs: 'code', rb: 'code', php: 'code', swift: 'code', kt: 'code',
  sh: 'shell', bash: 'shell', zsh: 'shell', ps1: 'shell', bat: 'shell', cmd: 'shell',
  sql: 'database', db: 'database', sqlite: 'database', sqlite3: 'database',
  zip: 'archive', tar: 'archive', gz: 'archive', tgz: 'archive', bz2: 'archive', xz: 'archive', '7z': 'archive', rar: 'archive',
  mp3: 'audio', wav: 'audio', ogg: 'audio', flac: 'audio', m4a: 'audio', aac: 'audio', opus: 'audio',
  mp4: 'video', mov: 'video', mkv: 'video', webm: 'video', avi: 'video', m4v: 'video',
  txt: 'text', log: 'text',
} satisfies Record<string, HyperFileTypeKind>));

function extractExtension(name: string): string {
  const base = name.split(/[\\/]/).pop()?.trim() ?? '';
  if (!base) return '';
  if (/^\.env(?:\.|$)/i.test(base)) return 'env';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

function kindFromMime(mimeType?: string): HyperFileTypeKind | undefined {
  const mime = mimeType?.split(';')[0]?.trim().toLowerCase();
  if (!mime) return undefined;
  if (mime === 'application/pdf' || mime === 'pdf') return 'pdf';
  if (mime === 'docx' || mime === 'application/msword' || mime.includes('wordprocessingml')) return 'word';
  if (mime === 'xlsx' || mime === 'application/vnd.ms-excel' || mime.includes('spreadsheetml')) return 'spreadsheet';
  if (mime === 'text/csv' || mime === 'text/tab-separated-values') return 'csv';
  if (mime === 'pptx' || mime === 'application/vnd.ms-powerpoint' || mime.includes('presentationml')) return 'presentation';
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'text/markdown') return 'markdown';
  if (mime === 'text/html' || mime === 'text/css' || mime === 'text/xml' || mime === 'application/xml') return 'markup';
  if (mime === 'application/json' || mime === 'text/yaml' || mime === 'application/x-yaml' || mime === 'application/toml') return 'json';
  if (mime === 'application/sql' || mime === 'application/vnd.sqlite3') return 'database';
  if (mime === 'application/x-sh' || mime === 'application/x-powershell') return 'shell';
  if (mime === 'application/zip' || mime === 'application/gzip' || mime === 'application/x-tar' || mime === 'application/x-7z-compressed' || mime === 'application/vnd.rar') return 'archive';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (mime === 'text/plain' || mime === 'text') return 'text';
  if (mime.startsWith('text/')) return 'code';
  return undefined;
}

export function hyperFileTypeMeta(name: string, mimeType?: string): HyperFileTypeMeta {
  const extension = extractExtension(name);
  const kind = EXTENSION_KIND.get(extension) ?? kindFromMime(mimeType) ?? 'file';
  const spec = SPECS[kind];
  const badge = extension ? extension.toUpperCase().slice(0, 5) : spec.defaultBadge;
  return {
    kind: spec.kind,
    extension,
    badge,
    label: tr(spec.label),
    icon: spec.icon,
    colorClass: spec.colorClass,
    surfaceClass: spec.surfaceClass,
    pillClass: spec.pillClass,
  };
}

export interface HyperFileTypeIconProps {
  name: string;
  mimeType?: string;
  size?: number;
  variant?: 'inline' | 'badge';
  className?: string;
}

export function HyperFileTypeIcon({
  name,
  mimeType,
  size,
  variant = 'inline',
  className,
}: HyperFileTypeIconProps) {
  const meta = hyperFileTypeMeta(name, mimeType);
  const Icon = meta.icon;

  if (variant === 'badge') {
    const tileSize = size ?? 44;
    const iconSize = Math.max(16, Math.round(tileSize * 0.48));
    return (
      <span
        aria-hidden="true"
        data-file-kind={meta.kind}
        data-file-badge={meta.badge}
        style={{ width: tileSize, height: tileSize }}
        className={cn(
          'relative inline-flex shrink-0 items-center justify-center rounded-lg border select-none',
          meta.surfaceClass,
          className,
        )}
      >
        <Icon size={iconSize} strokeWidth={1.8} className="mb-1.5 shrink-0" />
        <span
          className={cn(
            'absolute inset-x-1 bottom-0.5 truncate rounded px-1 py-px text-center text-[9px] leading-tight font-semibold tracking-wider uppercase',
            meta.pillClass,
          )}
        >
          {meta.badge}
        </span>
      </span>
    );
  }

  return (
    <Icon
      size={size ?? 16}
      aria-hidden="true"
      data-file-kind={meta.kind}
      className={cn('shrink-0', meta.colorClass, className)}
    />
  );
}
