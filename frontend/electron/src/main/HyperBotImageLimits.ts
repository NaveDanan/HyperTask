const MAX_PIXELS = 16_000_000;
const MAX_FRAME_PIXELS = 64_000_000;
const MAX_FRAMES = 60;
const invalid = () => new Error('This image is damaged or exceeds the image limits.');

export function hyperBotCheckImage(data: Buffer, type: string) {
  const tag = (start: number) => data.toString('ascii', start, start + 4);
  let width = 0, height = 0, frames = 0;
  const dimensions = (w: number, h: number) => {
    if (!w || !h || w > 8192 || h > 8192 || w * h > MAX_PIXELS) throw invalid();
    width = w; height = h;
  };
  const frame = (x: number, y: number, w: number, h: number) => {
    if (!w || !h || x + w > width || y + h > height || ++frames > MAX_FRAMES || frames * width * height > MAX_FRAME_PIXELS) throw invalid();
  };
  if (type === 'image/png') {
    if (data.length < 45 || tag(12) !== 'IHDR' || data.readUInt32BE(8) !== 13) throw invalid();
    dimensions(data.readUInt32BE(16), data.readUInt32BE(20));
    let declared = 0, pixels = false, framePixels = false;
    let frameSource: 'IDAT' | 'fdAT' | undefined;
    for (let at = 8; at + 12 <= data.length;) {
      const size = data.readUInt32BE(at), name = tag(at + 4);
      const end = at + size + 12;
      if (end > data.length) throw invalid();
      if (name === 'acTL') {
        if (size !== 8 || declared || pixels) throw invalid();
        declared = data.readUInt32BE(at + 8);
        if (!declared || declared > MAX_FRAMES || declared * width * height > MAX_FRAME_PIXELS) throw invalid();
      } else if (name === 'fcTL') {
        if (size !== 26 || !declared || (frameSource && !framePixels)) throw invalid();
        frame(data.readUInt32BE(at + 20), data.readUInt32BE(at + 24), data.readUInt32BE(at + 12), data.readUInt32BE(at + 16));
        frameSource = pixels ? 'fdAT' : 'IDAT';
        framePixels = false;
      } else if (name === 'IDAT') {
        if (frameSource === 'fdAT') throw invalid();
        pixels ||= size > 0;
        if (frameSource === 'IDAT') framePixels ||= size > 0;
      } else if (name === 'fdAT') {
        if (frameSource !== 'fdAT' || size < 4) throw invalid();
        framePixels ||= size > 4;
      } else if (name === 'IEND' && size === 0 && end === data.length && pixels && frames === declared && (!frameSource || framePixels)) return;
      at = end;
    }
  } else if (type === 'image/jpeg') {
    for (let at = 2; at + 4 < data.length;) {
      if (data[at++] !== 0xff) throw invalid();
      while (data[at] === 0xff) at++;
      const marker = data[at++]!;
      if (at + 2 > data.length) throw invalid();
      const size = data.readUInt16BE(at);
      if (size < 2 || at + size > data.length) throw invalid();
      if (marker === 0xda) {
        if (width && size >= 8 && size === 6 + 2 * data[at + 2]! && at + size < data.length - 2 &&
            data.readUInt16BE(data.length - 2) === 0xffd9) return;
        throw invalid();
      }
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        if (size < 8 || width) throw invalid();
        dimensions(data.readUInt16BE(at + 5), data.readUInt16BE(at + 3));
      }
      at += size;
    }
  } else if (type === 'image/gif') {
    dimensions(data.readUInt16LE(6), data.readUInt16LE(8));
    const palette = (flags: number) => flags & 0x80 ? 3 * (2 << (flags & 7)) : 0;
    let at = 13 + palette(data[10]!);
    const subBlocks = () => {
      while (at < data.length) { const n = data[at++]!; if (!n) return; at += n; }
      throw invalid();
    };
    while (at < data.length) {
      const marker = data[at++];
      if (marker === 0x3b && frames && at === data.length) return;
      if (marker === 0x21) { at++; subBlocks(); continue; }
      if (marker !== 0x2c || at + 9 > data.length) throw invalid();
      frame(data.readUInt16LE(at), data.readUInt16LE(at + 2), data.readUInt16LE(at + 4), data.readUInt16LE(at + 6));
      at += 10 + palette(data[at + 8]!);
      subBlocks();
    }
  } else if (type === 'image/webp') {
    if (data.readUInt32LE(4) + 8 !== data.length) throw invalid();
    const dimension24 = (at: number) => data.readUIntLE(at, 3);
    const bitstream = (name: string, at: number, size: number) => {
      if (name === 'VP8 ' && size >= 10 && data.readUIntLE(at + 3, 3) === 0x2a019d) {
        return [data.readUInt16LE(at + 6) & 0x3fff, data.readUInt16LE(at + 8) & 0x3fff] as const;
      }
      if (name === 'VP8L' && size > 5 && data[at] === 0x2f) {
        const bits = data.readUInt32LE(at + 1);
        if (bits >>> 29) throw invalid();
        return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1] as const;
      }
      throw invalid();
    };
    let animated = false, at = 12;
    while (at + 8 <= data.length) {
      const name = tag(at), size = data.readUInt32LE(at + 4), start = at + 8;
      if (start + size > data.length) throw invalid();
      if (name === 'VP8X') {
        if (size !== 10 || at !== 12) throw invalid();
        animated = !!(data[start]! & 2);
        dimensions(dimension24(start + 4) + 1, dimension24(start + 7) + 1);
      } else if (name === 'ANMF') {
        if (!animated || size < 24) throw invalid();
        const w = dimension24(start + 6) + 1, h = dimension24(start + 9) + 1;
        let image = false;
        for (let chunk = start + 16; chunk < start + size;) {
          if (chunk + 8 > start + size) throw invalid();
          const length = data.readUInt32LE(chunk + 4), kind = tag(chunk);
          if (chunk + 8 + length + (length & 1) > start + size) throw invalid();
          if (kind !== 'ALPH') {
            const [fw, fh] = bitstream(kind, chunk + 8, length);
            if (image || fw !== w || fh !== h) throw invalid();
            image = true;
          }
          chunk += 8 + length + (length & 1);
        }
        if (!image) throw invalid();
        frame(dimension24(start) * 2, dimension24(start + 3) * 2, w, h);
      } else if (name === 'VP8 ' || name === 'VP8L') {
        if (animated || frames) throw invalid();
        const [w, h] = bitstream(name, start, size);
        if (width && (w !== width || h !== height)) throw invalid();
        dimensions(w, h);
        frame(0, 0, w, h);
      }
      at = start + size + (size & 1);
    }
    if (at === data.length && frames) return;
  }
  throw invalid();
}
