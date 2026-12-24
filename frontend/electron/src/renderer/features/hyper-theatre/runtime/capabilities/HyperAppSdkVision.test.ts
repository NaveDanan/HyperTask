// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => vi.fn());
vi.mock('../HyperTheatreOverlayStore', () => ({ hyperToast: toast }));
const { hyperRemoveBackground } = await import('./HyperAppSdkVision');

const invoke = vi.fn();
beforeEach(() => { toast.mockReset(); invoke.mockReset(); (window as unknown as { hyper: unknown }).hyper = { invoke }; });
afterEach(() => { delete (window as unknown as { hyper?: unknown }).hyper; });
const failing = (code: string) => Object.assign(new Error(code), { code });
const image = () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });

it('sends the image and returns the cut-out', async () => {
  const cut = new Blob(['png'], { type: 'image/png' });
  invoke.mockResolvedValue({ data: cut });
  const source = image();
  expect(await hyperRemoveBackground(source)).toBe(cut);
  expect(invoke).toHaveBeenCalledWith('vision.cutout', { data: source }, undefined);
  expect(toast).not.toHaveBeenCalled();
});

it('rejects quietly when stopped or when the card was closed', async () => {
  for (const code of ['cancelled', 'dismissed']) {
    invoke.mockRejectedValueOnce(failing(code));
    await expect(hyperRemoveBackground(image())).rejects.toMatchObject({ code });
  }
  expect(toast).not.toHaveBeenCalled();
});

it('says why for other failures, then rejects', async () => {
  for (const code of ['modelDownloadFailed', 'imageTooLarge', 'unsupportedImage', 'denied', 'somethingNew']) {
    invoke.mockRejectedValueOnce(failing(code));
    await expect(hyperRemoveBackground(image())).rejects.toMatchObject({ code });
  }
  expect(toast).toHaveBeenCalledTimes(5);
  invoke.mockResolvedValueOnce({ data: 'not a blob' });
  await expect(hyperRemoveBackground(image())).rejects.toMatchObject({ code: 'failed' });
  expect(toast).toHaveBeenCalledTimes(6);
});

it('keeps the code of a file that could not be read, and calls anything else not an image', async () => {
  invoke.mockResolvedValueOnce({ data: null });
  await expect(hyperRemoveBackground({ id: 'gone', name: 'cat.png', attached: false })).rejects.toMatchObject({ code: 'notFound' });
  await expect(hyperRemoveBackground(42)).rejects.toMatchObject({ code: 'unsupportedImage' });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith('library.get', { id: 'gone' }, undefined);
});
