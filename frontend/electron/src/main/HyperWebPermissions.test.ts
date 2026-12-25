import { expect, it, vi } from 'vitest';
import type { Session, WebContents } from 'electron';
import { registerHyperWebPermissions } from './HyperWebPermissions';

// Shapes recorded from Electron 44 for a notification request in the main window and in a
// sandboxed app frame inside it.
const mainFrame = { embeddingOrigin: 'file:///', isMainFrame: true, requestingUrl: 'file:///C:/HyperTask/out/renderer/index.html' };
const appFrame = { embeddingOrigin: 'file:///', isMainFrame: false, requestingUrl: 'hyper-app://sandbox/a141f97b-0a5f-48e2-ac30-cab028831909' };

function setup(clipboardOwned = false) {
  const trusted = {} as WebContents, other = {} as WebContents;
  let check: (...args: any[]) => boolean = () => true, request: (...args: any[]) => void = () => {};
  const session = { setPermissionCheckHandler: vi.fn(fn => { check = fn; }), setPermissionRequestHandler: vi.fn(fn => { request = fn; }) } as unknown as Session;
  registerHyperWebPermissions(session, { isTrusted: contents => contents === trusted, clipboardOwned: () => clipboardOwned });
  const asked = (contents: WebContents, permission: string, details: object) => {
    const callback = vi.fn(); request(contents, permission, callback, details); return callback.mock.calls[0][0] as boolean;
  };
  return { trusted, other, check, asked };
}

it('grants trusted permissions to the HyperTask window but not to an app frame inside it', () => {
  const { trusted, other, check, asked } = setup();
  for (const permission of ['notifications', 'media', 'fullscreen', 'clipboard-sanitized-write', 'clipboard-read']) {
    expect(check(trusted, permission, 'file:///', mainFrame), permission).toBe(true);
    expect(asked(trusted, permission, mainFrame), permission).toBe(true);
    expect(check(trusted, permission, '', appFrame), permission).toBe(false);
    expect(asked(trusted, permission, appFrame), permission).toBe(false);
  }
  // The opaque origin of a sandboxed frame is reported as "null".
  expect(check(trusted, 'notifications', 'null', { isMainFrame: false })).toBe(false);
  expect(check(trusted, 'notifications', 'hyper-app://sandbox', { isMainFrame: false })).toBe(false);
  expect(check(other, 'notifications', 'file:///', mainFrame)).toBe(false);
  expect(asked(other, 'notifications', mainFrame)).toBe(false);
  expect(check(trusted, 'geolocation', 'file:///', mainFrame)).toBe(false);
  expect(check(null, 'notifications', 'file:///', mainFrame)).toBe(false);
});

it('refuses every web permission to any subframe, such as a srcdoc child of a preview page', () => {
  const { trusted, check, asked } = setup();
  const srcdoc = { embeddingOrigin: 'file:///', isMainFrame: false, requestingUrl: 'about:srcdoc' };
  for (const permission of ['notifications', 'media', 'fullscreen', 'clipboard-sanitized-write', 'clipboard-read']) {
    expect(check(trusted, permission, '', srcdoc), permission).toBe(false);
    expect(asked(trusted, permission, srcdoc), permission).toBe(false);
    expect(check(trusted, permission, 'file:///', { isMainFrame: false, requestingUrl: 'file:///C:/HyperTask/out/renderer/index.html' }), permission).toBe(false);
  }
});

it('still refuses clipboard reads while the Hyper-Bot vault owns the clipboard', () => {
  const { trusted, check, asked } = setup(true);
  expect(check(trusted, 'clipboard-read', 'file:///', mainFrame)).toBe(false);
  expect(asked(trusted, 'clipboard-read', mainFrame)).toBe(false);
  expect(check(trusted, 'clipboard-sanitized-write', 'file:///', mainFrame)).toBe(true);
});
