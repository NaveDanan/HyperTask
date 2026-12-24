// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => vi.fn());
vi.mock('../HyperTheatreOverlayStore', () => ({ hyperToast: toast }));
const { hyperRequest } = await import('./HyperAppSdkInternet');

const invoke = vi.fn();
beforeEach(() => { toast.mockReset(); invoke.mockReset(); (window as unknown as { hyper: unknown }).hyper = { invoke }; });
afterEach(() => { delete (window as unknown as { hyper?: unknown }).hyper; });
const failing = (code: string) => Object.assign(new Error(code), { code });

it('sends GET by default and parses a JSON answer', async () => {
  invoke.mockResolvedValue({ ok: true, status: 200, type: 'application/json', text: '{"a":1}' });
  expect(await hyperRequest('https://api.example.org/x')).toEqual({ ok: true, status: 200, type: 'application/json', text: '{"a":1}', json: { a: 1 } });
  expect(invoke).toHaveBeenCalledWith('net.fetch', { url: 'https://api.example.org/x', method: 'GET' }, undefined);
});

it('sends an object body as JSON over POST and keeps given headers', async () => {
  invoke.mockResolvedValue({ ok: false, status: 404, type: 'text/plain', text: 'nope' });
  const signal = new AbortController().signal;
  expect(await hyperRequest(new URL('https://api.example.org/y'), { body: { q: 'ש' }, headers: [['Authorization', 'Bearer t']], signal }))
    .toEqual({ ok: false, status: 404, type: 'text/plain', text: 'nope', json: null });
  expect(invoke).toHaveBeenCalledWith('net.fetch', {
    url: 'https://api.example.org/y', method: 'POST', body: '{"q":"ש"}', headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
  }, { signal });
});

it('resolves null with a message when refused or failed, and quietly when stopped or in the rehearsal', async () => {
  for (const code of ['blocked', 'unreachable', 'budget', 'denied', 'notInPreview', 'somethingNew']) {
    invoke.mockRejectedValueOnce(failing(code));
    expect(await hyperRequest('https://api.example.org/'), code).toBeNull();
  }
  expect(toast).toHaveBeenCalledTimes(6);
  toast.mockReset();
  invoke.mockRejectedValueOnce(failing('cancelled'));
  expect(await hyperRequest('https://api.example.org/')).toBeNull();
  invoke.mockResolvedValueOnce(null);
  expect(await hyperRequest('https://api.example.org/')).toBeNull();
  expect(toast).not.toHaveBeenCalled();
  expect(await hyperRequest('not a url')).toBeNull();
  expect(toast).toHaveBeenCalledTimes(1);
});
