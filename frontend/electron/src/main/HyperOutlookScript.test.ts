import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { HyperOutlookValues } from './HyperOutlookSchema';
import { HyperOutlookScript } from './HyperOutlookScript';

/**
 * A mail item's PropertyAccessor: other MAPI properties from Props (by schema name), and its Keywords (its exact
 * category labels) as Outlook keeps them, here the Categories text split on the list separator Outlook joins with
 * ($fixtureSeparator). An item without categories has no Keywords (MAPI_E_NOT_FOUND). Mode 'broken' fails every read.
 */
const keywordsMock = String.raw`
function Add-HyperTestKeywords($mail, [string]$mode = 'keywords', $props = @{}) {
  $accessor = [pscustomobject]@{ Mail = $mail; Mode = $mode; Props = $props }
  $accessor | Add-Member ScriptMethod GetProperty {
    param($name)
    if ($this.Mode -eq 'broken') { throw 'Outlook could not read the property.' }
    if ($this.Props.ContainsKey($name)) { return $this.Props[$name] }
    if ($name -notlike '*/Keywords') { throw (New-Object Runtime.InteropServices.COMException('The property is unknown or cannot be found.', -2147221233)) }
    $labels = @(([string]$this.Mail.Categories).Split([string[]]@($script:fixtureSeparator + ' '), [StringSplitOptions]::RemoveEmptyEntries))
    if (!$labels.Count) { throw (New-Object Runtime.InteropServices.COMException('The property is unknown or cannot be found.', -2147221233)) }
    Write-Output -NoEnumerate ([string[]]$labels)
  }
  $mail | Add-Member -Force NoteProperty PropertyAccessor $accessor
}
`;

const addressListFixture = String.raw`
$ErrorActionPreference = 'Stop'
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:HYPER_TEST_OUTLOOK_SCRIPT, [ref]$null, [ref]$errors)
if ($errors) { throw ($errors | Out-String) }
$required = @('Hyper-ValidEmail', 'Hyper-ClipField', 'Hyper-AddPerson', 'Hyper-QueryMatches', 'Hyper-AnyQueryMatches', 'Hyper-RecentMatchingMail', 'Hyper-AddRecentMailPeople', 'Hyper-OutlookRecentPeople', 'Hyper-OutlookPeople')
$functions = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in $required }, $false)
. ([scriptblock]::Create(($functions.Extent.Text -join [Environment]::NewLine)))

function Connect-Hyper {}
function Hyper-EntryPerson($entry) {
  return @{ name = $entry.Name; email = $entry.Address; source = 'outlook' }
}
function New-HyperTestEntries([object[]]$rows, [bool]$indexedPartial) {
  $entries = [pscustomobject]@{ Count = $rows.Count; Rows = $rows; IndexedPartial = $indexedPartial }
  $entries | Add-Member ScriptMethod Item {
    param($key)
    if ($key -is [string]) {
      if ($this.IndexedPartial) { return $this.Rows[0] }
      throw 'String lookup unavailable'
    }
    return $this.Rows[$key-1]
  }
  return $entries
}
$ns = [pscustomobject]@{ AddressLists = $null }
$ns | Add-Member ScriptMethod GetDefaultFolder { throw 'No local folders' }
$ns | Add-Member ScriptMethod CreateRecipient { throw 'Ambiguous name' }

$partial = @(1..415 | ForEach-Object { [pscustomobject]@{ Name = "Miller $_"; Address = "match$_@example.com" } })
foreach ($case in @(@{ Rows = 400; Limit = 10 }, @{ Rows = 401; Limit = 10 }, @{ Rows = 1; Limit = 1; IndexedPartial = $true })) {
  $exact = @([pscustomobject]@{ Name = 'Miller'; Address = 'exact@example.com' })
  for ($i = 1; $i -lt $case.Rows; $i++) {
    $exact += [pscustomobject]@{ Name = "Unrelated $i"; Address = "other$i@example.com" }
  }
  $ns.AddressLists = [pscustomobject]@{ Count = 2; Items = @(
    [pscustomobject]@{ AddressEntries = (New-HyperTestEntries $partial ([bool]$case.IndexedPartial)) }
    [pscustomobject]@{ AddressEntries = (New-HyperTestEntries $exact $false) }
  ) }
  $ns.AddressLists | Add-Member ScriptMethod Item { param($key) $this.Items[$key-1] }
  $actual = @(Hyper-OutlookPeople 'Miller' $case.Limit $false)
  if ($actual.Count -ne $case.Limit -or $actual[0].email -ne 'exact@example.com') {
    throw "List with $($case.Rows) entries returned $($actual.email -join ',')"
  }
}
$HyperPeopleProgressId = 'batch'
$stages = [Collections.Generic.List[string]]::new()
$batchAddressLists = $ns.AddressLists
$ns | Add-Member -Force ScriptProperty AddressLists {
  $stages.Add('AddressLists')
  return $batchAddressLists
}
$HyperMailClasses = @(43)
function Hyper-Sender($item) {
  $stages.Add("Sender:$($item.id)")
  return @{ name = 'Inbox Miller'; email = 'inbox@example.com' }
}
function Hyper-MailRecipients($item, [int[]]$types) {
  $stages.Add("Recipients:$($item.id)")
  return @{ list = @(@{ name = 'Sent Miller'; email = 'sent@example.com' }) }
}
$ns | Add-Member -Force ScriptMethod GetDefaultFolder {
  param($id)
  $stages.Add("Folder:$id")
  if ($id -eq 10) { throw 'No local contacts' }
  $folder = [pscustomobject]@{ FolderId = $id; StoreID = 'AA' }
  $folder | Add-Member ScriptMethod GetTable {
    $columns = [pscustomobject]@{}
    $columns | Add-Member ScriptMethod RemoveAll {}
    $columns | Add-Member ScriptMethod Add { param($name) }
    $table = [pscustomobject]@{ FolderId = $this.FolderId; Columns = $columns; EndOfTable = $false }
    $table | Add-Member ScriptMethod Sort { param($property, $descending) }
    $table | Add-Member ScriptMethod GetArray {
      param($limit)
      $stages.Add("Headers:$($this.FolderId):$limit")
      $rows = [object[,]]::new(2, 5)
      $rows[0,0] = 'unrelated'; $rows[0,1] = 'Other Person'
      $rows[1,0] = [string]$this.FolderId
      if ($this.FolderId -eq 6) { $rows[1,1] = 'Inbox Miller' }
      else { $rows[1,3] = 'Sent Miller' }
      Write-Output -NoEnumerate $rows
    }
    return $table
  }
  return $folder
}
$ns | Add-Member ScriptMethod GetItemFromID {
  param($id, $store)
  $stages.Add("Open:$id")
  return @{ id = $id; Class = 43 }
}
$ns | Add-Member -Force ScriptMethod CreateRecipient {
  param($name)
  $stages.Add("Resolve:$name")
  throw 'Ambiguous name'
}
$batchHits = @(Hyper-OutlookPeople 'Miller' 10 $false)
if (($batchHits.email -join ',') -ne 'inbox@example.com,sent@example.com') {
  throw "Batch Outlook hits: $($batchHits.email -join ',')"
}
$null = Hyper-OutlookPeople 'No Match' 10 $false
$expectedStages = @(
  'Folder:10', 'Folder:6', 'Headers:6:120', 'Open:6', 'Sender:6',
  'Folder:5', 'Headers:5:120', 'Open:5', 'Recipients:5',
  'Folder:10', 'Folder:6', 'Headers:6:120', 'Folder:5', 'Headers:5:120', 'Resolve:No Match'
)
if (($stages -join ',') -ne ($expectedStages -join ',')) {
  throw "Batch Outlook stages: $($stages -join ',')"
}
$stages.Clear()
$null = Hyper-OutlookPeople 'Dana Miller' 10 $false $null 5000 @('Miller')
if (!$stages.Contains('Resolve:Dana Miller')) {
  throw "Fallback-only matches skipped full-name resolution: $($stages -join ',')"
}
`;

