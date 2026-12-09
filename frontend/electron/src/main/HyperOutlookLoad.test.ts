import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { HyperOutlookValues } from './HyperOutlookSchema';
import { HyperOutlookScript } from './HyperOutlookScript';

// COM-shaped calendar: three moved occurrences of one series (A1) and one meeting the owner organizes. Counters record
// how often the host reached into "Outlook": exception reads, meeting details, identity reads, its pauses, and change
// marker reads.
const calendarMock = String.raw`
$script:fixtureExceptionReads = 0; $script:fixtureDetails = 0; $script:fixtureIdentity = 0; $script:fixtureSleeps = 0; $script:fixtureMarkReads = 0
function Start-Sleep { $script:fixtureSleeps++ }
# Every pause check finds the request already past its work slice.
$HyperYield = [pscustomobject]@{ ElapsedMilliseconds = 100 }; $HyperYield | Add-Member ScriptMethod Restart {}
function Hyper-ComGet($object, $name) { if ($name -eq 'CurrentUser') { $script:fixtureIdentity++ }; return $object.$name }
function Hyper-Map($item) { $script:fixtureDetails++; return @{ lastModified = '2026-11-01T00:00:00.0000000Z'; body = ''; organizer = 'Owner'; joinUrl = $null; attendees = @() } }
$fixtureModified = [datetime]::SpecifyKind([datetime]'2026-11-01', 'Utc')
$fixtureRows = @(for ($i = 0; $i -lt 4; $i++) {
  $start = [datetime]::SpecifyKind(([datetime]'2026-11-29 07:00').AddDays($i), 'Utc')
  $row = [pscustomobject]@{ Start = $start; End = $start.AddHours(1); EntryID = $(if ($i -lt 3) { 'A1' } else { 'B1' }); AllDayEvent = $false
    RecurrenceState = $(if ($i -lt 3) { 3 } else { 0 }); Subject = 'Item ' + $i; Sensitivity = 0; BusyStatus = 2; ResponseStatus = 1
    MeetingStatus = $(if ($i -lt 3) { 0 } else { 1 }); Recipients = @{ Count = 0 }; Categories = ''; LastModificationTime = $fixtureModified
    IsRecurring = ($i -lt 3); GlobalAppointmentID = $(if ($i -lt 3) { 'G1' } else { '' }) }
  $row | Add-Member ScriptMethod GetOrganizer { throw 'none' }
  $row
})
function New-HyperTestPattern {
  $exceptions = [pscustomobject]@{ Count = 3 }
  $exceptions | Add-Member ScriptMethod Item { param($i)
    $script:fixtureExceptionReads++
    return @{ Deleted = $false; AppointmentItem = $fixtureRows[$i - 1]; OriginalDate = ([datetime]'2026-11-20').AddDays($i) } }
  return @{ StartTime = [datetime]'2026-11-01 09:00'; Exceptions = $exceptions }
}
foreach ($row in $fixtureRows[0..2]) { $row | Add-Member ScriptMethod GetRecurrencePattern { New-HyperTestPattern } }
$fixtureItems = [pscustomobject]@{ IncludeRecurrences = $false }
$fixtureItems | Add-Member ScriptMethod Sort { param($key) }
$fixtureItems | Add-Member ScriptMethod Restrict { param($filter) return $fixtureRows }
$fixtureTable = [pscustomobject]@{ Columns = [pscustomobject]@{} }
$fixtureTable.Columns | Add-Member ScriptMethod RemoveAll {}
$fixtureTable.Columns | Add-Member ScriptMethod Add { param($name) }
$fixtureTable | Add-Member ScriptMethod Sort { param($name, $descending) }
$fixtureTable | Add-Member ScriptMethod GetRowCount { 4 }
# Request ids steer the fixture: 'denied*' fails the table read with MAPI_E_NOT_FOUND, 'restored*' brings an item back under
# a new entry id, 'older*' saves an older item again under the same newest time, 'noprops*' fails the folder's change
# markers and 'nomarks*' finds none, 'added*' adds an account.
$fixtureTable | Add-Member ScriptMethod GetArray { param($max)
  $rows = New-Object 'object[,]' 4, 2
  for ($i = 0; $i -lt 4; $i++) { $rows[$i, 0] = 'E' + $i; $rows[$i, 1] = $fixtureModified.AddDays(-$i) }
  if ([string]$request.id -like 'restored*') { $rows[3, 0] = 'E9' }
  if ([string]$request.id -like 'older*') { $rows[2, 1] = $fixtureModified.AddDays(-1) }
  return ,$rows }
$fixtureCalendar = [pscustomobject]@{ StoreID = 'AA'; Items = $fixtureItems }
$fixtureCalendar | Add-Member ScriptMethod GetTable { if ([string]$request.id -like 'denied*') { throw [Runtime.InteropServices.COMException]::new('MAPI_E_NOT_FOUND', -2147221233) }; $fixtureTable }
$fixtureProps = [pscustomobject]@{}
$fixtureProps | Add-Member ScriptMethod GetProperties { param($names)
  $script:fixtureMarkReads++
  if ([string]$request.id -like 'noprops*') { throw 'Property unavailable' }
  if ([string]$request.id -like 'nomarks*') { return @(-2147221233, -2147221233) }
  return @([datetime]::SpecifyKind([datetime]'2026-11-02', 'Utc'), 7) }
$fixtureCalendar | Add-Member NoteProperty PropertyAccessor $fixtureProps
$fixtureAccount = @{ SmtpAddress = 'owner@example.invalid' }; $script:fixtureAccountCount = 1
$fixtureAccounts = [pscustomobject]@{}; $fixtureAccounts | Add-Member ScriptMethod Item { param($i) $fixtureAccount }
$fixtureAccounts | Add-Member ScriptProperty Count { $script:fixtureAccountCount }
function Connect-Hyper {
  if ([string]$request.id -like 'added*') { $script:fixtureAccountCount = 2 }
  $script:ns = @{ DefaultStore = @{ StoreID = 'AA' }; Accounts = $fixtureAccounts; CurrentUser = @{ Name = 'Owner' } }; $script:calendar = $fixtureCalendar
}
`;
function run(steps: { op: string; args?: unknown; background?: boolean; pauseMs?: number; urgent?: string; id?: string }[], failures = 0) {
  const folder = mkdtempSync(join(tmpdir(), 'HyperTask-Outlook-load-'));
  try {
    const script = join(folder, 'fixture.ps1');
    const counters = String.raw`[Console]::Error.WriteLine(('counts ' + $script:fixtureExceptionReads + ' ' + $script:fixtureDetails + ' ' + $script:fixtureIdentity + ' ' + $script:fixtureSleeps + ' ' + $script:fixtureMarkReads))`;
    writeFileSync(script, '﻿' + HyperOutlookScript.replace('\nwhile ($null -ne ($line', '\n' + calendarMock + '\nwhile ($null -ne ($line')
      .replace(/\[Console\]::Out\.WriteLine\(\(ConvertTo-Json -InputObject \$reply -Depth 10 -Compress\)\)/, m => m + '\n  ' + counters), 'utf8');
    const input = steps.map((step, i) => JSON.stringify({ id: String(i), ...step })).join('\n') + '\n';
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { encoding: 'utf8', input, timeout: 15000, windowsHide: true });
    expect(result.status, result.stderr).toBe(0);
    const replies = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    expect(replies.filter(r => !r.ok), result.stdout).toHaveLength(failures);
    // Counters after each reply: exception reads, meeting details, identity reads, pauses, change marker reads.
    const counts = result.stderr.split(/\r?\n/).filter(l => l.startsWith('counts ')).map(l => l.slice(7).split(' ').map(Number));
    return { replies, counts,
      values: replies.map((r, i) => r.ok ? HyperOutlookValues[steps[i]!.op as keyof typeof HyperOutlookValues].parse(r.value) as any : undefined) };
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
const span = { storeId: 'AA', start: '2026-11-28T00:00:00Z', end: '2026-12-05T00:00:00Z', markers: true };

it.skipIf(process.platform !== 'win32')('PowerShell reads a series’ exceptions once per scan, leaves meeting details out on request and pauses only background scans', () => {
  const { values, counts } = run([
    { op: 'hub.calendar', args: { ...span, details: false }, background: true, pauseMs: 20_000 },
    { op: 'hub.calendar', args: span },
  ]);
  for (const page of values) {
    expect(page.events.map((e: { entryId: string }) => e.entryId)).toEqual(['A1', 'A1', 'A1', 'B1']);
    // Each moved occurrence keeps its own original start: the exception's original day at the series' start time.
    expect(page.events.slice(0, 3).map((e: { originalStart: string }) => new Date(e.originalStart).getDate())).toEqual([21, 22, 23]);
  }
  expect(values[0].events[3]).not.toHaveProperty('details');
  expect(values[1].events[3].details).toMatchObject({ organizer: 'Owner' });
  // [exception reads, meeting details, identity reads, pauses, marker reads] after each request: three exceptions read once per scan,
  // details only when asked, and a pause per item only for the background request.
  expect(counts).toEqual([[3, 0, 0, 4, 0], [6, 1, 0, 4, 0]]);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell stops pausing a background scan at its pause budget, or once the owner\'s request waits behind it', () => {
  const folder = mkdtempSync(join(tmpdir(), 'HyperTask-Outlook-urgent-'));
  try {
    const urgent = join(folder, 'bridge.urgent'), page = { op: 'hub.calendar', args: { ...span, details: false }, background: true };
    writeFileSync(urgent, '');
    const { counts } = run([
      // 80 ms of pauses in all: two 40 ms pauses, then the scan runs on without them.
      { ...page, pauseMs: 80 },
      // The bridge's urgent file exists: no pause at all.
      { ...page, pauseMs: 20_000, urgent },
      { ...page, pauseMs: 20_000, urgent: join(folder, 'missing.urgent') },
    ]);
    expect(counts.map(c => c[3])).toEqual([2, 2, 6]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell reads the profile identity once per Outlook process and account count, and reports a calendar change token', () => {
  // .NET ticks of a UTC time; the token digests "entry id|ticks;" for every row, newest first.
  const ticks = (ms: number) => String((BigInt(ms) + 62_135_596_800_000n) * 10_000n);
  const digest = (rows: [string, number][]) => createHash('sha1').update(rows.map(([id, ms]) => id + '|' + ticks(ms) + ';').join('')).digest('hex').toUpperCase();
  const rows = [0, 1, 2, 3].map(i => ['E' + i, Date.UTC(2026, 10, 1 - i)] as [string, number]);
  const marks = '|' + ticks(Date.UTC(2026, 10, 2)) + '|7';
  const { values, counts } = run([{ op: 'status' }, { op: 'status' }, { op: 'hub.calendarToken' }, { op: 'hub.calendarToken', args: { storeId: 'AA' } },
    { op: 'hub.calendarToken', id: 'noprops' }, { op: 'hub.calendarToken', id: 'restored' }, { op: 'hub.calendarToken', id: 'older' },
    { op: 'status', id: 'added' }, { op: 'status' }]);
  expect(values[0]).toEqual({ available: true, userName: 'Owner', email: 'owner@example.invalid' });
  expect(values[1]).toEqual(values[0]);
  // The identity is read again once an account is added to the running Outlook, then kept again.
  expect(counts.map(c => c[2])).toEqual([1, 1, 1, 1, 1, 1, 1, 2, 2]);
  // Item count, the digest of every row, and the folder's last commit time and deleted count.
  expect(values[2]).toEqual({ storeId: 'AA', token: '4|' + digest(rows) + marks });
  expect(values[3]).toEqual(values[2]);
  // A failed marker read keeps the table token.
  expect(values[4]).toEqual({ storeId: 'AA', token: '4|' + digest(rows) });
  // What the newest time alone misses: an older item restored under a new entry id, or saved again below the newest time.
  expect(values[5].token).toBe('4|' + digest(rows.map(([id, ms], i) => [i === 3 ? 'E9' : id, ms])) + marks);
  expect(values[6].token).toBe('4|' + digest(rows.map(([id, ms], i) => [id, i === 2 ? Date.UTC(2026, 9, 31) : ms])) + marks);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell stops asking for change markers a calendar folder does not have, until Outlook is attached again', () => {
  const { values, counts } = run([{ op: 'hub.calendarToken', id: 'nomarks' }, { op: 'hub.calendarToken' }, { op: 'hub.calendarToken' }]);
  expect(counts.map(c => c[4])).toEqual([1, 1, 1]);
  expect(values[0].token).toMatch(/^4\|[0-9A-F]{40}$/);
  expect(values.map(v => v.token)).toEqual([values[0].token, values[0].token, values[0].token]);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell reports a calendar token read Outlook refuses as lost occurrence access', () => {
  const { replies } = run([{ op: 'hub.calendarToken', id: 'denied', args: { storeId: 'AA' } }, { op: 'hub.calendarToken' }], 1);
  expect(replies[0]).toMatchObject({ ok: false, message: 'Occurrence access lost.' });
  expect(replies[1]).toMatchObject({ ok: true });
}, 30000);
