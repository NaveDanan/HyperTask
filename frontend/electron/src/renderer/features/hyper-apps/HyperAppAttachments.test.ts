// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { readHyperAppUploads } from './HyperAppAttachments';
it('accepts four content photos, retains staged bytes, and explains HEIC and duplicate names', async () => {
  const photos = Array.from({ length: 4 }, (_, index) => new File(['photo'], `trip-${index}.jpg`, { type: 'image/jpeg' }));
  const first = await readHyperAppUploads([], photos);
  expect(first.files).toHaveLength(4); expect(first.notice).toBe('');
  const next = await readHyperAppUploads(first.files, [photos[0], new File(['raw'], 'phone.heic')]);
  expect(next.files).toEqual(first.files); expect(next.notice).toContain('HEIC'); expect(next.notice).toContain('already');
});