it.skipIf(process.platform !== 'win32')('keeps legacy address-list ranking and checks local Outlook sources first in batches', () => {
  const folder = mkdtempSync(join(tmpdir(), 'HyperTask-Outlook-'));
  try {
    const production = join(folder, 'production.ps1');
    const fixture = join(folder, 'fixture.ps1');
    writeFileSync(production, '\uFEFF' + HyperOutlookScript, 'utf8');
    writeFileSync(fixture, addressListFixture, 'utf8');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fixture], {
      encoding: 'utf8',
      env: { ...process.env, HYPER_TEST_OUTLOOK_SCRIPT: production },
      timeout: 8000,
      windowsHide: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr || result.stdout).toBe(0);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 10000);

it.skipIf(process.platform !== 'win32')('keeps exact Outlook and AD matches in a batch with broad directory hits', () => {
  const folder = mkdtempSync(join(tmpdir(), 'HyperTask-Outlook-batch-'));
  try {
    const script = join(folder, 'fixture.ps1');
    const mocks = String.raw`
function Hyper-DirectoryPeople([string]$filter, [int]$limit, [int]$timeoutMs) {
  if ($filter.Contains('(sn=timeout*')) {
    Start-Sleep -Milliseconds ($timeoutMs + 50)
    return
  }
  if ($filter.Contains('(anr=Budget Probe)')) {
    return @{ name = 'Budget Probes'; email = 'probe@example.com'; source = 'ad' }
  }
  if ($filter.Contains('(anr=No Match)')) { return }
  if ($filter.Contains('(sn=')) {
    return @(
      @{ name = 'A. Mitchell'; email = 'AARON@example.com'; source = 'ad' }
      foreach ($number in 1..80) {
        @{ name = "Aaron Mitchell-$number"; email = "aaron$number@example.com"; source = 'ad' }
      }
    ) | Select-Object -First $limit
  }
  if ($filter.Contains('(anr=Aaron Mitchell)')) {
    return @{ name = 'Aaron Mitchell'; email = 'aaron@example.com'; source = 'ad' }
  }
  return @{ name = 'Daphne Cohen'; email = 'daphne@example.com'; source = 'ad' }
}
function Connect-Hyper {
  $script:outlook = [pscustomobject]@{}
  $script:outlook | Add-Member ScriptMethod GetNamespace { param($name) }
  $outlook.GetNamespace('MAPI')
}
function Hyper-OutlookPeople($queries) {
  [Console]::Error.WriteLine($queries[0])
  Connect-Hyper
  if ($queries -notcontains 'Dana Cohen') { return @() }
  return @(
    @{ name = 'Daphne Cohen'; email = 'DAPHNE@example.com'; source = 'outlook' }
    @{ name = 'Dana Cohen'; email = 'dana@example.com'; source = 'outlook' }
  )
}
`;
    writeFileSync(script, '\uFEFF' + HyperOutlookScript.replace('\nwhile ($null -ne ($line', '\n' + mocks + '\nwhile ($null -ne ($line'), 'utf8');
    const input = [
      { queries: ['Dana Cohen', 'Cohen Dana'], fallbackQueries: ['Cohen', 'Dana'], surnamePrefixes: [] },
      { queries: ['Aaron Mitchell'], fallbackQueries: [], surnamePrefixes: [{ surname: 'mitchell', given: ['aa'] }] },
      { queries: ['Budget Probe'], fallbackQueries: [], surnamePrefixes: [{ surname: 'timeout', given: ['bp'] }], budgetMs: 300 },
      { queries: ['No Match'], fallbackQueries: [], surnamePrefixes: [{ surname: 'timeout', given: ['nm'] }], budgetMs: 300 },
    ].map((args, id) => JSON.stringify({ id: String(id), op: 'people.searchBatch', args: { budgetMs: 4000, ...args } })).join('\n') + '\n';
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      encoding: 'utf8', input, timeout: 8000, windowsHide: true,
    });
    expect(result.status, result.stderr).toBe(0);
    const [outlook, ad, limited, timedOut] = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    expect(outlook).toMatchObject({ ok: true, value: { cutShort: false, people: [
      { email: 'dana@example.com', source: 'outlook' },
      { email: 'daphne@example.com', source: 'ad' },
    ] } });
    expect(ad).toMatchObject({ ok: true, value: { cutShort: false } });
    expect(ad.value.people).toHaveLength(80);
    expect(ad.value.people[0]).toMatchObject({ name: 'Aaron Mitchell', email: 'aaron@example.com' });
    expect(ad.value.people[79]).toMatchObject({ email: 'aaron79@example.com' });
    expect(limited).toMatchObject({ ok: true, value: { cutShort: false, people: [{ email: 'probe@example.com' }] } });
    expect(timedOut).toMatchObject({ ok: true, value: { cutShort: true, people: [] } });
    expect(result.stderr.trim().split(/\r?\n/)).toEqual(['Dana Cohen', 'Budget Probe', 'No Match']);
  } finally { rmSync(folder, { recursive: true, force: true }); }
}, 10000);

it.skipIf(process.platform !== 'win32')('PowerShell cancels a meeting, deletes a personal event, and refuses permanent or stale mail removal', () => {
  const folder = mkdtempSync(join(tmpdir(), 'HyperTask-Outlook-delete-'));
  try {
    const script = join(folder, 'fixture.ps1');
    const mocks = String.raw`
$fixtureFolder = @{ 3 = 'DD'; 6 = 'AA'; 5 = 'BB'; 16 = 'CC' }
function Connect-Hyper {}
function Hyper-Account { return @{ SmtpAddress = 'owner@example.com' } }
function Hyper-SameSender($item, [string]$address) { if ($address -ne 'owner@example.com') { throw 'Wrong sender' } }
function Hyper-MockItem($id, $meeting, $folder) {
  $item = [pscustomobject]@{
    Id = $id; MeetingStatus = $meeting; RecurrenceState = 0; Recipients = $(if ($meeting -eq 1) { @('test@example.com') } else { @() });
    Parent = @{ EntryID = $folder; StoreID = 'primary' }; LastModificationTime = [datetime]::SpecifyKind([datetime]'1970-01-01', [DateTimeKind]::Utc)
  }
  $item | Add-Member ScriptMethod Send { [Console]::Error.WriteLine(('send:' + $this.Id + ':' + $this.MeetingStatus)) }
  $item | Add-Member ScriptMethod Delete { [Console]::Error.WriteLine(('delete:' + $this.Id)) }
  return $item
}
$ns = [pscustomobject]@{ DefaultStore = @{ StoreID = 'primary' } }
$ns | Add-Member ScriptMethod GetDefaultFolder { param($key) return @{ EntryID = $fixtureFolder[$key] } }
function Hyper-Resolve($id) { return Hyper-MockItem $id $(if ($id -eq 'A1') { 1 } else { 0 }) '00' }
function Hyper-MailResolve($id) { return Hyper-MockItem $id 0 $(if ($id -eq 'D4') { 'DD' } else { 'AA' }) }
function Hyper-MailSummary($item) { return @{ subject = 'Test message'; from = @{ name = 'Tester'; email = 'test@example.com' } } }
`;
    const epoch = '1970-01-01T00:00:00.0000000Z';
    const auth = { account: 'owner@example.com', expect: epoch };
    const request = (op: string, args: unknown) => JSON.stringify({ id: op, op, args });
    const input = [
      request('event.delete', { id: 'A1', send: true, ...auth }),
      request('event.delete', { id: 'B2', send: false, ...auth }),
      request('mail.deleteTarget', { id: 'C3' }),
      request('mail.delete', { id: 'C3', folder: 'AA', ...auth }),
      request('mail.delete', { id: 'D4', folder: 'DD', ...auth }),
      request('mail.delete', { id: 'C3', folder: 'BB', ...auth }),
    ].join('\n') + '\n';
    writeFileSync(script, '\uFEFF' + HyperOutlookScript.replace('\nwhile ($null -ne ($line', '\n' + mocks + '\nwhile ($null -ne ($line'), 'utf8');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      encoding: 'utf8', input, timeout: 8000, windowsHide: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr || result.stdout).toBe(0);
    const replies = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    expect(replies.map(reply => reply.ok)).toEqual([true, true, true, true, false, false]);
    expect(replies[2].value).toMatchObject({ folder: 'AA', lastModified: epoch });
    expect(result.stderr.trim().split(/\r?\n/)).toEqual(['send:A1:5', 'delete:A1', 'delete:B2', 'delete:C3']);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 10000);

it.skipIf(process.platform !== 'win32')('pages modification ties, reports exhaustion and filters protected mail inside the PowerShell host', () => {
  const folder = mkdtempSync(join(tmpdir(), 'HyperTask-Outlook-mail-'));
  try {
    const script = join(folder, 'fixture.ps1');
    const mocks = `
function Reset-Hyper {}
function Connect-Hyper {}
function Hyper-ComGet($item,$field) { return $item.$field }
function Hyper-HubStore { return 'AA' }
function Hyper-HubMapi($item,$tag) { if ($tag -eq '0x007D001F') { return 'Date: Sun, 1 Nov 2026 02:00:00 +0200' }; return $null }
$items = New-Object Collections.ArrayList
foreach ($id in @('33','11','22','44','55')) {
  $time = [datetime]::SpecifyKind([datetime]'2026-11-01', [DateTimeKind]::Utc)
  [void]$items.Add([pscustomobject]@{ EntryID = $id; Class = 43; MessageClass = 'IPM.Note'; Sensitivity = $(if ($id -eq '22') {3} else {0});
    Permission = $(if ($id -eq '55') {1} else {0}); SentOn = $time; LastModificationTime = $time; FlagStatus = 2;
    TaskDueDate = [datetime]'4501-01-01'; ConversationID = 'thread'; Subject = 'Sensitive marker' })
}
Add-Member -InputObject $items -MemberType ScriptMethod -Name Sort -Value { param($field) } -Force
$container = [pscustomobject]@{ Rows = $items }
$container | Add-Member ScriptMethod Restrict { return ,$this.Rows }
function Hyper-Folder($name) { return @{ Items = $container; StoreID = 'AA' } }
`;
    writeFileSync(script, '\uFEFF' + HyperOutlookScript.replace('\nwhile ($null -ne ($line', '\n' + mocks + '\nwhile ($null -ne ($line'), 'utf8');
    const modified = '2026-11-01T00:00:00.0000000Z';
    const args = { storeId: 'AA', folder: 'inbox', since: '2026-10-01T00:00:00Z', activeFlags: false, limit: 2 };
    const input = [null, { modified, entryId: '22' }, { modified, entryId: '44' }].map(after =>
      JSON.stringify({ id: 'test', op: 'hub.mailHeaders', args: { ...args, after } })).join('\n') + '\n';
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      encoding: 'utf8', input, windowsHide: true, timeout: 8000,
    });
    expect(result.status, result.stderr).toBe(0);
    const replies = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    expect(replies.every(r => r.ok), result.stdout).toBe(true);
    const pages = replies.map(r => HyperOutlookValues['hub.mailHeaders'].parse(r.value));
    expect(pages.map(p => p.next?.entryId)).toEqual(['22', '44', undefined]);
    expect(pages.map(p => p.exhausted)).toEqual([false, false, true]);
    expect(pages.flatMap(p => p.headers.map((h: { entryId: string }) => h.entryId))).toEqual(['11', '33', '44']);
    expect(pages.flatMap(p => p.excludedIds)).toEqual(['22', '55']);
    expect(pages[0].headers[0]).toMatchObject({ flagDue: null, authoredZone: '+02:00' });
    expect(result.stdout).not.toContain('Sensitive marker');
  } finally { rmSync(folder, { recursive: true, force: true }); }
}, 10000);

