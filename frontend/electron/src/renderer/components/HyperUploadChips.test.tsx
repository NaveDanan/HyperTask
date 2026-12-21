// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { HyperBotUpload } from '@shared/HyperBotFiles';
import { HyperUploadChips } from './HyperUploadChips';

it('keeps each chip with its own file and drops a removed image preview', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let next = 0;
  const revoked: string[] = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:preview-' + ++next);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => { revoked.push(url); });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const image: HyperBotUpload = { name: 'header.png', data: new Uint8Array([1, 2, 3]) };
  const brief: HyperBotUpload = { name: 'brief.txt', data: new Uint8Array([4]) };
  const chips = () => [...host.querySelectorAll('.hyper-upload-chip')].map(chip => [chip.getAttribute('title'), chip.querySelector('img')?.getAttribute('src') ?? null]);
  try {
    await act(() => root.render(<HyperUploadChips files={[image, brief]} remove={vi.fn()} />));
    expect(chips()).toEqual([['header.png', 'blob:preview-1'], ['brief.txt', null]]);
    await act(() => root.render(<HyperUploadChips files={[brief]} remove={vi.fn()} />));
    expect(revoked).toEqual(['blob:preview-1']);
    expect(chips()).toEqual([['brief.txt', null]]);
  } finally { await act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});
