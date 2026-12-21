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
# A folder's PropertyAccessor: its hidden flag (PR_ATTR_HIDDEN) is not set (MAPI_E_NOT_FOUND) unless mode is 'hidden';
# mode 'broken' fails every read with another error.
function New-HyperTestFolderAccessor([string]$mode = 'unset') {
  $accessor = [pscustomobject]@{ Mode = $mode }
  $accessor | Add-Member ScriptMethod GetProperty {
    param($name)
    if ($this.Mode -eq 'broken') { throw (New-Object Runtime.InteropServices.COMException('Outlook could not read the property.', -2147467259)) }
    if ($this.Mode -eq 'hidden' -and $name -like '*/0x10F4000B') { return $true }
    throw (New-Object Runtime.InteropServices.COMException('The property is unknown or cannot be found.', -2147221233))
  }
  return $accessor
}
# These fixtures run as en-US, whatever the PC's own regional settings.
[Threading.Thread]::CurrentThread.CurrentCulture = [Globalization.CultureInfo]::GetCultureInfo('en-US')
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
# Outlook can give one folder more than one EntryID: AAAA is another form of Inbox's.
$ns | Add-Member ScriptMethod CompareEntryIDs { param($x, $y) $cx = [string]$x; $cy = [string]$y; if ($cx -eq 'AAAA') { $cx = 'AA' }; if ($cy -eq 'AAAA') { $cy = 'AA' }; $cx -eq $cy }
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
      // The card named Inbox by another form of its id: still Inbox.
      request('mail.delete', { id: 'C3', folder: 'AAAA', ...auth }),
    ].join('\n') + '\n';
    writeFileSync(script, '\uFEFF' + HyperOutlookScript.replace('\nwhile ($null -ne ($line', '\n' + mocks + '\nwhile ($null -ne ($line'), 'utf8');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      encoding: 'utf8', input, timeout: 8000, windowsHide: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr || result.stdout).toBe(0);
    const replies = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    expect(replies.map(reply => reply.ok)).toEqual([true, true, true, true, false, false, true]);
    expect(replies[2].value).toMatchObject({ folder: 'AA', lastModified: epoch });
    expect(result.stderr.trim().split(/\r?\n/)).toEqual(['send:A1:5', 'delete:A1', 'delete:B2', 'delete:C3', 'delete:C3']);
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
  $items | Add-Member ScriptMethod Item { param($i) $this.Rows[$i - 1] }
  return $items
}
function New-HyperTestFolder([string]$id, [string]$name, $parent, [int]$type = 0) {
  $path = if ($null -eq $parent) { '\\owner@example.com' } else { $parent.FolderPath + '\' + $name }
  $made = [pscustomobject]@{ EntryID = $id; Name = $name; StoreID = 'ST'; DefaultItemType = $type; FolderPath = $path; Parent = $parent; UnReadItemCount = 1; Items = (New-HyperTestItems @()); Folders = $null; PropertyAccessor = (New-HyperTestFolderAccessor) }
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
$store | Add-Member ScriptMethod GetDefaultFolder { param($kind) switch ($kind) { 6 { $inbox } 5 { $fixtureFolders['BB'] } 16 { $fixtureFolders['CC'] } 3 { $deleted } default { $null } } }
$ns = [pscustomobject]@{ DefaultStore = $store; Categories = $master }
$ns | Add-Member ScriptMethod GetDefaultFolder { param($kind) switch ($kind) { 6 { $inbox } 5 { $fixtureFolders['BB'] } 16 { $fixtureFolders['CC'] } 3 { $deleted } default { $null } } }
$ns | Add-Member ScriptMethod CompareEntryIDs { param($x, $y) [string]$x -eq [string]$y }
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
    expect(value(10)).toEqual({ moved: [{ id: '0A', newId: '0A99' }, { id: '1A', newId: '1A99' }], failed: [], uncertain: [] });
    expect(replies[11].message).toMatch(/moved to another folder/);
    expect(value(12)).toEqual({ updated: ['0B'], failed: [], uncertain: [], flagKept: [] });
    expect(replies[14].message).toMatch(/already exists in Inbox/);
    expect(replies[15].message).toMatch(/Sent Items or Drafts/);
    expect(value(16)).toMatchObject({ name: 'Receipts', path: 'Inbox/Receipts', kind: 'folder', moveInto: true });
    expect(value(17).map((c: { name: string }) => c.name)).toEqual(['Finance', 'Travel']);
    const log = result.stderr.trim().split(/\r?\n/).filter(line => !line.startsWith('filter:'));
    // 0B is saved exactly once: by the call whose folder and path still match, never by the refused one.
    const saves = log.filter(line => line.startsWith('save:0B:'));
    expect(saves).toHaveLength(1);
    const save = saves[0]!;
    expect(log.filter(line => !line.startsWith('save:0B:'))).toEqual(['move:0A:AE', 'move:1A:AE', 'category:Travel', 'flag:0B:4', 'clear:0C', 'save:0C:True:1:Old, Keep', 'create:AA:Receipts']);
    expect(save.slice(0, 'save:0B:False:2:'.length)).toBe('save:0B:False:2:');
    expect(save.slice('save:0B:False:2:'.length).split(/[,;] /)).toEqual(['Keep', 'Finance', 'Travel']);
    // Outlook is never given a date to read: since/before are found in the sorted folder.
    expect(result.stderr).not.toContain('filter:');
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
# Sorting takes them as they are then; they are read by 1-based place. Outlook is never given a date to read.
function New-HyperTestItems($owner) {
  $items = [pscustomobject]@{ Owner = $owner; Rows = @() }
  $items | Add-Member ScriptMethod Restrict { param($filter) [Console]::Error.WriteLine('filter:' + $filter); throw ('Unexpected filter: ' + $filter) }
  $items | Add-Member ScriptMethod Sort { param($field, $descending) $this.Rows = @($script:fixtureAll | Where-Object { $_.Parent.EntryID -eq $this.Owner.EntryID }) }
  $items | Add-Member ScriptProperty Count { [int]$this.Rows.Count }
  $items | Add-Member ScriptMethod Item { param($i) $this.Rows[$i - 1] }
  return $items
}
function New-HyperTestFolder([string]$id, [string]$name, $parent) {
  $path = if ($null -eq $parent) { '\\owner@example.com' } else { $parent.FolderPath + '\' + $name }
  $made = [pscustomobject]@{ EntryID = $id; Name = $name; StoreID = 'ST'; DefaultItemType = 0; FolderPath = $path; Parent = $parent; UnReadItemCount = 0; Items = $null; Folders = [HyperTestFolders]::new(); PropertyAccessor = (New-HyperTestFolderAccessor) }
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
$store | Add-Member ScriptMethod GetDefaultFolder { param($kind) switch ($kind) { 6 { $inbox } 5 { $fixtureFolders['BB'] } 16 { $fixtureFolders['CC'] } 3 { $fixtureFolders['DD'] } default { $null } } }
$ns = [pscustomobject]@{ DefaultStore = $store; Categories = $master }
$ns | Add-Member ScriptMethod GetDefaultFolder { param($kind) switch ($kind) { 6 { $inbox } 5 { $fixtureFolders['BB'] } 16 { $fixtureFolders['CC'] } 3 { $fixtureFolders['DD'] } default { $null } } }
$ns | Add-Member ScriptMethod CompareEntryIDs { param($x, $y) [string]$x -eq [string]$y }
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
      ['mail.list', { ...page, after: { at: '2026-11-18T09:00:00.0000000Z', key: key('B3') } }],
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
    // Page 2 goes on right after page 1: within the second B2 and B3 share, messages go by key (B3's comes first), so
    // B2 comes next; B1's move skips nothing, the new arrival is not mixed in, and nothing repeats.
    expect(key('B3') < key('B2')).toBe(true);
    expect(value(0).items.map((m: { id: string; at: string }) => [m.id, m.at])).toEqual([['B1', '2026-11-20T09:00:00.0000000Z'], ['B3', '2026-11-18T09:00:00.0000000Z']]);
    expect(value(0).more).toBe(true);
    expect(value(2).items.map((m: { id: string }) => m.id)).toEqual(['B2', 'B4']);
    expect(value(2).more).toBe(true);
    // The cursor is found in the sorted folder; Outlook is never given a date to read.
    expect(result.stderr).not.toContain('filter:');
    // A list separator that no message label holds: refused before anything changes.
    expect(replies[5].message).toMatch(/list separator ";"/);
    // A flag already set keeps its due date: only the unflagged message is flagged, and the result says which kept theirs.
    expect(value(6)).toEqual({ updated: ['F1', 'F2'], failed: [], uncertain: [], flagKept: ['F2'] });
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
 * A mailbox for mail paging and organizing: folders whose items are the messages whose parent they are now, sorted as
 * Outlook sorts them (by the local clock time of the sort field: Received, Created or Modified on each item) and read by
 * place.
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
$fixtureOpenFailures = @{}; $fixtureVersion = 0; $fixtureReads = 0; $fixtureItemHook = $null; $fixtureBeforeSort = $null
$fixtureSortKeys = @{ '[ReceivedTime]' = 'Received'; '[CreationTime]' = 'Created'; '[LastModificationTime]' = 'Modified' }
# A folder's items: the messages whose parent it is now (only unread ones once restricted to them). Outlook sorts them by
# local clock time, so in the hour repeated when clocks go back a newer message can come after an older one, and reads
# them by 1-based place in that order. The order is worked out again whenever fixtureVersion changes (mail arriving,
# leaving or moving); fixtureItemHook runs on every read by place, to change the folder while it is read. Outlook is
# never to be given a date to read: any filter but the unread one is refused.
function New-HyperTestItems($owner, [bool]$unread = $false) {
  $items = [pscustomobject]@{ Owner = $owner; Unread = $unread; Key = 'Received'; Rows = @(); Version = -1 }
  $items | Add-Member ScriptMethod All { return ,@($script:fixtureAll | Where-Object { $_.Parent.EntryID -eq $this.Owner.EntryID -and (!$this.Unread -or $_.UnRead) }) }
  $items | Add-Member ScriptMethod Restrict { param($filter) [Console]::Error.WriteLine('filter:' + $filter); if ($filter -ne '[UnRead] = True') { throw ('Unexpected filter: ' + $filter) }; return (New-HyperTestItems $this.Owner $true) }
  $items | Add-Member ScriptMethod Sort { param($field, $descending) if ($null -ne $script:fixtureBeforeSort) { & $script:fixtureBeforeSort $this.Owner }; $this.Key = $script:fixtureSortKeys[$field]; $this.Version = -1 }
  $items | Add-Member ScriptMethod Fresh {
    if ($this.Version -eq $script:fixtureVersion) { return }
    $key = $this.Key
    $this.Rows = @($this.All() | Sort-Object -Descending -Property @{ Expression = { if ($null -eq $_.$key) { [datetime]::MinValue } else { & $script:fixtureLocal $_.$key } } })
    $this.Version = $script:fixtureVersion
  }
  $items | Add-Member ScriptProperty Count { $this.Fresh(); [int]$this.Rows.Count }
  $items | Add-Member ScriptMethod Item { param($i) $script:fixtureReads++; if ($null -ne $script:fixtureItemHook) { & $script:fixtureItemHook ([int]$i) }; $this.Fresh(); if ($i -lt 1 -or $i -gt $this.Rows.Count) { throw 'Array index out of bounds.' }; $this.Rows[$i - 1] }
  return $items
}
function New-HyperTestFolder([string]$id, [string]$name, $parent) {
  $path = if ($null -eq $parent) { '\\owner@example.com' } else { $parent.FolderPath + '\' + $name }
  $made = [pscustomobject]@{ EntryID = $id; Name = $name; StoreID = 'ST'; DefaultItemType = 0; FolderPath = $path; Parent = $parent; UnReadItemCount = 0; Items = $null; Folders = [HyperTestFolders]::new(); PropertyAccessor = (New-HyperTestFolderAccessor) }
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
  $mail | Add-Member ScriptMethod Move { param($to) [Console]::Error.WriteLine('move:' + $this.EntryID + ':' + $to.EntryID); $this.Parent = $to; $script:fixtureVersion++; return [pscustomobject]@{ EntryID = $this.EntryID + '99' } }
  $mail | Add-Member ScriptMethod Save { [Console]::Error.WriteLine('save:' + $this.EntryID + ':' + $this.UnRead + ':' + $this.Categories) }
  $fixtureMail[$id] = $mail; [void]$fixtureAll.Add($mail); $script:fixtureVersion++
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
# The default store's own lookup gives $null for a default folder it does not have.
$fixtureStoreDefault = { param($kind) switch ($kind) { 6 { $inbox } 5 { $fixtureFolders['BB'] } 16 { $drafts } 3 { $fixtureFolders['DD'] } default { $null } } }
$store | Add-Member ScriptMethod GetDefaultFolder { param($kind) & $script:fixtureStoreDefault $kind }
$ns = [pscustomobject]@{ DefaultStore = $store; Categories = $master }
# The namespace's lookup answers MAPI_E_NOT_FOUND for a default folder the store does not have.
$fixtureDefaultFolder = { param($kind) switch ($kind) { 6 { $inbox } 5 { $fixtureFolders['BB'] } 16 { $drafts } 3 { $fixtureFolders['DD'] } default { throw (New-Object Runtime.InteropServices.COMException 'The attempted operation failed. An object could not be found.', -2147221233) } } }
$ns | Add-Member ScriptMethod GetDefaultFolder { param($kind) & $script:fixtureDefaultFolder $kind }
# Outlook can give one folder more than one EntryID: fixtureSame maps another form to the folder's usual id.
$fixtureSame = @{}
$ns | Add-Member ScriptMethod CompareEntryIDs { param($x, $y) $cx = [string]$x; $cy = [string]$y; if ($script:fixtureSame.ContainsKey($cx)) { $cx = $script:fixtureSame[$cx] }; if ($script:fixtureSame.ContainsKey($cy)) { $cy = $script:fixtureSame[$cy] }; $cx -eq $cy }
$ns | Add-Member ScriptMethod GetFolderFromID { param($id, $storeId) if (!$fixtureFolders.ContainsKey($id)) { throw 'Not found' }; $fixtureFolders[$id] }
# A message no longer there answers MAPI_E_NOT_FOUND; fixtureOpenFailures counts the times Outlook is too busy to open one.
$ns | Add-Member ScriptMethod GetItemFromID {
  param($id, $storeId)
  if ($script:fixtureOpenFailures[[string]$id] -gt 0) { $script:fixtureOpenFailures[[string]$id]--; [Console]::Error.WriteLine('busy:' + $id); throw (New-Object Runtime.InteropServices.COMException('The operation failed.', -2147467259)) }
  if (!$fixtureMail.ContainsKey($id)) { throw (New-Object Runtime.InteropServices.COMException('The message could not be found.', -2147221233)) }
  $fixtureMail[$id]
}
`;
const mailKey = (id: string) => createHash('sha256').update(id.toUpperCase(), 'ascii').digest('hex').slice(0, 16).toUpperCase();
function runMailbox(name: string, fixture: string, steps: [string, unknown][], timeout = 15000) {
  const folder = mkdtempSync(join(tmpdir(), name));
  try {
    const script = join(folder, 'fixture.ps1');
    const input = steps.map(([op, args], i) => JSON.stringify({ id: String(i), op, args })).join('\n') + '\n';
    writeFileSync(script, '﻿' + HyperOutlookScript.replace('\nwhile ($null -ne ($line', '\n' + mailboxMock + fixture + '\nwhile ($null -ne ($line'), 'utf8');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { encoding: 'utf8', input, timeout, windowsHide: true });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr || result.stdout).toBe(0);
    const replies = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    const value = (i: number) => HyperOutlookValues[steps[i]![0] as keyof typeof HyperOutlookValues].parse(replies[i].value) as any;
    return { replies, value, log: result.stderr.trim().split(/\r?\n/).filter(line => line && !line.startsWith('filter:')), stderr: result.stderr };
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

it.skipIf(process.platform !== 'win32')('PowerShell restricts sender and subject before reading items, then checks the actual sender again', () => {
  const fixture = String.raw`
$at = [datetime]'2026-11-20T10:00:00'
for ($i = 1; $i -le 64; $i++) { [void](New-HyperTestMail ('A' + $i) $inbox $at.AddMinutes($i)) }
$match = New-HyperTestMail 'EE' $inbox $at
$match.SenderName = 'בזל, ערן'; $match.Subject = "Sam's project"
$near = New-HyperTestMail 'FF' $inbox $at.AddMinutes(1)
$near.SenderName = 'יערן בזל'; $near.Subject = $match.Subject
$fixtureItemHook = { [Console]::Error.WriteLine('read') }
$inbox | Add-Member -Force ScriptProperty Items {
  $all = New-HyperTestItems $this
  $all | Add-Member -Force ScriptMethod Restrict {
    param($filter)
    [Console]::Error.WriteLine('filter:' + $filter)
    $subset = New-HyperTestItems $this.Owner
    $subset | Add-Member -Force ScriptMethod All { return ,@($script:fixtureMail['EE'], $script:fixtureMail['FF']) }
    return $subset
  }
  return $all
}
`;
  const list = { folder: 'inbox', unreadOnly: false, since: null, before: null, from: 'ערן בזל', subject: "Sam's", max: 10, preview: false, after: null };
  const { replies, value, log, stderr } = runMailbox('HyperTask-Outlook-sender-filter-', fixture, [['mail.list', list]]);
  expect(replies[0].ok, JSON.stringify(replies)).toBe(true);
  expect(log.length).toBeLessThanOrEqual(4);
  expect(stderr).toContain('filter:@SQL=');
  expect(stderr).toContain("'%ערן%'");
  expect(stderr).toContain("'%בזל%'");
  expect(stderr).toContain("'%Sam''s%'");
  expect(value(0).items.map((item: { id: string }) => item.id)).toEqual(['EE']);
}, 20000);

it.skipIf(process.platform !== 'win32')('PowerShell resumes a slow fallback scan after the last complete second and matches SMTP addresses exactly', () => {
  const fixture = String.raw`
$at = [datetime]'2026-11-20T10:00:00'
foreach ($i in 1..5) { [void](New-HyperTestMail ('E' + $i) $inbox $at.AddMinutes(-$i)) }
$fixtureMail['E1'].SenderName = 'dana@example.com'
$fixtureMail['E1'].SenderEmailAddress = 'other@corp.example'
$fixtureMail['E4'].SenderEmailAddress = 'dana@example.com.evil'
$fixtureBeforeSort = { $script:HyperMailPageMs = 12000 }
$fixtureItemHook = { param($i) if ($i -eq 3) { $script:HyperMailPageMs = 0; $script:fixtureItemHook = $null } }
`;
  const list = { folder: 'inbox', unreadOnly: true, since: null, before: null, from: 'dana@example.com', subject: '', max: 10, preview: false, after: null };
  const after = { at: '2026-11-20T09:58:00.0000000Z', key: mailKey('E2') };
  const { replies, value, stderr } = runMailbox('HyperTask-Outlook-slow-folder-', fixture, [
    ['mail.list', list], ['mail.list', { ...list, after }],
  ]);
  expect(replies.every(reply => reply.ok), JSON.stringify(replies)).toBe(true);
  expect(stderr).toContain('filter:[UnRead] = True');
  expect(stderr).toContain('filter:@SQL=');
  expect(value(0)).toMatchObject({ items: [{ id: 'E2' }], capped: true, cappedBy: 'time', scan: after });
  expect(value(1)).toMatchObject({ items: [{ id: 'E3' }, { id: 'E5' }], capped: false });
}, 20000);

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
$fixtureBeforeSort = { param($owner) if ($owner.EntryID -eq 'CC' -and !$script:draftSaved) { $script:draftSaved = $true; $fixtureMail['D3'].Modified = & $utc '2026-11-10T11:00:00' } }
`;
  const page = { unreadOnly: false, since: null, before: null, from: '', subject: '', max: 2, preview: false };
  const { replies, value, stderr } = runMailbox('HyperTask-Outlook-dst-', fixture, [
    ['mail.list', { ...page, folder: 'inbox', after: null }],
    ['mail.list', { ...page, folder: 'inbox', after: { at: '2026-10-24T23:10:00.0000000Z', key: mailKey('E3') } }],
    ['mail.list', { ...page, folder: 'inbox', after: null, since: '2026-10-24T22:00:00.000Z', before: '2026-10-24T23:00:00.000Z' }],
    ['mail.list', { ...page, folder: 'drafts', max: 1, after: null }],
    ['mail.list', { ...page, folder: 'drafts', max: 1, after: { at: '2026-11-10T10:00:00.0000000Z', key: mailKey('D1') } }],
    ['mail.list', { ...page, folder: 'drafts', max: 1, after: { at: '2026-11-10T09:00:00.0000000Z', key: mailKey('D2') } }],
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
  // since/before are compared exactly in UTC.
  expect(ids(2).map(([id]: [string]) => id)).toEqual(['E2']);
  // Drafts go by creation: saving D3 between pages neither hides nor repeats it.
  expect([3, 4, 5].flatMap(i => value(i).items.map((m: { id: string }) => m.id))).toEqual(['D1', 'D2', 'D3']);
  expect([3, 4, 5].map(i => value(i).more)).toEqual([true, true, false]);
  // Outlook sorted each folder, newest first, and was never given a date to read.
  expect(stderr).not.toContain('filter:');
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
  expect(value(3)).toEqual({ updated: ['C3'], failed: [], uncertain: [], flagKept: [] });
  // Outlook refuses the second new category: the first, added just before, is removed again and no message changes.
  expect(replies[4]).toMatchObject({ kind: 'state', message: expect.stringMatching(/could not add the category "Boom".*nothing was changed/) });
  expect(value(5).map((c: { name: string }) => c.name)).toEqual(['Finance', 'Travel']);
  // A source folder renamed after approval stops the call.
  expect(replies[6].message).toMatch(/folder of a message was renamed or moved after approval/);
  expect(replies[7].message).toMatch(/folder of a message was renamed or moved after approval/);
  expect(log).toEqual(['category:Travel', 'save:C3:True:Travel', 'category:Alpha', 'uncategory:Alpha', 'save:C4:False:Keep']);
}, 20000);

it.skipIf(process.platform !== 'win32')('PowerShell never guesses a time in the repeated hour, removes only categories a failed call added, and compares folder paths exactly', () => {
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
  // Rollback reaches only the names this call added, removing each by its place. "Alpha" could not be found because the
  // list could not be read at that moment, so it is reported as possibly left behind rather than claimed gone. "Sticky",
  // whose Add failed, is never removed (another Outlook client may have just created it) but, being in the list, is named
  // too; "Later", which the call never reached, stays untouched.
  expect(replies[1].message).toMatch(/could not add the category "Sticky".*may still be in your category list: "Alpha", "Sticky"/);
  expect(value(2).map((c: { name: string }) => c.name)).toEqual(['Finance', 'Alpha', 'Sticky', 'Later']);
  // Read on its own, a message in the repeated hour shows a time off by at most the clock change, never its last-edit time.
  expect(Math.abs(Date.parse(value(5).received) - Date.parse('2026-10-24T22:50:00Z'))).toBeLessThanOrEqual(3_600_000);
  // The same-looking path written with a combining accent is a different path.
  expect(replies[3].message).toMatch(/folder of a message was renamed or moved after approval/);
  expect(log).toEqual(['at:unreadable', 'at:unreadable', 'category:Alpha', 'category:Sticky', 'save:C9:False:Keep']);
}, 20000);

it.skipIf(process.platform !== 'win32')('PowerShell compares since/before on full-precision times and keeps pages whole across a shared second', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
# Inbox: messages a fraction of a second either side of 10:00:00 and 11:00:00, two of them in the same second.
foreach ($row in @(@('5A', '2026-11-20T09:59:59.6'), @('5B', '2026-11-20T10:00:00.4'), @('5C', '2026-11-20T10:00:00.7'), @('5D', '2026-11-20T10:59:59.9'), @('5E', '2026-11-20T11:00:00.2'))) { [void](New-HyperTestMail $row[0] $inbox (& $utc $row[1])) }
`;
  const page = { unreadOnly: false, from: '', subject: '', preview: false, after: null };
  const range = { since: '2026-11-20T10:00:00Z', before: '2026-11-20T11:00:00Z' };
  const { replies, value } = runMailbox('HyperTask-Outlook-precision-', fixture, [
    ['mail.list', { ...page, ...range, folder: 'inbox', max: 10 }],
    ['mail.list', { ...page, ...range, folder: 'inbox', max: 10, since: '2026-11-20T10:00:00.500Z' }],
    ['mail.list', { ...page, ...range, folder: 'inbox', max: 2 }],
    ['mail.list', { ...page, ...range, folder: 'inbox', max: 2, after: { at: '2026-11-20T10:00:00.0000000Z', key: mailKey('5B') } }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true, true, true, true]);
  const ids = (i: number) => value(i).items.map((m: { id: string; at: string }) => [m.id, m.at]);
  // Within a second, messages go by key: 5B's sorts before 5C's.
  expect(mailKey('5B') < mailKey('5C')).toBe(true);
  // A message is inside since/before by its exact time; each listed message and the cursor carry the time to the second.
  expect(ids(0)).toEqual([['5D', '2026-11-20T10:59:59.0000000Z'], ['5B', '2026-11-20T10:00:00.0000000Z'], ['5C', '2026-11-20T10:00:00.0000000Z']]);
  // A bound with a fraction of a second (the bridge allows one) splits a second exactly.
  expect(ids(1).map(([id]: [string]) => id)).toEqual(['5D', '5C']);
  // Two messages in one second, split across pages: the second page has the other one, nothing skipped or repeated.
  expect(ids(2).map(([id]: [string]) => id)).toEqual(['5D', '5B']);
  expect(value(2).more).toBe(true);
  expect(ids(3).map(([id]: [string]) => id)).toEqual(['5C']);
  expect(value(3).more).toBe(false);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell starts a continuation at its cursor’s place in the sorted folder, never reading the mail earlier pages covered', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
# Projects: three messages newer than the cursor below (already handled), then older ones.
foreach ($row in @(@('6A', '2026-11-20T10:00:00'), @('6B', '2026-11-20T10:30:00'), @('6C', '2026-11-20T11:00:00'), @('7A', '2026-11-19T09:00:00'), @('7B', '2026-11-18T09:00:00'), @('7C', '2026-11-17T09:00:00'))) { [void](New-HyperTestMail $row[0] $projects (& $utc $row[1])) }
# Archive: six messages earlier pages already handled (within an hour after the cursor), then one that is next.
foreach ($n in 1..6) { [void](New-HyperTestMail ('8' + $n) $fixtureFolders['AE'] (& $utc ('2026-11-20T09:' + (10 * $n - 1).ToString('00') + ':00'))) }
[void](New-HyperTestMail '89' $fixtureFolders['AE'] (& $utc '2026-11-20T08:00:00'))
# Three items looked at per call: a walk from the top of either folder would stop before reaching the next message.
$HyperMailLookLimit = 3
`;
  const page = { unreadOnly: false, from: '', subject: '', preview: false, since: null, before: null, max: 10 };
  const cursor = { at: '2026-11-20T09:00:00.0000000Z', key: '0000000000000000' };
  const { replies, value, stderr } = runMailbox('HyperTask-Outlook-bounded-', fixture, [
    ['mail.list', { ...page, folder: 'A1', after: cursor }],
    ['mail.list', { ...page, folder: 'A1', after: { at: '2026-11-19T09:00:00.0000000Z', key: mailKey('7A') } }],
    ['mail.list', { ...page, folder: 'AE', after: cursor }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true, true, true]);
  // The binary search starts each page at its cursor: the newer, handled mail is never looked at, so three looks suffice.
  expect(value(0)).toMatchObject({ items: [{ id: '7A' }, { id: '7B' }, { id: '7C' }], more: false, capped: false, scan: null });
  expect(value(1)).toMatchObject({ items: [{ id: '7B' }, { id: '7C' }], more: false, capped: false, scan: null });
  expect(value(2)).toMatchObject({ items: [{ id: '89' }], more: false, capped: false, scan: null });
  expect(stderr).not.toContain('filter:');
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell pages more than 100 messages sharing one second to the end, with no repeats and no skips', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
$second = & $utc '2026-11-21T08:00:00'
foreach ($n in 1..151) { [void](New-HyperTestMail ('9' + $n.ToString('X3')) $fixtureFolders['AE'] $second.AddMilliseconds(3 * $n)) }
[void](New-HyperTestMail '9A00' $fixtureFolders['AE'] (& $utc '2026-11-21T08:00:01'))
[void](New-HyperTestMail '9B00' $fixtureFolders['AE'] (& $utc '2026-11-21T07:59:59.999'))
`;
  const at = '2026-11-21T08:00:00.0000000Z';
  const crowded = Array.from({ length: 151 }, (_, i) => '9' + (i + 1).toString(16).toUpperCase().padStart(3, '0')).sort((x, y) => mailKey(x) < mailKey(y) ? -1 : 1);
  const page = { folder: 'AE', unreadOnly: false, since: null, before: null, from: '', subject: '', max: 50, preview: false };
  // Each page's cursor is its last message's second and key, as outlook_list_messages makes it.
  const { replies, value } = runMailbox('HyperTask-Outlook-crowded-', fixture, [
    ['mail.list', { ...page, after: null }],
    ['mail.list', { ...page, after: { at, key: mailKey(crowded[48]!) } }],
    ['mail.list', { ...page, after: { at, key: mailKey(crowded[98]!) } }],
    ['mail.list', { ...page, after: { at, key: mailKey(crowded[148]!) } }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true, true, true, true]);
  const pages = [0, 1, 2, 3].map(i => value(i).items.map((m: { id: string }) => m.id));
  expect(pages.map(p => p.length)).toEqual([50, 50, 50, 3]);
  expect([0, 1, 2, 3].map(i => value(i).more)).toEqual([true, true, true, false]);
  expect(pages.flat()).toEqual(['9A00', ...crowded, '9B00']);
  expect(value(1).items.every((m: { at: string }) => m.at === at)).toBe(true);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell tells folders apart by Outlook’s own EntryID comparison, and refuses folder tools when Outlook does not say which folder is Junk Email', () => {
  const fixture = String.raw`
# Outlook gives the mailbox root and Deleted Items a second EntryID each.
$fixtureSame['F0F0'] = 'F0'; $fixtureSame['DDDD'] = 'DD'
$altRoot = [pscustomobject]@{ EntryID = 'F0F0'; Name = ''; StoreID = 'ST'; DefaultItemType = 0; FolderPath = $root.FolderPath; Parent = $null }
$altDeleted = [pscustomobject]@{ EntryID = 'DDDD'; Name = 'Deleted Items'; StoreID = 'ST'; DefaultItemType = 0; FolderPath = $fixtureFolders['DD'].FolderPath; Parent = $root }
# An ordinary top-level folder whose parent comes back as the root's other id, and a folder in Deleted Items whose parent
# comes back as Deleted Items' other id.
$clients = New-HyperTestFolder 'A7' 'Clients' $root; $clients.Parent = $altRoot
$old = New-HyperTestFolder 'A8' 'Old' $fixtureFolders['DD']; $old.Parent = $altDeleted
[void](New-HyperTestMail 'A71' $clients ([datetime]::SpecifyKind((New-Object datetime 2026, 11, 20, 9, 0, 0), 'Utc')))
# A message whose folder Outlook gives as Archive's other id, which the card's text check cannot tell is Archive.
$fixtureSame['AEAE'] = 'AE'
$altArchive = [pscustomobject]@{ EntryID = 'AEAE'; Name = 'Archive'; StoreID = 'ST'; DefaultItemType = 0; FolderPath = $fixtureFolders['AE'].FolderPath; Parent = $root; PropertyAccessor = (New-HyperTestFolderAccessor) }
$fixtureFolders['AEAE'] = $altArchive
[void](New-HyperTestMail 'AE1' $altArchive ([datetime]::SpecifyKind((New-Object datetime 2026, 11, 20, 9, 0, 0), 'Utc')))
# The first time it is asked, Outlook fails to give Junk Email (not "not found": it cannot say).
$junkFailures = 1
$store | Add-Member -Force ScriptMethod GetDefaultFolder { param($kind) if ($kind -eq 23 -and $script:junkFailures -gt 0) { $script:junkFailures--; throw 'Outlook is busy.' }; & $script:fixtureStoreDefault $kind }
`;
  const list = { unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null };
  const { replies, value, log } = runMailbox('HyperTask-Outlook-entryids-', fixture, [
    ['mail.folder', { id: 'A7' }],
    ['mail.folder', { id: 'A7' }],
    ['mail.list', { ...list, folder: 'A7' }],
    ['mail.folder', { id: 'A8' }],
    ['mail.list', { ...list, folder: 'A8' }],
    ['mail.move', { ids: ['AE1'], folder: 'AE', folderPath: 'Archive', expect: ['AEAE'], expectPaths: ['Archive'], account: 'owner@example.com' }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([false, true, true, false, false, false]);
  expect(replies[0].message).toMatch(/Outlook did not say which folder is Junk Email, so HyperTask can.t check folders/);
  // The root's other id is still the root: the folder is ordinary, and top-level.
  expect(value(1)).toMatchObject({ id: 'A7', path: 'Clients', kind: 'folder' });
  expect(value(2).items.map((m: { id: string }) => m.id)).toEqual(['A71']);
  // Deleted Items' other id is still Deleted Items: the folder inside it is refused.
  for (const i of [3, 4]) expect(replies[i].message).toMatch(/Only mail folders in your mailbox can be used/);
  // A move into the folder a message is already in, named by another form of its id, is refused before anything moves.
  expect(replies[5].message).toMatch(/"Mail AE1" is already in that folder \(Archive\); nothing was moved\. Leave it out/);
  expect(log).toEqual([]);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell says when deep folders were left out, accepts a folder only below usable folders up to the root, and reports uncertain moves and saves apart', () => {
  const fixture = String.raw`
# Inbox/E02/.../E14 (20 levels) and Deleted Items/D01/.../D14, plus a folder Outlook gives no way up for.
$up = $inbox; foreach ($n in 2..20) { $up = New-HyperTestFolder ('E' + $n.ToString('X2')) ('L' + $n) $up }
$up = $fixtureFolders['DD']; foreach ($n in 1..20) { $up = New-HyperTestFolder ('D' + $n.ToString('X2')) ('X' + $n) $up }
[void](New-HyperTestFolder 'A0B' 'Lost' $null)
# A01's Move fails after Outlook moved it; A02's Save fails; A03's importance cannot be set, so it is never saved.
foreach ($id in @('A01', 'A02', 'A03', 'A04', 'AF1', 'AF2')) { [void](New-HyperTestMail $id $projects ([datetime]::SpecifyKind((New-Object datetime 2026, 11, 20, 9, 0, 0), 'Utc'))) }
$fixtureMail['A01'] | Add-Member -Force ScriptMethod Move { param($to) [Console]::Error.WriteLine('move:' + $this.EntryID + ':' + $to.EntryID); $this.Parent = $to; throw 'The operation failed.' }
$fixtureMail['A02'] | Add-Member -Force ScriptMethod Save { [Console]::Error.WriteLine('savefail:' + $this.EntryID); throw 'The operation failed.' }
$fixtureMail['A03'] | Add-Member -Force ScriptProperty Importance { 1 } { param($value) throw 'Importance cannot be set.' }
# AF2 is flagged; AF1 is not.
$fixtureMail['AF2'].FlagStatus = 2
foreach ($id in @('AF1', 'AF2')) { $fixtureMail[$id] | Add-Member ScriptMethod MarkAsTask { param($kind) [Console]::Error.WriteLine('flag:' + $this.EntryID + ':' + $kind) } }
`;
  const account = 'owner@example.com';
  const update = { expect: ['A1', 'A1'], expectPaths: ['Inbox/Projects', 'Inbox/Projects'], account, read: null, flag: null, addCategories: [], removeCategories: [], createCategories: [], importance: null };
  const { replies, value, log } = runMailbox('HyperTask-Outlook-folders-', fixture, [
    ['mail.folders', undefined],
    ['mail.folder', { id: 'E14' }],
    ['mail.folder', { id: 'D14' }],
    ['mail.folder', { id: 'A0B' }],
    ['mail.list', { folder: 'D14', unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null }],
    ['mail.move', { ids: ['A01', 'A04'], folder: 'AE', folderPath: 'Archive', expect: ['A1', 'A1'], expectPaths: ['Inbox/Projects', 'Inbox/Projects'], account }],
    ['mail.update', { ...update, ids: ['A02', 'A03'], importance: 2 }],
    ['mail.update', { ...update, ids: ['AF1', 'AF2'], flag: 'complete' }],
    ['mail.update', { ...update, ids: ['AF2'], expect: ['A1'], expectPaths: ['Inbox/Projects'], flag: 'complete' }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true, true, false, false, false, true, true, false, true]);
  // The walk lists eight levels and says it left deeper folders out.
  const paths = value(0).folders.map((f: { path: string }) => f.path);
  expect(paths).toContain('Inbox/L2/L3/L4/L5/L6/L7/L8');
  expect(paths).not.toContain('Inbox/L2/L3/L4/L5/L6/L7/L8/L9');
  expect(value(0).truncated).toBe(true);
  // A deep folder by id is used when every folder up to the root is usable; one deep in Deleted Items, or one whose way up
  // does not reach the root, is refused, for every op that takes a folder.
  expect(value(1)).toMatchObject({ id: 'E14', kind: 'folder' });
  for (const i of [2, 3, 4]) expect(replies[i].message).toMatch(/Only mail folders in your mailbox can be used/);
  // A Move that failed may still have moved the message: reported apart, never as not moved.
  expect(value(5)).toEqual({ moved: [{ id: 'A04', newId: 'A0499' }], failed: [], uncertain: [{ id: 'A01', error: expect.stringMatching(/The operation failed/) }] });
  // A failed Save may have written the change; a change that failed before Save did not.
  expect(value(6)).toEqual({ updated: [], failed: [{ id: 'A03', error: expect.stringMatching(/Importance cannot be set/) }], uncertain: [{ id: 'A02', error: expect.stringMatching(/The operation failed/) }], flagKept: [] });
  // Complete is refused for an unflagged message before anything changes; a flagged one is completed.
  expect(replies[7].message).toMatch(/Nothing was changed: "Mail AF1" has no follow-up flag to mark complete/);
  expect(value(8)).toEqual({ updated: ['AF2'], failed: [], uncertain: [], flagKept: [] });
  expect(log).toEqual(['move:A01:AE', 'move:A04:AE', 'savefail:A02', 'flag:AF2:5', 'save:AF2:True:']);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell lists the same mail whatever the regional date and time format, as Outlook is never given a date to read', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
# 4A and 4B are inside since/before; 4C (in June), 4D and 4E are not.
foreach ($row in @(@('4E', '2026-11-09T09:00:00'), @('4A', '2026-11-07T10:00:00'), @('4B', '2026-11-06T09:00:00'), @('4D', '2026-11-01T09:00:00'), @('4C', '2026-06-01T09:00:00'))) { [void](New-HyperTestMail $row[0] $inbox (& $utc $row[1])) }
`;
  const list = { folder: 'inbox', unreadOnly: false, from: '', subject: '', max: 10, preview: false, after: null, since: '2026-11-05T00:30:00Z', before: '2026-11-08T00:30:00Z' };
  const ids = (page: { items: { id: string }[] }) => page.items.map(m => m.id);
  // Day first (11/4 would be 11 April), and a short time format without minutes, in Israel time.
  const dayFirst = runMailbox('HyperTask-Outlook-day-first-', fixture + '\n[Threading.Thread]::CurrentThread.CurrentCulture = [Globalization.CultureInfo]::GetCultureInfo(\'en-GB\')\n', [['mail.list', list]]);
  const hours = runMailbox('HyperTask-Outlook-hours-', fixture + String.raw`
$fixtureZone = [TimeZoneInfo].GetField('s_cachedData', [Reflection.BindingFlags]'NonPublic,Static').GetValue($null)
$fixtureZone.GetType().GetField('m_localTimeZone', [Reflection.BindingFlags]'NonPublic,Instance').SetValue($fixtureZone, [TimeZoneInfo]::FindSystemTimeZoneById('Israel Standard Time'))
$hours = [Globalization.CultureInfo]::GetCultureInfo('en-US').Clone(); $hours.DateTimeFormat.ShortTimePattern = 'HH'
[Threading.Thread]::CurrentThread.CurrentCulture = $hours
`, [['mail.list', list]]);
  for (const run of [dayFirst, hours]) {
    expect(run.replies.map(reply => reply.ok), JSON.stringify(run.replies)).toEqual([true]);
    expect(run.value(0)).toMatchObject({ more: false, capped: false });
    expect(ids(run.value(0))).toEqual(['4A', '4B']);
    expect(run.stderr).not.toContain('filter:');
  }
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell stops a page right before a message a busy Outlook could not open, and passes over one that is gone', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
foreach ($row in @(@('B1', '10'), @('B2', '09'), @('B3', '08'), @('B4', '07'), @('B6', '06'))) { [void](New-HyperTestMail $row[0] $inbox (& $utc ('2026-11-20T' + $row[1] + ':00:00'))) }
[void](New-HyperTestMail 'C5' $projects (& $utc '2026-11-20T10:00:00'))
# B2 opens on the second try; B3 only on a later call; C5 never. B4 left the mailbox after it was looked at.
$fixtureOpenFailures['B2'] = 1; $fixtureOpenFailures['B3'] = 2; $fixtureOpenFailures['C5'] = 9
$fixtureMail.Remove('B4')
`;
  const list = { unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false };
  const { replies, value, log } = runMailbox('HyperTask-Outlook-busy-', fixture, [
    ['mail.list', { ...list, folder: 'inbox', after: null }],
    ['mail.list', { ...list, folder: 'inbox', after: { at: '2026-11-20T09:00:00.0000000Z', key: mailKey('B2') } }],
    ['mail.list', { ...list, folder: 'A1', after: null }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true, true, false]);
  // B3 could not be opened: the page stops right before it and says there is more, never that the folder ended.
  expect(value(0)).toMatchObject({ more: true, busy: true, capped: false });
  expect(value(0).items.map((m: { id: string; key: string }) => [m.id, m.key])).toEqual([['B1', mailKey('B1')], ['B2', mailKey('B2')]]);
  // The next page has B3; B4, which Outlook no longer finds, is passed over.
  expect(value(1)).toMatchObject({ more: false, busy: false });
  expect(value(1).items.map((m: { id: string }) => m.id)).toEqual(['B3', 'B6']);
  // A busy Outlook before anything was collected is an error, never an empty page.
  expect(replies[2].message).toMatch(/Outlook was busy.*nothing was listed.*does not mean there is no more mail/);
  expect(log).toEqual(['busy:B2', 'busy:B3', 'busy:B3', 'busy:C5', 'busy:C5']);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell pages on when the look limit lands inside a shared second, and when a continuation crosses the check limit inside one', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
# Archive: E1, E2, then three messages in one second, then E9.
foreach ($row in @(@('E1', '11:00:00'), @('E2', '10:30:00'), @('EA', '10:00:00.1'), @('EB', '10:00:00.2'), @('EC', '10:00:00.3'), @('E9', '09:00:00'))) { [void](New-HyperTestMail $row[0] $fixtureFolders['AE'] (& $utc ('2026-11-20T' + $row[1]))) }
# Inbox: D4 and D5 share a second.
foreach ($row in @(@('D1', '12:00:00'), @('D2', '11:00:00'), @('D3', '10:00:00'), @('D4', '09:00:00.2'), @('D5', '09:00:00.6'), @('D6', '08:00:00'), @('D7', '07:00:00'))) { [void](New-HyperTestMail $row[0] $inbox (& $utc ('2026-11-20T' + $row[1]))) }
`;
  const list = { unreadOnly: false, since: null, before: null, from: '', subject: '', max: 50, preview: false };
  const shared = ['EA', 'EB', 'EC'].sort((x, y) => mailKey(x) < mailKey(y) ? -1 : 1);
  const tied = ['D4', 'D5'].sort((x, y) => mailKey(x) < mailKey(y) ? -1 : 1);
  // Lowered limits: five items looked at per call in the first run, three messages checked per call in the second.
  const look = runMailbox('HyperTask-Outlook-look-', fixture + '\n$HyperMailLookLimit = 5\n', [
    ['mail.list', { ...list, folder: 'AE', after: null }],
    ['mail.list', { ...list, folder: 'AE', after: { at: '2026-11-20T10:30:00.0000000Z', key: mailKey('E2') } }],
  ]);
  const check = runMailbox('HyperTask-Outlook-check-', fixture + '\n$HyperMailCheckLimit = 3\n', [
    ['mail.list', { ...list, folder: 'inbox', after: { at: '2026-11-20T12:00:00.0000000Z', key: mailKey('D1') } }],
    ['mail.list', { ...list, folder: 'inbox', after: { at: '2026-11-20T09:00:00.0000000Z', key: mailKey(tied[1]!) } }],
  ]);
  expect([...look.replies, ...check.replies].map(reply => reply.ok), JSON.stringify([...look.replies, ...check.replies])).toEqual([true, true, true, true]);
  const value = (i: number) => i < 2 ? look.value(i) : check.value(i - 2);
  const ids = (i: number) => value(i).items.map((m: { id: string }) => m.id);
  // The look limit is reached while the shared second is being read: the page stops after E2, the last second it finished.
  expect(value(0)).toMatchObject({ more: false, capped: true, cappedBy: 'look', scan: { at: '2026-11-20T10:30:00.0000000Z', key: mailKey('E2') } });
  expect(ids(0)).toEqual(['E1', 'E2']);
  // From there, the whole shared second and the rest, nothing skipped or repeated.
  expect(value(1)).toMatchObject({ more: false, capped: false });
  expect(ids(1)).toEqual([...shared, 'E9']);
  // A continuation crosses the check limit (3 here) inside D4 and D5's second: it finishes that second, then stops.
  expect(value(2)).toMatchObject({ more: false, capped: true, cappedBy: 'check', scan: { at: '2026-11-20T09:00:00.0000000Z', key: mailKey(tied[1]!) } });
  expect(ids(2)).toEqual(['D2', 'D3', ...tied]);
  expect(value(3)).toMatchObject({ more: false, capped: false });
  expect(ids(3)).toEqual(['D6', 'D7']);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell finds left-out folders through the store, refuses on any failed lookup, and treats an unreadable hidden flag as hidden', () => {
  const fixture = String.raw`
# Junk Email exists; a hidden folder; Inbox/Secret, whose hidden flag Outlook cannot read, with a folder and mail inside.
$junk = New-HyperTestFolder 'BE' 'Junk Email' $root
$hiddenFolder = New-HyperTestFolder 'B0' 'Hidden' $root; $hiddenFolder.PropertyAccessor = New-HyperTestFolderAccessor 'hidden'
$secret = New-HyperTestFolder 'A5' 'Secret' $inbox; $secret.PropertyAccessor = New-HyperTestFolderAccessor 'broken'
$inner = New-HyperTestFolder 'A6' 'Inner' $secret
[void](New-HyperTestMail 'A61' $inner ([datetime]::SpecifyKind((New-Object datetime 2026, 11, 20, 9, 0, 0), 'Utc')))
# The store has Junk Email and no Outbox, Sync Issues or RSS Feeds (its lookup gives $null for them). The first time it is
# asked for Junk Email, Outlook answers "not found", which it can also answer for a folder that exists.
$fixtureStoreDefault = { param($kind) switch ($kind) { 6 { $inbox } 5 { $fixtureFolders['BB'] } 16 { $drafts } 3 { $fixtureFolders['DD'] } 23 { $junk } default { $null } } }
$junkNotFound = 1
$store | Add-Member -Force ScriptMethod GetDefaultFolder { param($kind) if ($kind -eq 23 -and $script:junkNotFound -gt 0) { $script:junkNotFound--; throw (New-Object Runtime.InteropServices.COMException('The attempted operation failed. An object could not be found.', -2147221233)) }; & $script:fixtureStoreDefault $kind }
`;
  const list = { unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null };
  const { replies, value } = runMailbox('HyperTask-Outlook-special-', fixture, [
    ['mail.folders', undefined],
    ['mail.folders', undefined],
    ['mail.folder', { id: 'A5' }],
    ['mail.folder', { id: 'A6' }],
    ['mail.list', { ...list, folder: 'A6' }],
    ['mail.folder', { id: 'BE' }],
    ['mail.folder', { id: 'B0' }],
    ['mail.folder', { id: 'A1' }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([false, true, false, false, false, false, false, true]);
  // "Not found" for Junk Email is never taken for "no Junk Email folder".
  expect(replies[0].message).toMatch(/Outlook did not say which folder is Junk Email, so HyperTask can.t check folders/);
  // Folders the store does not have are simply absent; Junk Email, the hidden folder, and the folder whose hidden flag
  // cannot be read, with everything inside it, are left out.
  expect(value(1).folders.map((f: { path: string }) => f.path)).toEqual(['Inbox', 'Inbox/Projects', 'Drafts', 'Sent Items', 'Archive']);
  for (const i of [2, 3, 4, 5, 6]) expect(replies[i].message).toMatch(/Only mail folders in your mailbox can be used/);
  expect(value(7)).toMatchObject({ id: 'A1', path: 'Inbox/Projects' });
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell takes “not found” for Conflicts or RSS Feeds as no such folder and leaves out folders with that name', () => {
  const fixture = String.raw`
# Outlook answers "not found" for Conflicts and RSS Feeds every time, and once for Outbox, which every mailbox has.
$conflicts = New-HyperTestFolder 'E0' 'Conflicts' $root
$inner = New-HyperTestFolder 'E1' 'Inner' $conflicts
[void](New-HyperTestMail 'E11' $inner ([datetime]::SpecifyKind((New-Object datetime 2026, 11, 20, 9, 0, 0), 'Utc')))
[void](New-HyperTestFolder 'E2' 'rss feeds' $inbox)
$outboxNotFound = 1
$fixtureStoreDefaultBefore = $fixtureStoreDefault
$store | Add-Member -Force ScriptMethod GetDefaultFolder { param($kind)
  $notFound = New-Object Runtime.InteropServices.COMException('The attempted operation failed. An object could not be found.', -2147221233)
  if ($kind -in @(19, 25)) { throw $notFound }
  if ($kind -eq 4 -and $script:outboxNotFound -gt 0) { $script:outboxNotFound--; throw $notFound }
  & $script:fixtureStoreDefaultBefore $kind }
`;
  const list = { unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null };
  const { replies, value } = runMailbox('HyperTask-Outlook-not-found-', fixture, [
    ['mail.folders', undefined],
    ['mail.folders', undefined],
    ['mail.folder', { id: 'E0' }],
    ['mail.folder', { id: 'E1' }],
    ['mail.folder', { id: 'E2' }],
    ['mail.list', { ...list, folder: 'E1' }],
    ['mail.folder', { id: 'A1' }],
    ['mail.read', { id: 'E11', maxChars: 100 }],
    ['mail.read', { id: 'E11', maxChars: 0 }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([false, true, false, false, false, false, true, false, false]);
  // "Not found" for Outbox still refuses: every mailbox has one.
  expect(replies[0].message).toMatch(/Outlook did not say which folder is Outbox, so HyperTask can.t check folders/);
  expect(value(1).folders.map((f: { path: string }) => f.path)).toEqual(['Inbox', 'Inbox/Projects', 'Drafts', 'Sent Items', 'Archive']);
  for (const i of [2, 3, 4, 5]) expect(replies[i].message).toMatch(/Only mail folders in your mailbox can be used/);
  expect(value(6)).toMatchObject({ id: 'A1', path: 'Inbox/Projects' });
  // A message inside a left-out folder cannot be read by its id either, not even its header.
  for (const i of [7, 8]) expect(replies[i].message).toMatch(/That message is not in a mail folder HyperTask can use/);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell refuses a folder when a folder above it gives no id, so one inside Deleted Items is never taken for an ordinary one', () => {
  const fixture = String.raw`
# Deleted Items/Old, where Deleted Items, read on the way up from Old, gives no EntryID.
$deleted = $fixtureFolders['DD']
$old = New-HyperTestFolder 'D7' 'Old' $deleted
$old.Parent = [pscustomobject]@{ EntryID = $null; Name = 'Deleted Items'; StoreID = 'ST'; DefaultItemType = 0; FolderPath = $deleted.FolderPath; Parent = $root; PropertyAccessor = (New-HyperTestFolderAccessor) }
[void](New-HyperTestMail 'D71' $old ([datetime]::SpecifyKind((New-Object datetime 2026, 11, 20, 9, 0, 0), 'Utc')))
# Inbox/Projects/Kept, where Projects, read on the way up from Kept, gives an empty EntryID.
$kept = New-HyperTestFolder 'A7' 'Kept' $projects
$kept.Parent = [pscustomobject]@{ EntryID = ''; Name = 'Projects'; StoreID = 'ST'; DefaultItemType = 0; FolderPath = $projects.FolderPath; Parent = $inbox; PropertyAccessor = (New-HyperTestFolderAccessor) }
`;
  const list = { unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null };
  const { replies, value } = runMailbox('HyperTask-Outlook-blank-parent-', fixture, [
    ['mail.folder', { id: 'D7' }],
    ['mail.list', { ...list, folder: 'D7' }],
    ['mail.folder', { id: 'A7' }],
    ['mail.folder', { id: 'A1' }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([false, false, false, true]);
  for (const i of [0, 1, 2]) expect(replies[i].message).toMatch(/Only mail folders in your mailbox can be used/);
  expect(value(3)).toMatchObject({ id: 'A1', path: 'Inbox/Projects' });
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell passes over a message that moved out of the listed folder keeping its id, and stops before one whose folder Outlook cannot give', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
$junk = New-HyperTestFolder 'BE' 'Junk Email' $root
foreach ($row in @(@('C1', '10'), @('C2', '09'), @('C3', '08'), @('C4', '07'))) { [void](New-HyperTestMail $row[0] $inbox (& $utc ('2026-11-20T' + $row[1] + ':00:00'))) }
# Reading C2's subject is reading its summary.
$fixtureMail['C2'] | Add-Member -Force ScriptProperty Subject { [Console]::Error.WriteLine('summary:C2'); 'Mail C2' }
# After it was looked at, C2 moves to Junk Email and keeps its id; the first time C3 is opened, Outlook gives no folder for it.
$fixtureParentless = @{ 'C3' = 1 }
$ns | Add-Member -Force ScriptMethod GetItemFromID {
  param($id, $storeId)
  if ($id -eq 'C2') { $script:fixtureMail['C2'].Parent = $script:junk; $script:fixtureVersion++ }
  if ($script:fixtureParentless[[string]$id] -gt 0) { $script:fixtureParentless[[string]$id]--; [Console]::Error.WriteLine('noparent:' + $id); return [pscustomobject]@{ EntryID = $id; Parent = $null } }
  if (!$script:fixtureMail.ContainsKey($id)) { throw (New-Object Runtime.InteropServices.COMException('The message could not be found.', -2147221233)) }
  $script:fixtureMail[$id]
}
`;
  const list = { folder: 'inbox', unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false };
  const { replies, value, log } = runMailbox('HyperTask-Outlook-moved-away-', fixture, [
    ['mail.list', { ...list, after: null }],
    ['mail.list', { ...list, after: { at: '2026-11-20T10:00:00.0000000Z', key: mailKey('C1') } }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true, true]);
  // C2, now in Junk Email, is passed over unread; C3 stops the page right before it, never ending the listing.
  expect(value(0)).toMatchObject({ more: true, busy: true });
  expect(value(0).items.map((m: { id: string }) => m.id)).toEqual(['C1']);
  expect(value(1)).toMatchObject({ more: false, busy: false });
  expect(value(1).items.map((m: { id: string }) => m.id)).toEqual(['C3', 'C4']);
  expect(log).toEqual(['noparent:C3']);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell reports a confirmed move whose new id is too long to return by its previous id, keeping every other move', () => {
  const fixture = String.raw`
foreach ($id in @('A07', 'A08')) { [void](New-HyperTestMail $id $projects ([datetime]::SpecifyKind((New-Object datetime 2026, 11, 20, 9, 0, 0), 'Utc'))) }
# Outlook moves A07 and gives it a 2,050-character id, longer than any the reply may carry.
$fixtureMail['A07'] | Add-Member -Force ScriptMethod Move { param($to) [Console]::Error.WriteLine('move:' + $this.EntryID + ':' + $to.EntryID); $this.Parent = $to; return [pscustomobject]@{ EntryID = 'AB' * 1025 } }
`;
  const { replies, value, log } = runMailbox('HyperTask-Outlook-long-id-', fixture, [
    ['mail.move', { ids: ['A07', 'A08'], folder: 'AE', folderPath: 'Archive', expect: ['A1', 'A1'], expectPaths: ['Inbox/Projects', 'Inbox/Projects'], account: 'owner@example.com' }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true]);
  // Read as the bridge reads it: both moves are confirmed, the long id is left out.
  expect(value(0)).toEqual({ moved: [{ id: 'A07', newId: null, newIdMissing: true }, { id: 'A08', newId: 'A0899' }], failed: [], uncertain: [] });
  expect(JSON.stringify(replies[0])).not.toContain('ABABABAB');
  expect(log).toEqual(['move:A07:AE', 'move:A08:AE']);
}, 30000);

/**
 * A large Archive for paging: 500 messages A001..A1F4 (n = 1..500), n 100 minutes after the first, some a fraction of a
 * second past the minute, and n 200..259 all in one second. The ones in reports are reports (class 46) Outlook gives no
 * time for, never listed. Outlook sorts them newest first, so message n is at place 501 - n.
 */
function bigArchive(reports: Set<number>) {
  const base = Date.parse('2026-06-01T00:00:00Z');
  const rows = Array.from({ length: 500 }, (_, i) => {
    const n = i + 1;
    const ms = n >= 200 && n < 260 ? base + 200 * 6_000_000 + (n - 200) * 7 : base + n * 6_000_000 + (n % 5) * 111;
    return { n, id: 'A' + n.toString(16).toUpperCase().padStart(3, '0'), ms, report: reports.has(n) };
  });
  const fixture = String.raw`
# UTC on any PC, so no clock change falls inside the folder.
$fixtureZone = [TimeZoneInfo].GetField('s_cachedData', [Reflection.BindingFlags]'NonPublic,Static').GetValue($null)
$fixtureZone.GetType().GetField('m_localTimeZone', [Reflection.BindingFlags]'NonPublic,Instance').SetValue($fixtureZone, [TimeZoneInfo]::FindSystemTimeZoneById('UTC'))
foreach ($row in '${rows.map(r => `${r.id}:${r.ms}:${r.report ? 1 : 0}`).join(';')}'.Split(';')) {
  $f = $row.Split(':'); $at = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$f[1]).UtcDateTime
  if ($f[2] -eq '1') { [void](New-HyperTestMail $f[0] $fixtureFolders['AE'] $at $null 46 '' 'broken') } else { [void](New-HyperTestMail $f[0] $fixtureFolders['AE'] $at) }
}
`;
  return { rows, fixture };
}
/** A message's second as the script gives it. */
const mailSecond = (ms: number) => new Date(ms - (ms % 1000)).toISOString().replace('.000Z', '.0000000Z');
/** The pages a listing of these rows gives: newest second first, then by key; and the cursor that asks for each. */
function expectedPages(rows: { id: string; ms: number; report: boolean }[], since: number, before: number, max: number) {
  const listed = rows.filter(r => !r.report && r.ms >= since && r.ms < before)
    .sort((x, y) => mailSecond(y.ms).localeCompare(mailSecond(x.ms)) || (mailKey(x.id) < mailKey(y.id) ? -1 : 1));
  const pages: (typeof listed)[] = [];
  for (let i = 0; i < listed.length; i += max) pages.push(listed.slice(i, i + max));
  const cursors = pages.map((_, i) => i === 0 ? null : { at: mailSecond(pages[i - 1]!.at(-1)!.ms), key: mailKey(pages[i - 1]!.at(-1)!.id) });
  return { pages: pages.map(p => p.map(r => r.id)), cursors };
}

it.skipIf(process.platform !== 'win32')('PowerShell pages 500 messages within since/before to the end with no skips or repeats, starting each page by binary search past unreadable items', () => {
  // Reports Outlook gives no time for at places 247-254, around the search's first try (place 250).
  const { rows, fixture } = bigArchive(new Set([247, 248, 249, 250, 251, 252, 253, 254]));
  const since = rows[59]!.ms, before = rows[439]!.ms;
  const { pages, cursors } = expectedPages(rows, since, before, 50);
  expect(pages.length).toBe(8);
  const range = { folder: 'AE', unreadOnly: false, from: '', subject: '', preview: false, max: 50, since: new Date(since).toISOString(), before: new Date(before).toISOString() };
  // Without since/before, a cursor deep in the folder: only the 29 messages after it are left.
  const deep = { at: mailSecond(rows[29]!.ms), key: mailKey(rows[29]!.id) };
  // 140 items looked at per call: enough for a page and its crowded second, far too few to walk down from the top of the
  // folder to the later pages (some 440 places down), so every page shows the search found its start.
  const { replies, value, stderr } = runMailbox('HyperTask-Outlook-big-', fixture + '\n$HyperMailLookLimit = 140\n', [
    ...cursors.map(after => ['mail.list', { ...range, after }] as [string, unknown]),
    ['mail.list', { ...range, since: null, before: null, after: deep }],
  ], 90_000);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies.filter(reply => !reply.ok))).toEqual(replies.map(() => true));
  for (let i = 0; i < pages.length; i++) {
    expect(value(i).items.map((m: { id: string }) => m.id)).toEqual(pages[i]);
    expect(value(i)).toMatchObject({ more: i < pages.length - 1, capped: false, busy: false, unreadable: 0, unusable: 0 });
  }
  // Every message within since/before once, in order: the 60 sharing one second span pages without a skip or a repeat.
  const all = pages.flat();
  expect(new Set(all).size).toBe(all.length);
  expect(all).toHaveLength(380 - 8);
  expect(value(pages.length).items.map((m: { id: string }) => m.id)).toEqual(rows.slice(0, 29).reverse().map(r => r.id));
  expect(value(pages.length)).toMatchObject({ more: false, capped: false });
  expect(stderr).not.toContain('filter:');
}, 120_000);

it.skipIf(process.platform !== 'win32')('PowerShell still lists every message when the binary search meets a long run of items without a time, starting further up instead', () => {
  // Also reports at places 360-392: the search's second try for a later page (place 373) finds no time within 16 places,
  // so it stops there and the page walks down from place 247.
  const reports = new Set([247, 248, 249, 250, 251, 252, 253, 254]);
  for (let p = 360; p <= 392; p++) reports.add(501 - p);
  const { rows, fixture } = bigArchive(reports);
  const since = rows[59]!.ms, before = rows[439]!.ms;
  const { pages, cursors } = expectedPages(rows, since, before, 50);
  const range = { folder: 'AE', unreadOnly: false, from: '', subject: '', preview: false, max: 50, since: new Date(since).toISOString(), before: new Date(before).toISOString() };
  const { replies, value } = runMailbox('HyperTask-Outlook-big-fallback-', fixture, cursors.map(after => ['mail.list', { ...range, after }] as [string, unknown]), 90_000);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies.filter(reply => !reply.ok))).toEqual(replies.map(() => true));
  for (let i = 0; i < pages.length; i++) {
    expect(value(i).items.map((m: { id: string }) => m.id)).toEqual(pages[i]);
    expect(value(i)).toMatchObject({ more: i < pages.length - 1, capped: false });
  }
  expect(pages.flat()).toHaveLength(380 - 8 - 33);
  // With few items to look at, a page that cannot find its start is capped or stopped, never one that skips mail.
  const tight = runMailbox('HyperTask-Outlook-big-tight-', fixture + '\n$HyperMailLookLimit = 60\n', [['mail.list', { ...range, after: cursors.at(-1) }]], 90_000);
  expect(tight.replies[0].ok, JSON.stringify(tight.replies[0])).toBe(true);
  expect(tight.value(0)).toMatchObject({ items: [], more: false, capped: true, cappedBy: 'look', scan: null });
}, 120_000);

it.skipIf(process.platform !== 'win32')('PowerShell pages the hour repeated when clocks go back in UTC order though Outlook sorts it by local clock time', () => {
  const fixture = String.raw`
# Israel time on any PC: clocks go back from 02:00 to 01:00 on 25 Oct 2026 (23:00 UTC), so 01:00-02:00 comes twice.
$fixtureZone = [TimeZoneInfo].GetField('s_cachedData', [Reflection.BindingFlags]'NonPublic,Static').GetValue($null)
$fixtureZone.GetType().GetField('m_localTimeZone', [Reflection.BindingFlags]'NonPublic,Instance').SetValue($fixtureZone, [TimeZoneInfo]::FindSystemTimeZoneById('Israel Standard Time'))
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
# Local times in brackets: Outlook's order is C9, C5, C6, C2, C4, C1, C3, C0; in UTC it is C9, C5, C4, C3, C2/C6, C1, C0.
foreach ($row in @(@('C9', '2026-10-25T01:00:00'), @('C5', '2026-10-24T23:50:00'), @('C4', '2026-10-24T23:30:00'), @('C3', '2026-10-24T23:05:00'), @('C2', '2026-10-24T22:40:00'), @('C6', '2026-10-24T22:40:00.5'), @('C1', '2026-10-24T22:10:00'), @('C0', '2026-10-24T21:30:00'))) { [void](New-HyperTestMail $row[0] $inbox (& $utc $row[1])) }
# [03:00] [01:50 second run] [01:30 second] [01:05 second] [01:40 first run] [01:40 first] [01:10 first] [00:30]
$fixtureMail['C4'].UnRead = $false
`;
  const at: Record<string, string> = { C9: '2026-10-25T01:00:00', C5: '2026-10-24T23:50:00', C4: '2026-10-24T23:30:00', C3: '2026-10-24T23:05:00', C2: '2026-10-24T22:40:00', C6: '2026-10-24T22:40:00', C1: '2026-10-24T22:10:00', C0: '2026-10-24T21:30:00' };
  const tied = ['C2', 'C6'].sort((x, y) => mailKey(x) < mailKey(y) ? -1 : 1);
  const order = ['C9', 'C5', 'C4', 'C3', ...tied, 'C1', 'C0'];
  const page = { folder: 'inbox', unreadOnly: false, since: null, before: null, from: '', subject: '', preview: false, max: 1 };
  const { replies, value, stderr } = runMailbox('HyperTask-Outlook-repeated-hour-', fixture, [
    // One message a page, each continuing from the one before.
    ...order.map((_, i) => ['mail.list', { ...page, after: i === 0 ? null : { at: at[order[i - 1]!] + '.0000000Z', key: mailKey(order[i - 1]!) } }] as [string, unknown]),
    // since/before inside the repeated hour.
    ['mail.list', { ...page, max: 10, after: null, since: '2026-10-24T23:00:00Z', before: '2026-10-24T23:40:00Z' }],
    ['mail.list', { ...page, max: 10, after: null, since: '2026-10-24T22:30:00Z', before: '2026-10-24T23:10:00Z' }],
    ['mail.list', { ...page, max: 3, after: { at: '2026-10-24T23:50:00.0000000Z', key: mailKey('C5') } }],
    ['mail.list', { ...page, max: 10, after: null, unreadOnly: true }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual(replies.map(() => true));
  const ids = (i: number) => value(i).items.map((m: { id: string }) => m.id);
  expect(order.map((_, i) => ids(i)).flat()).toEqual(order);
  expect(order.map((_, i) => value(i).more)).toEqual(order.map((_, i) => i < order.length - 1));
  expect(ids(8)).toEqual(['C4', 'C3']);
  expect(ids(9)).toEqual(['C3', ...tied]);
  expect(ids(10)).toEqual(['C4', 'C3', tied[0]]);
  expect(value(10).more).toBe(true);
  // Unread only: Outlook is asked for unread items, and never given a date.
  expect(ids(11)).toEqual(order.filter(id => id !== 'C4'));
  expect(stderr.split(/\r?\n/).filter(line => line.startsWith('filter:'))).toEqual(['filter:[UnRead] = True']);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell finds its place again when the folder changes while a page is read, skipping and repeating nothing', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
foreach ($n in 1..8) { [void](New-HyperTestMail ('E' + $n) $inbox (& $utc ('2026-11-20T' + (16 - $n).ToString('00') + ':00:00'))) }
# The first read of the fourth place: E1, already listed, is moved to Archive, so every later message moves up a place
# (read on by place, E4 would be passed over).
$fixtureItemHook = { param($i) if ($i -eq 4 -and !$script:hooked) { $script:hooked = $true; $script:fixtureMail['E1'].Parent = $script:fixtureFolders['AE']; $script:fixtureVersion++ } }
`;
  const arrival = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
foreach ($n in 1..8) { [void](New-HyperTestMail ('E' + $n) $inbox (& $utc ('2026-11-20T' + (16 - $n).ToString('00') + ':00:00'))) }
# The first read of the third place: new mail arrives at the top, so every message moves down a place (E2 is read twice).
$fixtureItemHook = { param($i) if ($i -eq 3 -and !$script:hooked) { $script:hooked = $true; [void](New-HyperTestMail 'E0' $script:inbox (& $script:utc '2026-11-20T16:00:00')) } }
`;
  const list = { folder: 'inbox', unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null };
  const all = ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8'];
  const left = runMailbox('HyperTask-Outlook-changed-', fixture, [['mail.list', list]]);
  const arrived = runMailbox('HyperTask-Outlook-arrived-', arrival, [['mail.list', list]]);
  for (const run of [left, arrived]) {
    expect(run.replies.map(reply => reply.ok), JSON.stringify(run.replies)).toEqual([true]);
    expect(run.value(0).items.map((m: { id: string }) => m.id)).toEqual(all);
    expect(run.value(0)).toMatchObject({ more: false, capped: false, busy: false });
  }
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell refuses to list when it cannot tell whether a folder is Drafts, never reading it by the wrong time', () => {
  const fixture = String.raw`
[void](New-HyperTestMail 'D1' $drafts $null ([datetime]::SpecifyKind((New-Object datetime 2026, 11, 20, 9, 0, 0), 'Utc')))
# Outlook gives Drafts' id the first time it is asked (the folder check), and none after that.
$fixtureDraftsLookups = 0; $fixtureBaseDefault = $fixtureDefaultFolder
$fixtureDefaultFolder = { param($kind) if ($kind -eq 16) { $script:fixtureDraftsLookups++; if ($script:fixtureDraftsLookups -gt 1) { return [pscustomobject]@{ EntryID = '' } } }; & $script:fixtureBaseDefault $kind }
`;
  const list = { unreadOnly: false, since: '2026-11-01T00:00:00Z', before: null, from: '', subject: '', max: 10, preview: false, after: null };
  const { replies } = runMailbox('HyperTask-Outlook-drafts-id-', fixture, [['mail.list', { ...list, folder: 'CC' }]]);
  // Read by received time, the draft would have been left out and the page would have looked complete.
  expect(replies[0]).toMatchObject({ ok: false, message: expect.stringMatching(/did not give the Drafts folder.s id.*nothing was listed/) });
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell leaves out and counts matching messages whose id the tools cannot use', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
[void](New-HyperTestMail 'B1' $inbox (& $utc '2026-11-20T10:00:00'))
# A message moved here got a 2,050-character id, longer than any the tools take; another's id Outlook cannot give.
[void](New-HyperTestMail ('AB' * 1025) $inbox (& $utc '2026-11-20T09:00:00'))
$noId = New-HyperTestMail 'B2' $inbox (& $utc '2026-11-20T08:30:00'); $noId | Add-Member -Force ScriptProperty EntryID { throw 'Outlook could not read the id.' }
[void](New-HyperTestMail 'B3' $inbox (& $utc '2026-11-20T08:00:00'))
`;
  const list = { folder: 'inbox', unreadOnly: false, since: null, before: null, from: '', subject: '', preview: false };
  const { replies, value } = runMailbox('HyperTask-Outlook-unusable-', fixture, [
    ['mail.list', { ...list, max: 10, after: null }],
    ['mail.list', { ...list, max: 1, after: null }],
    ['mail.list', { ...list, max: 1, after: { at: '2026-11-20T10:00:00.0000000Z', key: mailKey('B1') } }],
    ['mail.list', { ...list, max: 10, after: null, subject: 'nothing like this' }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies).slice(0, 2000)).toEqual([true, true, true, true]);
  const ids = (i: number) => value(i).items.map((m: { id: string }) => m.id);
  expect(ids(0)).toEqual(['B1', 'B3']);
  expect(value(0)).toMatchObject({ unusable: 2, more: false });
  // Found after a full page that goes on: the next page counts them, so each is counted once.
  expect(ids(1)).toEqual(['B1']);
  expect(value(1)).toMatchObject({ unusable: 0, more: true });
  expect(ids(2)).toEqual(['B3']);
  expect(value(2)).toMatchObject({ unusable: 2, more: false });
  // Only matching messages are counted.
  expect(value(3)).toMatchObject({ items: [], unusable: 0 });
  expect(JSON.stringify(replies)).not.toContain('ABABABAB');
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell refuses the folder tools when Outlook gives no id for the mailbox’s top folder', () => {
  const fixture = String.raw`
$root.EntryID = ''
[void](New-HyperTestMail 'B1' $inbox ([datetime]::SpecifyKind((New-Object datetime 2026, 11, 20, 9, 0, 0), 'Utc')))
`;
  const list = { unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null };
  const { replies } = runMailbox('HyperTask-Outlook-blank-root-', fixture, [
    ['mail.folders', undefined],
    ['mail.folder', { id: 'A1' }],
    ['mail.list', { ...list, folder: 'inbox' }],
  ]);
  // Without the top folder's id no folder can be checked, so none is listed that a later lookup would refuse.
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([false, false, false]);
  for (const reply of replies) expect(reply.message).toMatch(/did not give the mailbox.s top folder id, so HyperTask can.t check folders/);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell stops a page right before a message whose folder Outlook cannot compare with the one listed, keeping what it collected', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
foreach ($row in @(@('C1', '10'), @('C2', '09'), @('C3', '08'))) { [void](New-HyperTestMail $row[0] $inbox (& $utc ('2026-11-20T' + $row[1] + ':00:00'))) }
[void](New-HyperTestMail 'C7' $projects (& $utc '2026-11-20T10:00:00'))
# The first time C2 and C7 are opened, Outlook gives their folder by another id, and fails to compare that id.
$fixtureOdd = @{ 'C2' = 1; 'C7' = 1 }
$ns | Add-Member -Force ScriptMethod GetItemFromID {
  param($id, $storeId)
  if ($script:fixtureOdd[[string]$id] -gt 0) { $script:fixtureOdd[[string]$id]--; [Console]::Error.WriteLine('otherform:' + $id); return [pscustomobject]@{ EntryID = $id; Parent = [pscustomobject]@{ EntryID = 'AAAB' } } }
  if (!$script:fixtureMail.ContainsKey($id)) { throw (New-Object Runtime.InteropServices.COMException('The message could not be found.', -2147221233)) }
  $script:fixtureMail[$id]
}
$ns | Add-Member -Force ScriptMethod CompareEntryIDs { param($x, $y) if ([string]$x -eq 'AAAB' -or [string]$y -eq 'AAAB') { throw 'Outlook is busy.' }; [string]$x -eq [string]$y }
`;
  const list = { unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false };
  const { replies, value, log } = runMailbox('HyperTask-Outlook-compare-busy-', fixture, [
    ['mail.list', { ...list, folder: 'inbox', after: null }],
    ['mail.list', { ...list, folder: 'inbox', after: { at: '2026-11-20T10:00:00.0000000Z', key: mailKey('C1') } }],
    ['mail.list', { ...list, folder: 'A1', after: null }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true, true, false]);
  // C1 is kept, and the page stops right before C2 with more, never failing the whole call or passing C2 over.
  expect(value(0)).toMatchObject({ more: true, busy: true });
  expect(value(0).items.map((m: { id: string }) => m.id)).toEqual(['C1']);
  expect(value(1)).toMatchObject({ more: false, busy: false });
  expect(value(1).items.map((m: { id: string }) => m.id)).toEqual(['C2', 'C3']);
  // With nothing collected yet, it is the busy error, never an empty page.
  expect(replies[2].message).toMatch(/Outlook was busy.*nothing was listed.*does not mean there is no more mail/);
  expect(log).toEqual(['otherform:C2', 'otherform:C7']);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell stops a page when the folder listed is moved into Deleted Items while it is read, and refuses that folder after', () => {
  // The owner drags Projects, keeping its id, into Deleted Items on the first read of a given place.
  const fixture = (place: number) => String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
foreach ($row in @(@('C1', '10'), @('C2', '09'), @('C3', '08'))) { [void](New-HyperTestMail $row[0] $projects (& $utc ('2026-11-20T' + $row[1] + ':00:00'))) }
$fixtureItemHook = { param($i) if ($i -eq ${place} -and !$script:hooked) { $script:hooked = $true
  $deleted = $script:fixtureFolders['DD']; [void]$script:projects.Parent.Folders.Rows.Remove($script:projects)
  $script:projects.Parent = $deleted; $script:projects.FolderPath = $deleted.FolderPath + '\Projects'; [void]$deleted.Folders.Rows.Add($script:projects) } }
`;
  const list = { folder: 'A1', unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false };
  // Moved after C1 was put on the page: C1 is kept and the page stops right before C2, whose text is never read.
  const late = runMailbox('HyperTask-Outlook-folder-deleted-', fixture(3), [
    ['mail.list', { ...list, after: null }],
    ['mail.list', { ...list, after: { at: '2026-11-20T10:00:00.0000000Z', key: mailKey('C1') } }],
  ]);
  expect(late.replies.map(reply => reply.ok), JSON.stringify(late.replies)).toEqual([true, false]);
  expect(late.value(0).items.map((m: { id: string }) => m.id)).toEqual(['C1']);
  expect(late.value(0)).toMatchObject({ more: true, busy: true });
  // The next page checks the folder from the start, and refuses it.
  expect(late.replies[1].message).toMatch(/Only mail folders in your mailbox can be used \(not Deleted Items/);
  // Moved before any message was put on the page: nothing is listed.
  const early = runMailbox('HyperTask-Outlook-folder-deleted-early-', fixture(2), [['mail.list', { ...list, after: null }]]);
  expect(early.replies[0]).toMatchObject({ ok: false, message: expect.stringMatching(/Outlook was busy.*nothing was listed/) });
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell passes over a message that no longer matches the listing when it is opened again for the page', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
foreach ($row in @(@('C1', '10'), @('C2', '09'), @('C3', '08'))) { [void](New-HyperTestMail $row[0] $inbox (& $utc ('2026-11-20T' + $row[1] + ':00:00'))) }
foreach ($row in @(@('D1', '10'), @('D2', '09'), @('D3', '08'))) { $draft = New-HyperTestMail $row[0] $drafts $null (& $utc ('2026-11-20T' + $row[1] + ':00:00')); $draft.Subject = 'Budget ' + $row[0] }
# Right when the page opens them again, the owner reads C2 in the reading pane and renames the draft D2.
$ns | Add-Member -Force ScriptMethod GetItemFromID {
  param($id, $storeId)
  if (!$script:fixtureMail.ContainsKey($id)) { throw (New-Object Runtime.InteropServices.COMException('The message could not be found.', -2147221233)) }
  $mail = $script:fixtureMail[$id]
  if ($id -eq 'C2' -and $mail.UnRead) { $mail.UnRead = $false; $script:fixtureVersion++; [Console]::Error.WriteLine('read:C2') }
  if ($id -eq 'D2') { $mail.Subject = 'Lunch plans'; [Console]::Error.WriteLine('renamed:D2') }
  $mail
}
`;
  const list = { since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null };
  const { replies, value, log } = runMailbox('HyperTask-Outlook-reopen-filters-', fixture, [
    ['mail.list', { ...list, folder: 'inbox', unreadOnly: true }],
    ['mail.list', { ...list, folder: 'drafts', unreadOnly: false, subject: 'Budget' }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true, true]);
  const ids = (i: number) => value(i).items.map((m: { id: string }) => m.id);
  // C2, read by the time it is opened, is no longer unread: passed over as gone, never listed as read on an unread page.
  expect(ids(0)).toEqual(['C1', 'C3']);
  expect(value(0).items.every((m: { unread: boolean }) => m.unread)).toBe(true);
  expect(value(0)).toMatchObject({ more: false, busy: false });
  // D2, renamed by the time it is opened, no longer matches the subject asked for.
  expect(ids(1)).toEqual(['D1', 'D3']);
  expect(value(1).items.map((m: { subject: string }) => m.subject)).toEqual(['Budget D1', 'Budget D3']);
  expect(log).toEqual(['read:C2', 'renamed:D2']);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell counts each message without a usable id, and checks the id of the message opened again', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
[void](New-HyperTestMail 'B1' $inbox (& $utc '2026-11-20T10:00:00'))
# Two messages in one second whose id Outlook cannot give: nothing tells them apart, so each is counted.
foreach ($n in 1..2) { $noId = New-HyperTestMail ('B9' + $n) $inbox (& $utc '2026-11-20T09:00:00'); $noId | Add-Member -Force ScriptProperty EntryID { throw 'Outlook could not read the id.' } }
[void](New-HyperTestMail 'B3' $inbox (& $utc '2026-11-20T08:00:00'))
[void](New-HyperTestMail 'B4' $inbox (& $utc '2026-11-20T07:00:00'))
# Opened again for the page, B3 gives no id and B4 one that is not hex.
$ns | Add-Member -Force ScriptMethod GetItemFromID {
  param($id, $storeId)
  if (!$script:fixtureMail.ContainsKey($id)) { throw (New-Object Runtime.InteropServices.COMException('The message could not be found.', -2147221233)) }
  $mail = $script:fixtureMail[$id]
  if ($id -eq 'B3') { $mail.EntryID = '' }
  if ($id -eq 'B4') { $mail.EntryID = 'B4-not-hex' }
  $mail
}
`;
  const list = { folder: 'inbox', unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null };
  const { replies, value } = runMailbox('HyperTask-Outlook-unusable-reopen-', fixture, [['mail.list', list]]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true]);
  expect(value(0).items.map((m: { id: string }) => m.id)).toEqual(['B1']);
  expect(value(0)).toMatchObject({ unusable: 4, more: false, busy: false });
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell finds its place again when one message leaves and another arrives while a page is read, the count unchanged', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
foreach ($n in 1..8) { [void](New-HyperTestMail ('E' + $n) $inbox (& $utc ('2026-11-20T' + (16 - $n).ToString('00') + ':00:00'))) }
# The first read of the fourth place: E1, the newest and already listed, is moved to Archive and an older message arrives
# below the place being read. The folder holds as many items as before, but every message above the new one moves up a
# place (read on by place, E4 would be passed over).
$fixtureItemHook = { param($i) if ($i -eq 4 -and !$script:hooked) { $script:hooked = $true
  $script:fixtureMail['E1'].Parent = $script:fixtureFolders['AE']; [void](New-HyperTestMail 'E9' $script:inbox (& $script:utc '2026-11-20T07:00:00')) } }
`;
  const list = { folder: 'inbox', unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null };
  const { replies, value } = runMailbox('HyperTask-Outlook-shifted-', fixture, [['mail.list', list]]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true]);
  expect(value(0).items.map((m: { id: string }) => m.id)).toEqual(['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8', 'E9']);
  expect(value(0)).toMatchObject({ more: false, capped: false, busy: false });
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell checks the listed folder’s way up to the mailbox root for each message it opens, so a folder moved into Deleted Items between two messages of one second stops the page', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
foreach ($id in @('C1', 'C2', 'C3')) { [void](New-HyperTestMail $id $projects (& $utc '2026-11-20T10:00:00')) }
# Right as the second message of that second is opened for the page, the owner drags Projects, keeping its id, into
# Deleted Items.
$fixtureOpened = 0
$ns | Add-Member -Force ScriptMethod GetItemFromID {
  param($id, $storeId)
  if (!$script:fixtureMail.ContainsKey($id)) { throw (New-Object Runtime.InteropServices.COMException('The message could not be found.', -2147221233)) }
  $script:fixtureOpened++
  if ($script:fixtureOpened -eq 2) {
    $deleted = $script:fixtureFolders['DD']; [void]$script:projects.Parent.Folders.Rows.Remove($script:projects)
    $script:projects.Parent = $deleted; $script:projects.FolderPath = $deleted.FolderPath + '\Projects'; [void]$deleted.Folders.Rows.Add($script:projects)
    [Console]::Error.WriteLine('moved:' + $id)
  }
  $script:fixtureMail[$id]
}
`;
  const list = { folder: 'A1', unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: true, after: null };
  const order = ['C1', 'C2', 'C3'].sort((x, y) => (mailKey(x) < mailKey(y) ? -1 : 1));
  const { replies, value, log } = runMailbox('HyperTask-Outlook-folder-deleted-second-', fixture, [['mail.list', list], ['mail.list', list]]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true, false]);
  // The first message is kept; the page stops right before the second, none of whose text is read or shown.
  expect(value(0).items.map((m: { id: string }) => m.id)).toEqual([order[0]]);
  expect(value(0)).toMatchObject({ more: true, busy: true });
  expect(log).toEqual([`moved:${order[1]}`]);
  expect(replies[1].message).toMatch(/Only mail folders in your mailbox can be used \(not Deleted Items/);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell checks the place before a page’s first item still holds what the search left out, so mail moving as the walk begins is never skipped', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
foreach ($row in @(@('E1', '12'), @('E2', '11'), @('E3', '09'), @('E4', '08'))) { [void](New-HyperTestMail $row[0] $inbox (& $utc ('2026-11-20T' + $row[1] + ':00:00'))) }
# The search reads the third place once; the walk then reads it as its first item. Right then E2 (11:00, before the
# page) is moved to Archive and a message from 07:00 arrives: the count is unchanged, and E3, the first message of the
# page, moves up to the place the search left out (read on by place, it would be passed over).
$fixtureThird = 0
$fixtureItemHook = { param($i) if ($i -eq 3) { $script:fixtureThird++; if ($script:fixtureThird -eq 2) {
  $script:fixtureMail['E2'].Parent = $script:fixtureFolders['AE']; [void](New-HyperTestMail 'E0' $script:inbox (& $script:utc '2026-11-20T07:00:00')); [Console]::Error.WriteLine('moved') } } }
`;
  const list = { folder: 'inbox', unreadOnly: false, since: null, before: '2026-11-20T10:00:00Z', from: '', subject: '', max: 10, preview: false, after: null };
  const { replies, value, log } = runMailbox('HyperTask-Outlook-shift-at-start-', fixture, [['mail.list', list]]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true]);
  expect(log).toEqual(['moved']);
  expect(value(0).items.map((m: { id: string }) => m.id)).toEqual(['E3', 'E4', 'E0']);
  expect(value(0)).toMatchObject({ more: false, capped: false, busy: false });
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell never takes two items without an id for the same one, so a shift they would hide is still found', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
foreach ($row in @(@('E1', '15'), @('E2', '14'), @('B1', '13'), @('C4', '12'), @('B2', '11'), @('E6', '10'), @('E7', '09'), @('E8', '08'))) {
  $mail = New-HyperTestMail $row[0] $inbox (& $utc ('2026-11-20T' + $row[1] + ':00:00'))
  if ($row[0] -like 'B*') { $mail | Add-Member -Force ScriptProperty EntryID { throw 'Outlook could not read the id.' } }
}
# The first read of the fourth place, right after B1 (no id): E1 and E2, already listed, are moved to Archive and two
# older messages arrive. The count is unchanged and every message moves up two places: the place before the one read
# now holds B2, which has no id either, so comparing ids alone would take it for B1 and pass C4 over.
$fixtureItemHook = { param($i) if ($i -eq 4 -and !$script:hooked) { $script:hooked = $true
  foreach ($id in @('E1', 'E2')) { $script:fixtureMail[$id].Parent = $script:fixtureFolders['AE'] }
  foreach ($row in @(@('EA', '07'), @('EB', '06'))) { [void](New-HyperTestMail $row[0] $script:inbox (& $script:utc ('2026-11-20T' + $row[1] + ':00:00'))) } } }
`;
  const list = { folder: 'inbox', unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null };
  const { replies, value } = runMailbox('HyperTask-Outlook-blank-shift-', fixture, [['mail.list', list]]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true]);
  expect(value(0).items.map((m: { id: string }) => m.id)).toEqual(['E1', 'E2', 'C4', 'E6', 'E7', 'E8', 'EA', 'EB']);
  expect(value(0)).toMatchObject({ unusable: 2, more: false, capped: false, busy: false });
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell anchors a page past as many items without an id as its shift check vouches for, in a folder that does not change', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
[void](New-HyperTestMail 'E1' $inbox (& $utc '2026-11-20T12:00:00'))
# Exactly HyperMailBlankRun (16) messages without a readable id sit between E1 and the page's first message.
$n = 0
foreach ($id in @('B0', 'B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'BA', 'BB', 'BC', 'BD', 'BE', 'BF')) {
  $mail = New-HyperTestMail $id $inbox ((& $utc '2026-11-20T11:00:00').AddMinutes($n)); $n++
  $mail | Add-Member -Force ScriptProperty EntryID { throw 'Outlook could not read the id.' }
}
foreach ($row in @(@('C1', '09'), @('C2', '08'))) { [void](New-HyperTestMail $row[0] $inbox (& $utc ('2026-11-20T' + $row[1] + ':00:00'))) }
`;
  const list = { folder: 'inbox', unreadOnly: false, since: null, before: '2026-11-20T10:00:00Z', from: '', subject: '', max: 10, preview: false, after: null };
  const { replies, value } = runMailbox('HyperTask-Outlook-blank-anchor-', fixture, [['mail.list', list]]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true]);
  expect(value(0).items.map((m: { id: string }) => m.id)).toEqual(['C1', 'C2']);
  expect(value(0)).toMatchObject({ more: false, capped: false, busy: false });
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell passes over a message the subject filter no longer keeps before it needs that message’s sender', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
foreach ($row in @(@('C1', '10'), @('C2', '09'), @('C3', '08'))) { $mail = New-HyperTestMail $row[0] $inbox (& $utc ('2026-11-20T' + $row[1] + ':00:00')); $mail.Subject = 'Budget ' + $row[0]; $mail.SenderName = 'Kim'; $mail.SenderEmailAddress = 'kim@example.com' }
# C2 matches while the folder is looked through; once it is opened again for the page it has been renamed, and its
# sender address can no longer be read.
$ns | Add-Member -Force ScriptMethod GetItemFromID {
  param($id, $storeId)
  if (!$script:fixtureMail.ContainsKey($id)) { throw (New-Object Runtime.InteropServices.COMException('The message could not be found.', -2147221233)) }
  $mail = $script:fixtureMail[$id]
  if ($id -eq 'C2') { $mail.Subject = 'Lunch'; $mail.SenderEmailAddress = '/o=Example/ou=Exchange/cn=Recipients/cn=kim'; $mail.PropertyAccessor.Mode = 'broken' }
  $mail
}
`;
  const list = { folder: 'inbox', unreadOnly: false, since: null, before: null, from: 'kim@example', subject: 'budget', max: 10, preview: false, after: null };
  const { replies, value } = runMailbox('HyperTask-Outlook-subject-before-sender-', fixture, [['mail.list', list]]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true]);
  expect(value(0).items.map((m: { id: string }) => m.id)).toEqual(['C1', 'C3']);
  expect(value(0)).toMatchObject({ more: false, busy: false });
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell stops a page right before a message whose sender Outlook cannot look up for a from filter, never taking it for one that does not match', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
foreach ($row in @(@('C1', '10'), @('C2', '09'), @('C3', '08'))) { $mail = New-HyperTestMail $row[0] $inbox (& $utc ('2026-11-20T' + $row[1] + ':00:00')); $mail.SenderName = 'Kim'; $mail.SenderEmailAddress = 'kim@example.com' }
# C2 came over Exchange: its SMTP address is only in PR_SENDER_SMTP_ADDRESS. The first time it is opened again for a page,
# Outlook fails to read that (and every other property); after that it reads them all again.
$c2 = $fixtureMail['C2']; $c2.SenderEmailAddress = '/o=Example/ou=Exchange/cn=Recipients/cn=kim'
$c2.PropertyAccessor.Props['http://schemas.microsoft.com/mapi/proptag/0x5D01001F'] = 'kim@example.com'
$fixtureC2Opens = 0
$ns | Add-Member -Force ScriptMethod GetItemFromID {
  param($id, $storeId)
  if (!$script:fixtureMail.ContainsKey($id)) { throw (New-Object Runtime.InteropServices.COMException('The message could not be found.', -2147221233)) }
  $mail = $script:fixtureMail[$id]
  if ($id -eq 'C2') { $script:fixtureC2Opens++; $mail.PropertyAccessor.Mode = $(if ($script:fixtureC2Opens -eq 1) { 'broken' } else { 'keywords' }); [Console]::Error.WriteLine('open:C2:' + $mail.PropertyAccessor.Mode) }
  $mail
}
`;
  const list = { folder: 'inbox', unreadOnly: false, since: null, before: null, from: 'kim@example', subject: '', max: 10, preview: false };
  const { replies, value, log } = runMailbox('HyperTask-Outlook-sender-lookup-', fixture, [
    ['mail.list', { ...list, after: null }],
    // C2's properties still cannot be read when the next page looks at it, only once it is opened again.
    ['mail.list', { ...list, after: { at: '2026-11-20T10:00:00.0000000Z', key: mailKey('C1') } }],
  ]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true, true]);
  // C2 is not passed over as a sender that does not match: the page stops right before it.
  expect(value(0).items.map((m: { id: string }) => m.id)).toEqual(['C1']);
  expect(value(0)).toMatchObject({ more: true, busy: true });
  // A failed lookup while looking keeps it to be checked when it is opened again, where the lookup works.
  expect(value(1).items.map((m: { id: string }) => m.id)).toEqual(['C2', 'C3']);
  expect(value(1).items[0].from).toEqual({ name: 'Kim', email: 'kim@example.com' });
  expect(value(1)).toMatchObject({ more: false, busy: false });
  expect(log).toEqual(['open:C2:broken', 'open:C2:keywords']);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell shows a message opened again for a page as it checked it, reading each field once', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
foreach ($row in @(@('C1', '10'), @('C2', '09'), @('C3', '08'))) { [void](New-HyperTestMail $row[0] $inbox (& $utc ('2026-11-20T' + $row[1] + ':00:00'))) }
# Once C2 is opened again for the page, the owner reads it in the reading pane right after its unread state is first read.
$fixtureC2Open = $false; $fixtureC2Reads = 0
$fixtureMail['C2'] | Add-Member -Force ScriptProperty UnRead { if ($script:fixtureC2Open) { $script:fixtureC2Reads++; if ($script:fixtureC2Reads -ge 2) { [Console]::Error.WriteLine('read:C2'); return $false } }; return $true }
$ns | Add-Member -Force ScriptMethod GetItemFromID {
  param($id, $storeId)
  if (!$script:fixtureMail.ContainsKey($id)) { throw (New-Object Runtime.InteropServices.COMException('The message could not be found.', -2147221233)) }
  if ($id -eq 'C2') { $script:fixtureC2Open = $true; $script:fixtureC2Reads = 0 }
  $script:fixtureMail[$id]
}
`;
  const list = { folder: 'inbox', unreadOnly: true, since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null };
  const { replies, value, log } = runMailbox('HyperTask-Outlook-snapshot-', fixture, [['mail.list', list]]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true]);
  // C2 was checked as unread and is shown as unread: never a read message on an unread-only page.
  expect(value(0).items.map((m: { id: string; unread: boolean }) => [m.id, m.unread])).toEqual([['C1', true], ['C2', true], ['C3', true]]);
  expect(log).toEqual([]);
}, 30000);

it.skipIf(process.platform !== 'win32')('PowerShell counts an id ending in a line break as one the tools cannot use', () => {
  const fixture = String.raw`
$utc = { param($text) [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture), 'Utc') }
[void](New-HyperTestMail 'B1' $inbox (& $utc '2026-11-20T10:00:00'))
[void](New-HyperTestMail ('C1' + [char]10) $inbox (& $utc '2026-11-20T09:00:00'))
[void](New-HyperTestMail 'B3' $inbox (& $utc '2026-11-20T08:00:00'))
`;
  const list = { folder: 'inbox', unreadOnly: false, since: null, before: null, from: '', subject: '', max: 10, preview: false, after: null };
  const { replies, value } = runMailbox('HyperTask-Outlook-id-newline-', fixture, [['mail.list', list]]);
  expect(replies.map(reply => reply.ok), JSON.stringify(replies)).toEqual([true]);
  expect(value(0).items.map((m: { id: string }) => m.id)).toEqual(['B1', 'B3']);
  expect(value(0)).toMatchObject({ unusable: 1, more: false });
  expect(JSON.stringify(replies)).not.toContain('C1\\n');
}, 30000);
