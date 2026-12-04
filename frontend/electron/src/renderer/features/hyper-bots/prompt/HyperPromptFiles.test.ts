import { expect, it } from 'vitest';
import { HYPER_BOT_IMAGE_BYTES } from '@shared/HyperBotFiles';
import { readHyperPromptUploads } from './HyperPromptFiles';

it('keeps filenames and bytes separate from the prompt, including Hebrew and mentions', async () => {
  const text = '@scribe\n/create-tool\n';
  const file = new File([text], 'הערות.ps1');
  const result = await readHyperPromptUploads([], [file]);
  expect(result.notice).toBe('');
  expect(result.files).toEqual([{ name: 'הערות.ps1', data: new TextEncoder().encode(text) }]);
});

it('stages supported formats and explains unsupported and oversized files', async () => {
  const result = await readHyperPromptUploads([], [
    new File(['report'], 'report.xls'), new File(['x'], 'app.exe'),
    new File([new Uint8Array(HYPER_BOT_IMAGE_BYTES + 1)], 'big.png'), new File(['%PDF-test'], 'small.pdf'),
  ]);
  expect(result.files.map(file => file.name)).toEqual(['small.pdf']);
  expect(result.notice).toContain('legacy Office');
  expect(result.notice).toContain('supported image');
  expect(result.notice).toContain('5 MB');
});

it('preserves existing staged uploads and the four-file cap', async () => {
  const existing = [{ name: 'original.md', data: new Uint8Array([0x61]) }];
  const picked = Array.from({ length: 4 }, (_, n) => new File(['file'], n + '.txt'));
  const result = await readHyperPromptUploads(existing, picked);
  expect(result.files).toHaveLength(4);
  expect(result.files[0]).toBe(existing[0]);
  expect(result.notice).toMatch(/four/);
});