it('decodes unknown mail metadata conservatively and removes unclassified details', () => {
  const modified = '2026-11-29T07:00:00Z';
  const page = HyperOutlookValues['hub.mailHeaders'].parse({ storeId: 'AA', exhausted: true, complete: false,
    replyCoverage: false, next: null, excludedIds: [], headers: [{ entryId: '11', modified, flag: 9, flagDue: '4501-01-01T00:00:00Z' }] });
  expect(page.headers[0]).toMatchObject({ visibility: 'unknown', flag: 'unknown', flagDue: null, authoredAt: null });
  expect(HyperOutlookValues['hub.mailDetail'].parse({ storeId: 'AA', entryId: '11', modified, body: 'Hidden text',
    subject: 'Hidden subject', to: [], sender: '', distributionList: null })).toBeNull();
  expect(HyperOutlookValues['hub.mailHeaders'].safeParse({ ...page, exhausted: false }).success).toBe(false);
});

it.skipIf(process.platform !== 'win32')('PowerShell lists mail folders, pages a folder, and moves, marks and files mail only as approved', () => {
  const folder = mkdtempSync(join(tmpdir(), 'HyperTask-Outlook-organize-'));
  try {
    const script = join(folder, 'fixture.ps1');
    const mocks = String.raw`
class HyperTestFolders : System.Collections.IEnumerable {
  [System.Collections.ArrayList]$Rows = (New-Object System.Collections.ArrayList)
  [scriptblock]$Factory
  [object]$Owner
  [System.Collections.IEnumerator] GetEnumerator() { return $this.Rows.GetEnumerator() }
  [object] Add([string]$name) { return (& $this.Factory $name $this.Owner) }
}
function Connect-Hyper {}
function Hyper-Account { return @{ SmtpAddress = 'owner@example.com' } }
function Hyper-ComGet($item, $field) { return $item.$field }
$fixtureSeparator = ','
${keywordsMock}
$fixtureFolders = @{}; $fixtureMail = @{}; $fixtureMade = 0
function New-HyperTestItems($rows) {
  $items = [pscustomobject]@{ Rows = @($rows); Index = 0; Count = @($rows).Count }
  $items | Add-Member ScriptMethod Restrict { param($filter) [Console]::Error.WriteLine('filter:' + $filter); return $this }
  $items | Add-Member ScriptMethod Sort { param($field, $descending) }
  $items | Add-Member ScriptMethod GetFirst { $this.Index = 0; if ($this.Rows.Count) { $this.Rows[0] } else { $null } }
  $items | Add-Member ScriptMethod GetNext { $this.Index++; if ($this.Index -lt $this.Rows.Count) { $this.Rows[$this.Index] } else { $null } }
  return $items
}
function New-HyperTestFolder([string]$id, [string]$name, $parent, [int]$type = 0) {
  $path = if ($null -eq $parent) { '\\owner@example.com' } else { $parent.FolderPath + '\' + $name }
  $made = [pscustomobject]@{ EntryID = $id; Name = $name; StoreID = 'ST'; DefaultItemType = $type; FolderPath = $path; Parent = $parent; UnReadItemCount = 1; Items = (New-HyperTestItems @()); Folders = $null }
  $kids = [HyperTestFolders]::new(); $kids.Owner = $made
  $kids.Factory = { param($n, $owner) $script:fixtureMade++; [Console]::Error.WriteLine('create:' + $owner.EntryID + ':' + $n); New-HyperTestFolder ('E' + $script:fixtureMade) $n $owner }
  $made.Folders = $kids; $fixtureFolders[$id] = $made
  if ($null -ne $parent) { [void]$parent.Folders.Rows.Add($made) }
  return $made
}
function New-HyperTestMail([string]$id, $parent, [int]$day) {
  $mail = [pscustomobject]@{ EntryID = $id; Class = 43; Subject = 'Mail ' + $id; SenderName = 'Dana'; SenderEmailAddress = 'dana@example.com'
    ReceivedTime = [datetime]::SpecifyKind((New-Object datetime 2026, 11, $day, 9, 0, 0), 'Utc'); UnRead = $true; Importance = 1; Sensitivity = 0; MessageClass = 'IPM.Note'
    Attachments = [pscustomobject]@{ Count = 0 }; Body = 'Text of ' + $id; FlagStatus = 0; Categories = 'Old, Keep'; Parent = $parent }
  Add-HyperTestKeywords $mail
  $mail | Add-Member ScriptMethod Move { param($to) [Console]::Error.WriteLine('move:' + $this.EntryID + ':' + $to.EntryID); $this.Parent = $to; return [pscustomobject]@{ EntryID = $this.EntryID + '99' } }
  $mail | Add-Member ScriptMethod MarkAsTask { param($kind) [Console]::Error.WriteLine('flag:' + $this.EntryID + ':' + $kind) }
  $mail | Add-Member ScriptMethod ClearTaskFlag { [Console]::Error.WriteLine('clear:' + $this.EntryID) }
  $mail | Add-Member ScriptMethod Save { [Console]::Error.WriteLine('save:' + $this.EntryID + ':' + $this.UnRead + ':' + $this.Importance + ':' + $this.Categories) }
  $fixtureMail[$id] = $mail
  return $mail
}
$root = New-HyperTestFolder 'F0' '' $null
$inbox = New-HyperTestFolder 'AA' 'Inbox' $root; $projects = New-HyperTestFolder 'A1' 'Projects' $inbox
[void](New-HyperTestFolder 'BB' 'Sent Items' $root); [void](New-HyperTestFolder 'CC' 'Drafts' $root)
$deleted = New-HyperTestFolder 'DD' 'Deleted Items' $root; [void](New-HyperTestFolder 'D1' 'Old stuff' $deleted)
[void](New-HyperTestFolder 'AE' 'Archive' $root); [void](New-HyperTestFolder 'CA' 'Calendar' $root 1)
$projects.Items = New-HyperTestItems @((New-HyperTestMail '0A' $projects 20), (New-HyperTestMail '0B' $projects 18), (New-HyperTestMail '0C' $projects 10))
$inbox.Items = New-HyperTestItems @((New-HyperTestMail '1A' $inbox 19))
$fixtureMail['0C'].FlagStatus = 2
function Hyper-ListSeparator { return ',' }
$master = [pscustomobject]@{ Rows = (New-Object System.Collections.ArrayList) }
[void]$master.Rows.Add([pscustomobject]@{ Name = 'Finance'; Color = 7 })
$master | Add-Member ScriptProperty Count { $this.Rows.Count }
$master | Add-Member ScriptMethod Item { param($i) $this.Rows[$i - 1] }
$master | Add-Member ScriptMethod Add { param($name) [Console]::Error.WriteLine('category:' + $name); [void]$this.Rows.Add([pscustomobject]@{ Name = $name; Color = 0 }) }
$store = [pscustomobject]@{ StoreID = 'ST' }
$store | Add-Member ScriptMethod GetRootFolder { $root }
$ns = [pscustomobject]@{ DefaultStore = $store; Categories = $master }
$ns | Add-Member ScriptMethod GetDefaultFolder { param($kind) switch ($kind) { 6 { $inbox } 5 { $fixtureFolders['BB'] } 16 { $fixtureFolders['CC'] } 3 { $deleted } default { throw 'No such folder' } } }
$ns | Add-Member ScriptMethod GetFolderFromID { param($id, $storeId) if (!$fixtureFolders.ContainsKey($id)) { throw 'Not found' }; $fixtureFolders[$id] }
$ns | Add-Member ScriptMethod GetItemFromID { param($id, $storeId) if (!$fixtureMail.ContainsKey($id)) { throw 'Not found' }; $fixtureMail[$id] }
`;
    const account = 'owner@example.com';
    const steps: [string, unknown][] = [
      ['mail.folders', undefined],
      ['mail.folder', { id: 'A1' }], ['mail.folder', { id: 'D1' }], ['mail.folder', { id: 'CA' }],
      ['mail.list', { folder: 'A1', unreadOnly: false, since: '2026-11-01T00:00:00Z', before: '2026-11-30T00:00:00Z', from: '', subject: '', after: null, max: 1, preview: false }],
      ['mail.targets', { ids: ['0A', '1A'] }],
      ['mail.move', { ids: ['0A', '1A'], folder: 'AE', folderPath: 'Archive', expect: ['A1', 'A1'], expectPaths: ['Inbox/Projects', 'Inbox/Projects'], account }],
      ['mail.move', { ids: ['0A'], folder: 'A1', folderPath: 'Inbox/Projects', expect: ['A1'], expectPaths: ['Inbox/Projects'], account }],
      ['mail.move', { ids: ['0A', '1A'], folder: 'BB', folderPath: 'Sent Items', expect: ['A1', 'AA'], expectPaths: ['Inbox/Projects', 'Inbox'], account }],
      ['mail.move', { ids: ['0A', '1A'], folder: 'AE', folderPath: 'Archive', expect: ['A1', 'AA'], expectPaths: ['Inbox/Projects', 'Inbox'], account: 'other@example.com' }],
      ['mail.move', { ids: ['0A', '1A'], folder: 'AE', folderPath: 'Archive', expect: ['A1', 'AA'], expectPaths: ['Inbox/Projects', 'Inbox'], account }],
      ['mail.update', { ids: ['0B'], expect: ['AA'], expectPaths: ['Inbox'], account, read: true, flag: 'flag', addCategories: ['Travel'], removeCategories: [], createCategories: ['Travel'], importance: 2 }],
      ['mail.update', { ids: ['0B'], expect: ['A1'], expectPaths: ['Inbox/Projects'], account, read: true, flag: 'flag', addCategories: ['Finance', 'Travel'], removeCategories: ['old'], createCategories: ['Travel'], importance: 2 }],
      ['mail.update', { ids: ['0C'], expect: ['A1'], expectPaths: ['Inbox/Projects'], account, read: null, flag: 'clear', addCategories: [], removeCategories: [], createCategories: [], importance: null }],
      ['mail.createFolder', { parent: 'AA', parentPath: 'Inbox', name: 'projects', account }],
      ['mail.createFolder', { parent: 'BB', parentPath: 'Sent Items', name: 'Receipts', account }],
      ['mail.createFolder', { parent: 'AA', parentPath: 'Inbox', name: 'Receipts', account }],
      ['mail.categories', undefined],
    ];
    const input = steps.map(([op, args], i) => JSON.stringify({ id: String(i), op, args })).join('\n') + '\n';
    writeFileSync(script, '﻿' + HyperOutlookScript.replace('\nwhile ($null -ne ($line', '\n' + mocks + '\nwhile ($null -ne ($line'), 'utf8');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      encoding: 'utf8', input, timeout: 15000, windowsHide: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr || result.stdout).toBe(0);
    const replies = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    expect(replies.map(reply => reply.ok), result.stdout).toEqual([true, true, false, false, true, true, false, false, false, false, true, false, true, true, false, false, true, true]);
    const value = (i: number) => HyperOutlookValues[steps[i]![0] as keyof typeof HyperOutlookValues].parse(replies[i].value) as any;
    // Deleted Items and what is inside it, and calendars, are never listed; nothing goes into Sent Items or Drafts.
    expect(value(0).folders.map((f: { id: string; path: string; kind: string; moveInto: boolean }) => [f.id, f.path, f.kind, f.moveInto])).toEqual([
      ['AA', 'Inbox', 'inbox', true], ['A1', 'Inbox/Projects', 'folder', true], ['BB', 'Sent Items', 'sent', false], ['CC', 'Drafts', 'drafts', false], ['AE', 'Archive', 'archive', true]]);
    expect(value(1)).toMatchObject({ id: 'A1', path: 'Inbox/Projects', items: 3 });
    expect(replies[2].message).toMatch(/Deleted Items/);
    // A page: the newest matching message, one more after it, and no message text when previews are off.
    expect(value(4)).toMatchObject({ items: [{ id: '0A', at: '2026-11-20T09:00:00.0000000Z', preview: '', flag: 'none', categories: ['Old', 'Keep'] }], more: true, capped: false, scan: null });
    expect(value(5).map((t: { folder: string; folderPath: string }) => [t.folder, t.folderPath])).toEqual([['A1', 'Inbox/Projects'], ['AA', 'Inbox']]);
    expect(replies[6].message).toMatch(/moved to another folder/);
    expect(replies[7].message).toMatch(/already in that folder/);
    expect(replies[8].message).toMatch(/Sent Items or Drafts/);
    expect(replies[9].message).toMatch(/account changed/);
    expect(value(10)).toEqual({ moved: [{ id: '0A', newId: '0A99' }, { id: '1A', newId: '1A99' }], failed: [] });
    expect(replies[11].message).toMatch(/moved to another folder/);
    expect(value(12)).toEqual({ updated: ['0B'], failed: [], flagKept: [] });
    expect(replies[14].message).toMatch(/already exists in Inbox/);
    expect(replies[15].message).toMatch(/Sent Items or Drafts/);
    expect(value(16)).toMatchObject({ name: 'Receipts', path: 'Inbox/Receipts', kind: 'folder', moveInto: true });
    expect(value(17).map((c: { name: string }) => c.name)).toEqual(['Finance', 'Travel']);
    const log = result.stderr.trim().split(/\r?\n/).filter(line => !line.startsWith('filter:'));
    const save = log.find(line => line.startsWith('save:0B:'))!;
    expect(log.filter(line => !line.startsWith('save:0B:'))).toEqual(['move:0A:AE', 'move:1A:AE', 'category:Travel', 'flag:0B:4', 'clear:0C', 'save:0C:True:1:Old, Keep', 'create:AA:Receipts']);
    expect(save.slice(0, 'save:0B:False:2:'.length)).toBe('save:0B:False:2:');
    expect(save.slice('save:0B:False:2:'.length).split(/[,;] /)).toEqual(['Keep', 'Finance', 'Travel']);
    expect(result.stderr).toMatch(/filter:\[ReceivedTime\] >= '.+' AND \[ReceivedTime\] < '.+'/);
  } finally { rmSync(folder, { recursive: true, force: true }); }
}, 20000);
it.skipIf(process.platform !== 'win32')('PowerShell pages by cursor, keeps every category label and flag date, and checks every message before changing any', () => {
  const folder = mkdtempSync(join(tmpdir(), 'HyperTask-Outlook-organize2-'));
  try {
    const script = join(folder, 'fixture.ps1');
    const mocks = String.raw`
class HyperTestFolders : System.Collections.IEnumerable {
  [System.Collections.ArrayList]$Rows = (New-Object System.Collections.ArrayList)
  [System.Collections.IEnumerator] GetEnumerator() { return $this.Rows.GetEnumerator() }
}
function Connect-Hyper {}
function Hyper-Account { return @{ SmtpAddress = 'owner@example.com' } }
# Outlook joins categories with the Windows list separator; here it is a semicolon.
function Hyper-ListSeparator { return ';' }
function Hyper-ComGet($item, $field) { return $item.$field }
$fixtureSeparator = ';'
${keywordsMock}
$fixtureFolders = @{}; $fixtureMail = @{}; $fixtureAll = New-Object System.Collections.ArrayList
# A folder's items are the messages whose parent it is now, newest first, so moved mail leaves and new mail arrives.
function New-HyperTestItems($owner) {
  $items = [pscustomobject]@{ Owner = $owner; Rows = @(); Index = 0 }
  $items | Add-Member ScriptMethod Restrict { param($filter) [Console]::Error.WriteLine('filter:' + $filter); return $this }
  $items | Add-Member ScriptMethod Sort { param($field, $descending) }
  $items | Add-Member ScriptMethod GetFirst { $this.Rows = @($script:fixtureAll | Where-Object { $_.Parent.EntryID -eq $this.Owner.EntryID }); $this.Index = 0; if ($this.Rows.Count) { $this.Rows[0] } else { $null } }
  $items | Add-Member ScriptMethod GetNext { $this.Index++; if ($this.Index -lt $this.Rows.Count) { $this.Rows[$this.Index] } else { $null } }
  return $items
}
function New-HyperTestFolder([string]$id, [string]$name, $parent) {
  $path = if ($null -eq $parent) { '\\owner@example.com' } else { $parent.FolderPath + '\' + $name }
  $made = [pscustomobject]@{ EntryID = $id; Name = $name; StoreID = 'ST'; DefaultItemType = 0; FolderPath = $path; Parent = $parent; UnReadItemCount = 0; Items = $null; Folders = [HyperTestFolders]::new() }
  $made.Items = New-HyperTestItems $made; $fixtureFolders[$id] = $made
  if ($null -ne $parent) { [void]$parent.Folders.Rows.Add($made) }
  return $made
}
function New-HyperTestMail([string]$id, $parent, [int]$day, [string]$categories = '', [int]$flag = 0, [int]$class = 43) {
  $mail = [pscustomobject]@{ EntryID = $id; Class = $class; Subject = 'Mail ' + $id; SenderName = 'Dana'; SenderEmailAddress = 'dana@example.com'
    ReceivedTime = [datetime]::SpecifyKind((New-Object datetime 2026, 11, $day, 9, 0, 0), 'Utc'); UnRead = $true; Importance = 1; Sensitivity = 0; MessageClass = 'IPM.Note'
    Attachments = [pscustomobject]@{ Count = 0 }; Body = 'Text of ' + $id; Categories = $categories; Parent = $parent }
  Add-HyperTestKeywords $mail
  # Meeting messages have no follow-up flag in Outlook.
  if ($class -eq 43) {
    $mail | Add-Member NoteProperty FlagStatus $flag
    $mail | Add-Member ScriptMethod MarkAsTask { param($kind) [Console]::Error.WriteLine('flag:' + $this.EntryID + ':' + $kind) }
    $mail | Add-Member ScriptMethod ClearTaskFlag { [Console]::Error.WriteLine('clear:' + $this.EntryID) }
  }
  $mail | Add-Member ScriptMethod Move { param($to) [Console]::Error.WriteLine('move:' + $this.EntryID + ':' + $to.EntryID); $this.Parent = $to
    # New mail arrives while the bot works through the folder.
    if ($this.EntryID -eq 'B1') { $script:fixtureAll.Insert(0, (New-HyperTestMail 'B9' $script:projects 25)) }
    return [pscustomobject]@{ EntryID = $this.EntryID + '99' } }
  $mail | Add-Member ScriptMethod Save { [Console]::Error.WriteLine('save:' + $this.EntryID + ':' + $this.Categories) }
  $fixtureMail[$id] = $mail
  return $mail
}
$root = New-HyperTestFolder 'F0' '' $null
$inbox = New-HyperTestFolder 'AA' 'Inbox' $root; $projects = New-HyperTestFolder 'A1' 'Projects' $inbox
[void](New-HyperTestFolder 'BB' 'Sent Items' $root); [void](New-HyperTestFolder 'CC' 'Drafts' $root); [void](New-HyperTestFolder 'DD' 'Deleted Items' $root)
[void](New-HyperTestFolder 'AE' 'Archive' $root)
$labels = (1..120 | ForEach-Object { 'L' + $_ }) -join '; '
foreach ($row in @(@('B1', 20), @('B2', 18), @('B3', 18), @('B4', 10), @('C1', 5, 'Ops, Finance; Keep'), @('C2', 4, $labels), @('F1', 3), @('F2', 2, '', 2), @('F3', 1))) {
  [void]$fixtureAll.Add((New-HyperTestMail $row[0] $projects $row[1] $(if ($row.Count -gt 2) { $row[2] } else { '' }) $(if ($row.Count -gt 3) { $row[3] } else { 0 })))
}
[void]$fixtureAll.Add((New-HyperTestMail 'D1' $projects 1 '' 0 53))
$master = [pscustomobject]@{ Rows = (New-Object System.Collections.ArrayList) }
[void]$master.Rows.Add([pscustomobject]@{ Name = 'Finance'; Color = 7 })
$master | Add-Member ScriptProperty Count { $this.Rows.Count }
$master | Add-Member ScriptMethod Item { param($i) $this.Rows[$i - 1] }
$master | Add-Member ScriptMethod Add { param($name) [Console]::Error.WriteLine('category:' + $name); [void]$this.Rows.Add([pscustomobject]@{ Name = $name; Color = 0 }) }
$store = [pscustomobject]@{ StoreID = 'ST' }
$store | Add-Member ScriptMethod GetRootFolder { $root }
$ns = [pscustomobject]@{ DefaultStore = $store; Categories = $master }
$ns | Add-Member ScriptMethod GetDefaultFolder { param($kind) switch ($kind) { 6 { $inbox } 5 { $fixtureFolders['BB'] } 16 { $fixtureFolders['CC'] } 3 { $fixtureFolders['DD'] } default { throw 'No such folder' } } }
$ns | Add-Member ScriptMethod GetFolderFromID { param($id, $storeId) if (!$fixtureFolders.ContainsKey($id)) { throw 'Not found' }; $fixtureFolders[$id] }
$ns | Add-Member ScriptMethod GetItemFromID { param($id, $storeId) if (!$fixtureMail.ContainsKey($id)) { throw 'Not found' }; $fixtureMail[$id] }
`;
    const account = 'owner@example.com';
    const key = (id: string) => createHash('sha256').update(id.toUpperCase(), 'ascii').digest('hex').slice(0, 16).toUpperCase();
    const page = { folder: 'A1', unreadOnly: false, since: null, before: null, from: '', subject: '', max: 2, preview: false };
    const update = { expect: ['A1'], expectPaths: ['Inbox/Projects'], account, read: null, flag: null, addCategories: [], removeCategories: [], createCategories: [], importance: null };
    const steps: [string, unknown][] = [
      ['mail.list', { ...page, after: null }],
      // The bot files the first message of page 1 before asking for page 2, and new mail arrives.
      ['mail.move', { ids: ['B1'], folder: 'AE', folderPath: 'Archive', expect: ['A1'], expectPaths: ['Inbox/Projects'], account }],
      ['mail.list', { ...page, after: { at: '2026-11-18T09:00:00.0000000Z', keys: [key('B2')] } }],
      ['mail.update', { ...update, ids: ['C1'], addCategories: ['Travel'], createCategories: ['Travel'] }],
      ['mail.update', { ...update, ids: ['C2'], removeCategories: ['L5'] }],
      ['mail.update', { ...update, ids: ['C1'], addCategories: ['A;B'], createCategories: ['A;B'] }],
      ['mail.update', { ...update, ids: ['F1', 'F2'], expect: ['A1', 'A1'], expectPaths: ['Inbox/Projects', 'Inbox/Projects'], flag: 'flag' }],
      ['mail.update', { ...update, ids: ['F3', 'D1'], expect: ['A1', 'A1'], expectPaths: ['Inbox/Projects', 'Inbox/Projects'], flag: 'flag', addCategories: ['Brand New'], createCategories: ['Brand New'] }],
      ['mail.update', { ...update, ids: ['F3'], addCategories: ['Gone'] }],
      ['mail.move', { ids: ['B4'], folder: 'AE', folderPath: 'Old Archive', expect: ['A1'], expectPaths: ['Inbox/Projects'], account }],
      ['mail.createFolder', { parent: 'AA', parentPath: 'Old Inbox', name: 'Receipts', account }],
      ['mail.targets', { ids: ['C2', 'D1'] }],
    ];
    const input = steps.map(([op, args], i) => JSON.stringify({ id: String(i), op, args })).join('\n') + '\n';
    writeFileSync(script, '\uFEFF' + HyperOutlookScript.replace('\nwhile ($null -ne ($line', '\n' + mocks + '\nwhile ($null -ne ($line'), 'utf8');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      encoding: 'utf8', input, timeout: 15000, windowsHide: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr || result.stdout).toBe(0);
    const replies = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    expect(replies.map(reply => reply.ok), result.stdout).toEqual([true, true, true, true, true, false, true, false, false, false, false, true]);
    const value = (i: number) => HyperOutlookValues[steps[i]![0] as keyof typeof HyperOutlookValues].parse(replies[i].value) as any;
    // Page 2 goes on right after page 1: the message sharing B2's time comes next, B1's move skips nothing, the new
    // arrival is not mixed in, and nothing repeats.
    expect(value(0).items.map((m: { id: string; at: string }) => [m.id, m.at])).toEqual([['B1', '2026-11-20T09:00:00.0000000Z'], ['B2', '2026-11-18T09:00:00.0000000Z']]);
    expect(value(0).more).toBe(true);
    expect(value(2).items.map((m: { id: string }) => m.id)).toEqual(['B3', 'B4']);
    expect(value(2).more).toBe(true);
    expect(result.stderr).toMatch(/filter:\[ReceivedTime\] < '\d\d Nov 2026 \d\d:\d1'/);
    // A list separator that no message label holds: refused before anything changes.
    expect(replies[5].message).toMatch(/list separator ";"/);
    // A flag already set keeps its due date: only the unflagged message is flagged, and the result says which kept theirs.
    expect(value(6)).toEqual({ updated: ['F1', 'F2'], failed: [], flagKept: ['F2'] });
    // A meeting invitation cannot be flagged: the whole call stops before any category is created or message saved.
    expect(replies[7].message).toMatch(/Nothing was changed: "Mail D1" cannot take a follow-up flag/);
    // A category the card said exists, deleted since, is never created.
    expect(replies[8].message).toMatch(/"Gone" is no longer in your category list/);
    expect(replies[9].message).toMatch(/renamed or moved after approval; nothing was moved/);
    expect(replies[10].message).toMatch(/renamed or moved after approval; nothing was created/);
    // A bot is shown at most 100 labels; invitations are told apart from mail.
    expect(value(11).map((t: { kind: string; categories: string[] }) => [t.kind, t.categories.length])).toEqual([['mail', 100], ['meeting_request', 0]]);
    const log = result.stderr.trim().split(/\r?\n/).filter(line => !line.startsWith('filter:'));
    const all = Array.from({ length: 120 }, (_, i) => 'L' + (i + 1));
    expect(log).toEqual(['move:B1:AE', 'category:Travel', 'save:C1:Ops, Finance; Keep; Travel', 'save:C2:' + all.filter(l => l !== 'L5').join('; '), 'flag:F1:4', 'save:F1:', 'save:F2:']);
  } finally { rmSync(folder, { recursive: true, force: true }); }
}, 20000);

