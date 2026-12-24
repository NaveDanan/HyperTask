import fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

/** A file the rehearsal can hand to a file chooser: one the person attached, or a sample. */
export interface HyperTheatreChoosable { name: string; type: string; bytes(): Uint8Array }

const TYPES: Record<string, string> = {
  csv: 'text/csv', tsv: 'text/tab-separated-values', txt: 'text/plain', md: 'text/markdown', json: 'application/json',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
};
/** The type a browser gives a chosen file, from its extension. */
export const hyperTheatreFileType = (name: string) => TYPES[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';

/**
 * Which files answer a chooser with this `accept` list (".csv,image/*,text/plain" style): matching attachments
 * first (up to three when it takes several), else the first matching sample. An empty list takes any file.
 */
export function hyperTheatrePick(accept: string, multiple: boolean, attached: HyperTheatreChoosable[], samples: HyperTheatreChoosable[]): HyperTheatreChoosable[] {
  const tokens = accept.split(',').map(token => token.trim().toLowerCase()).filter(Boolean);
  const fits = (file: HyperTheatreChoosable) => !tokens.length || tokens.some(token => token.startsWith('.') ? file.name.toLowerCase().endsWith(token)
    : token.endsWith('/*') ? file.type.startsWith(token.slice(0, -1)) : file.type === token);
  const own = attached.filter(fits);
  if (own.length) return own.slice(0, multiple ? 3 : 1);
  return samples.filter(fits).slice(0, 1);
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (bytes: Buffer) => { let c = 0xffffffff; for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (kind: string, data: Buffer) => {
  const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(kind, 4, 'latin1');
  const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
};
/** A 96 x 64 colour gradient as a PNG: a real picture an image import can decode and draw. */
function samplePng() {
  const width = 96, height = 64, raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = y * (width * 3 + 1) + 1 + x * 3;
    raw[at] = 60 + Math.round(x * 1.8); raw[at + 1] = 110 + y; raw[at + 2] = 200 - Math.round(x * 0.8);
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const text = (value: string) => () => new TextEncoder().encode(value);
const sample = (name: string, bytes: () => Uint8Array): HyperTheatreChoosable => ({ name, type: hyperTheatreFileType(name), bytes });
/**
 * Samples for a chooser nothing attached fits. The sheet matches the readSheet stand-in's sample, so code that
 * reads the text itself sees the same rows. Office and PDF samples are placeholders: their readers are stand-ins too.
 */
export const HYPER_THEATRE_SAMPLE_FILES: readonly HyperTheatreChoosable[] = [
  sample('sample.csv', text('Full name,Status,Amount (USD),Date,Column 5\r\nDana Levi,Done,1200,2026-01-15,VIP\r\nNoam Cohen,Open,340.5,2026-02-01,\r\nLior Ben-David,Done,75,2026-02-11,\r\n')),
  sample('sample.png', samplePng),
  sample('sample.txt', text('Sample notes\n\nThis is the text of the file the person chose.\n')),
  sample('sample.md', text('# Sample notes\n\nThis is the text of the file the person chose.\n')),
  sample('sample.json', text('[{"name":"Dana Levi","amount":1200},{"name":"Noam Cohen","amount":340.5}]\n')),
  sample('sample.tsv', text('Full name\tStatus\tAmount (USD)\r\nDana Levi\tDone\t1200\r\n')),
  sample('sample.xlsx', () => new Uint8Array([0x50, 0x4b, 0x03, 0x04])),
  sample('sample.docx', () => new Uint8Array([0x50, 0x4b, 0x03, 0x04])),
  sample('sample.pdf', text('%PDF-1.4\n%%EOF\n')),
];

/**
 * Answers file choosers in one rehearsal window: writes each picked file once, under its own name, to a
 * scratch folder that `dispose` removes. Returns the paths for DOM.setFileInputFiles.
 */
export function hyperTheatreFileChooser(attached: HyperTheatreChoosable[], samples: readonly HyperTheatreChoosable[] = HYPER_THEATRE_SAMPLE_FILES) {
  let dir: Promise<string> | undefined, count = 0;
  const written = new Map<HyperTheatreChoosable, Promise<string>>();
  const write = (file: HyperTheatreChoosable) => {
    let target = written.get(file);
    if (!target) {
      const index = count++;
      target = (async () => {
        const root = await (dir ??= fsp.mkdtemp(path.join(tmpdir(), 'hyper-theatre-files-')));
        const folder = path.join(root, String(index));
        await fsp.mkdir(folder);
        const chosen = path.join(folder, file.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-') || 'file');
        await fsp.writeFile(chosen, file.bytes());
        return chosen;
      })();
      written.set(file, target);
    }
    return target;
  };
  return {
    async choose(request: { accept: string; multiple: boolean }): Promise<string[]> {
      return Promise.all(hyperTheatrePick(request.accept, request.multiple, attached, [...samples]).map(write));
    },
    async dispose() {
      await Promise.allSettled(written.values());
      const root = await dir?.catch(() => undefined);
      if (root) await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
    },
  };
}
