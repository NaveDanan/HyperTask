import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { HyperOutlookValues } from './HyperOutlookSchema';
import { HyperOutlookScript } from './HyperOutlookScript';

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
