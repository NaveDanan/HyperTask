/**
 * The type a browser gives a file, by the extension of its name: the one table for attachments (live in
 * useHyperAppFiles and in rehearsal in hyperAppUploadAssets), the app file library and the runtime's saveFile.
 */
export const HYPER_APP_FILE_TYPES: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp',
  csv: 'text/csv', tsv: 'text/tab-separated-values', txt: 'text/plain', log: 'text/plain', md: 'text/markdown',
  json: 'application/json', xml: 'application/xml', pdf: 'application/pdf', xls: 'application/vnd.ms-excel', doc: 'application/msword',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  html: 'text/html', ics: 'text/calendar', vcf: 'text/vcard', zip: 'application/zip',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
};

/** Extensions a person may attach to an app; anything else attachable is a text file kept as text/plain. */
export const HYPER_APP_ATTACH_EXTENSIONS: readonly string[] = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'txt', 'md', 'csv', 'json', 'log', 'pdf', 'docx', 'pptx', 'xlsx'];

/** The type an attachment gets, live and in rehearsal: its real type for the extensions above, else text/plain (never SVG or HTML). */
export function hyperAppAttachmentType(name: string): string {
  const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return HYPER_APP_ATTACH_EXTENSIONS.includes(extension) ? hyperAppFileTypeOf(name, 'text/plain') : 'text/plain';
}

/** The type for a file name, or `fallback` for an extension the table does not know. */
export function hyperAppFileTypeOf(name: string, fallback = 'application/octet-stream'): string {
  const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return Object.hasOwn(HYPER_APP_FILE_TYPES, extension) ? HYPER_APP_FILE_TYPES[extension]! : fallback;
}

/** Whether a type holds plain text a person can read in a preview. */
export function hyperAppIsTextType(type: string): boolean {
  return type.startsWith('text/') || type === 'application/json' || type === 'application/xml';
}