/**
 * A mailbox for mail paging and organizing: folders whose items are the messages whose parent they are now, filtered as
 * Outlook's Restrict does (each local-time bound turned into UTC by the PC's time zone) and sorted by the UTC time behind
 * the sort field (Received, Created or Modified on each item).
 */
const mailboxMock = String.raw`
class HyperTestFolders : System.Collections.IEnumerable {
  [System.Collections.ArrayList]$Rows = (New-Object System.Collections.ArrayList)
  [System.Collections.IEnumerator] GetEnumerator() { return $this.Rows.GetEnumerator() }
}
function Connect-Hyper {}
function Hyper-Account { return @{ SmtpAddress = 'owner@example.com' } }
function Hyper-ListSeparator { return $script:fixtureSeparator }
function Hyper-ComGet($item, $field) { return $item.$field }
$fixtureSeparator = ';'
${keywordsMock}
$fixtureFolders = @{}; $fixtureMail = @{}; $fixtureAll = New-Object System.Collections.ArrayList
$fixtureSortKeys = @{ '[ReceivedTime]' = 'Received'; '[CreationTime]' = 'Created'; '[LastModificationTime]' = 'Modified' }
function New-HyperTestItems($owner, $rows = $null) {
  $items = [pscustomobject]@{ Owner = $owner; Rows = $rows; Index = 0 }
  $items | Add-Member ScriptMethod All { if ($null -ne $this.Rows) { return ,@($this.Rows) }; return ,@($script:fixtureAll | Where-Object { $_.Parent.EntryID -eq $this.Owner.EntryID }) }
  $items | Add-Member ScriptMethod Restrict {
    param($filter)
    [Console]::Error.WriteLine('filter:' + $filter)
    if ($null -ne $script:fixtureBeforeRestrict) { & $script:fixtureBeforeRestrict $this.Owner }
    $kept = @($this.All())
    foreach ($clause in [regex]::Matches($filter, "\[(\w+)\] (>=|<) '([^']+)'")) {
      $key = $script:fixtureSortKeys['[' + $clause.Groups[1].Value + ']']
      $bound = [datetime]::ParseExact($clause.Groups[3].Value, 'dd MMM yyyy HH:mm', [Globalization.CultureInfo]::InvariantCulture).ToUniversalTime()
      $kept = @($kept | Where-Object { $null -ne $_.$key -and $(if ($clause.Groups[2].Value -eq '<') { $_.$key -lt $bound } else { $_.$key -ge $bound }) })
    }
    if ($filter -match '\[UnRead\] = True') { $kept = @($kept | Where-Object { $_.UnRead }) }
    return (New-HyperTestItems $this.Owner $kept)
  }
  $items | Add-Member ScriptMethod Sort { param($field, $descending) $key = $script:fixtureSortKeys[$field]; $this.Rows = @($this.All() | Sort-Object -Property $key -Descending:$descending) }
  $items | Add-Member ScriptMethod GetFirst { if ($null -eq $this.Rows) { $this.Rows = $this.All() }; $this.Index = 0; if ($this.Rows.Count) { $this.Rows[0] } else { $null } }
  $items | Add-Member ScriptMethod GetNext { $this.Index++; if ($this.Index -lt $this.Rows.Count) { $this.Rows[$this.Index] } else { $null } }
  return $items
}
function New-HyperTestFolder([string]$id, [string]$name, $parent) {
  $path = if ($null -eq $parent) { '\\owner@example.com' } else { $parent.FolderPath + '\' + $name }
  $made = [pscustomobject]@{ EntryID = $id; Name = $name; StoreID = 'ST'; DefaultItemType = 0; FolderPath = $path; Parent = $parent; UnReadItemCount = 0; Items = $null; Folders = [HyperTestFolders]::new() }
  $made | Add-Member ScriptProperty Items { New-HyperTestItems $this } -Force
  $fixtureFolders[$id] = $made
  if ($null -ne $parent) { [void]$parent.Folders.Rows.Add($made) }
  return $made
}
# Outlook gives local times as COM dates: no kind, so nothing tells which run of a repeated hour they are in.
$fixtureLocal = { param([datetime]$utc) [datetime]::SpecifyKind([TimeZoneInfo]::ConvertTimeFromUtc([datetime]::SpecifyKind($utc, 'Utc'), [TimeZoneInfo]::Local), 'Unspecified') }
# A mail item (class 43 unless given): Received, Created and Modified are UTC; Outlook's ReceivedTime, CreationTime and
# LastModificationTime give them in local time. The PropertyAccessor gives the received and created times in UTC.
function New-HyperTestMail([string]$id, $parent, $received, $created = $null, [int]$class = 43, [string]$categories = '', [string]$mode = 'keywords') {
  if ($null -eq $created) { $created = $received }
  $mail = [pscustomobject]@{ EntryID = $id; Class = $class; Subject = 'Mail ' + $id; SenderName = 'Dana'; SenderEmailAddress = 'dana@example.com'
    Received = $received; Created = $created; Modified = $created; UnRead = $true; Importance = 1; Sensitivity = 0; MessageClass = 'IPM.Note'
    Attachments = [pscustomobject]@{ Count = 0 }; Body = 'Text of ' + $id; FlagStatus = 0; Categories = $categories; Parent = $parent }
  $mail | Add-Member ScriptProperty LastModificationTime { & $script:fixtureLocal $this.Modified }
  $mail | Add-Member ScriptProperty CreationTime { & $script:fixtureLocal $this.Created }
  # A report (class 46) has no ReceivedTime property at all; an unsent draft's is 1 Jan 4501.
  if ($class -ne 46) { $mail | Add-Member ScriptProperty ReceivedTime { if ($null -eq $this.Received) { New-Object datetime 4501, 1, 1 } else { & $script:fixtureLocal $this.Received } } }
  $props = @{}
  if ($null -ne $received) { $props['http://schemas.microsoft.com/mapi/proptag/0x0E060040'] = [datetime]::SpecifyKind($received, 'Unspecified') }
  $props['http://schemas.microsoft.com/mapi/proptag/0x30070040'] = [datetime]::SpecifyKind($created, 'Unspecified')
  Add-HyperTestKeywords $mail $mode $props
  $mail | Add-Member ScriptMethod Move { param($to) [Console]::Error.WriteLine('move:' + $this.EntryID + ':' + $to.EntryID); $this.Parent = $to; return [pscustomobject]@{ EntryID = $this.EntryID + '99' } }
  $mail | Add-Member ScriptMethod Save { [Console]::Error.WriteLine('save:' + $this.EntryID + ':' + $this.UnRead + ':' + $this.Categories) }
  $fixtureMail[$id] = $mail; [void]$fixtureAll.Add($mail)
  return $mail
}
$root = New-HyperTestFolder 'F0' '' $null
$inbox = New-HyperTestFolder 'AA' 'Inbox' $root; $projects = New-HyperTestFolder 'A1' 'Projects' $inbox
$drafts = New-HyperTestFolder 'CC' 'Drafts' $root
[void](New-HyperTestFolder 'BB' 'Sent Items' $root); [void](New-HyperTestFolder 'DD' 'Deleted Items' $root); [void](New-HyperTestFolder 'AE' 'Archive' $root)
$master = [pscustomobject]@{ Rows = (New-Object System.Collections.ArrayList) }
[void]$master.Rows.Add([pscustomobject]@{ Name = 'Finance'; Color = 7 })
$master | Add-Member ScriptProperty Count { $this.Rows.Count }
$master | Add-Member ScriptMethod Item { param($i) $this.Rows[$i - 1] }
$master | Add-Member ScriptMethod Add { param($name) if ($name -eq 'Boom') { throw 'Outlook cannot add more categories.' }; [Console]::Error.WriteLine('category:' + $name); [void]$this.Rows.Add([pscustomobject]@{ Name = $name; Color = 0 }) }
# Outlook's Remove takes a place, a name or another category's id; the script must only ever give a place.
$master | Add-Member ScriptMethod Remove { param($at) if ($at -isnot [int]) { throw ('Removed by name or id: ' + $at) }; $row = $this.Rows[$at - 1]; [Console]::Error.WriteLine('uncategory:' + $row.Name); $this.Rows.Remove($row) }
$store = [pscustomobject]@{ StoreID = 'ST' }
$store | Add-Member ScriptMethod GetRootFolder { $root }
$ns = [pscustomobject]@{ DefaultStore = $store; Categories = $master }
$ns | Add-Member ScriptMethod GetDefaultFolder { param($kind) switch ($kind) { 6 { $inbox } 5 { $fixtureFolders['BB'] } 16 { $drafts } 3 { $fixtureFolders['DD'] } default { throw 'No such folder' } } }
$ns | Add-Member ScriptMethod GetFolderFromID { param($id, $storeId) if (!$fixtureFolders.ContainsKey($id)) { throw 'Not found' }; $fixtureFolders[$id] }
$ns | Add-Member ScriptMethod GetItemFromID { param($id, $storeId) if (!$fixtureMail.ContainsKey($id)) { throw 'Not found' }; $fixtureMail[$id] }
`;
const mailKey = (id: string) => createHash('sha256').update(id.toUpperCase(), 'ascii').digest('hex').slice(0, 16).toUpperCase();
function runMailbox(name: string, fixture: string, steps: [string, unknown][]) {
  const folder = mkdtempSync(join(tmpdir(), name));
  try {
    const script = join(folder, 'fixture.ps1');
    const input = steps.map(([op, args], i) => JSON.stringify({ id: String(i), op, args })).join('\n') + '\n';
    writeFileSync(script, '﻿' + HyperOutlookScript.replace('\nwhile ($null -ne ($line', '\n' + mailboxMock + fixture + '\nwhile ($null -ne ($line'), 'utf8');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { encoding: 'utf8', input, timeout: 15000, windowsHide: true });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr || result.stdout).toBe(0);
    const replies = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    const value = (i: number) => HyperOutlookValues[steps[i]![0] as keyof typeof HyperOutlookValues].parse(replies[i].value) as any;
    return { replies, value, log: result.stderr.trim().split(/\r?\n/).filter(line => line && !line.startsWith('filter:')), stderr: result.stderr };
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

