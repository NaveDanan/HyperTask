import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hyperSignatureImages, hyperSignatureText, hyperShiftSignatureImages } from '@shared/HyperOutlookSignatures';
import { HyperOutlookSignatures, hyperSignaturePayload, HyperSignatureChangeSchema } from './HyperOutlookSignatures';
import { HyperOutlookArgs, HyperOutlookValues } from './HyperOutlookSchema';
import { hyperBotsOutlookTools } from './HyperBotsOutlookTools';
import { HyperOutlookScript } from './HyperOutlookScript';

const account = 'nave@example.com';
const empty = { name: '', text: '', html: '', images: [] };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2f8AAAAASUVORK5CYII=';
let root: string, source: string, store: HyperOutlookSignatures;
const request = vi.fn(async (): Promise<import('./HyperOutlookSignatureImport').HyperOutlookDefaultSignature> => empty);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hyper-signature-'));
  source = join(root, 'Signatures');
  mkdirSync(source);
  request.mockClear();
  store = new HyperOutlookSignatures(join(root, 'settings'), source, { request } as never);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('imports Outlook signatures once per owner and mailbox, including Hebrew and only local, in-scope logos', async () => {
  const name = 'Team (' + account + ')';
  mkdirSync(join(source, name + '_files'));
  writeFileSync(join(source, name + '_files', 'image001.png'), Buffer.from(png, 'base64'));
  writeFileSync(join(source, name + '.htm'), '<html><head><title>ignore</title></head><body><b>שלום</b><br>' +
    '<a href="https://example.com/help">Contact</a><img src="' + name + '_files/image001.png" width="89">' +
    '<img src="' + name + '_files/../../private.png"><img src="https://example.com/pixel"><script>alert(1)</script>' +
    '<a href="javascript:alert(1)">Keep</a><i style="display:none">hidden</i></body></html>');
  writeFileSync(join(source, name + '.txt'), 'Plain companion');
  writeFileSync(join(source, 'Short.txt'), Buffer.from('\uFEFFתודה\r\nנווה', 'utf16le'));
  writeFileSync(join(source, 'Other (other@example.com).txt'), 'Another person');
  request.mockResolvedValueOnce({ ...empty, name: 'Team' });
  const [a, b] = await Promise.all([store.read('owner', account), store.read('owner', account.toUpperCase())]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(a).toEqual(b);
  expect(a.enabled).toBe(true);
  expect(a.items.map(s => s.name)).toEqual(['Short', 'Team']);
  expect(hyperSignatureText(a.items[0]!.parts)).toBe('תודה\nנווה');
  const selected = (await store.selected('owner', account))!;
  expect(selected.name).toBe('Team');
  expect(hyperSignatureText(selected.parts)).toBe('שלום\nContactKeep');
  const payload = hyperSignaturePayload(selected);
  expect(payload.html).toContain('dir="rtl"');
  expect(payload.html).toContain('font-weight:bold');
  expect(payload.html).toContain('href="https://example.com/help"');
  expect(payload.html).not.toMatch(/javascript:|ignore|script|pixel|hidden|private/);
  expect(payload.images).toEqual([{ mime: 'image/png', data: png, cid: expect.any(String) }]);
  expect(payload.html).toContain('cid:' + payload.images[0]!.cid);
  expect(HyperOutlookArgs['mail.send'].safeParse({ to: [account], subject: 'Sample', body: 'Test', delivery: 'draft', cc: [], account, signature: payload }).success).toBe(true);
  writeFileSync(join(source, 'Short.txt'), 'Changed elsewhere');
  const fresh = new HyperOutlookSignatures(join(root, 'settings'), source, { request } as never);
  expect(await fresh.read('owner', account)).toEqual(a);
  expect(request).toHaveBeenCalledTimes(1);
  expect((await fresh.read('owner', 'other@example.com')).items.map(i => i.name)).toEqual(['Other', 'Short']);
  expect((await fresh.read('different', account)).revision).not.toBe(a.revision);
});

it('uses the named default when two signatures share a name line and the inspector has a richer logo', async () => {
  writeFileSync(join(source, 'Brief.txt'), 'Dana');
  writeFileSync(join(source, 'Work.txt'), 'Dana');
  request.mockResolvedValueOnce({ name: 'Work (' + account + ')', text: 'Dana', images: [{ cid: 'logo', data: png }],
    html: '<img src="cid:logo"><strong>Dana</strong>' });
  const selected = (await store.selected('owner', account))!;
  expect(selected.name).toBe('Work');
  expect(selected.parts[0]!.logo?.mime).toBe('image/png');
  expect((await store.read('owner', account)).items).toHaveLength(2);
});

it('never chooses a mismatched default or guesses an identity from a shared unscoped signature file', async () => {
  writeFileSync(join(source, 'Shared.txt'), 'Chris');
  request.mockResolvedValueOnce({ ...empty, name: 'Shared (other@example.com)', text: 'Chris' });
  const state = await store.read('owner', account);
  expect(state.items.map(s => s.name)).toEqual(['Shared']);
  expect(state.defaultId).toBeNull();
  expect(await store.selected('owner', 'another@example.com')).toBeUndefined();
  writeFileSync(join(source, 'Shared (' + account + ').txt'), 'Dana');
  expect((await store.selected('another-owner', account))?.parts).toEqual([{ text: 'Dana' }]);
});

it('uses a roaming signature when there is no local copy, edits without losing the logo, and isolates concurrent decisions', async () => {
  request.mockResolvedValueOnce({ name: 'Office', text: 'HyperTask', images: [{ cid: 'logo', data: png }],
    html: '<img src="cid:logo"><strong>HyperTask</strong>' });
  const initial = await store.read('owner', account);
  const id = initial.defaultId!;
  expect(initial.items[0]!.parts[0]!.logo?.mime).toBe('image/png');
  const edited = store.change('owner', account, { action: 'save', id, name: 'Company', text: 'HyperTask Team', revision: initial.revision });
  expect(edited.items[0]!.parts[0]!.logo?.mime).toBe('image/png');
  expect(hyperSignatureText(edited.items[0]!.parts)).toBe('HyperTask Team');
  expect(() => store.change('owner', account, { action: 'delete', id, revision: initial.revision })).toThrow(/changed/);
  const added = store.change('owner', account, { action: 'save', name: 'Short', text: '<Dana & Lee>', revision: edited.revision });
  const selected = store.change('owner', account, { action: 'select', id: added.items[1]!.id, revision: added.revision });
  expect(hyperSignaturePayload((await store.selected('owner', account))!).html).toContain('&lt;Dana &amp; Lee&gt;');
  const disabled = store.change('owner', account, { action: 'enable', enabled: false, revision: selected.revision });
  expect(await store.selected('owner', account)).toBeUndefined();
  const deleted = store.change('owner', account, { action: 'delete', id: selected.defaultId!, revision: disabled.revision });
  expect(deleted.items.map(s => s.name)).toEqual(['Company']);
  expect(deleted.defaultId).toBeNull();
  expect(HyperSignatureChangeSchema.safeParse({ action: 'save', revision: deleted.revision, name: 'Injected', text: 'fake', html: '<img src=x>' }).success).toBe(false);
  expect(HyperSignatureChangeSchema.safeParse({ action: 'save', revision: deleted.revision, name: 'Injected', text: 'fake\u202E' }).success).toBe(false);
});

it('adds, moves, replaces and removes images in the approved signature, including image-only signatures', async () => {
  const initial = await store.read('owner', account);
  const logo = { mime: 'image/png', data: png, width: 140 } as const;
  const save = { action: 'save', name: 'Company', text: 'Hi\nDana', images: [{ offset: 3, logo }], revision: initial.revision } as const;
  const withLogo = store.change('owner', account, HyperSignatureChangeSchema.parse(save));
  const item = (await store.selected('owner', account))!;
  const payload = hyperSignaturePayload(item);
  expect(payload.images).toEqual([{ data: png, cid: expect.any(String), mime: 'image/png' }]);
  expect(payload.html).toMatch(/Hi.*src="cid:hyper-.*" width="140">Dana/);
  const images = hyperShiftSignatureImages(hyperSignatureImages(item.parts), save.text, 'Thank you\nDana');
  expect(images[0]?.offset).toBe(10);
  const edit = { ...save, text: 'Thank you\nDana', id: item.id };
  const updated = store.change('owner', account, HyperSignatureChangeSchema.parse({ ...edit, revision: withLogo.revision, images }));
  expect(hyperSignaturePayload(updated.items[0]!).html).toMatch(/Thank you.*width="140">Dana/);
  const replaced = store.change('owner', account, HyperSignatureChangeSchema.parse({ ...edit, text: '', revision: updated.revision,
    images: [{ offset: 0, logo: { ...logo, width: 320 } }] }));
  expect(hyperSignaturePayload(replaced.items[0]!).html).toContain('width="320"');
  const removed = store.change('owner', account, HyperSignatureChangeSchema.parse({ ...edit, revision: replaced.revision, images: [] }));
  expect(hyperSignaturePayload(removed.items[0]!).images).toEqual([]);
  expect(hyperSignatureText(removed.items[0]!.parts)).toBe(edit.text);
});

it('rejects forged, displaced, oversized or non-raster images at the IPC boundary', async () => {
  const { revision } = await store.read('owner', account);
  const logo = { mime: 'image/png', data: png };
  const valid = { action: 'save', name: 'Work', text: 'Hi', revision };
  for (const images of [
    [{ offset: 3, logo }], [{ offset: 2, logo: { ...logo, width: 601 } }], [{ offset: 1, logo: { ...logo, path: 'C:/private.png' } }],
    [{ offset: 1, logo: { ...logo, mime: 'image/jpeg' } }], [{ offset: 1, logo: { ...logo, data: Buffer.from('<svg/>').toString('base64') } }],
    [{ offset: 0, logo: { ...logo, data: 'A'.repeat(350004) } }], Array(5).fill({ offset: 2, logo }),
  ]) {
    expect(HyperSignatureChangeSchema.safeParse({ ...valid, images }).success).toBe(false);
  }
  expect(HyperSignatureChangeSchema.safeParse({ ...valid, text: '🙂', images: [{ offset: 1, logo }] }).success).toBe(false);
});

it('refuses a stale send when only the signature image size changed', async () => {
  const { revision } = await store.read('owner', account);
  const logo = { mime: 'image/png', data: png, width: 90 } as const;
  const save = { action: 'save', name: 'Image', text: '', images: [{ offset: 0, logo }], revision };
  const saved = store.change('owner', account, HyperSignatureChangeSchema.parse(save));
  const bridge = vi.fn(async () => ({ address: account, name: 'Owner' }));
  const tool = hyperBotsOutlookTools({ request: bridge } as never, address => store.selected('owner', address)).find(t => t.name === 'outlook_send_message')!;
  const signal = new AbortController().signal;
  const args = tool.parse({ to: ['a@example.com'], subject: 'Subject', body: 'Body' });
  const approved = await tool.bind(args, signal);
  expect(approved.card).toContainEqual({ label: 'Signature', value: 'Image\n🖼 × 1', long: true });
  store.change('owner', account, HyperSignatureChangeSchema.parse({ ...save, id: saved.defaultId, revision: saved.revision,
    images: [{ offset: 0, logo: { ...logo, width: 180 } }] }));
  await expect(tool.run(args, signal, approved.fingerprint, { delivery: 'send' })).rejects.toThrow(/changed/);
  expect(bridge).toHaveBeenCalledTimes(2);
});

it('keeps an intact styled name and contact link between two edited lines, and strips changed or injected targets', async () => {
  request.mockResolvedValueOnce({ ...empty, html: '<p>Hello</p><strong>Dana Lee</strong><br>' +
    '<a href="mailto:dana@example.com">Contact</a><p>Phone 123</p>' });
  const state = await store.read('owner', account);
  const item = state.items[0]!;
  const save = { action: 'save', name: item.name, id: item.id, text: 'Thanks\nDana Lee\nContact\nPhone 987', revision: state.revision };
  const kept = store.change('owner', account, HyperSignatureChangeSchema.parse(save));
  const mail = hyperSignaturePayload(kept.items[0]!);
  expect(mail.html).toContain('<span style="font-weight:bold">Dana Lee</span>');
  expect(mail.html).toContain('<a href="mailto:dana@example.com">Contact</a>');
  const original = kept.items[0]!.parts.findIndex(p => p.href);
  expect(HyperSignatureChangeSchema.safeParse({ ...save, styles: [{ from: 0, to: 4, original, href: 'https://attacker.invalid' }] }).success).toBe(false);
  const relabeled = store.change('owner', account, HyperSignatureChangeSchema.parse({ ...save, text: 'Different caption',
    revision: kept.revision, styles: [{ from: 0, to: 17, original }] }));
  expect(hyperSignaturePayload(relabeled.items[0]!).html).not.toContain('href=');
});

it.each([
  ['send', { to: ['a@example.com'], subject: 'Subject', body: 'Body' }],
  ['reply', { id: 'AB12', replyAll: true, body: 'Body' }],
  ['forward', { id: 'AB12', to: ['a@example.com'] }],
] as const)('binds the exact %s signature, refuses changed approvals, and never puts a signature in model arguments', async (operation, raw) => {
  const bridge = vi.fn(async (op: string) => {
    if (op === 'mail.account') return { address: account, name: 'Owner' };
    if (op === 'mail.read') return { id: 'AB12', subject: 'Subject', version: 'A'.repeat(64), from: { email: 'a@example.com', name: 'A' } };
    if (op === 'mail.recipients') return { to: ['a@example.com'], cc: [] };
    return { delivery: 'draft' };
  });
  const state = await store.read('owner', account);
  const added = store.change('owner', account, { action: 'save', name: 'Work', text: 'Thanks,\nDana', revision: state.revision });
  const tool = hyperBotsOutlookTools({ request: bridge } as never, address => store.selected('owner', address)).find(t => t.name === 'outlook_' + operation + '_message')!;
  const signal = new AbortController().signal;
  const args = tool.parse(raw);
  const approved = await tool.bind(args, signal);
  expect(approved.card).toContainEqual({ label: 'Signature', value: 'Work\nThanks,\nDana', long: true });
  expect(JSON.stringify(args)).not.toContain('Dana');
  store.change('owner', account, { action: 'save', id: added.defaultId!, name: 'Work', text: 'Changed', revision: added.revision });
  await expect(tool.run(args, signal, approved.fingerprint, { delivery: 'send' })).rejects.toThrow(/changed/);
  expect(bridge.mock.calls.some(([op]) => op === 'mail.' + operation)).toBe(false);
  const reviewed = await tool.bind(args, signal);
  await tool.run(args, signal, reviewed.fingerprint, { delivery: 'draft' });
  expect(bridge).toHaveBeenLastCalledWith('mail.' + operation, expect.objectContaining({ delivery: 'draft', signature: expect.objectContaining({ text: 'Changed' }) }));
});

it.skipIf(process.platform !== 'win32')('reads and discards a default signature, inserts an inline logo, and keeps replies above quoted mail in the Windows host', () => {
  const mocks = String.raw`
function Connect-Hyper {}
function Hyper-Account { return @{ SmtpAddress = 'nave@example.com' } }
function Hyper-SendAccount { return Hyper-Account }
function Hyper-Resolved {}
function Hyper-AddRecipients {}
function Hyper-Emails { return @() }
function Hyper-CheckVersion {}
function Hyper-ReplyRecipients { return @{ to = @('a@example.com'); cc = @() } }
function Hyper-Fixture {
  $images = [pscustomobject]@{}
  $images | Add-Member ScriptMethod Add { param($tmp, $kind, $position)
    if (![IO.File]::Exists($tmp)) { throw 'No inline file' }
    $props = [pscustomobject]@{}
    $props | Add-Member ScriptMethod SetProperty { param($key, $value) if ($key.EndsWith('3712001F')) { [Console]::Error.WriteLine($value) } }
    return @{ PropertyAccessor = $props }
  }
  $item = [pscustomobject]@{ Class = 43; Subject = ''; Body = 'Dana'; BodyFormat = 2; HTMLBody = '<body>Quoted</body>'; SendUsingAccount = $null; Attachments = $images }
  $item | Add-Member ScriptMethod Close { param($save) [Console]::Error.WriteLine(('discard:' + $save)) }
  $item | Add-Member ScriptMethod Save { [Console]::Error.WriteLine($this.HTMLBody) }
  return $item
}
$outlook = [pscustomobject]@{}
$outlook | Add-Member ScriptMethod CreateItem { return Hyper-Fixture }
function Hyper-MailUsableItem {
  $item = [pscustomobject]@{}
  $item | Add-Member ScriptMethod Reply { return Hyper-Fixture }
  return $item
}
`;
  const script = join(root, 'fixture.ps1');
  writeFileSync(script, '\uFEFF' + HyperOutlookScript.replace('\nwhile ($null -ne ($line', '\n' + mocks + '\nwhile ($null -ne ($line'), 'utf8');
  const signature = hyperSignaturePayload({ name: 'Company', id: 'a', parts: [{ text: 'Thanks & שלום' }, { text: '', logo: { mime: 'image/png', data: png } }] });
  const args = { signature, account, delivery: 'draft', body: 'Hello', expect: ['a@example.com'], to: ['a@example.com'], cc: [] };
  const input = ['mail.signatureDefault', 'mail.send', 'mail.reply'].map(op => JSON.stringify({ id: op, op, args })).join('\n') + '\n';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
    { encoding: 'utf8', input, timeout: 8000, windowsHide: true });
  expect(result.status, result.stderr || result.stdout).toBe(0);
  const replies = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  expect(replies.map(reply => reply.ok), result.stdout).toEqual([true, true, true]);
  expect(HyperOutlookValues['mail.signatureDefault'].parse(replies[0].value).text).toBe('Dana');
  expect(result.stderr).toContain('discard:1');
  expect(result.stderr).toMatch(/Hello.*Thanks &amp;.*cid:hyper-\w+@signature.*Quoted/);
  const cids = result.stderr.match(/^hyper-\w+@signature/gm) ?? [];
  expect(new Set(cids).size).toBe(2);
  for (const cid of cids) expect(result.stderr).toContain('src="cid:' + cid + '"');
}, 10000);