it.skipIf(process.platform !== 'win32')('PowerShell pages Inbox mail across the clocks going back and past reports, and drafts by the time they were created', () => {
  const fixture = String.raw`
# Israel time on any PC: clocks go back from 02:00 to 01:00 on 25 Oct 2026 (23:00 UTC), so 01:00-02:00 comes twice.
$fixtureZone = [TimeZoneInfo].GetField('s_cachedData', [Reflection.BindingFlags]'NonPublic,Static').GetValue($null)
$fixtureZone.GetType().GetField('m_localTimeZone', [Reflection.BindingFlags]'NonPublic,Instance').SetValue($fixtureZone, [TimeZoneInfo]::FindSystemTimeZoneById('Israel Standard Time'))
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
[void](New-HyperTestMail 'E1' $inbox (& $utc '2026-10-24T21:30:00'))  # 00:30 summer time
[void](New-HyperTestMail 'E2' $inbox (& $utc '2026-10-24T22:50:00'))  # 01:50 summer time, the first 01:00-02:00
[void](New-HyperTestMail 'E3' $inbox (& $utc '2026-10-24T23:10:00'))  # 01:10 standard time, the second 01:00-02:00
[void](New-HyperTestMail 'E4' $inbox (& $utc '2026-10-25T01:00:00'))  # 03:00 standard time
# A non-delivery report (no ReceivedTime property) and one Outlook gives no time for at all.
[void](New-HyperTestMail 'F1' $inbox (& $utc '2026-10-24T23:30:00') $null 46)
[void](New-HyperTestMail 'F2' $inbox (& $utc '2026-10-24T23:20:00') $null 46 '' 'broken')
# Drafts have no received time; the owner saves D3 (created last of the three) before the bot asks for the next page.
foreach ($row in @(@('D1', '2026-11-10T10:00:00'), @('D2', '2026-11-10T09:00:00'), @('D3', '2026-11-10T08:00:00'))) { [void](New-HyperTestMail $row[0] $drafts $null (& $utc $row[1])) }
$fixtureBeforeRestrict = { param($owner) if ($owner.EntryID -eq 'CC' -and !$script:draftSaved) { $script:draftSaved = $true; $fixtureMail['D3'].Modified = & $utc '2026-11-10T11:00:00' } }
`;
  const page = { unreadOnly: false, since: null, before: null, from: '', subject: '', max: 2, preview: false };
  const { replies, value, stderr } = runMailbox('HyperTask-Outlook-dst-', fixture, [
    ['mail.list', { ...page, folder: 'inbox', after: null }],
    ['mail.list', { ...page, folder: 'inbox', after: { at: '2026-10-24T23:10:00.0000000Z', keys: [mailKey('E3')] } }],
    ['mail.list', { ...page, folder: 'inbox', after: null, since: '2026-10-24T22:00:00.000Z', before: '2026-10-24T23:00:00.000Z' }],
    ['mail.list', { ...page, folder: 'drafts', max: 1, after: null }],
    ['mail.list', { ...page, folder: 'drafts', max: 1, after: { at: '2026-11-10T10:00:00.0000000Z', keys: [mailKey('D1')] } }],
    ['mail.list', { ...page, folder: 'drafts', max: 1, after: { at: '2026-11-10T09:00:00.0000000Z', keys: [mailKey('D2')] } }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true, true, true, true, true, true]);
  const ids = (i: number) => value(i).items.map((m: { id: string; at: string }) => [m.id, m.at]);
  // The reports are passed over without stopping the page; only mail and meeting messages are listed.
  expect(ids(0)).toEqual([['E4', '2026-10-25T01:00:00.0000000Z'], ['E3', '2026-10-24T23:10:00.0000000Z']]);
  expect(value(0)).toMatchObject({ more: true, unreadable: 0 });
  // 01:50 summer time came before 01:10 standard time: the next page has it, and the one before.
  expect(ids(1)).toEqual([['E2', '2026-10-24T22:50:00.0000000Z'], ['E1', '2026-10-24T21:30:00.0000000Z']]);
  expect(value(1).more).toBe(false);
  expect(value(1).items[0].received).toBe('2026-10-24T22:50:00.0000000Z');
  // since/before are compared exactly in UTC, whatever the widened Outlook filter let through.
  expect(ids(2).map(([id]: [string]) => id)).toEqual(['E2']);
  expect(stderr).toMatch(/filter:\[ReceivedTime\] >= '24 Oct 2026 22:00' AND \[ReceivedTime\] < '25 Oct 2026 0[45]:01'/);
  // Drafts go by creation: saving D3 between pages neither hides nor repeats it.
  expect([3, 4, 5].flatMap(i => value(i).items.map((m: { id: string }) => m.id))).toEqual(['D1', 'D2', 'D3']);
  expect([3, 4, 5].map(i => value(i).more)).toEqual([true, true, false]);
  expect(stderr).toMatch(/filter:\[CreationTime\] < '/);
}, 20000);

it.skipIf(process.platform !== 'win32')('PowerShell changes categories only when read exactly, adds new categories all or none, and re-checks each source folder path', () => {
  const fixture = String.raw`
$at = [datetime]::SpecifyKind((New-Object datetime 2026, 11, 20, 9, 0, 0), 'Utc')
# M1: neither its Keywords nor its Categories text can be read (it holds Keep). M2: its Keywords cannot be read and its
# text is one label holding the list separator. M3: no categories at all. M4: Keep, read exactly.
$m1 = New-HyperTestMail 'C1' $projects $at $null 43 'Keep' 'broken'
$m1 | Add-Member -Force ScriptProperty Categories { throw 'Outlook could not read the categories.' } { param($value) [Console]::Error.WriteLine('overwrite:C1:' + $value) }
[void](New-HyperTestMail 'C2' $projects $at $null 43 'Ops; Finance' 'broken')
[void](New-HyperTestMail 'C3' $projects $at)
[void](New-HyperTestMail 'C4' $projects $at $null 43 'Keep')
`;
  const account = 'owner@example.com';
  const update = { expect: ['A1'], expectPaths: ['Inbox/Projects'], account, read: null, flag: null, addCategories: [], removeCategories: [], createCategories: [], importance: null };
  const { replies, value, log } = runMailbox('HyperTask-Outlook-labels-', fixture, [
    ['mail.update', { ...update, ids: ['C1'], addCategories: ['Travel'], createCategories: ['Travel'] }],
    ['mail.update', { ...update, ids: ['C2'], addCategories: ['Travel'], createCategories: ['Travel'] }],
    ['mail.update', { ...update, ids: ['C4', 'C1'], expect: ['A1', 'A1'], expectPaths: ['Inbox/Projects', 'Inbox/Projects'], read: true, addCategories: ['Finance'] }],
    ['mail.update', { ...update, ids: ['C3'], addCategories: ['Travel'], createCategories: ['Travel'] }],
    ['mail.update', { ...update, ids: ['C4'], addCategories: ['Alpha', 'Boom'], createCategories: ['Alpha', 'Boom'] }],
    ['mail.categories', undefined],
    ['mail.move', { ids: ['C4'], folder: 'AE', folderPath: 'Archive', expect: ['A1'], expectPaths: ['Inbox/Old Projects'], account }],
    ['mail.update', { ...update, ids: ['C4'], expectPaths: ['Inbox/Old Projects'], read: true }],
    ['mail.update', { ...update, ids: ['C4'], read: true }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([false, false, false, true, false, true, false, false, true]);
  // Labels that cannot be read exactly are never rewritten: the whole call stops and says which message.
  expect(replies[0].message).toMatch(/Nothing was changed: "Mail C1" has categories Outlook could not read exactly/);
  expect(replies[1].message).toMatch(/Nothing was changed: "Mail C2" has categories Outlook could not read exactly/);
  expect(replies[2].message).toMatch(/Nothing was changed: "Mail C1"/);
  // A message without categories reads exactly as none.
  expect(value(3)).toEqual({ updated: ['C3'], failed: [], flagKept: [] });
  // Outlook refuses the second new category: the first, added just before, is removed again and no message changes.
  expect(replies[4]).toMatchObject({ kind: 'state', message: expect.stringMatching(/could not add the category "Boom".*nothing was changed/) });
  expect(value(5).map((c: { name: string }) => c.name)).toEqual(['Finance', 'Travel']);
  // A source folder renamed after approval stops the call.
  expect(replies[6].message).toMatch(/folder of a message was renamed or moved after approval/);
  expect(replies[7].message).toMatch(/folder of a message was renamed or moved after approval/);
  expect(log).toEqual(['category:Travel', 'save:C3:True:Travel', 'category:Alpha', 'uncategory:Alpha', 'save:C4:False:Keep']);
}, 20000);

it.skipIf(process.platform !== 'win32')('PowerShell never guesses a time in the repeated hour, removes every category a failed call added, and compares folder paths exactly', () => {
  const fixture = String.raw`
$fixtureZone = [TimeZoneInfo].GetField('s_cachedData', [Reflection.BindingFlags]'NonPublic,Static').GetValue($null)
$fixtureZone.GetType().GetField('m_localTimeZone', [Reflection.BindingFlags]'NonPublic,Instance').SetValue($fixtureZone, [TimeZoneInfo]::FindSystemTimeZoneById('Israel Standard Time'))
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
# Outlook gives no UTC time for either message, only local ones: 01:50 summer time is in the hour repeated when clocks go
# back, so it cannot be told apart from 01:50 standard time; 00:30 summer time can.
[void](New-HyperTestMail 'C7' $inbox (& $utc '2026-10-24T22:50:00') $null 43 '' 'broken')
[void](New-HyperTestMail 'C8' $inbox (& $utc '2026-10-24T21:30:00') $null 43 '' 'broken')
# C8's follow-up flag cannot be read.
$fixtureMail['C8'] | Add-Member -Force ScriptProperty FlagStatus { throw 'Outlook could not read the flag.' }
# C7 was last edited on 20 Nov; that is not when it arrived.
$fixtureMail['C7'].Modified = & $utc '2026-11-20T10:00:00'
# Outlook keeps "Sticky" in the category list and still reports a failure for it; meanwhile "Later" appears in the list
# (added in Outlook), and reading the list back fails once.
$master | Add-Member -Force ScriptMethod Add { param($name) [Console]::Error.WriteLine('category:' + $name); [void]$this.Rows.Add([pscustomobject]@{ Name = $name; Color = 0 }); if ($name -eq 'Sticky') { [void]$this.Rows.Add([pscustomobject]@{ Name = 'Later'; Color = 0 }); $script:listFailures = 1; throw 'Outlook could not finish adding the category.' } }
$master | Add-Member -Force ScriptMethod Item { param($i) if ($script:listFailures -gt 0) { $script:listFailures--; throw 'Outlook could not read the category list.' }; $this.Rows[$i - 1] }
$master | Add-Member -Force ScriptMethod Remove { param($at) $script:listFailures = 0; if ($at -isnot [int]) { throw ('Removed by name or id: ' + $at) }; $row = $this.Rows[$at - 1]; [Console]::Error.WriteLine('uncategory:' + $row.Name); $this.Rows.Remove($row) }
# A list whose count Outlook failed to read (Windows PowerShell gives $null, which [int] would turn into 0) is unreadable.
$fake = [pscustomobject]@{ Count = $null }
try { [void](Hyper-CategoryAt $fake 'Sticky'); [Console]::Error.WriteLine('at:read') } catch { [Console]::Error.WriteLine('at:unreadable') }
# Nor is a list holding a category whose name Outlook failed to read (also $null, which [string] would turn into '').
$fake = [pscustomobject]@{ Count = 1; Rows = @([pscustomobject]@{ Name = $null }) }
$fake | Add-Member ScriptMethod Item { param($i) $this.Rows[$i - 1] }
try { [void](Hyper-CategoryAt $fake 'Sticky'); [Console]::Error.WriteLine('at:read') } catch { [Console]::Error.WriteLine('at:unreadable') }
# A folder whose name is written with a precomposed é.
$cafe = New-HyperTestFolder 'A2' ([string][char]0x43 + 'af' + [char]0xE9) $inbox
[void](New-HyperTestMail 'C9' $cafe (& $utc '2026-11-20T09:00:00') $null 43 'Keep')
`;
  const account = 'owner@example.com';
  const update = { expect: ['A2'], account, read: true, flag: null, addCategories: [], removeCategories: [], createCategories: [], importance: null };
  const { replies, value, log } = runMailbox('HyperTask-Outlook-exact-', fixture, [
    ['mail.list', { folder: 'inbox', unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null }],
    ['mail.update', { ...update, ids: ['C9'], expectPaths: ['Inbox/Café'], read: null, addCategories: ['Alpha', 'Sticky', 'Later'], createCategories: ['Alpha', 'Sticky', 'Later'] }],
    ['mail.categories', undefined],
    ['mail.update', { ...update, ids: ['C9'], expectPaths: ['Inbox/Café'] }],
    ['mail.update', { ...update, ids: ['C9'], expectPaths: ['Inbox/Café'] }],
    ['mail.read', { id: 'C7', maxChars: 0 }],
    ['mail.update', { ...update, ids: ['C8'], expect: ['AA'], expectPaths: ['Inbox'], read: null, flag: 'clear' }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true, false, true, false, true, true, false]);
  // A flag Outlook cannot read is never taken for "no flag": clearing it is refused before any change.
  expect(replies[6].message).toMatch(/Nothing was changed: "Mail C8" has a follow-up flag Outlook could not read/);
  // The ambiguous message is counted as unreadable rather than paged under a guessed time; the other converts exactly.
  expect(value(0).items.map((m: { id: string; at: string }) => [m.id, m.at])).toEqual([['C8', '2026-10-24T21:30:00.0000000Z']]);
  expect(value(0).unreadable).toBe(1);
  // Rollback reaches every name this call asked Outlook to add, including the one Outlook kept while reporting a failure,
  // and removes each by its place. "Alpha" could not be found because the list could not be read at that moment, so it is
  // reported as left behind rather than claimed gone; "Later", which the call never reached, stays untouched.
  expect(replies[1].message).toMatch(/could not add the category "Sticky".*could not remove "Alpha"/);
  expect(value(2).map((c: { name: string }) => c.name)).toEqual(['Finance', 'Alpha', 'Later']);
  // Read on its own, a message in the repeated hour shows a time off by at most the clock change, never its last-edit time.
  expect(Math.abs(Date.parse(value(5).received) - Date.parse('2026-10-24T22:50:00Z'))).toBeLessThanOrEqual(3_600_000);
  // The same-looking path written with a combining accent is a different path.
  expect(replies[3].message).toMatch(/folder of a message was renamed or moved after approval/);
  expect(log).toEqual(['at:unreadable', 'at:unreadable', 'category:Alpha', 'category:Sticky', 'uncategory:Sticky', 'save:C9:False:Keep']);
}, 20000);
