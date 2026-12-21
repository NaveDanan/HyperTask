export const HyperOutlookScript = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object Text.UTF8Encoding $false
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$outlook = $null; $ns = $null; $calendar = $null
$HyperPeopleProgressId = ''
# The Outlook processes this host is attached to, the profile identity read from them (status) with the account count it
# was read at, and whether the calendar folder exposes its change markers (hub.calendarToken; $null until known).
$HyperProcess = ''; $HyperIdentity = $null; $HyperIdentityAccounts = $null; $HyperCalendarMarks = $null
# Within one scan, each series' exceptions are read once (Hyper-Original); $null outside scans.
$HyperOriginals = $null
# Background requests (the bridge marks them) pause now and then, so Outlook's own message loop (the owner's typing,
# scrolling and painting) is never starved by a long scan: Outlook serves every object-model call on its UI thread.
# A request pauses for at most $HyperPauseLeft ms in all (the bridge adds that to its timeout), and stops pausing as soon
# as the bridge creates the file $HyperUrgent: the owner's own request is waiting behind it.
$HyperBackground = $false; $HyperYield = [Diagnostics.Stopwatch]::StartNew(); $HyperPauseLeft = 0; $HyperUrgent = ''
function Hyper-Yield {
  if (!$HyperBackground -or $HyperYield.ElapsedMilliseconds -lt 40) { return }
  if ($HyperPauseLeft -lt 40 -or ($HyperUrgent -and [IO.File]::Exists($HyperUrgent))) { $script:HyperBackground = $false; return }
  Start-Sleep -Milliseconds 40; $script:HyperPauseLeft -= 40; $HyperYield.Restart()
}
function Reset-Hyper {
  $script:calendar = $null; $script:ns = $null; $script:outlook = $null; $script:HyperIdentity = $null; $script:HyperCalendarMarks = $null
}
function Hyper-Disconnected($exception) {
  while ($null -ne $exception) {
    if ($exception.HResult.ToString('X8') -in @('80010108','800706BA','800706BE','800401FD','80010007','80010012')) { return $true }
    $exception = $exception.InnerException
  }
  return $false
}
function Connect-Hyper {
  $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
  $running = @(Get-Process -Name OUTLOOK -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session })
  if (!$running) {
    Reset-Hyper
    throw 'Outlook is closed. Open Outlook to use your calendar and mail.'
  }
  # Switching profiles restarts Outlook. Objects from another process (another profile) are never reused, so a folder
  # that still answers is known to belong to the current profile without attaching again for every request.
  $process = (@($running | ForEach-Object { $_.Id }) | Sort-Object) -join ','
  if ($process -ne $script:HyperProcess) { Reset-Hyper; $script:HyperProcess = $process }
  if ($null -ne $calendar) {
    try { if ([string](Hyper-ComGet $calendar 'EntryID')) { return } } catch {}
    Reset-Hyper
  }
  try {
    # ROT attachment never activates Outlook, even if it exits between the process check and this call.
    $script:outlook = [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application')
    $script:ns = $outlook.GetNamespace('MAPI')
    $script:calendar = $ns.GetDefaultFolder(9)
    if ($null -eq $calendar -or ![string](Hyper-ComGet $calendar 'EntryID')) { throw 'Outlook calendar is not ready.' }
  } catch { Reset-Hyper; throw ('Outlook is still connecting. Wait for its profile to finish loading. Run HyperTask and Outlook as the same Windows user without elevation. ' + $_.Exception.Message) }
}
function Hyper-Utc($date) { return $date.ToUniversalTime().ToString('o') }
function Hyper-Date([string]$text) { return [datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToLocalTime() }
function Hyper-Original($item) {
  $original = $item.Start
  if ([int]$item.RecurrenceState -eq 3) {
    if ($null -ne $HyperOriginals) {
      # A scan meets every moved occurrence of a series: map their starts once (the first exception with a start wins).
      $series = [string]$item.EntryID; $starts = $HyperOriginals[$series]
      if ($null -eq $starts) {
        $pattern = $item.GetRecurrencePattern(); $exceptions = $pattern.Exceptions; $count = $exceptions.Count
        $starts = @{}; $time = $pattern.StartTime.TimeOfDay
        for ($i = 1; $i -le $count; $i++) {
          try {
            $exception = $exceptions.Item($i)
            if (!$exception.Deleted) { $at = [long]$exception.AppointmentItem.Start.Ticks; if (!$starts.ContainsKey($at)) { $starts[$at] = $exception.OriginalDate.Date.Add($time) } }
          } catch {}
        }
        $HyperOriginals[$series] = $starts
      }
      $at = [long]$original.Ticks
      if (!$starts.ContainsKey($at)) { throw 'Could not resolve this recurring occurrence. Open it in Outlook.' }
      return $starts[$at]
    }
    $pattern = $item.GetRecurrencePattern(); $exceptions = $pattern.Exceptions; $count = $exceptions.Count
    $matched = $false
    for ($i = 1; $i -le $count; $i++) {
      $exception = $exceptions.Item($i)
      if (!$exception.Deleted -and $exception.AppointmentItem.Start -eq $item.Start) {
        $original = $exception.OriginalDate.Date.Add($pattern.StartTime.TimeOfDay); $matched = $true; break
      }
    }
    if (!$matched) { throw 'Could not resolve this recurring occurrence. Open it in Outlook.' }
  }
  return $original
}
function Hyper-HubStore {
  $store = [string]$ns.DefaultStore.StoreID
  if (!$store -or $store -ne [string]$calendar.StoreID) { throw 'Outlook calendar store changed.' }
  return $store
}
function Hyper-HubOccurrence($item) {
  # Every property read is a call into Outlook's UI thread: read each one once.
  $meeting = $item.MeetingStatus
  if ($meeting -in @(5,7) -or (!$a.markers -and $item.ResponseStatus -eq 4)) { return }
  $busy = $item.BusyStatus
  $start = $item.Start; $end = $item.End
  if ($null -eq $start -or $end -le $start -or $end.Year -ge 4500) { throw 'Unavailable occurrence interval.' }
  $result = @{ start = (Hyper-Utc $start); end = (Hyper-Utc $end); private = $true }
  $sensitivity = $null
  try { $sensitivity = $item.Sensitivity } catch {}
  if ($null -eq $sensitivity -or $sensitivity -notin @(0,1)) {
    if ($busy -notin @(0,4) -and $item.ResponseStatus -ne 4) { return $result }
    return
  }
  $original = Hyper-Original $item
  if (!$original -or $original.Year -ge 4500) { throw 'Unavailable occurrence identity.' }
  $result.private = $false
  $result.entryId = [string]$item.EntryID
  $result.originalStart = Hyper-Utc $original
  $response = $item.ResponseStatus; $allDay = $item.AllDayEvent; $modified = $item.LastModificationTime
  if ($a.markers) { $result.marker = @{ attendeeCount = [int]$item.Recipients.Count; responseStatus = [int]$response; recurrenceState = [int]$item.RecurrenceState
    isOrganizer = ([int]$meeting -in @(0,1)); categories = @(Hyper-Categories $item); modified = (Hyper-Utc $modified)
    start = $(if ($allDay) { $start.ToString('yyyy-MM-dd') } else { $result.start })
    end = $(if ($allDay) { $end.ToString('yyyy-MM-dd') } else { $result.end }) } }
  $result.title = [string]$item.Subject
  $result.allDay = [bool]$allDay
  $result.availability = switch ($busy) { 0 { 'free' } 1 { 'tentative' } 3 { 'oof' } 4 { 'working-elsewhere' } default { 'busy' } }
  $result.organizerIsOwner = $meeting -eq 1
  $result.isMeeting = $result.organizerIsOwner -or ($meeting -eq 3 -and $response -eq 3)
  # The calendar view asks without details: attendees, body and organizer cost many calls per meeting.
  if ($result.isMeeting -and $a.details -ne $false -and $modified) {
    $details = Hyper-Map $item
    $result.details = @{
      modified = $details.lastModified; sensitivity = $(if ($sensitivity -eq 0) { 'normal' } else { 'personal' })
      excerpt = $details.body.Substring(0, [Math]::Min(1024, $details.body.Length))
      organizer = $details.organizer; joinUrl = $details.joinUrl
      attendees = @(for ($i = 0; $i -lt $details.attendees.Count; $i++) {
        $person = $details.attendees[$i]
        @{ name = $person.name; email = $(if ($item.Recipients.Item($i + 1).Resolved) { $person.email } else { '' }) }
      })
    }
    try {
      $org = $item.GetOrganizer()
      $result.details.organizerEmail = (Hyper-Address $org '' $org.Address $org.PropertyAccessor).email
    } catch {}
    if ($item.IsRecurring -and $item.GlobalAppointmentID) { $result.details.seriesId = [string]$item.GlobalAppointmentID }
  }
  return $result
}
function Hyper-Map($item) {
  $private = [int]$item.Sensitivity -eq 2
  $allDay = [bool]$item.AllDayEvent
  $recurrence = [int]$item.RecurrenceState
  $key = [string]$item.EntryID
  if ($recurrence -eq 2 -or $recurrence -eq 3) { $key += '|' + (Hyper-Utc (Hyper-Original $item)) }
  $people = @(); $count = [int]$item.Recipients.Count
  if (!$private) {
    for ($i = 1; $i -le [Math]::Min($count, 200); $i++) {
      $recipient = $item.Recipients.Item($i); $email = ''
      try { $email = [string]$recipient.PropertyAccessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x39FE001E') } catch {
        $address = [string]$recipient.Address; if ($address -like '*@*') { $email = $address }
      }
      $people += @{ name = [string]$recipient.Name; email = $email; type = [int]$recipient.Type; response = [int]$recipient.MeetingResponseStatus }
    }
  }
  $body = ''; $join = $null
  if (!$private) {
    $body = [string]$item.Body
    $match = [regex]::Match($body, 'https://teams\.(?:microsoft\.com/l/meetup-join/|live\.com/meet/)[^\s<>"]+')
    if ($match.Success) { $join = $match.Value }
    if ($body.Length -gt 8192) { $body = $body.Substring(0,8192) }
  }
  $categories = @(); if (!$private) { $categories = @(Hyper-Categories $item) }
  return @{
    id = $key; subject = $(if ($private) { 'Private' } elseif ($item.Subject) { [string]$item.Subject } else { 'Untitled' })
    start = $(if ($allDay) { $item.Start.ToString('yyyy-MM-dd') } else { Hyper-Utc $item.Start })
    end = $(if ($allDay) { $item.End.ToString('yyyy-MM-dd') } else { Hyper-Utc $item.End })
    allDay = $allDay; location = $(if ($private) { '' } else { [string]$item.Location }); body = $body
    organizer = $(if ($private) { '' } else { [string]$item.Organizer }); isOrganizer = ([int]$item.MeetingStatus -in @(0,1))
    responseStatus = [int]$item.ResponseStatus; attendees = @($people); attendeeCount = $count; busyStatus = [int]$item.BusyStatus
    isRecurring = [bool]$item.IsRecurring; recurrenceState = $recurrence; isCancelled = ([int]$item.MeetingStatus -in @(5,7)); isPrivate = $private
    joinUrl = $join; categories = @($categories); lastModified = (Hyper-Utc $item.LastModificationTime)
  }
}
function Hyper-Resolve([string]$key) {
  $parts = $key.Split('|'); $item = $ns.GetItemFromID($parts[0], $calendar.StoreID)
  if ($item.Class -ne 26 -or $item.Parent.EntryID -ne $calendar.EntryID) { throw 'Only items in your default Outlook calendar are supported.' }
  if ($parts.Length -eq 2) { $item = $item.GetRecurrencePattern().GetOccurrence((Hyper-Date $parts[1])) }
  return $item
}
function Hyper-Own($item) {
  if ([int]$item.MeetingStatus -notin @(0,1)) { throw 'Only the organizer can change this meeting. Respond to the invitation instead.' }
  if ([int]$item.RecurrenceState -eq 1) { throw 'Open the series in Outlook. Changes here apply to one occurrence only.' }
}
function Hyper-CheckSend($item, $a) {
  if ($item.Recipients.Count -gt 0 -and !$a.send) { throw 'Confirm sending to attendees first.' }
}
function Hyper-Categories($item) { return @(([string]$item.Categories).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
# Outlook has one master category list; HyperTask keeps its colour category's Outlook colour in step with the colour the user chose.
function Hyper-Category([string]$name, [int]$color) {
  $categories = $ns.Categories
  for ($i = 1; $i -le $categories.Count; $i++) {
    $category = $categories.Item($i)
    if ([string]$category.Name -eq $name) { if ([int]$category.Color -ne $color) { $category.Color = $color }; return }
  }
  [void]$categories.Add($name, $color)
}
# The chosen colour goes first (Outlook colours an event by its first category); other HyperTask colours and the user's own categories are kept.
function Hyper-Color($item, $color) {
  $owned = @($color.owned); $names = @(Hyper-Categories $item | Where-Object { $owned -notcontains $_ })
  if ($color.name) { Hyper-Category ([string]$color.name) ([int]$color.outlook); $names = @([string]$color.name) + $names }
  $item.Categories = $names -join ', '
}
function Hyper-Fields($item, $patch) {
  $names = @($patch.PSObject.Properties.Name)
  $allDay = if ($names -contains 'allDay') { [bool]$patch.allDay } else { [bool]$item.AllDayEvent }
  $start = if ($names -contains 'start') { if ($allDay) { [datetime]::ParseExact($patch.start,'yyyy-MM-dd',$null) } else { Hyper-Date $patch.start } } else { $item.Start }
  $end = if ($names -contains 'end') { if ($allDay) { [datetime]::ParseExact($patch.end,'yyyy-MM-dd',$null) } else { Hyper-Date $patch.end } } else { $item.End }
  if ($end -le $start) { throw 'End must be after start.' }
  if ($names -contains 'subject') { $item.Subject = $patch.subject }
  if ($names -contains 'location') { $item.Location = $patch.location }
  if ($names -contains 'body') {
    if ($item.EntryID -and ([string]$item.Body).Length -gt 8192) { throw 'Open in Outlook to edit this long description.' }
    $item.Body = $patch.body
  }
  if ($names -contains 'color') { Hyper-Color $item $patch.color }
  $item.AllDayEvent = $allDay; $item.Start = $start; $item.End = $end
}

# Online meetings: the Teams and Skype for Business add-ins have no API, so HyperTask presses their ribbon button on
# the new item, exactly as the owner would, and waits for the add-in to put its join link in. Nothing is saved before.
$HyperUia = $false
function Hyper-OnlineReady($item, [string]$kind, [string]$before) {
  $base = 'http://schemas.microsoft.com/mapi/string/{00020329-0000-0000-C000-000000000046}/'
  $body = [string]$item.Body
  if ($kind -eq 'teams') {
    $url = ''; try { $url = [string]$item.PropertyAccessor.GetProperty($base + 'SkypeTeamsMeetingUrl') } catch {}
    return [bool]$url -and $body -match 'https://teams\.(?:microsoft\.com|live\.com)/'
  }
  foreach ($name in @('OnlineMeetingExternalLink', 'OnlineMeetingConfLink')) { try { if ([string]$item.PropertyAccessor.GetProperty($base + $name)) { return $true } } catch {} }
  return $body.Length -gt $before.Length -and $body -match 'https://\S*(?:meet|lync)\S*' -and $before -notmatch 'https://\S*(?:meet|lync)'
}
function Hyper-Online($item, [string]$kind) {
  if (!$script:HyperUia) { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; $script:HyperUia = $true }
  $label = if ($kind -eq 'teams') { 'Teams' } else { 'Skype' }
  $names = if ($kind -eq 'teams') { @('Teams Meeting', 'New Teams Meeting') } else { @('Skype Meeting', 'New Skype Meeting', 'Lync Meeting', 'New Lync Meeting') }
  $before = [string]$item.Body
  if (Hyper-OnlineReady $item $kind $before) { return }
  # The button is pressed only inside this item's own window: Outlook gives its handle (IOleWindow on the inspector),
  # so another window with the same title can never receive it. The title is left as it is: the add-in names the
  # online meeting after it.
  if (!('HyperOle' -as [type])) {
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices;
[ComImport, Guid("00000114-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IHyperOleWindow { void GetWindow(out IntPtr phwnd); void ContextSensitiveHelp([MarshalAs(UnmanagedType.Bool)] bool fEnterMode); }
public static class HyperOle { public static long Hwnd(object o) { IntPtr h; ((IHyperOleWindow)o).GetWindow(out h); return h.ToInt64(); } }'
  }
  $A = [Windows.Automation.AutomationElement]; $scope = [Windows.Automation.TreeScope]
  $buttons = New-Object Windows.Automation.PropertyCondition($A::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
  $item.Display($false)
  $hwnd = 0; try { $hwnd = [HyperOle]::Hwnd($item.GetInspector) } catch {}
  if (!$hwnd) { throw 'The Outlook meeting window could not be identified; nothing was saved or sent.' }
  $window = $A::FromHandle([IntPtr]$hwnd); $button = $null
  for ($t = 0; $t -lt 40 -and !$button; $t++) {
    foreach ($b in $window.FindAll($scope::Descendants, $buttons)) { if ($names -contains [string]$b.Current.Name -and $b.Current.IsEnabled) { $button = $b; break } }
    if (!$button) { Start-Sleep -Milliseconds 250 }
  }
  if (!$button) { throw ('Outlook on this PC has no ' + $label + ' Meeting button (its add-in is not installed or is turned off); nothing was saved or sent.') }
  $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
  $ready = $false
  for ($t = 0; $t -lt 80 -and !$ready; $t++) { Start-Sleep -Milliseconds 250; $ready = Hyper-OnlineReady $item $kind $before }
  if (!$ready) { throw ($label + ' did not add a meeting link within 20 seconds (is ' + $label + ' signed in?); nothing was saved or sent.') }
}

# Mail for HyperBots (main only, never the renderer): the default store, mail and meeting messages only, plain text out.
# Reading never opens an item, so its unread state is unchanged; private, confidential, encrypted and rights-protected
# messages return no text.
$HyperMailClasses = @(43, 53, 54, 55, 56, 57, 181)
# Most items one mail page looks at, every kind counted (those a cursor already handled and those outside since/before
# included), so a continuation always ends well within the bridge's time limit. The few items read to find where a page
# starts (Hyper-MailStart) are not counted: there are at most a few dozen of them.
$HyperMailLookLimit = 8000
# Most messages one page checks (those within since/before that no earlier page handled); a page stops at the end of a
# second once it has checked this many.
$HyperMailCheckLimit = 3000
# Return a usable continuation before the bridge's 60-second timeout even on slow stores.
$HyperMailPageMs = 12000
# Most times a page finds its place again after the folder changed while it was read (see mail.list).
$HyperMailRefindLimit = 20
# How far a later item of a folder Outlook sorted by time, newest first, can be newer than an item at this UTC time.
# Outlook sorts by local clock time: in the hour repeated when clocks go back, a message from the second run of that hour
# can sort after one from the first run though it is newer. That is zero outside such an hour, and inside it the size of
# the clock change, from the time zone's own rules (an hour in most places).
function Hyper-MailFold([datetime]$utc) {
  $zone = [TimeZoneInfo]::Local
  $clock = [datetime]::SpecifyKind([TimeZoneInfo]::ConvertTimeFromUtc([datetime]::SpecifyKind($utc, [DateTimeKind]::Utc), $zone), [DateTimeKind]::Unspecified)
  if (!$zone.IsAmbiguousTime($clock)) { return [TimeSpan]::Zero }
  $ticks = @($zone.GetAmbiguousTimeOffsets($clock) | ForEach-Object { $_.Ticks } | Sort-Object)
  return [TimeSpan]::FromTicks($ticks[-1] - $ticks[0])
}
# The sort time (UTC, Hyper-MailTime) of the item at a 1-based place in a sorted folder; $null when Outlook gives no item
# there or no time for it.
function Hyper-MailTimeAt($items, [int]$index, [bool]$created) {
  $item = $null
  try { $item = $items.Item($index) } catch { return $null }
  if ($null -eq $item) { return $null }
  try { return Hyper-MailTime $item $created }
  finally { if ([Runtime.InteropServices.Marshal]::IsComObject($item)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($item) } }
}
# Where a page starts in $items, sorted by Outlook newest first ($count items): the 1-based place after every item known
# to be at or after $upper (UTC), found by binary search on items read by their place. No date is ever written for
# Outlook to read. An item at time t can be followed in that order by items up to Hyper-MailFold(t) newer, so an item
# counts as past $upper only when t minus that is at or after it; then every item before it is too. An item Outlook gives
# no time for is passed over for one near it (up to 16 places tried); when none near it has a time, the search stops
# where it got to (the top of the folder when it learnt nothing), so a page reads further but never skips mail.
function Hyper-MailStart($items, [int]$count, [datetime]$upper, [bool]$created) {
  $lo = 0; $hi = $count + 1
  while ($hi - $lo -gt 1) {
    $mid = ($lo + $hi) -shr 1; $at = 0; $time = $null
    for ($d = 0; $d -lt 16 -and $null -eq $time; $d++) {
      $k = if ($d % 2) { $mid - (($d + 1) -shr 1) } else { $mid + ($d -shr 1) }
      if ($k -le $lo -or $k -ge $hi) { continue }
      $time = Hyper-MailTimeAt $items $k $created; $at = $k
    }
    if ($null -eq $time) { break }
    if (($time - (Hyper-MailFold $time)) -ge $upper) { $lo = $at } else { $hi = $at }
  }
  return $lo + 1
}
# Whether an id is one the tools can carry: hex, 2 to 2,048 digits (the bridge's limit), and nothing after them (\z: $
# would also pass an id ending in a line break).
function Hyper-MailUsableId([string]$id) { return $id -cmatch '^[0-9A-Fa-f]{2,2048}\z' }
# The id of the item at a 1-based place in a sorted folder: '' when Outlook gives the item but not its id, $null when it
# gives no item there.
function Hyper-MailIdAt($items, [int]$index) {
  $item = $null
  try { $item = $items.Item($index) } catch { return $null }
  if ($null -eq $item) { return $null }
  try { try { return [string](Hyper-ComGet $item 'EntryID') } catch { return '' } }
  finally { if ([Runtime.InteropServices.Marshal]::IsComObject($item)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($item) } }
}
# Most places without an id a walk vouches for between the last item with one and the place it reads (Hyper-MailHeld).
$HyperMailBlankRun = 16
# Where a walk starting at $start (1-based) last knows what it read: the last place before it whose item has an id
# (at, id), up to HyperMailBlankRun places up, or the top of the folder (at 0) when every place above it has none. $null
# when it cannot tell (no id within that many places, or a place Outlook gives no item for): the walk's first step then
# counts as the folder having changed. The search treated every place above $start as outside the page, so these are
# what the walk checks are still where they were.
function Hyper-MailAnchor($items, [int]$start) {
  for ($k = $start - 1; $k -ge 1; $k--) {
    if ($start - 1 - $k -gt $HyperMailBlankRun) { return $null }
    $id = Hyper-MailIdAt $items $k
    if ($null -eq $id) { return $null }
    if ($id) { return @{ at = $k; id = $id } }
  }
  return @{ at = 0; id = '' }
}
# Whether the places a walk read before $index still hold what it read there ($anchor: the last one with an id): that id
# at its place, and only items without an id from there to the place before $index. 'held', 'shifted' (the folder
# changed: an id where none was, or another or no id at the anchor's place) or 'broken' (Outlook gave no item for one of
# those places). An id is never vouched for by another without one: two blank ids are never taken as the same item.
function Hyper-MailHeld($items, $anchor, [int]$index) {
  if ($null -eq $anchor -or $index - 1 - $anchor.at -gt $HyperMailBlankRun) { return 'shifted' }
  for ($k = $index - 1; $k -gt $anchor.at; $k--) {
    $id = Hyper-MailIdAt $items $k
    if ($null -eq $id) { return 'broken' }
    if ($id) { return 'shifted' }
  }
  if ($anchor.at -ge 1) {
    $id = Hyper-MailIdAt $items $anchor.at
    if ($null -eq $id) { return 'broken' }
    if (!$id -or ![string]::Equals($id, [string]$anchor.id, [StringComparison]::OrdinalIgnoreCase)) { return 'shifted' }
  }
  return 'held'
}
# Puts one second's messages on the page in key order (Hyper-MailKey, ascending), the order pages follow within a second,
# and records the last one handled as where a capped page stops. Returns $true when the page is full and a further match
# waits, or when Outlook could not open a message ($state.busy): the page then stops right before it. A message Outlook
# no longer finds (MAPI_E_NOT_FOUND, after one retry), or finds in another folder than the one listed ($state.folder), left
# that folder since it was looked at and is passed over; any other failure to open it, or to say which folder it is in or
# whether that is the folder listed, is never taken for that, so a busy Outlook never makes a page skip mail or end the
# listing. A match whose id the tools cannot use (unusable) is never listed and is counted instead: in $state.unusable,
# or in $state.later once the page is full (the next page counts it, if there is one); so is a message whose id, opened
# again, is one the tools cannot use. A message opened again that no longer matches the listing is passed over as gone.
# Each listed message carries the place (at, key) it was sorted by, which is what a cursor after it holds.
function Hyper-MailFlush($group, $state, $a) {
  $sorted = New-Object 'Collections.Generic.List[object]'
  foreach ($record in $group) { $sorted.Add($record) }
  $sorted.Sort([Comparison[object]]{ param($x, $y) $order = [string]::CompareOrdinal($x.key, $y.key); if ($order -ne 0) { return $order }; return [string]::CompareOrdinal($x.id, $y.id) })
  foreach ($record in $sorted) {
    if ($record.match -and $record.unusable) {
      if ($state.list.Count -ge [int]$a.max) { $state.later++ } else { $state.unusable++ }
    }
    elseif ($record.match) {
      if ($state.list.Count -ge [int]$a.max) { return $true }
      $item = $null; $gone = $false
      for ($try = 0; $try -lt 2 -and $null -eq $item -and !$gone; $try++) {
        try { $item = $ns.GetItemFromID($record.id, [string]$ns.DefaultStore.StoreID) }
        catch { $item = $null; if ($try -gt 0 -and (Hyper-HasHResult $_.Exception '8004010F')) { $gone = $true } }
      }
      if ($null -eq $item -and !$gone) { $state.busy = $true; return $true }
      if ($null -ne $item) {
        try {
          # Some stores keep a message's id when it moves, so the message opened must still be in the folder listed: one
          # moved out after it was looked at (into Junk Email, say) is passed over as gone, unread. One whose folder
          # Outlook cannot give, or cannot compare with the folder listed, is treated as one it could not open.
          $parent = $null; $parentId = ''
          try { $parent = Hyper-ComGet $item 'Parent'; $parentId = [string](Hyper-ComGet $parent 'EntryID') } catch {}
          if (!$parentId) { $state.busy = $true; return $true }
          $same = $false; try { $same = Hyper-SameFolder $parentId $state.folder } catch { $state.busy = $true; return $true }
          if ($same) {
            # The folder listed keeps its id when it is moved, so it may since be inside Deleted Items or Junk Email: with
            # each message open and before anything of it is read, its folder's way up to the mailbox root is checked again
            # (at most a page of messages, 50, are put on a page). When that cannot be confirmed, the page stops right
            # before the message, as when Outlook is busy; the next call checks the folder from the start and refuses it
            # if it is left out.
            $rooted = $false; try { $rooted = Hyper-MailFolderRooted $parent $state.special } catch {}
            if (!$rooted) { $state.busy = $true; return $true }
            # Everything the page shows and the listing checks is read once (Hyper-MailSnapshot), so a message that
            # changes while it is read (marked read, renamed) is shown as it was checked. One that no longer matches the
            # listing is passed over as gone. One Outlook cannot read enough of to tell is treated as one it could not open.
            $snap = $null; try { $snap = Hyper-MailSnapshot $item ([bool]$state.created) $a } catch { $state.busy = $true; return $true }
            if (Hyper-MailSnapshotMatches $snap $record $state $a) {
              # The id put on the page is the one of the message opened, checked as the tools take it.
              if (!(Hyper-MailUsableId $snap.id)) { $state.unusable++ }
              else { $summary = $snap.summary; $summary.id = $snap.id; $summary.at = $record.at; $summary.key = $record.key; [void]$state.list.Add($summary) }
            }
          }
        }
        finally { if ([Runtime.InteropServices.Marshal]::IsComObject($item)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($item) } }
      }
    }
    $state.scan = @{ at = $record.at; key = $record.key }
  }
  return $false
}
# Outlook can apply these restrictions in its store before any MailItem is opened. A store
# without DASL support falls back to the same checks below, including the second read on reopen.
# Keep identifiers fixed and quote the values. Wildcards and control characters use local checks.
function Hyper-MailRestriction($a, [string[]]$words) {
  $clauses = @()
  if ($a.subject -and $a.subject -notmatch '[%\x00-\x1f]') {
    $clauses += '"http://schemas.microsoft.com/mapi/proptag/0x0037001F" LIKE ''%' + $a.subject.Replace("'", "''") + '%'''
  }
  if ($a.from -and $a.from -notmatch '[%\x00-\x1f]') {
    $name = '"http://schemas.microsoft.com/mapi/proptag/0x0C1A001F"'
    if ($words.Count) {
      foreach ($word in $words) { $clauses += $name + ' LIKE ''%' + $word.Replace("'", "''") + '%''' }
    } elseif ($a.from -notmatch '\s') {
      $like = ' LIKE ''%' + $a.from.Replace("'", "''") + '%'''
      $address = '"http://schemas.microsoft.com/mapi/proptag/0x0C1F001F"'
      $smtp = '"http://schemas.microsoft.com/mapi/proptag/0x5D01001F"'
      $type = '"http://schemas.microsoft.com/mapi/proptag/0x0C1E001F"'
      # Legacy Exchange records may have only an X.500 address. Retain them for SMTP resolution.
      $test = if ($HyperSenderAddress) { ' = ''' + $a.from.Replace("'", "''") + '''' } else { $like }
      $nameTest = if ($HyperSenderAddress) { '' } else { $name + $like + ' OR ' }
      $clauses += '(' + $nameTest + $address + $test + ' OR ' + $smtp + $test + ' OR (' + $type + ' = ''EX'' AND ' + $smtp + ' IS NULL))'
    }
  }
  if ($clauses.Count) { return '@SQL=' + ($clauses -join ' AND ') }
}
function Hyper-MailSenderMatches([string]$name, [string]$query, $email, $item) {
  if (!$HyperSenderWords.Count) {
    if (!$HyperSenderAddress -and $name.IndexOf($query, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
    if ($null -ne $item) { $email = Hyper-SenderEmail $item }
    if ($null -eq $email) { throw 'Outlook could not read who sent this message.' }
    # A full address must match SMTP, never a display name or a longer domain.
    if ($HyperSenderAddress) { return [string]::Equals($email, $query, [StringComparison]::OrdinalIgnoreCase) }
    return ($name + ' ' + $email).IndexOf($query, [StringComparison]::OrdinalIgnoreCase) -ge 0
  }
  # "Family, Given" and "Given Family" are both common in company address books.
  $parts = [Collections.Generic.List[string]]::new()
  foreach ($part in ($name -split '[^\p{L}\p{M}\p{N}]+')) { if ($part) { $parts.Add($part.ToLowerInvariant()) } }
  foreach ($word in $HyperSenderWords) { if (!$parts.Remove($word.ToLowerInvariant())) { return $false } }
  return $true
}
# Whether a mail or meeting message matches a listing's filters on it: unread with unreadOnly, and subject and sender text.
# Throws when Outlook cannot read what a filter needs, so a failed read never passes for a message that does not match.
function Hyper-MailMatches($item, $a) {
  if ($a.unreadOnly) {
    $unread = Hyper-ComGet $item 'UnRead'
    if ($unread -isnot [bool]) { throw 'Outlook could not read whether this message is unread.' }
    if (!$unread) { return $false }
  }
  if ($a.subject -and ([string](Hyper-ComGet $item 'Subject')).IndexOf([string]$a.subject, [StringComparison]::OrdinalIgnoreCase) -lt 0) { return $false }
  if ($a.from) {
    # The sender's address is looked up only when the name alone does not match; a failed lookup throws (Hyper-SenderEmail).
    $name = [string](Hyper-ComGet $item 'SenderName')
    return Hyper-MailSenderMatches $name $a.from $null $item
  }
  return $true
}
# A message opened again to be put on a page, read once: what the listing checks of it (class, sort time, id, unread,
# subject, sender) and what the page shows (summary, as Hyper-MailSummary gives it), all from the same reads, so a message
# that changes while it is read (marked read, renamed) is shown as it was checked. $null when it is not a mail or meeting
# message. Throws when Outlook cannot read its kind, its time or its id, or what one of the listing's filters needs:
# whether it is unread (unreadOnly), its subject (subject), or its sender (from: the name, and the address when the name
# alone does not match).
function Hyper-MailSnapshot($item, [bool]$created, $a) {
  $class = Hyper-ComGet $item 'Class'
  if ($null -eq $class) { throw 'Outlook could not read what kind of item this is.' }
  if ([int]$class -notin $HyperMailClasses) { return $null }
  $time = Hyper-MailTime $item $created
  if ($null -eq $time) { throw 'Outlook gave no time for this message.' }
  $id = [string](Hyper-ComGet $item 'EntryID')
  $unread = $null; try { $unread = Hyper-ComGet $item 'UnRead' } catch {}
  if ($unread -isnot [bool]) { if ($a.unreadOnly) { throw 'Outlook could not read whether this message is unread.' }; $unread = $false }
  $subject = ''; try { $subject = [string](Hyper-ComGet $item 'Subject') } catch { if ($a.subject) { throw } }
  $name = ''; try { $name = [string](Hyper-ComGet $item 'SenderName') } catch { if ($a.from) { throw } }
  $email = $null; try { $email = Hyper-SenderEmail $item } catch {}
  $kept = !($a.unreadOnly -and !$unread) -and !($a.subject -and $subject.IndexOf([string]$a.subject, [StringComparison]::OrdinalIgnoreCase) -lt 0)
  if ($kept -and $a.from -and $null -eq $email) { [void](Hyper-MailSenderMatches $name $a.from $null $null) }
  $protected = Hyper-Protected $item; $text = ''
  if ($a.preview -and !$protected) { try { $text = ([string]$item.Body -replace '\s+', ' ').Trim() } catch {}; if ($text.Length -gt 300) { $text = $text.Substring(0, 300) } }
  $attached = $false; try { $attached = [int]$item.Attachments.Count -gt 0 } catch {}
  $summary = @{
    id = $id; kind = (Hyper-MailKindOf ([int]$class)); subject = $subject; from = @{ name = $name; email = [string]$email }; received = $(if ($created) { Hyper-Received $item } else { Hyper-MailSecond $time })
    unread = [bool]$unread; importance = [int]$item.Importance; hasAttachments = $attached; protected = $protected; preview = $text
    flag = (Hyper-MailFlag $item); categories = @(Hyper-MailCategories $item)
  }
  return @{ time = $time; id = $id; unread = [bool]$unread; subject = $subject; name = $name; email = [string]$email; summary = $summary }
}
# Whether a message opened again (Hyper-MailSnapshot) still matches the listing as it did when it was looked at
# ($record): a mail or meeting message, with its sort time in the same second and within since/before, that matches the
# filters.
function Hyper-MailSnapshotMatches($snap, $record, $state, $a) {
  if ($null -eq $snap) { return $false }
  $exact = $snap.time.ToString('o')
  if ((Hyper-MailSecond $snap.time) -ne $record.at) { return $false }
  if (($state.beforeAt -and [string]::CompareOrdinal($exact, $state.beforeAt) -ge 0) -or ($state.sinceAt -and [string]::CompareOrdinal($exact, $state.sinceAt) -lt 0)) { return $false }
  if ($a.unreadOnly -and !$snap.unread) { return $false }
  if ($a.subject -and $snap.subject.IndexOf([string]$a.subject, [StringComparison]::OrdinalIgnoreCase) -lt 0) { return $false }
  if ($a.from) { return Hyper-MailSenderMatches $snap.name $a.from $snap.email $null }
  return $true
}
function Hyper-MailKindOf([int]$class) { switch ($class) { 43 { 'mail' } 53 { 'meeting_request' } 54 { 'meeting_cancellation' } 181 { 'meeting_forward' } default { 'meeting_response' } } }
function Hyper-MailKind($item) { return Hyper-MailKindOf ([int]$item.Class) }
function Hyper-Protected($item) { return ([int]$item.Sensitivity -ge 2) -or ([string]$item.MessageClass -match 'SMIME|rpmsg') }
# A message's sort time in UTC, at full precision: received (PR_MESSAGE_DELIVERY_TIME) or, with $created, created
# (PR_CREATION_TIME), read through the PropertyAccessor, which gives UTC, so a time in the hour repeated when clocks go
# back stays unambiguous. Only when that cannot be read is Outlook's local-time property converted. $null when the item
# has no such time (an unsent message has no received time; a report has no ReceivedTime property at all).
function Hyper-MailTime($item, [bool]$created, [bool]$shown = $false) {
  $tag = if ($created) { '0x30070040' } else { '0x0E060040' }
  $time = $null
  try { $raw = $item.PropertyAccessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/' + $tag); if ($raw -is [datetime]) { $time = [datetime]::SpecifyKind($raw, [DateTimeKind]::Utc) } } catch {}
  if ($null -eq $time) {
    $local = $null; try { $local = if ($created) { $item.CreationTime } else { $item.ReceivedTime } } catch {}
    if ($local -isnot [datetime] -or $local.Year -lt 1602 -or $local.Year -ge 4000) { return $null }
    # A local time in the hour repeated when clocks go back could be either of two UTC times; a guess would skip or
    # repeat mail across pages, so such an item counts as having no readable time (listed as unreadable, never paged).
    # A time only shown to the owner ($shown) may be off there by the size of the clock change (an hour in most places),
    # which is still closer than any other time Outlook gives.
    if (!$shown -and $local.Kind -ne [DateTimeKind]::Utc -and [TimeZoneInfo]::Local.IsAmbiguousTime($local)) { return $null }
    $time = $local.ToUniversalTime()
  }
  if ($time.Year -lt 1602 -or $time.Year -ge 4000) { return $null }
  return [datetime]::SpecifyKind($time, [DateTimeKind]::Utc)
}
# The same time as UTC text, to the second: what a page cursor and a listed message carry.
function Hyper-MailSecond([datetime]$time) { return [datetime]::SpecifyKind($time.AddTicks(-($time.Ticks % [TimeSpan]::TicksPerSecond)), [DateTimeKind]::Utc).ToString('o') }
function Hyper-MailAt($item, [bool]$created, [bool]$shown = $false) {
  $time = Hyper-MailTime $item $created $shown
  if ($null -eq $time) { return $null }
  return Hyper-MailSecond $time
}
# The 1-based place of the category named exactly $name in the owner's category list, 0 when it is not there. Throws when
# the list cannot be read (Windows PowerShell gives $null for a COM property it failed to read, never a count of 0 or a
# name of '').
function Hyper-CategoryAt($master, [string]$name) {
  $count = $master.Count
  if ($count -isnot [int]) { throw 'Outlook could not read the category list.' }
  for ($i = 1; $i -le $count; $i++) {
    $row = $master.Item($i)
    if ($null -eq $row) { throw 'Outlook could not read the category list.' }
    # A name Outlook failed to read is $null too (never cast it to ''): the category could be the one asked for.
    $rowName = $row.Name
    if ($rowName -isnot [string]) { throw 'Outlook could not read the category list.' }
    if ([string]::Equals($rowName, $name, [StringComparison]::Ordinal)) { return $i }
  }
  return 0
}
# An ISO time (with Z or an offset) as UTC text in the format Hyper-MailAt gives, so the two compare as text.
function Hyper-UtcText([string]$text) { return [datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime().ToString('o') }
# The same as a UTC date.
function Hyper-UtcTime([string]$text) { return [datetime]::SpecifyKind([datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime(), [DateTimeKind]::Utc) }
function Hyper-Received($item) { $at = Hyper-MailAt $item $false $true; if ($at) { return $at }; return Hyper-Utc $item.LastModificationTime }
# Whether an exception, or one inside it, carries this HRESULT (eight upper-case hex digits).
function Hyper-HasHResult($exception, [string]$code) {
  while ($null -ne $exception) { if ($exception.HResult.ToString('X8') -eq $code) { return $true }; $exception = $exception.InnerException }
  return $false
}
function Hyper-Address($entry, [string]$name, [string]$address, $accessor) {
  $email = ''
  try { $email = [string]$accessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x39FE001E') } catch {}
  if (!$email -and $address -like '*@*') { $email = $address }
  if (!$email -and $null -ne $entry) { try { $user = $entry.GetExchangeUser(); if ($null -ne $user) { $email = [string]$user.PrimarySmtpAddress } } catch {} }
  return @{ name = $name; email = $email }
}
function Hyper-Sender($item) {
  $email = ''
  try { $email = [string]$item.PropertyAccessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x5D01001F') } catch {}
  if (!$email) { $address = [string]$item.SenderEmailAddress; if ($address -like '*@*') { $email = $address } }
  if (!$email) { try { $user = $item.Sender.GetExchangeUser(); if ($null -ne $user) { $email = [string]$user.PrimarySmtpAddress } } catch {} }
  return @{ name = [string]$item.SenderName; email = $email }
}
# The sender's SMTP address as Hyper-Sender finds it, for a filter: '' only when every lookup worked and none gave one (a
# sender without an SMTP address). Throws when a lookup failed and none gave one, so a failed lookup never passes for a
# sender that does not match.
function Hyper-SenderEmail($item) {
  $failed = $false
  try { $email = [string]$item.PropertyAccessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x5D01001F'); if ($email) { return $email } }
  catch { if (!(Hyper-HasHResult $_.Exception '8004010F')) { $failed = $true } }
  $address = ''; try { $address = [string](Hyper-ComGet $item 'SenderEmailAddress') } catch { $failed = $true }
  if ($address -like '*@*') { return $address }
  # A kind of message without a Sender property (DISP_E_UNKNOWNNAME) has no address entry to look up; that is not a failure.
  $sender = $null
  try { $sender = Hyper-ComGet $item 'Sender' } catch { if (!(Hyper-HasHResult $_.Exception '80020006')) { $failed = $true } }
  try {
    if ($null -ne $sender) { $user = $sender.GetExchangeUser(); if ($null -ne $user) { $email = [string](Hyper-ComGet $user 'PrimarySmtpAddress'); if ($email) { return $email } } }
  } catch { $failed = $true }
  if ($failed) { throw 'Outlook could not read who sent this message.' }
  return ''
}
function Hyper-MailRecipients($item, [int[]]$types, [string[]]$queries, $watch, [int]$budgetMs) {
  $list = New-Object Collections.ArrayList; $count = 0; $all = $item.Recipients
  $total = [int]$all.Count
  for ($i = 1; $i -le $total; $i++) {
    if ($null -ne $watch -and $watch.ElapsedMilliseconds -ge $budgetMs) { break }
    $r = $all.Item($i)
    if ([int]$r.Type -notin $types) { continue }
    $count++
    if ($list.Count -ge 50) { continue }
    $name = [string]$r.Name
    $address = [string]$r.Address
    if ($queries.Count -and !(Hyper-AnyQueryMatches ($name + ' ' + $address) $queries $false)) { continue }
    $entry = $null; try { $entry = $r.AddressEntry } catch {}
    [void]$list.Add((Hyper-Address $entry $name $address $r.PropertyAccessor))
  }
  return @{ list = @($list); count = $count }
}
function Hyper-Emails($item, [int]$type) { return @((Hyper-MailRecipients $item $type).list | ForEach-Object { if ($_.email) { $_.email } else { $_.name } }) }
# Who a reply goes to, as Outlook built it; more than 50 recipients is refused rather than shortened.
function Hyper-ReplyRecipients($mail) {
  if ([int]$mail.Recipients.Count -gt 50) { throw 'Reply all would reach more than 50 recipients; reply in Outlook instead.' }
  Hyper-Resolved $mail
  return @{ to = @(Hyper-Emails $mail 1); cc = @(Hyper-Emails $mail 2) }
}
function Hyper-MailSummary($item, [bool]$preview = $true) {
  $protected = Hyper-Protected $item; $text = ''
  if ($preview -and !$protected) { try { $text = ([string]$item.Body -replace '\s+', ' ').Trim() } catch {}; if ($text.Length -gt 300) { $text = $text.Substring(0, 300) } }
  $attached = $false; try { $attached = [int]$item.Attachments.Count -gt 0 } catch {}
  return @{
    id = [string]$item.EntryID; kind = (Hyper-MailKind $item); subject = [string]$item.Subject; from = (Hyper-Sender $item); received = (Hyper-Received $item)
    unread = [bool]$item.UnRead; importance = [int]$item.Importance; hasAttachments = $attached; protected = $protected; preview = $text
    flag = (Hyper-MailFlag $item); categories = @(Hyper-MailCategories $item)
  }
}
# Follow-up flag as the inbox shows it (FlagStatus: 0 none, 1 complete, 2 flagged); an item without one reads as none.
function Hyper-MailFlag($item) { $flag = 0; try { $flag = [int]$item.FlagStatus } catch {}; switch ($flag) { 1 { 'complete' } 2 { 'flagged' } default { 'none' } } }
# The flag as Outlook holds it, or $null when it cannot be read (a failed read must never pass for "no flag" before a write).
function Hyper-MailFlagExact($item) { $raw = $null; try { $raw = $item.FlagStatus } catch { return $null }; if ($null -eq $raw) { return $null }; switch ([int]$raw) { 0 { 'none' } 1 { 'complete' } 2 { 'flagged' } default { $null } } }
# Outlook joins an item's categories with the Windows list separator (Control Panel\International sList) and splits
# what is written to Categories on it.
function Hyper-ListSeparator {
  $separator = ''
  try { $separator = [string](Get-ItemProperty -Path 'HKCU:\Control Panel\International' -Name sList -ErrorAction Stop).sList } catch {}
  if (!$separator.Trim()) { $separator = [string][Globalization.CultureInfo]::CurrentCulture.TextInfo.ListSeparator }
  $separator = $separator.Trim(); if (!$separator) { $separator = ',' }
  return $separator
}
# An item's category labels, each exactly as stored: the item's Keywords list when Outlook gives it, so a label is never
# split; otherwise the Categories text split only on the list separator Outlook joined it with. Every label, uncapped.
$HyperKeywords = 'http://schemas.microsoft.com/mapi/string/{00020329-0000-0000-C000-000000000046}/Keywords'
function Hyper-MailLabels($item) {
  $labels = $null
  try { $stored = $item.PropertyAccessor.GetProperty($HyperKeywords); if ($null -ne $stored) { $labels = @($stored | ForEach-Object { [string]$_ }) } } catch {}
  if ($null -eq $labels) {
    $text = ''; try { $text = [string]$item.Categories } catch {}
    $labels = @($text.Split([string[]]@(Hyper-ListSeparator), [StringSplitOptions]::None) | ForEach-Object { $_.Trim() })
  }
  return @($labels | Where-Object { $_ -and $_.Trim() })
}
# An item's category labels read exactly, for a write: its Keywords list, or none when it has no Keywords (MAPI_E_NOT_FOUND)
# and its Categories text reads as empty. $null when they cannot be read exactly: Categories text alone cannot tell a
# label holding the list separator from two labels, so a write would then guess.
function Hyper-MailExactLabels($item) {
  try { $stored = $item.PropertyAccessor.GetProperty($HyperKeywords) }
  catch {
    if (!(Hyper-HasHResult $_.Exception '8004010F')) { return $null }
    $text = $null; try { $text = Hyper-ComGet $item 'Categories' } catch { return $null }
    if (([string]$text).Trim()) { return $null }
    return ,@()
  }
  if ($null -eq $stored) { return $null }
  return ,@(@($stored) | ForEach-Object { [string]$_ })
}
# What a bot is shown: at most 100 labels.
function Hyper-MailCategories($item) { return @(Hyper-MailLabels $item | Select-Object -First 100 | ForEach-Object { if ($_.Length -gt 255) { $_.Substring(0, 255) } else { $_ } }) }
# A mail page cursor's key for a message: the first 16 hex digits of the SHA-256 of its upper-case EntryID.
function Hyper-MailKey([string]$id) {
  if ($null -eq $script:HyperSha) { $script:HyperSha = [Security.Cryptography.SHA256]::Create() }
  return [BitConverter]::ToString($script:HyperSha.ComputeHash([Text.Encoding]::ASCII.GetBytes($id.ToUpperInvariant())), 0, 8).Replace('-', '')
}
# A COM property read that fails loudly: PowerShell's own property access turns a failed read into $null. Collections
# and $null come back as they are.
function Hyper-ComGet($object, [string]$name) { Write-Output -NoEnumerate ($object.GetType().InvokeMember($name, [Reflection.BindingFlags]::GetProperty, $null, $object, $null)) }
# What a reply or forward carries, as a hash: subject, sender name and address, plain and HTML text, and each
# attachment's name, size, type and creation and change times (a replaced or edited attachment gets new times). Every
# part must be read: when one cannot be, this throws, and the message cannot be replied to or forwarded by a bot.
# An approval is for this content only.
function Hyper-MailVersion($item) {
  $parts = @([string](Hyper-ComGet $item 'Subject'), [string](Hyper-ComGet $item 'SenderName'), [string](Hyper-Sender $item).email)
  if (!(Hyper-Protected $item)) {
    $parts += [string](Hyper-ComGet $item 'Body')
    if ([int]$item.Class -eq 43) { $parts += [string](Hyper-ComGet $item 'HTMLBody') }
  }
  $base = 'http://schemas.microsoft.com/mapi/proptag/'
  $files = Hyper-ComGet $item 'Attachments'
  for ($i = 1; $i -le [int](Hyper-ComGet $files 'Count'); $i++) {
    $file = $files.Item($i); $accessor = Hyper-ComGet $file 'PropertyAccessor'
    $times = foreach ($tag in @('0x30070040', '0x30080040')) { $accessor.GetProperty($base + $tag).ToString('o') }
    $parts += ([string](Hyper-ComGet $file 'DisplayName') + '|' + [string](Hyper-ComGet $file 'Size') + '|' + [string](Hyper-ComGet $file 'Type') + '|' + ($times -join '|'))
  }
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($parts -join [string][char]0))).Replace('-', '') } finally { $sha.Dispose() }
}
# The version a reply or forward is checked against; when the message cannot be fully read it cannot be checked.
function Hyper-CheckVersion($item, [string]$expected) {
  $now = ''; try { $now = Hyper-MailVersion $item } catch { throw 'Outlook could not read all of this message (its text or attachment details), so it cannot be checked against the approval; nothing was sent.' }
  if ($now -ne $expected) { throw 'The message changed after it was approved; nothing was sent.' }
}
function Hyper-MailResolve([string]$id) {
  $item = $null
  try { $item = $ns.GetItemFromID($id, $ns.DefaultStore.StoreID) } catch { throw 'That message is no longer in your mailbox.' }
  if ([int]$item.Class -notin $HyperMailClasses) { throw 'Only mail and meeting messages in your mailbox are supported.' }
  return $item
}
# A message to read, answer or forward: like Hyper-MailResolve, but one now in a left-out folder (Deleted Items, Junk
# Email, Outbox, Conflicts, ...), a hidden folder, or anywhere inside them is refused, even when its id was listed before.
function Hyper-MailUsableItem([string]$id) {
  $item = Hyper-MailResolve $id; $parent = $null; try { $parent = $item.Parent } catch {}
  if (!(Hyper-MailFolderRooted $parent (Hyper-MailSpecial))) { throw 'That message is not in a mail folder HyperTask can use (not Deleted Items, Junk Email, Outbox or folders inside them).' }
  return $item
}
function Hyper-Folder([string]$name) { switch ($name) { 'inbox' { return $ns.GetDefaultFolder(6) } 'sent' { return $ns.GetDefaultFolder(5) } 'drafts' { return $ns.GetDefaultFolder(16) } default { throw 'Unknown mail folder.' } } }
function Hyper-HubMailFolder($a) {
  $folder = Hyper-Folder $a.folder
  if ((Hyper-HubStore) -ne $a.storeId -or $folder.StoreID -ne $a.storeId) { throw 'Outlook mail store changed.' }
  return $folder
}
function Hyper-HubPublicMail($item) {
  try {
    $sensitivity = Hyper-ComGet $item 'Sensitivity'
    $permission = Hyper-ComGet $item 'Permission'
    return $item.Class -eq 43 -and $item.MessageClass -eq 'IPM.Note' -and $null -ne $sensitivity -and $sensitivity -in @(0,1) -and $null -ne $permission -and $permission -eq 0
  } catch { return $false }
}
function Hyper-HubMailDate($date) {
  if ($null -ne $date -and $date.Year -gt 1601 -and $date.Year -lt 4000) { return Hyper-Utc $date }
  return $null
}
function Hyper-HubMapi($item, $tag) {
  try { return $item.PropertyAccessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/' + $tag) } catch { return $null }
}
function Hyper-HubAuthoredZone($item) {
  $headers = Hyper-HubMapi $item '0x007D001F'
  if ($headers -match '(?im)^Date:[^\r\n]*?\s([+-])([01][0-9]|2[0-3])([0-5][0-9])(?:\s*\([^\r\n]*\))?\s*$') {
    $zone = $Matches[1] + $Matches[2] + ':' + $Matches[3]
    if ($zone -ne '-00:00') { return $zone }
  }
  return $null
}
function Hyper-HubMailPage($a) {
  $folder = Hyper-HubMailFolder $a
  $items = $folder.Items
  $lower = Hyper-Date $a.since
  if ($a.after) { $lower = Hyper-Date $a.after.modified }
  $stamp = $lower.ToString('dd MMM yyyy HH:mm', [Globalization.CultureInfo]::InvariantCulture)
  $filter = "[LastModificationTime] >= '$stamp'"
  if ($a.activeFlags) {
    $filter = '[FlagStatus] = 2'
    if ($a.after) { $filter += " AND [LastModificationTime] >= '$stamp'" }
  }
  $found = $items.Restrict($filter)
  $found.Sort('[LastModificationTime]')
  $rows = New-Object Collections.ArrayList
  $complete = $true; $cutoff = $null; $more = $false
  foreach ($item in $found) {
    try {
      $modified = Hyper-HubMailDate $item.LastModificationTime
      $id = [string]$item.EntryID
      if (!$modified -or !$id) { $complete = $false; continue }
      if ($a.after -and ($modified -lt $a.after.modified -or ($modified -eq $a.after.modified -and [string]::CompareOrdinal($id, $a.after.entryId) -le 0))) { continue }
      if (!$a.activeFlags -and (Hyper-Date $modified) -lt (Hyper-Date $a.since)) { continue }
      if ($cutoff -and $modified -gt $cutoff) { $more = $true; break }
      $header = $null
      if (Hyper-HubPublicMail $item) {
        $flag = switch ($item.FlagStatus) { 0 { 'none' } 1 { 'complete' } 2 { 'active' } default { 'unknown' } }
        $header = @{ visibility = 'public'; entryId = $id; modified = $modified; authoredAt = (Hyper-HubMailDate $item.SentOn)
          authoredZone = (Hyper-HubAuthoredZone $item); flag = $flag; flagStart = (Hyper-HubMailDate $item.TaskStartDate); flagDue = (Hyper-HubMailDate $item.TaskDueDate); flagCompleted = (Hyper-HubMailDate $item.TaskCompletedDate)
          conversationId = [string]$item.ConversationID; messageId = (Hyper-HubMapi $item '0x1035001F'); inReplyTo = (Hyper-HubMapi $item '0x1042001F') }
      }
      [void]$rows.Add([pscustomobject]@{ modified = $modified; entryId = $id; header = $header })
      if ($rows.Count -eq $a.limit) { $cutoff = $modified }
    } catch { $complete = $false }
    finally { if ([Runtime.InteropServices.Marshal]::IsComObject($item)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($item) } }
    Hyper-Yield
  }
  $rows.Sort([Collections.Generic.Comparer[object]]::Create([Comparison[object]]{
    param($left, $right)
    $timeOrder = [string]::CompareOrdinal($left.modified, $right.modified)
    if ($timeOrder -ne 0) { return $timeOrder }
    return [string]::CompareOrdinal($left.entryId, $right.entryId)
  }))
  $page = @($rows | Select-Object -First $a.limit)
  $more = $more -or $rows.Count -gt $a.limit
  $next = $null
  if ($more) { $next = @{ modified = $page[-1].modified; entryId = $page[-1].entryId } }
  $excluded = @($page | Where-Object { !$_.header } | ForEach-Object { $_.entryId })
  if ((Hyper-HubStore) -ne $a.storeId) { throw 'Outlook mail store changed.' }
  return @{ storeId = $a.storeId; complete = $complete; exhausted = !$more; next = $next; replyCoverage = ($complete -and !$excluded.Count)
    excludedIds = $excluded; headers = @($page | Where-Object { $_.header } | ForEach-Object { $_.header }) }
}
function Hyper-HubMailItem($a) {
  $folder = Hyper-HubMailFolder $a
  try { $item = $ns.GetItemFromID($a.entryId, $a.storeId) } catch {
    if ($_.Exception.HResult.ToString('X8') -in @('8004010F','80070005')) { return $null }; throw
  }
  if ($item.Parent.StoreID -ne $a.storeId -or $item.Parent.EntryID -ne $folder.EntryID -or !(Hyper-HubPublicMail $item)) { return $null }
  return $item
}
function Hyper-MailDeleteFolder($item) {
  $parent = $item.Parent
  $folder = [string]$parent.EntryID
  # Folders are compared by Outlook itself (Hyper-SameFolder): one folder can have more than one EntryID.
  if ([string]$parent.StoreID -ne [string]$ns.DefaultStore.StoreID -or (Hyper-SameFolder $folder ([string]($ns.GetDefaultFolder(3).EntryID)))) {
    throw 'Only mail in the default mailbox outside Deleted Items can be moved to Deleted Items.'
  }
  $allowed = @('inbox', 'sent', 'drafts' | ForEach-Object { [string](Hyper-Folder $_).EntryID })
  if (!(Hyper-SameAnyFolder $folder $allowed)) { throw 'Only mail directly in Inbox, Sent Items, or Drafts can be deleted.' }
  return $folder
}
# Mail folders for HyperBots organizing: mail folders of the default store only. Deleted Items, Outbox, Junk Email, Sync
# Issues (and its conflict folders), RSS Feeds, hidden folders and anything below them are never listed or used; Sent
# Items and Drafts can be read, but nothing is moved or created in them.
# The default folders never used, each with the name a refusal gives when Outlook cannot say which folder it is, and
# whether Outlook's "not found" for it may be taken as "this mailbox has no such folder". Many mailboxes have no Conflicts,
# Local Failures, Server Failures, Sync Issues or RSS Feeds folder, and Outlook then answers "not found" instead of
# nothing; any folder with that English name (and everything inside it) is then left out instead (Hyper-MailFolderUsable).
# Deleted Items, Outbox and Junk Email exist in every mailbox: "not found" for them still refuses the folder tools.
$HyperMailSkipped = @(@(3, 'Deleted Items', $false), @(4, 'Outbox', $false), @(19, 'Conflicts', $true), @(20, 'Local Failures', $true), @(21, 'Server Failures', $true), @(22, 'Sync Issues', $true), @(23, 'Junk Email', $false), @(25, 'RSS Feeds', $true))
# Whether two folder EntryIDs name the same folder. Outlook can give one folder more than one EntryID, so ids that differ
# as text are compared by Outlook itself (Namespace.CompareEntryIDs). Throws when Outlook cannot compare them: a folder
# that cannot be told apart from Deleted Items or Junk Email is never taken for an ordinary one.
function Hyper-SameFolder([string]$left, [string]$right) {
  if (!$left -or !$right) { return $false }
  if ([string]::Equals($left, $right, [StringComparison]::OrdinalIgnoreCase)) { return $true }
  try { return [bool]$ns.CompareEntryIDs($left, $right) } catch { throw 'Outlook could not compare two folder ids, so HyperTask can''t check folders.' }
}
function Hyper-SameAnyFolder([string]$id, $list) { foreach ($other in @($list)) { if (Hyper-SameFolder $id ([string]$other)) { return $true } }; return $false }
function Hyper-MailSpecial {
  $skipped = New-Object Collections.ArrayList; $named = New-Object Collections.ArrayList
  $store = $ns.DefaultStore
  foreach ($pair in $HyperMailSkipped) {
    $unknown = 'Outlook did not say which folder is ' + $pair[1] + ', so HyperTask can''t check folders.'
    # The default store's own lookup answers $null for a folder it does not have. Any other failure leaves the folder
    # unknown, "not found" (MAPI_E_NOT_FOUND) included, except for the folders many mailboxes lack ($pair[2]): those are
    # then matched by name.
    $found = $null; $missing = $false
    try { $found = $store.GetDefaultFolder([int]$pair[0]) }
    catch { if ($pair[2] -and (Hyper-HasHResult $_.Exception '8004010F')) { $missing = $true } else { throw $unknown } }
    if ($missing) { [void]$named.Add([string]$pair[1]); continue }
    if ($null -eq $found) { continue }
    $id = ''; try { $id = [string]$found.EntryID } catch {}
    if (!$id) { throw $unknown }
    [void]$skipped.Add($id)
  }
  # The mailbox root is where every way up from a folder must end (Hyper-MailFolder): without its id, no folder can be
  # checked, so the folder tools are refused rather than listing folders a later lookup would refuse.
  $topId = ''; try { $topId = [string](Hyper-ComGet $store.GetRootFolder() 'EntryID') } catch {}
  if (!$topId) { throw 'Outlook did not give the mailbox''s top folder id, so HyperTask can''t check folders.' }
  return @{ root = $topId; inbox = [string]$ns.GetDefaultFolder(6).EntryID; sent = [string]$ns.GetDefaultFolder(5).EntryID
    drafts = [string]$ns.GetDefaultFolder(16).EntryID; skipped = @($skipped); named = @($named) }
}
function Hyper-MailFolderUsable($folder, $special) {
  if ([int]$folder.DefaultItemType -ne 0) { return $false }
  # A folder whose id Outlook cannot give cannot be told apart from Deleted Items or Junk Email.
  $id = ''; try { $id = [string](Hyper-ComGet $folder 'EntryID') } catch {}
  if (!$id) { return $false }
  if ((Hyper-SameFolder $id $special.root) -or (Hyper-SameAnyFolder $id $special.skipped)) { return $false }
  # A left-out folder Outlook answered "not found" for is matched by name (any case); one whose name cannot be read is
  # unusable while there is such a folder.
  if (@($special.named).Count -gt 0) {
    $name = $null; try { $name = [string](Hyper-ComGet $folder 'Name') } catch {}
    if ($null -eq $name -or $name.Trim() -in @($special.named)) { return $false }
  }
  # PR_ATTR_HIDDEN: a folder without it (MAPI_E_NOT_FOUND) is visible. One whose flag cannot be read otherwise is unusable:
  # it could be hidden, and a hidden folder and everything in it is never listed or used.
  $hidden = $false
  try { $hidden = [bool]$folder.PropertyAccessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x10F4000B') }
  catch { if (!(Hyper-HasHResult $_.Exception '8004010F')) { return $false } }
  return !$hidden
}
# The folder's path below the mailbox root, with / between folder names.
function Hyper-MailFolderPath($folder) {
  $root = [string]$ns.DefaultStore.GetRootFolder().FolderPath; $path = [string]$folder.FolderPath
  if ($path.StartsWith($root + '\')) { $path = $path.Substring($root.Length + 1) }
  return $path.Replace('\', '/')
}
function Hyper-MailFolderInfo($folder, [string]$path, $special, [bool]$top) {
  $id = [string]$folder.EntryID; $name = [string]$folder.Name
  # Outlook's one-click Archive folder is a top-level mail folder named Archive.
  $kind = if (Hyper-SameFolder $id $special.inbox) { 'inbox' } elseif (Hyper-SameFolder $id $special.sent) { 'sent' } elseif (Hyper-SameFolder $id $special.drafts) { 'drafts' } elseif ($top -and $name -eq 'Archive') { 'archive' } else { 'folder' }
  $count = 0; try { $count = [int]$folder.Items.Count } catch {}
  $unread = 0; try { $unread = [int]$folder.UnReadItemCount } catch {}
  return @{ id = $id; name = $name; path = $path; kind = $kind; items = [Math]::Max(0, $count); unread = [Math]::Max(0, $unread); moveInto = ($kind -notin @('sent', 'drafts')) }
}
function Hyper-MailFolderWalk($parent, [string]$prefix, [int]$depth, $special, $list) {
  foreach ($folder in $parent.Folders) {
    if ($list.Count -ge 300) { $script:HyperMailFoldersCut = $true; return }
    if (!(Hyper-MailFolderUsable $folder $special)) { continue }
    $path = if ($prefix) { $prefix + '/' + [string]$folder.Name } else { [string]$folder.Name }
    [void]$list.Add((Hyper-MailFolderInfo $folder $path $special (!$prefix)))
    if ($depth -lt 8) { Hyper-MailFolderWalk $folder $path ($depth + 1) $special $list }
    # Folders deeper than eight levels are not listed: the list then says it is incomplete.
    elseif (!$script:HyperMailFoldersCut) { foreach ($child in $folder.Folders) { if (Hyper-MailFolderUsable $child $special) { $script:HyperMailFoldersCut = $true; break } } }
  }
}
# A folder named by the bot: inbox, sent or drafts, or an EntryID; it and every folder above it, up to the mailbox root,
# must be usable. A folder whose way up does not reach the root (within 100 levels), or passes a folder whose id Outlook
# cannot give (so it cannot be checked), is refused, so one deep inside Deleted Items or Junk Email is never taken for an
# ordinary folder.
function Hyper-MailFolder([string]$id) {
  $special = Hyper-MailSpecial
  if ($id -in @('inbox', 'sent', 'drafts')) { $folder = Hyper-Folder $id }
  else { $folder = $null; try { $folder = $ns.GetFolderFromID($id, $ns.DefaultStore.StoreID) } catch { throw 'That mail folder is no longer in your mailbox.' } }
  if (!(Hyper-MailFolderRooted $folder $special)) { throw 'Only mail folders in your mailbox can be used (not Deleted Items, Junk Email, Outbox or folders inside them).' }
  return $folder
}
# Whether a folder of the default store and every folder above it, up to the mailbox root, are usable: $false when the
# way up does not reach the root within 100 levels or passes a folder whose id Outlook cannot give. Throws when Outlook
# cannot compare two folder ids (Hyper-SameFolder).
function Hyper-MailFolderRooted($folder, $special) {
  if ($null -eq $folder -or [string]$folder.StoreID -ne [string]$ns.DefaultStore.StoreID -or !(Hyper-MailFolderUsable $folder $special)) { return $false }
  $up = $folder
  for ($i = 0; $i -lt 100; $i++) {
    $up = $up.Parent
    if ($null -eq $up) { return $false }
    $upId = ''; try { $upId = [string](Hyper-ComGet $up 'EntryID') } catch {}
    if (!$upId) { return $false }
    if (Hyper-SameFolder $upId $special.root) { return $true }
    if (!(Hyper-MailFolderUsable $up $special)) { return $false }
  }
  return $false
}
function Hyper-MailFolderOut($folder) { $special = Hyper-MailSpecial; return Hyper-MailFolderInfo $folder (Hyper-MailFolderPath $folder) $special (Hyper-SameFolder ([string]$folder.Parent.EntryID) $special.root) }
function Hyper-MailInto($folder) {
  $special = Hyper-MailSpecial
  if (Hyper-SameAnyFolder ([string]$folder.EntryID) @($special.sent, $special.drafts)) { throw 'Mail cannot be moved into, or folders created in, Sent Items or Drafts.' }
}
# Every message of an organizing call, checked before anything changes: in the default store, in a usable folder, and
# still in the folder the owner approved, under the path the card showed (expect and expectPaths, same order). Returns
# the items.
function Hyper-MailBatch($a) {
  if ([string](Hyper-Account).SmtpAddress -ne [string]$a.account) { throw 'The Outlook account changed after approval; nothing was changed.' }
  $ids = @($a.ids); $expect = @($a.expect); $paths = @($a.expectPaths); $items = New-Object Collections.ArrayList
  if ($expect.Count -ne $ids.Count -or $paths.Count -ne $ids.Count) { throw 'The approval does not name the folder of every message; nothing was changed.' }
  for ($i = 0; $i -lt $ids.Count; $i++) {
    $item = Hyper-MailResolve ([string]$ids[$i]); $parent = $item.Parent
    [void](Hyper-MailFolder ([string]$parent.EntryID))
    if (!(Hyper-SameFolder ([string]$parent.EntryID) ([string]$expect[$i]))) { throw 'A message moved to another folder after approval; nothing was changed.' }
    if (![string]::Equals((Hyper-MailFolderPath $parent), [string]$paths[$i], [StringComparison]::Ordinal)) { throw 'The folder of a message was renamed or moved after approval; nothing was changed.' }
    [void]$items.Add($item)
  }
  return ,$items
}
function Hyper-MailFailure([string]$id, $failure) { $text = [string]$failure.Exception.Message; if ($text.Length -gt 1000) { $text = $text.Substring(0, 1000) }; return @{ id = $id; error = $text } }
# The account whose store is the default one sends by default; its address is what the owner approves.
function Hyper-Account {
  $store = [string]$ns.DefaultStore.StoreID; $first = $null
  foreach ($account in $ns.Accounts) { if ($null -eq $first) { $first = $account }; try { if ([string]$account.DeliveryStore.StoreID -eq $store) { return $account } } catch {} }
  return $first
}
function Hyper-SendAccount([string]$address) {
  foreach ($account in $ns.Accounts) { if ([string]$account.SmtpAddress -eq $address) { return $account } }
  throw 'The approved sending account is no longer in Outlook; nothing was sent.'
}
# An existing meeting sends from its own account; it must be the approved one, and one that cannot be read is refused.
function Hyper-SameSender($item, [string]$address) {
  [void](Hyper-SendAccount $address)
  # Read through Hyper-ComGet: a failed read must stop here, never look like the default account ($null).
  $current = $null; $smtp = ''
  try { $current = Hyper-ComGet $item 'SendUsingAccount'; if ($null -ne $current) { $smtp = [string](Hyper-ComGet $current 'SmtpAddress') } }
  catch { throw 'Could not check which Outlook account this meeting sends from; nothing was changed.' }
  if ($null -ne $current -and $smtp -ne $address) { throw 'This meeting sends from another Outlook account than the approved one; nothing was changed.' }
}
# Plain text to HTML: encoded, one paragraph per line, right to left when the line starts with Hebrew or Arabic.
function Hyper-Html([string]$text) {
  $paragraphs = foreach ($line in $text.Replace([string][char]13, '').Split([char]10)) {
    $dir = if ($line -match '^[^A-Za-z\p{IsHebrew}\p{IsArabic}]*[\p{IsHebrew}\p{IsArabic}]') { 'rtl' } else { 'ltr' }
    $encoded = [Net.WebUtility]::HtmlEncode($line); if (!$encoded) { $encoded = '&nbsp;' }
    '<p dir="' + $dir + '" style="margin:0">' + $encoded + '</p>'
  }
  return '<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt">' + ($paragraphs -join '') + '</div>'
}
# Outlook loads the active account's default (including roaming signatures) into a new inspector.
# No inspector is displayed. Discard the unsaved item even if an add-in denies a property read.
function Hyper-DefaultSignature([string]$address) {
  $account = Hyper-Account
  if ([string]$account.SmtpAddress -ne $address) { throw 'Outlook account changed.' }
  $result = @{ name = ''; text = ''; html = ''; images = @() }
  $probe = $null
  try {
    $probe = $outlook.CreateItem(0)
    $probe.SendUsingAccount = $account
    $inspector = $probe.GetInspector
    try { $result.name = [string]$inspector.WordEditor.Application.EmailOptions.EmailSignature.NewMessageSignature } catch {}
    $body = ([string]$probe.Body).Trim()
    if ($body.Length -le 10000) { $result.text = $body }
    $html = [string]$probe.HTMLBody
    if ($html.Length -le 524288) { $result.html = $html }
    foreach ($attachment in $probe.Attachments) {
      if ($result.images.Count -ge 4) { break }
      try {
        if ([int]$attachment.Size -gt 262144) { continue }
        $props = $attachment.PropertyAccessor
        $cid = [string]$props.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x3712001F')
        if (!$cid -or $cid.Length -gt 512 -or !$html.Contains('cid:' + $cid)) { continue }
        $bytes = [byte[]]$props.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x37010102')
        if ($bytes.Length -le 262144) { $result.images += @{ cid = $cid; data = [Convert]::ToBase64String($bytes) } }
      } catch {}
    }
  } catch { if (Hyper-Disconnected $_.Exception) { throw } }
  finally { if ($null -ne $probe) { Hyper-Discard $probe } }
  return $result
}
# Only inline logos verified and supplied by main. The file name cannot be chosen by a signature or a model.
function Hyper-SignatureHtml($item, $signature) {
  if ($null -eq $signature) { return '' }
  $html = [string]$signature.html
  foreach ($image in $signature.images) {
    # A quoted thread can already contain this logo. A fresh CID keeps each copy bound to its own pixels.
    $cid = 'hyper-' + [Guid]::NewGuid().ToString('N') + '@signature'
    $html = $html.Replace(('src="cid:' + [string]$image.cid + '"'), ('src="cid:' + $cid + '"'))
    $extension = if ($image.mime -eq 'image/png') { '.png' } else { '.jpg' }
    $tmp = [IO.Path]::Combine([IO.Path]::GetTempPath(), [Guid]::NewGuid().ToString() + $extension)
    $stream = [IO.File]::Open($tmp, 'CreateNew', 'Write', 'None')
    try {
      try { $data = [Convert]::FromBase64String($image.data); $stream.Write($data, 0, $data.Length) }
      finally { $stream.Dispose() }
      $file = $item.Attachments.Add($tmp, 1, 0)
      $props = $file.PropertyAccessor
      $props.SetProperty('http://schemas.microsoft.com/mapi/proptag/0x3712001F', $cid)
      $props.SetProperty('http://schemas.microsoft.com/mapi/proptag/0x370E001F', [string]$image.mime)
      $props.SetProperty('http://schemas.microsoft.com/mapi/proptag/0x7FFE000B', $true)
    } finally { [IO.File]::Delete($tmp) }
  }
  return '<br>' + $html
}
# The owner's text and signature go above the quoted original, which keeps its own formatting.
function Hyper-Prepend($item, [string]$text, $signature = $null) {
  if (!$text -and !$signature) { return }
  $gap = [Environment]::NewLine + [Environment]::NewLine
  if ([int]$item.Class -ne 43 -or ([int]$item.BodyFormat -eq 1 -and !$signature)) {
    if ($signature) { $text += $gap + [string]$signature.text }
    $item.Body = $text + $gap + [string]$item.Body; return
  }
  if ([int]$item.BodyFormat -ne 2) { $item.BodyFormat = 2 }
  $html = [string]$item.HTMLBody; $block = (Hyper-Html $text) + (Hyper-SignatureHtml $item $signature) + '<br>'
  $open = [regex]::Match($html, '<body[^>]*>', 'IgnoreCase')
  $item.HTMLBody = if ($open.Success) { $html.Insert($open.Index + $open.Length, $block) } else { $block + $html }
}
function Hyper-AddRecipients($item, $list, [int]$type) { foreach ($address in @($list)) { $recipient = $item.Recipients.Add([string]$address); $recipient.Type = $type } }
function Hyper-Resolved($item) { if (!$item.Recipients.ResolveAll()) { throw 'A recipient could not be resolved in Outlook; nothing was sent.' } }
# From the first Save, Send or Delete on, a failure may come after Outlook made the change: the reply then says 'unknown'.
$HyperCommitted = $false
function Hyper-Commit { $script:HyperCommitted = $true }
function Hyper-Deliver($item, [string]$delivery) { Hyper-Commit; if ($delivery -eq 'draft') { $item.Save() } else { $item.Send() } }
function Hyper-Discard($item) { try { $item.Close(1) } catch {} }
# The invitation an attendee received, found by the series' global id in the Inbox and then Deleted Items. An
# occurrence has its series' EntryID, so the series item is read by that id.
function Hyper-Invitation($appointment) {
  $target = $ns.GetItemFromID([string]$appointment.EntryID, $calendar.StoreID)
  $global = [string]$target.GlobalAppointmentID
  foreach ($folder in @(6, 3)) {
    $items = $ns.GetDefaultFolder($folder).Items.Restrict("[MessageClass] = 'IPM.Schedule.Meeting.Request'")
    $items.Sort('[ReceivedTime]', $true); $seen = 0; $request = $items.GetFirst()
    while ($null -ne $request -and $seen -lt 200) {
      $seen++
      try { $other = $request.GetAssociatedAppointment($false); if ($null -ne $other -and [string]$other.GlobalAppointmentID -eq $global) { return $request } } catch {}
      $request = $items.GetNext()
    }
  }
  throw 'The original invitation email is no longer in your Inbox or Deleted Items, so Outlook cannot forward this meeting. Ask the organizer to invite them.'
}
function Hyper-Meeting($message) {
  $appointment = $null; try { $appointment = $message.GetAssociatedAppointment($false) } catch {}
  if ($null -eq $appointment) { return $null }
  $allDay = [bool]$appointment.AllDayEvent; $event = $null
  try { if ([string]$appointment.Parent.EntryID -eq [string]$calendar.EntryID) { $event = [string]$appointment.EntryID } } catch {}
  return @{
    start = $(if ($allDay) { $appointment.Start.ToString('yyyy-MM-dd') } else { Hyper-Utc $appointment.Start }); end = $(if ($allDay) { $appointment.End.ToString('yyyy-MM-dd') } else { Hyper-Utc $appointment.End })
    allDay = $allDay; location = [string]$appointment.Location; organizer = [string]$appointment.Organizer; responseStatus = [int]$appointment.ResponseStatus
    isRecurring = [bool]$appointment.IsRecurring; eventId = $event; lastModified = (Hyper-Utc $appointment.LastModificationTime)
  }
}

# Directory operations use AD independently of Outlook/calendar availability.
function Hyper-LdapEscape([string]$text) {
  $builder = New-Object Text.StringBuilder
  foreach ($ch in $text.ToCharArray()) {
    switch ([int]$ch) { 0 { [void]$builder.Append('\00') } 40 { [void]$builder.Append('\28') } 41 { [void]$builder.Append('\29') } 42 { [void]$builder.Append('\2a') } 92 { [void]$builder.Append('\5c') } default { [void]$builder.Append($ch) } }
  }
  return $builder.ToString()
}
function Hyper-AdValue($result, [string]$field) { $values = $result.Properties[$field]; if ($null -ne $values -and $values.Count -gt 0) { return [string]$values[0] }; return '' }
function Hyper-AdPerson($result) {
  $p = $result.Properties
  $website = Hyper-AdValue $result 'wwwhomepage'
  $person = @{ name = (Hyper-AdValue $result 'displayname'); email = (Hyper-AdValue $result 'mail'); title = (Hyper-AdValue $result 'title'); department = (Hyper-AdValue $result 'department'); phone = (Hyper-AdValue $result 'telephonenumber'); office = (Hyper-AdValue $result 'physicaldeliveryofficename'); company = (Hyper-AdValue $result 'company'); source = 'ad' }
  if ($website) { $person.website = $website }
  if (!$person.name) { $person.name = $person.email }
  if ($null -ne $p['thumbnailphoto'] -and $p['thumbnailphoto'].Count -gt 0) {
    [byte[]]$photo = $p['thumbnailphoto'][0]
    if ($photo.Length -gt 3 -and $photo.Length -le 65536) {
      $mime = if ($photo[0] -eq 137 -and $photo[1] -eq 80) { 'png' } elseif ($photo[0] -eq 255 -and $photo[1] -eq 216) { 'jpeg' } else { '' }
      if ($mime) { $person.photo = 'data:image/' + $mime + ';base64,' + [Convert]::ToBase64String($photo) }
    }
  }
  return $person
}
function Hyper-ValidEmail([string]$email) {
  if (!$email -or $email.Length -gt 320) { return $false }
  return $email -match '^[^\s@<>()\[\]\\]+@[^\s@<>()\[\]\\]+\.[^\s@<>()\[\]\\]+$'
}
function Hyper-ClipField([string]$value, [int]$max) {
  if (!$value) { return '' }
  if ($value.Length -gt $max) { return $value.Substring(0, $max) }
  return $value
}
function Hyper-AddPerson($list, $seen, $person, [int]$limit) {
  if ($list.Count -ge $limit -or $null -eq $person) { return }
  $email = ([string]$person.email).Trim()
  if (!(Hyper-ValidEmail $email)) { return }
  $key = $email.ToLowerInvariant()
  if ($seen.Contains($key)) { return }
  [void]$seen.Add($key)
  $name = Hyper-ClipField ([string]$person.name).Trim() 512
  if (!$name) { $name = $email }
  $out = @{
    name = $name; email = $email
    title = (Hyper-ClipField ([string]$person.title).Trim() 1024)
    department = (Hyper-ClipField ([string]$person.department).Trim() 1024)
    phone = (Hyper-ClipField ([string]$person.phone).Trim() 256)
    office = (Hyper-ClipField ([string]$person.office).Trim() 1024)
    company = (Hyper-ClipField ([string]$person.company).Trim() 1024)
    source = [string]$person.source
  }
  if ($person.website) {
    $ws = ([string]$person.website).Trim()
    if ($ws) { $out.website = Hyper-ClipField $ws 512 }
  }
  if ($person.photo) { $out.photo = [string]$person.photo }
  [void]$list.Add($out)
  if ($HyperPeopleProgressId) {
    $packet = @{ id = $HyperPeopleProgressId; people = @($out) }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $packet -Depth 10 -Compress))
  }
}
function Hyper-QueryMatches([string]$haystack, [string]$query, [bool]$lookup) {
  if (!$haystack -or !$query) { return $false }
  if ($lookup) { return $haystack.Equals($query, [StringComparison]::OrdinalIgnoreCase) }
  if ($haystack.IndexOf($query, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
  $tokens = @($query -split '\s+' | Where-Object { $_.Length -ge 2 })
  if (!$tokens.Count) { return $false }
  foreach ($tok in $tokens) { if ($haystack.IndexOf($tok, [StringComparison]::OrdinalIgnoreCase) -lt 0) { return $false } }
  return $true
}
function Hyper-AnyQueryMatches([string]$haystack, [string[]]$queries, [bool]$lookup) {
  foreach ($query in $queries) { if (Hyper-QueryMatches $haystack $query $lookup) { return $true } }
  return $false
}
function Hyper-EntryPerson($entry) {
  if ($null -eq $entry) { return $null }
  $user = $null
  try {
    $user = $entry.GetExchangeUser()
    if ($null -ne $user -and $user.PrimarySmtpAddress) {
      return @{ name = [string]$user.Name; email = [string]$user.PrimarySmtpAddress; title = [string]$user.JobTitle; department = [string]$user.Department; phone = [string]$user.BusinessTelephoneNumber; office = [string]$user.OfficeLocation; company = [string]$user.CompanyName; source = 'outlook' }
    }
    $addr = [string]$entry.Address
    if (Hyper-ValidEmail $addr) {
      return @{ name = [string]$entry.Name; email = $addr; title = ''; department = ''; phone = ''; office = ''; company = ''; source = 'outlook' }
    }
  } catch {}
  finally { if ($null -ne $user -and [Runtime.InteropServices.Marshal]::IsComObject($user)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($user) } }
  return $null
}
function Hyper-RecentMatchingMail($folder, [string[]]$queries, $watch, [int]$budgetMs) {
  $table = $null; $columns = $null
  try {
    # Screen recent headers in one COM read before opening mail items to resolve SMTP addresses.
    $table = $folder.GetTable()
    $columns = $table.Columns
    $columns.RemoveAll()
    foreach ($column in @('EntryID', 'SenderName', 'SenderEmailAddress', 'To', 'CC')) { [void]$columns.Add($column) }
    $table.Sort('ReceivedTime', $true)
    if ($table.EndOfTable) { return }
    $rows = $table.GetArray(120)
    for ($i = $rows.GetLowerBound(0); $i -le $rows.GetUpperBound(0) -and $watch.ElapsedMilliseconds -lt $budgetMs; $i++) {
      $senderMatch = Hyper-AnyQueryMatches ([string]$rows[$i,1] + ' ' + [string]$rows[$i,2]) $queries $false
      $recipientMatch = Hyper-AnyQueryMatches ([string]$rows[$i,3] + ' ' + [string]$rows[$i,4]) $queries $false
      if ($senderMatch -or $recipientMatch) {
        @{ entryId = [string]$rows[$i,0]; sender = $senderMatch; recipients = $recipientMatch }
      }
    }
  } finally { foreach ($com in @($columns, $table)) { if ($null -ne $com -and [Runtime.InteropServices.Marshal]::IsComObject($com)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($com) } } }
}
function Hyper-AddRecentMailPeople($item, [string[]]$queries, [int]$limit, [bool]$lookup, $list, $seen, $header, $watch, [int]$budgetMs) {
  if ([int]$item.Class -notin $HyperMailClasses) { return }
  $cands = @(
    if (!$header -or $header.sender) { Hyper-Sender $item }
    if (!$header) {
      foreach ($rType in @(1, 2)) { (Hyper-MailRecipients $item $rType).list }
    } elseif ($header.recipients) {
      (Hyper-MailRecipients $item @(1, 2) $queries $watch $budgetMs).list
    }
  )
  foreach ($c in $cands) {
    if ($list.Count -ge $limit) { break }
    $cName = [string]$c.name; $cEmail = [string]$c.email
    if (!(Hyper-ValidEmail $cEmail)) { continue }
    $hay = if ($lookup) { $cEmail } else { ($cName + ' ' + $cEmail) }
    if (Hyper-AnyQueryMatches $hay $queries $lookup) {
      Hyper-AddPerson $list $seen @{ name = $cName; email = $cEmail; title = ''; department = ''; phone = ''; office = ''; company = ''; source = 'outlook' } $limit
    }
  }
}
function Hyper-OutlookRecentPeople([string[]]$queries, [int]$limit, [bool]$lookup, $watch, [int]$budgetMs, $list, $seen) {
  # Recent Inbox/Sent correspondent headers (bounded, never reads Body or changes UnRead)
  foreach ($folderId in @(6, 5)) {
    if ($list.Count -ge $limit -or $watch.ElapsedMilliseconds -ge $budgetMs) { break }
    $folder = $null; $items = $null
    try {
      $folder = $ns.GetDefaultFolder($folderId)
      $headers = $null
      if ($HyperPeopleProgressId) {
        try { $headers = @(Hyper-RecentMatchingMail $folder $queries $watch $budgetMs) } catch {}
      }
      if ($null -ne $headers) {
        if (!$headers.Count) { continue }
        $storeId = [string]$folder.StoreID
        foreach ($header in $headers) {
          if ($list.Count -ge $limit -or $watch.ElapsedMilliseconds -ge $budgetMs) { break }
          $item = $null
          try {
            $item = $ns.GetItemFromID($header.entryId, $storeId)
            Hyper-AddRecentMailPeople $item $queries $limit $lookup $list $seen $header $watch $budgetMs
          } catch {}
          finally { if ($null -ne $item -and [Runtime.InteropServices.Marshal]::IsComObject($item)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($item) } }
        }
        continue
      }
      $items = $folder.Items
      $items.Sort('[ReceivedTime]', $true); $scanned = 0; $item = $items.GetFirst()
      while ($null -ne $item -and $scanned -lt 120 -and $list.Count -lt $limit -and $watch.ElapsedMilliseconds -lt $budgetMs) {
        $scanned++
        try { Hyper-AddRecentMailPeople $item $queries $limit $lookup $list $seen } catch {}
        finally { if ($null -ne $item -and [Runtime.InteropServices.Marshal]::IsComObject($item)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($item) } }
        $item = $items.GetNext()
      }
    } catch {}
    finally { foreach ($com in @($items, $folder)) { if ($null -ne $com -and [Runtime.InteropServices.Marshal]::IsComObject($com)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($com) } } }
  }
}
function Hyper-OutlookPeople([string[]]$queries, [int]$limit, [bool]$lookup, $watch, [int]$budgetMs = 5000, [string[]]$supplementaryQueries) {
  Connect-Hyper
  if ($null -eq $watch) { $watch = [Diagnostics.Stopwatch]::StartNew() }
  $list = New-Object Collections.ArrayList
  $seen = New-Object 'Collections.Generic.HashSet[string]'
  $batch = [bool]$HyperPeopleProgressId
  $contactsUntil = if ($batch) { $budgetMs } else { 2500 }
  $resolveUntil = if ($batch) { $budgetMs } else { 3500 }
  $galUntil = 4000
  $contactQueries = $queries
  if ($supplementaryQueries.Count) { $contactQueries += $supplementaryQueries }
  $indexedQueries = @($contactQueries | Select-Object -First 8)
  # (a) Classic Outlook personal Contacts (olFolderContacts = 10)
  $contacts = $null; $items = $null
  try {
    $contacts = $ns.GetDefaultFolder(10); $items = $contacts.Items; $scanned = 0; $item = $items.GetFirst()
    while ($null -ne $item -and $scanned -lt 500 -and $list.Count -lt $limit -and $watch.ElapsedMilliseconds -lt $contactsUntil) {
      $scanned++
      try {
        if ([int]$item.Class -eq 40) {
          $fullName = [string]$item.FullName
          $company = [string]$item.CompanyName
          foreach ($rawEmail in @([string]$item.Email1Address, [string]$item.Email2Address, [string]$item.Email3Address)) {
            $email = $rawEmail.Trim()
            if (!(Hyper-ValidEmail $email)) { continue }
            $hay = if ($lookup) { $email } else { ($fullName + ' ' + $email + ' ' + $company) }
            if (Hyper-AnyQueryMatches $hay $contactQueries $lookup) {
              $title = [string]$item.JobTitle
              $dept = [string]$item.Department
              $phone = [string]$item.BusinessTelephoneNumber
              $website = ''; try { $website = ([string]$item.WebPage).Trim() } catch {}
              $office = [string]$item.OfficeLocation
              $contactPerson = @{ name = $(if ($fullName) { $fullName } else { $email }); email = $email; title = $title; department = $dept; phone = $phone; office = $office; company = $company; source = 'outlook' }
              if ($website) { $contactPerson.website = $website }
              Hyper-AddPerson $list $seen $contactPerson $limit
              break
            }
          }
        }
      } catch {}
      finally { if ($null -ne $item -and [Runtime.InteropServices.Marshal]::IsComObject($item)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($item) } }
      $item = $items.GetNext()
    }
  } catch {}
  finally { foreach ($com in @($items, $contacts)) { if ($null -ne $com -and [Runtime.InteropServices.Marshal]::IsComObject($com)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($com) } } }
  if ($batch) {
    Hyper-OutlookRecentPeople $queries $limit $lookup $watch $budgetMs $list $seen
    if (!$list.Count -and $supplementaryQueries.Count) {
      Hyper-OutlookRecentPeople $supplementaryQueries $limit $lookup $watch $budgetMs $list $seen
    }
    # Matches from the broad fallback words alone must not skip resolving the spoken full name.
    if (@($list | Where-Object { Hyper-AnyQueryMatches $(if ($lookup) { [string]$_.email } else { [string]$_.name + ' ' + [string]$_.email }) $queries $lookup }).Count) { return @($list) }
  }
  # Let Outlook resolve directory names for a batch without walking its address lists.
  foreach ($query in $indexedQueries) {
    if ($list.Count -ge $limit -or $watch.ElapsedMilliseconds -ge $resolveUntil) { break }
    $recipient = $null; $entry = $null
    try {
      $recipient = $ns.CreateRecipient($query)
      if ($recipient.Resolve()) {
        $entry = $recipient.AddressEntry
        $p = Hyper-EntryPerson $entry
        if ($null -ne $p) {
          $hay = if ($lookup) { [string]$p.email } else { ([string]$p.name + ' ' + [string]$p.email) }
          if (!$lookup -or (Hyper-QueryMatches $hay $query $true)) { Hyper-AddPerson $list $seen $p $limit }
        }
      }
    } catch {}
    finally { foreach ($com in @($entry, $recipient)) { if ($null -ne $com -and [Runtime.InteropServices.Marshal]::IsComObject($com)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($com) } } }
  }
  if (!$batch -and $list.Count -lt $limit -and $watch.ElapsedMilliseconds -lt $galUntil) {
    $partials = New-Object Collections.ArrayList
    $partialSeen = New-Object 'Collections.Generic.HashSet[string]'
    try {
      $lists = $ns.AddressLists
      # Indexed matches from large lists are cheap to try first. Partial matches cannot stop the scan for exact ones.
      foreach ($indexed in @($true, $false)) {
        for ($li = 1; $li -le $lists.Count -and $list.Count -lt $limit -and $watch.ElapsedMilliseconds -lt $galUntil; $li++) {
          $al = $null; $entries = $null
          try {
            $al = $lists.Item($li); $entries = $al.AddressEntries; $count = [int]$entries.Count
            if ($count -le 0) { continue }
            $large = $count -gt 400
            if (($indexed -and !$large) -or (!$indexed -and $large -and $lookup)) { continue }
            $first = if ($indexed) { 0 } else { 1 }
            $last = if ($indexed) { $indexedQueries.Count - 1 } else { [Math]::Min($count, 2000) }
            for ($ei = $first; $ei -le $last -and $list.Count -lt $limit -and $watch.ElapsedMilliseconds -lt $galUntil; $ei++) {
              $ae = $null
              try {
                $ae = if ($indexed) { $entries.Item($indexedQueries[$ei]) } else { $entries.Item($ei) }
                if (!$ae) { continue }
                $exact = $false
                if (!$indexed) {
                  $name = [string]$ae.Name
                  $address = if (!$large) { [string]$ae.Address } else { '' }
                  $exact = (Hyper-AnyQueryMatches $name $queries $true) -or (Hyper-AnyQueryMatches $address $queries $true)
                  if (!$exact -and ($lookup -or $partials.Count -ge $limit -or !(Hyper-AnyQueryMatches ($name + ' ' + $address) $queries $false))) { continue }
                }
                $p = Hyper-EntryPerson $ae
                if ($null -eq $p) { continue }
                if (Hyper-AnyQueryMatches ([string]$p.email) $queries $true) {
                  Hyper-AddPerson $list $seen $p $limit
                } elseif (!$lookup) {
                  if ($exact -or (Hyper-AnyQueryMatches ([string]$p.name) $queries $true)) {
                    Hyper-AddPerson $list $seen $p $limit
                  } elseif (!$indexed -or (Hyper-AnyQueryMatches ([string]$p.name + ' ' + [string]$p.email) $queries $false)) {
                    Hyper-AddPerson $partials $partialSeen $p $limit
                  }
                }
              } catch {}
              finally { if ($null -ne $ae -and [Runtime.InteropServices.Marshal]::IsComObject($ae)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($ae) } }
            }
          } catch {}
          finally { foreach ($com in @($entries, $al)) { if ($null -ne $com -and [Runtime.InteropServices.Marshal]::IsComObject($com)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($com) } } }
        }
      }
    } catch {}
    foreach ($partial in $partials) { Hyper-AddPerson $list $seen $partial $limit }
  }
  if (!$batch) { Hyper-OutlookRecentPeople $queries $limit $lookup $watch $budgetMs $list $seen }
  return @($list)
}
function Hyper-DirectoryPeople([string]$filter, [int]$limit, [int]$timeoutMs) {
  $searcher = $null; $results = $null; $root = $null
  $adList = New-Object Collections.ArrayList
  $adSeen = New-Object 'Collections.Generic.HashSet[string]'
  try {
    Add-Type -AssemblyName System.DirectoryServices
    $root = New-Object DirectoryServices.DirectoryEntry
    $searcher = New-Object DirectoryServices.DirectorySearcher($root)
    $searcher.Filter = '(&(objectCategory=person)(objectClass=user)(!(userAccountControl:1.2.840.113556.1.4.803:=2))(mail=*)' + $filter + ')'
    $searcher.SizeLimit = $limit
    $searcher.ServerTimeLimit = [timespan]::FromSeconds([Math]::Max(1, [Math]::Floor($timeoutMs / 1000)))
    $searcher.ClientTimeout = [timespan]::FromSeconds([Math]::Max(1, [Math]::Ceiling($timeoutMs / 1000)))
    foreach ($field in @('displayName','mail','title','department','telephoneNumber','physicalDeliveryOfficeName','company','wWWHomePage','thumbnailPhoto')) { [void]$searcher.PropertiesToLoad.Add($field) }
    $results = $searcher.FindAll()
    foreach ($result in $results) { Hyper-AddPerson $adList $adSeen (Hyper-AdPerson $result) $limit }
  } finally { if ($null -ne $results) { $results.Dispose() }; if ($searcher) { $searcher.Dispose() }; if ($root) { $root.Dispose() } }
  return @($adList)
}
function Hyper-People([string]$query, [int]$limit, [bool]$lookup) {
  $escaped = Hyper-LdapEscape $query
  $match = if ($lookup) { '(mail=' + $escaped + ')' } else { '(anr=' + $escaped + ')' }
  $adFailed = $false
  try { $adList = @(Hyper-DirectoryPeople $match $limit 7000) } catch { $adFailed = $true; $adList = @() }
  if ($adList.Count -gt 0) { return $adList }
  try { return @(Hyper-OutlookPeople @($query) $limit $lookup $null) }
  catch {
    if ($adFailed) { throw 'Employee directory is unavailable. Connect to the company network or VPN and try again.' }
    return @()
  }
}

function Hyper-LdapAnr([string[]]$queries) {
  foreach ($query in $queries) { '(anr=' + (Hyper-LdapEscape $query) + ')' }
}
function Hyper-PeopleBatch($a, [string]$id) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  $budgetMs = [int]$a.budgetMs
  $limit = 80
  $adFailed = $false
  $direct = @(Hyper-LdapAnr @($a.queries))
  $names = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  foreach ($query in $a.queries) { [void]$names.Add($query) }
  $script:HyperPeopleProgressId = $id
  try {
    try {
      $ad = @(Hyper-DirectoryPeople ('(|' + ($direct -join '') + ')') $limit ([Math]::Min(1500, $budgetMs)))
    } catch { $adFailed = $true; $ad = @() }
    $outlookHits = @()
    $adExact = $ad.Where({ [string]$_.name -match '\s' -and $names.Contains([string]$_.name) }, 'First')
    if (!$adExact.Count -and $watch.ElapsedMilliseconds -lt $budgetMs) {
      try {
        $outlookSupplements = @($a.supplementaryQueries | Where-Object { $_ })
        if (!$ad.Count) { $outlookSupplements += @($a.fallbackQueries) }
        $outlookHits = @(Hyper-OutlookPeople $a.queries $limit $false $watch $budgetMs $outlookSupplements)
      } catch {
        if ($adFailed) { throw 'Employee directory is unavailable. Connect to the company network or VPN and try again.' }
      }
    }
    # Keep unstripped ANR results ahead of broader prefix and stripped-name matches.
    if (!$adFailed -and $ad.Count -lt $limit -and ($a.surnamePrefixes.Count -or $a.supplementaryQueries.Count) -and $watch.ElapsedMilliseconds -lt $budgetMs) {
      try {
        $supplements = @(if ($a.supplementaryQueries.Count) { Hyper-LdapAnr @($a.supplementaryQueries) })
        $supplements += @(foreach ($prefix in $a.surnamePrefixes) {
          $given = @($prefix.given | ForEach-Object { '(givenName=' + (Hyper-LdapEscape $_) + '*)' })
          '(&(sn=' + (Hyper-LdapEscape $prefix.surname) + '*)(|' + ($given -join '') + '))'
        })
        $ad += @(Hyper-DirectoryPeople ('(|' + ($supplements -join '') + ')') $limit ([Math]::Min(1500, $budgetMs - $watch.ElapsedMilliseconds)))
      } catch {}
    }
    $fallback = @()
    if (!$adFailed -and $ad.Count -eq 0 -and $a.fallbackQueries.Count -gt 0 -and $watch.ElapsedMilliseconds -lt $budgetMs) {
      try {
        $tokens = @(Hyper-LdapAnr @($a.fallbackQueries))
        $fallback = @(Hyper-DirectoryPeople ('(|' + ($tokens -join '') + ')') $limit ([Math]::Min(1500, $budgetMs - $watch.ElapsedMilliseconds)))
      } catch {}
    }
    # Keep exact names in the bounded final reply even when both sources return many partials.
    $exact, $partial = ($ad + $outlookHits + $fallback).Where({ $names.Contains([string]$_.name) }, 'Split')
    $seen = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    $people = @((@($exact) + @($partial)) | Where-Object { $seen.Add([string]$_.email) } | Select-Object -First $limit)
    return @{ people = $people; cutShort = ($people.Count -eq 0 -and $watch.ElapsedMilliseconds -ge $budgetMs) }
  } finally { $script:HyperPeopleProgressId = '' }
}

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $request = $null; $HyperCommitted = $false
  try {
    $request = ConvertFrom-Json -InputObject $line; $a = $request.args; $value = $null
    $HyperBackground = [bool]$request.background; $HyperYield.Restart(); $HyperOriginals = $null
    $HyperPauseLeft = [int]$request.pauseMs; $HyperUrgent = [string]$request.urgent
    # A folder from a previous profile is never reused: Connect-Hyper attaches again whenever Outlook's process changes.
    if ($request.op -notlike 'people.*') { Connect-Hyper }
    switch ($request.op) {
      'people.searchBatch' { $value = Hyper-PeopleBatch $a ([string]$request.id) }
      'people.search' { $value = @(Hyper-People $a.query ([Math]::Min(20, [int]$a.limit)) $false) }
      'people.lookup' { $found = @(Hyper-People $a.email 1 $true); $value = if ($found.Count) { $found[0] } else { $null } }
      'status' {
        # The profile's name and address do not change while the same Outlook process runs, unless an account is added or
        # removed; reading them again on every check (CurrentUser resolves through the address book) costs Outlook's UI
        # thread for nothing, so only the account count is read each time.
        $accounts = -1; try { $accounts = [int](Hyper-ComGet (Hyper-ComGet $ns 'Accounts') 'Count') } catch {}
        if ($null -eq $HyperIdentity -or $accounts -ne $HyperIdentityAccounts) {
          $email = ''; try { $email = [string]$ns.Accounts.Item(1).SmtpAddress } catch {}
          $current = Hyper-ComGet $ns 'CurrentUser'; $name = [string](Hyper-ComGet $current 'Name')
          if (!$name) { throw 'Outlook profile is still loading.' }
          $identity = @{ available = $true; userName = $name; email = $email }
          $HyperIdentity = $null; if ($email) { $HyperIdentity = $identity; $HyperIdentityAccounts = $accounts }
        } else { $identity = $HyperIdentity }
        $value = $identity
      }
      'hub.store' {
        $value = Hyper-HubStore
        if ($a.storeId -and $value -ne $a.storeId) { throw 'Outlook calendar store changed.' }
      }
      'hub.calendarToken' {
        $store = Hyper-HubStore
        if ($a.storeId -and $store -ne $a.storeId) { throw 'Outlook calendar store changed.' }
        # Adding, changing or deleting an item changes a row (an occurrence's change modifies its series item), so a digest
        # of every row's entry id and modification time tells a reader whether its last scan is still current. Unlike the
        # newest time alone it also sees an older item saved under a future time that stays the newest, a delete plus a
        # restore (the item comes back under a new entry id), and two items saved within the time resolution. GetArray reads
        # all rows in one call, the newest 5000 for a very large calendar.
        $table = $calendar.GetTable(); $table.Columns.RemoveAll(); [void]$table.Columns.Add('EntryID'); [void]$table.Columns.Add('LastModificationTime')
        $table.Sort('LastModificationTime', $true)
        $count = [int]$table.GetRowCount(); $text = New-Object Text.StringBuilder
        if ($count -gt 0) {
          $rows = $table.GetArray(5000); if ($null -eq $rows) { throw 'Outlook returned no calendar rows.' }; $column = $rows.GetLowerBound(1)
          for ($i = $rows.GetLowerBound(0); $i -le $rows.GetUpperBound(0); $i++) {
            $rowId = $rows[$i, $column]; $rowAt = $rows[$i, ($column + 1)]
            [void]$text.Append([string]$rowId).Append('|').Append(([datetime]$rowAt).Ticks).Append(';')
          }
        }
        $digest = [BitConverter]::ToString([Security.Cryptography.SHA1]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($text.ToString()))).Replace('-', '')
        $token = [string]$count + '|' + $digest
        # Where the store keeps them, the folder's own change markers (last local commit time, total deleted count, one call)
        # also see the same item saved twice within the time resolution. Exchange cached-mode folders do not expose them;
        # that is remembered until Outlook is attached again.
        if ($HyperCalendarMarks -ne $false) {
          try {
            $marks = @($calendar.PropertyAccessor.GetProperties([object[]]@('http://schemas.microsoft.com/mapi/proptag/0x670A0040', 'http://schemas.microsoft.com/mapi/proptag/0x670B0003')))
            if ($marks.Count -eq 2 -and $marks[0] -is [datetime] -and $marks[1] -is [int] -and $marks[1] -ge 0) { $token += '|' + [string]$marks[0].Ticks + '|' + [string]$marks[1]; $script:HyperCalendarMarks = $true }
            else { $script:HyperCalendarMarks = $false }
          } catch {}
        }
        $value = @{ storeId = $store; token = $token }
      }
      'hub.mailHeaders' { $value = Hyper-HubMailPage $a }
      'hub.mailDetail' {
        $item = Hyper-HubMailItem $a
        if ($null -ne $item) {
          $body = ''; $truncated = $false; $subject = [string]$item.Subject; $sender = ''; $to = @(); $distribution = $null; $ownerSender = $false
          if (!$a.headerOnly) {
            $body = [string]$item.Body; if ($body.Length -gt 20000) { $truncated = $true; $body = $body.Substring(0,20000) }
            $sender = (Hyper-Sender $item).email
            $to = @((Hyper-MailRecipients $item 1).list | ForEach-Object { $_.name; $_.email })
            $transport = Hyper-HubMapi $item '0x007D001F'
            $distribution = [bool]($transport -match '(?im)^(?:List-Id:|List-Unsubscribe:|Precedence:\s*(?:bulk|list|junk))')
            $account = Hyper-Account
            $ownerSender = [bool]($sender -and $account.DeliveryStore.StoreID -eq $a.storeId -and $sender -eq $account.SmtpAddress)
            foreach ($recipient in $item.Recipients) {
              $type = $recipient.AddressEntry.AddressEntryUserType
              if ($null -eq $type -or $type -notin @(0,5,10,30)) { $distribution = $true; break }
            }
          }
          $attachments = @()
          if (!$a.headerOnly) {
            $attachments = @(for ($i = 1; $i -le [Math]::Min(50, $item.Attachments.Count); $i++) {
              $name = $item.Attachments.Item($i).FileName
              if ($name) { [string]$name }
            })
          }
          $value = @{ bodyTruncated = $truncated; visibility = 'public'; ownerSender = $ownerSender; attachmentNames = $attachments; storeId = $a.storeId; entryId = $a.entryId; modified = (Hyper-Utc $item.LastModificationTime); subject = $subject; body = $body; sender = $sender; to = $to; distributionList = $distribution }
        }
      }
      'mail.open' {
        $item = Hyper-HubMailItem $a
        if ($null -eq $item) { throw 'Outlook mail access lost.' }
        $item.Display()
      }
      'calendar.resolve' {
        if ((Hyper-HubStore) -ne $a.storeId) { throw 'Outlook calendar store changed.' }
        $item = $ns.GetItemFromID($a.entryId, $a.storeId)
        if (!$item -or $item.Class -ne 26 -or $item.Parent.EntryID -ne $calendar.EntryID) { throw 'Occurrence access lost.' }
        if ($item.IsRecurring -and [int]$item.RecurrenceState -eq 1) {
          $pattern = $item.GetRecurrencePattern()
          try { $item = $pattern.GetOccurrence((Hyper-Date $a.originalStart)) }
          catch { $item = $pattern.GetOccurrence((Hyper-Date $a.start)) }
        }
        if ($null -eq $item.Sensitivity -or $item.Sensitivity -notin @(0,1) -or
            (Hyper-Original $item) -ne (Hyper-Date $a.originalStart) -or $item.Start -ne (Hyper-Date $a.start)) { throw 'Occurrence changed.' }
        $value = Hyper-Map $item
      }
      'hub.occurrence' {
        if ((Hyper-HubStore) -ne $a.storeId) { throw 'Outlook calendar store changed.' }
        $item = $ns.GetItemFromID($a.entryId, $a.storeId)
        if (!$item -or $item.Class -ne 26 -or $item.Parent.EntryID -ne $calendar.EntryID) { throw 'Occurrence access lost.' }
        if ($item.IsRecurring -and [int]$item.RecurrenceState -eq 1) {
          $pattern = $item.GetRecurrencePattern()
          try { $item = $pattern.GetOccurrence((Hyper-Date $a.originalStart)) }
          catch { $item = $pattern.GetOccurrence((Hyper-Date $a.start)) }
        }
        $event = Hyper-HubOccurrence $item
        if (!$event -or $event.private -or !$event.isMeeting -or !$event.details -or
            $event.entryId -ne $a.entryId -or (Hyper-Date $event.originalStart) -ne (Hyper-Date $a.originalStart)) { throw 'Occurrence access lost.' }
        if ((Hyper-Date $event.start) -ne (Hyper-Date $a.start) -or $event.details.modified -ne $a.modified) { throw 'Occurrence changed.' }
        if ((Hyper-HubStore) -ne $a.storeId) { throw 'Outlook calendar store changed.' }
        if ($a.open) { $item.Display() }
      }
      'hub.calendar' {
        if ((Hyper-HubStore) -ne $a.storeId) { throw 'Outlook calendar store changed.' }
        $items = $calendar.Items; $items.Sort('[Start]'); $items.IncludeRecurrences = $true
        $culture = [Globalization.CultureInfo]::InvariantCulture
        $start = (Hyper-Date $a.start).ToString('dd MMM yyyy HH:mm', $culture)
        $end = (Hyper-Date $a.end).ToString('dd MMM yyyy HH:mm', $culture)
        $found = $items.Restrict("[Start] < '$end' AND [End] > '$start'")
        $list = New-Object Collections.ArrayList; $seen = 0; $exhausted = $true; $complete = $true; $HyperOriginals = @{}
        foreach ($item in $found) {
          try {
            # A series history read maps only that series' occurrences; the others are passed over unread.
            if (!$a.seriesIds -or ($item.IsRecurring -and [string]$item.GlobalAppointmentID -in $a.seriesIds)) {
              $mapped = Hyper-HubOccurrence $item
              if ($null -ne $mapped -and (!$a.seriesIds -or ($mapped.details.seriesId -and $mapped.details.seriesId -in $a.seriesIds))) { [void]$list.Add($mapped) }
            }
          } catch { $complete = $false }
          finally { if ([Runtime.InteropServices.Marshal]::IsComObject($item)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($item) } }
          if (++$seen -ge 2000) { $exhausted = $false; break }
          Hyper-Yield
        }
        if ((Hyper-HubStore) -ne $a.storeId) { throw 'Outlook calendar store changed.' }
        $value = @{ storeId = $a.storeId; start = $a.start; end = $a.end; exhausted = $exhausted; completeness = $(if ($exhausted -and $complete) { 'complete' } else { 'partial' }); events = @($list) }
      }
      'list' {
        $items = $calendar.Items; $items.Sort('[Start]'); $items.IncludeRecurrences = $true
        $start = Hyper-Date $a.start; $end = Hyper-Date $a.end
        # Outlook may use a different short-date order than the host; month names avoid ambiguity.
        $filter = "[Start] < '" + $end.ToString('dd MMM yyyy HH:mm', [Globalization.CultureInfo]::InvariantCulture) + "' AND [End] > '" + $start.ToString('dd MMM yyyy HH:mm', [Globalization.CultureInfo]::InvariantCulture) + "'"
        $found = $items.Restrict($filter); $list = New-Object Collections.ArrayList; $seen = 0; $HyperOriginals = @{}
        foreach ($item in $found) {
          if ($seen++ -ge 2000) { break }
          try { if ([int]$item.MeetingStatus -notin @(5,7)) { [void]$list.Add((Hyper-Map $item)) } }
          finally { if ($null -ne $item) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($item) } }
          Hyper-Yield
        }
        $value = @($list)
      }
      'create' {
        if ($a.attendees.Count -gt 0 -and !$a.send) { throw 'Confirm sending to attendees first.' }
        $account = $null; if ($a.account) { $account = Hyper-SendAccount ([string]$a.account) }
        $item = $outlook.CreateItem(1); $done = $false
        try {
          Hyper-Fields $item $a
          if ($null -ne $account) { $item.SendUsingAccount = $account }
          if ($a.onlineMeeting) { Hyper-Online $item ([string]$a.onlineMeeting) }
          if ($a.attendees.Count -gt 0) {
            $item.MeetingStatus = 1
            foreach ($email in $a.attendees) { [void]$item.Recipients.Add($email) }
            if (!$item.Recipients.ResolveAll()) { throw 'An attendee could not be resolved.' }
            Hyper-Commit; $item.Send()
          } else { Hyper-Commit; $item.Save() }
          $done = $true
        } catch { if (!$done -and $a.onlineMeeting) { Hyper-Discard $item }; throw }
        $value = Hyper-Map $item
        # The meeting window opened for the add-in closes once the item is saved; a sent item closes its own window.
        if ($a.onlineMeeting) { try { $item.Close(0) } catch {} }
      }
      'update' {
        $item = Hyper-Resolve $a.id
        # A colour-only change is the user's own category: invitations can be coloured too, and it saves without re-sending the meeting.
        $content = @($a.patch.PSObject.Properties.Name | Where-Object { $_ -ne 'color' }).Count -gt 0
        if ($content) { Hyper-Own $item; Hyper-CheckSend $item $a }
        elseif ([int]$item.RecurrenceState -eq 1) { throw 'Open the series in Outlook. Changes here apply to one occurrence only.' }
        if ($a.account) { Hyper-SameSender $item ([string]$a.account) }
        if ((Hyper-Utc $item.LastModificationTime) -ne $a.expectedLastModified) { throw 'hyper_conflict' }
        if ($content) { Hyper-Fields $item $a.patch } else { Hyper-Color $item $a.patch.color }
        Hyper-Commit; $item.Save()
        if ($content -and $item.Recipients.Count -gt 0) { $item.Send() }
        $value = Hyper-Map $item
      }
      { $_ -in @('delete', 'event.delete') } {
        $item = Hyper-Resolve $a.id; Hyper-Own $item; Hyper-CheckSend $item $a
        if ($request.op -eq 'event.delete') {
          if ((Hyper-Utc $item.LastModificationTime) -ne [string]$a.expect) { throw 'The event changed after approval.' }
          if ($a.send -ne ([int]$item.MeetingStatus -eq 1)) { throw 'The event type changed after approval.' }
          Hyper-SameSender $item ([string]$a.account)
        }
        Hyper-Commit
        if ($item.Recipients.Count -gt 0) { $item.MeetingStatus = 5; $item.Send() }
        $item.Delete()
      }
      'respond' {
        $item = Hyper-Resolve $a.id
        if ([int]$item.MeetingStatus -ne 3 -or [int]$item.RecurrenceState -eq 1) { throw 'Only received meeting occurrences can be responded to.' }
        $code = switch ($a.response) { 'accept' { 3 } 'tentative' { 2 } 'decline' { 4 } default { throw 'Invalid response.' } }
        $message = $item.Respond($code, $true, $false)
        Hyper-Commit
        if ($a.send) { $message.Send() } else { $message.Close(1) }
        if ($a.response -eq 'decline') { $item.Delete() } else { $item.Save() }
      }
      'event.get' { $value = Hyper-Map (Hyper-Resolve $a.id) }
      'event.forward' {
        $account = Hyper-SendAccount ([string]$a.account); $item = Hyper-Resolve $a.id
        if ([int]$item.MeetingStatus -in @(5, 7)) { throw 'This meeting was cancelled.' }
        if ((Hyper-Utc $item.LastModificationTime) -ne [string]$a.expect) { throw 'The meeting changed after it was approved; nothing was sent.' }
        if ([int]$item.MeetingStatus -in @(0, 1)) {
          # The organizer forwards by inviting: the update goes to every attendee, as in Outlook.
          Hyper-Own $item; Hyper-SameSender $item ([string]$a.account); $done = $false
          try {
            $item.MeetingStatus = 1
            Hyper-AddRecipients $item $a.to 1; Hyper-Resolved $item
            Hyper-Commit; $item.Save(); $item.Send(); $done = $true
          } catch { if (!$done) { Hyper-Discard $item }; throw }
          $value = @{ mode = 'organizer'; to = @($a.to) }
        } else {
          $forward = (Hyper-Invitation $item).Forward(); $done = $false
          try {
            $forward.SendUsingAccount = $account
            Hyper-AddRecipients $forward $a.to 1; Hyper-Resolved $forward; Hyper-Prepend $forward ([string]$a.comment)
            $sentTo = Hyper-Emails $forward 1
            Hyper-Commit; $forward.Send(); $done = $true
          } catch { if (!$done) { Hyper-Discard $forward }; throw }
          $value = @{ mode = 'invitation'; to = @($sentTo) }
        }
      }
      'mail.signatureDefault' { $value = Hyper-DefaultSignature ([string]$a.account) }
      'mail.account' {
        $account = Hyper-Account
        if ($null -eq $account) { throw 'Outlook has no mail account.' }
        $value = @{ address = [string]$account.SmtpAddress; name = [string]$account.DisplayName }
      }
      'mail.deleteTarget' {
        $item = Hyper-MailResolve $a.id
        $folder = Hyper-MailDeleteFolder $item
        $summary = Hyper-MailSummary $item
        $value = @{ subject = $summary.subject; from = $summary.from; folder = $folder; lastModified = (Hyper-Utc $item.LastModificationTime) }
      }
      'mail.delete' {
        $item = Hyper-MailResolve $a.id
        if ([string](Hyper-Account).SmtpAddress -ne [string]$a.account -or !(Hyper-SameFolder (Hyper-MailDeleteFolder $item) ([string]$a.folder)) -or (Hyper-Utc $item.LastModificationTime) -ne [string]$a.expect) {
          throw 'The mailbox or message changed after approval.'
        }
        Hyper-Commit; $item.Delete()
      }
      'mail.list' {
        $mailWatch = [Diagnostics.Stopwatch]::StartNew()
        $HyperSenderWords = @()
        $HyperSenderAddress = $a.from -match '^[^\s@]+@[^\s@]+\.[^\s@]+$'
        if ($a.from -match '^[\p{L}\p{M}]+(?:[\s\-\u05be]+[\p{L}\p{M}]+){1,5}$') { $HyperSenderWords = @($a.from -split '[\s\-\u05be]+') }
        $folder = Hyper-MailFolder ([string]$a.folder)
        $folderId = [string](Hyper-ComGet $folder 'EntryID')
        if (!$folderId) { throw 'Outlook did not give this folder''s id; nothing was listed.' }
        # Drafts go by the time they were created, which saving a draft never changes; other folders by received time.
        # Which one is decided once, by comparing the id checked above with Drafts' own (Hyper-SameFolder). When Outlook
        # gives no id for Drafts, or cannot compare the two, nothing is listed: a folder read by the wrong time would look
        # like one with no mail in it.
        $draftsId = ''; try { $draftsId = [string](Hyper-ComGet (Hyper-Folder 'drafts') 'EntryID') } catch {}
        if (!$draftsId) { throw 'Outlook did not give the Drafts folder''s id, so HyperTask cannot tell which time to list this folder by; nothing was listed.' }
        $created = Hyper-SameFolder $folderId $draftsId
        $field = if ($created) { '[CreationTime]' } else { '[ReceivedTime]' }
        $sinceAt = ''; $beforeAt = ''; $afterAt = ''; $afterKey = ''; $lower = $null; $upper = $null
        if ($a.since) { $sinceAt = Hyper-UtcText ([string]$a.since); $lower = Hyper-UtcTime $sinceAt }
        if ($a.before) { $beforeAt = Hyper-UtcText ([string]$a.before); $upper = Hyper-UtcTime $beforeAt }
        # A cursor (after) continues a listing: messages in a later second than its time, and those in that same second
        # whose key is not after its key, were handled already.
        if ($null -ne $a.after) {
          $afterAt = Hyper-UtcText ([string]$a.after.at); $afterKey = ([string]$a.after.key).ToUpperInvariant()
          $end = (Hyper-UtcTime $afterAt).AddSeconds(1)
          if ($null -eq $upper -or $end -lt $upper) { $upper = $end }
        }
        # Outlook is never given a date to read: the folder's items (only unread ones with unreadOnly) are sorted by the
        # time field, newest first, and read by their place. The page starts at the place a binary search finds
        # (Hyper-MailStart), past items known to be at or after the upper bound (the cursor's second or before), and walks
        # on from there; it stops once no later item can be at or after since. Outlook's order is by local clock time,
        # which in the hour repeated when clocks go back can differ from the order of the UTC times by the clock change
        # (Hyper-MailFold), so the walk keeps every second it reads until no later item can belong to it.
        # Pages go newest second first and, within a second, by key (Hyper-MailKey) ascending: the place of a message in
        # that order is its second (at) and key, which is what a cursor holds. Every message of a second is gathered before
        # any is put on the page. One more match than the page means there are more. since/before and the cursor are
        # compared exactly on each message's full-precision UTC time (Hyper-MailTime).
        # The item's id and class are read before anything else: reports (non-delivery and read receipts), posts and other
        # non-mail items are never listed and never stop a page; one without a readable time is passed over (unreadable
        # counts the mail and meeting messages among them), and so is a message whose id the tools cannot use (unusable).
        # A page stops as capped after looking at HyperMailLookLimit items (a second it had not finished is left for the
        # next call) or, at the end of a second, once it has checked HyperMailCheckLimit messages. Its scan is where it
        # stopped: the place of the last message it handled, or $null when it handled none past the cursor. A page that
        # met a message Outlook could not open, or an item it could not read, stops right before it (busy).
        # Items are read by place, so one leaving the folder while it is read would move every later one up a place and
        # one could be missed. Before any second read is put on the page, the folder must still hold as many items as when
        # it was sorted, and after each item read the places before it must still hold the items read there (one leaving
        # and another arriving keep the count but move items; Hyper-MailHeld), back to the place the search last treated as
        # outside the page for a walk's first item, and an item without an id never stands for another; when either fails,
        # what was read since the last second put on the page is dropped and the page finds its place again from there, with
        # a new search.
        $items = $folder.Items
        if ($a.unreadOnly) { $items = $items.Restrict('[UnRead] = True') }
        $restriction = Hyper-MailRestriction $a $HyperSenderWords
        $count = $null
        if ($restriction) {
          try {
            $subset = $items.Restrict($restriction)
            $subset.Sort($field, $true)
            $count = $subset.Count
            if ($count -is [int]) { $items = $subset }
          } catch { $count = $null }
        }
        if ($count -isnot [int]) {
          $items.Sort($field, $true)
          try { $count = $items.Count } catch {}
        }
        if ($count -isnot [int]) { throw 'Outlook did not say how many items this folder holds; nothing was listed.' }
        $list = New-Object Collections.ArrayList
        $state = @{ list = $list; scan = $null; busy = $false; folder = $folderId; unusable = 0; later = 0; special = (Hyper-MailSpecial); created = $created; sinceAt = $sinceAt; beforeAt = $beforeAt }
        $groups = @{}; $horizon = $null; $more = $false; $capped = $false; $cappedBy = $null
        $looked = 0; $checked = 0; $unreadable = 0; $unreadableKept = 0; $refound = 0
        $handAt = $afterAt; $handKey = $afterKey; $top = $upper
        $index = if ($null -eq $top) { 1 } else { Hyper-MailStart $items $count $top $created }
        # What the walk last knows it read above the place it reads (Hyper-MailAnchor): from the search, the last place it
        # treated as outside the page, then the last item read with an id.
        $anchor = Hyper-MailAnchor $items $index
        :walk while ($true) {
          $ended = $index -gt $count; $broken = $false; $shifted = $false
          if (!$ended) {
            if ($looked -gt 0 -and $mailWatch.ElapsedMilliseconds -ge $HyperMailPageMs) { $capped = $true; $cappedBy = 'time'; break walk }
            if (++$looked -gt $HyperMailLookLimit) { $capped = $true; $cappedBy = 'look'; break walk }
            $item = $null; try { $item = $items.Item($index) } catch {}
            if ($null -eq $item) { $broken = $true }
            else {
              $time = $null; $id = ''
              try {
                try { $id = [string](Hyper-ComGet $item 'EntryID') } catch {}
                $class = 0; try { $class = [int]$item.Class } catch {}
                $mail = $class -in $HyperMailClasses
                $time = Hyper-MailTime $item $created
                if ($null -eq $time) { if ($mail) { $unreadable++ } }
                else {
                  $at = Hyper-MailSecond $time; $exact = $time.ToString('o')
                  if (!(($beforeAt -and [string]::CompareOrdinal($exact, $beforeAt) -ge 0) -or ($sinceAt -and [string]::CompareOrdinal($exact, $sinceAt) -lt 0))) {
                    $key = Hyper-MailKey $id
                    $handled = $handAt -and (([string]::CompareOrdinal($at, $handAt) -gt 0) -or (($at -eq $handAt) -and [string]::CompareOrdinal($key, $handKey) -le 0))
                    if (!$handled) {
                      $match = $false
                      # One whose filters Outlook cannot read now is kept, and checked again when it is opened for the page.
                      if ($mail) { try { $match = Hyper-MailMatches $item $a } catch { $match = $true } }
                      if (!$groups.ContainsKey($at)) { $groups[$at] = New-Object Collections.ArrayList }
                      # The same item read twice (mail arriving above it moves it down a place) is gathered once. Only an id the
                      # tools can use tells two items apart: items without one are each kept (and counted as unusable).
                      $usable = Hyper-MailUsableId $id; $seen = $false
                      if ($usable) { foreach ($other in $groups[$at]) { if ([string]::Equals($other.id, $id, [StringComparison]::OrdinalIgnoreCase)) { $seen = $true; break } } }
                      if (!$seen) { [void]$groups[$at].Add(@{ at = $at; key = $key; id = $id; match = $match; unusable = !$usable }) }
                    }
                  }
                }
              } finally { if ([Runtime.InteropServices.Marshal]::IsComObject($item)) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($item) } }
              # No later item can be newer than this one's time plus the clock change around it (Hyper-MailFold).
              if ($null -ne $time) { $reach = $time + (Hyper-MailFold $time); if ($null -eq $horizon -or $reach -lt $horizon) { $horizon = $reach } }
              # One item leaving above and another arriving leave the count as it was but move items a place: the places
              # before this one must still hold what was read there (Hyper-MailHeld), the first step of a walk included, back
              # to the place the search last treated as outside the page. When they do not, the folder changed (as below).
              switch (Hyper-MailHeld $items $anchor $index) { 'shifted' { $shifted = $true } 'broken' { $broken = $true } }
              if ($id) { $anchor = @{ at = $index; id = $id } }
              $index++
            }
          }
          $stop = $ended -or ($null -ne $lower -and $null -ne $horizon -and $horizon -lt $lower)
          # Seconds no later item can reach are complete. At the end (or past since) every second is.
          $ready = @()
          if ($stop) { $ready = @($groups.Keys) }
          elseif ($null -ne $horizon) { $edge = Hyper-MailSecond $horizon; $ready = @($groups.Keys | Where-Object { [string]::CompareOrdinal($_, $edge) -gt 0 }) }
          if ($stop -or $broken -or $shifted -or $ready.Count) {
            $now = $null; try { $now = $items.Count } catch {}
            if ($now -isnot [int]) { $broken = $true }
            elseif ($shifted -or $now -ne $count) {
              # The folder changed: find the place again after the last second put on the page.
              if (++$refound -gt $HyperMailRefindLimit) { throw 'This folder kept changing while it was being listed (mail kept arriving, leaving or moving, so the page had to find its place again too many times), so nothing was listed. This does not mean there is no more mail; try the same call again once the folder settles.' }
              $count = $now; $groups.Clear(); $horizon = $null; $unreadable = $unreadableKept
              if ($null -ne $state.scan) {
                $handAt = $state.scan.at; $handKey = $state.scan.key; $end = (Hyper-UtcTime $handAt).AddSeconds(1)
                if ($null -eq $top -or $end -lt $top) { $top = $end }
              }
              $index = if ($null -eq $top) { 1 } else { Hyper-MailStart $items $count $top $created }
              $anchor = Hyper-MailAnchor $items $index
              continue walk
            }
          }
          # An item Outlook could not give (the folder holding as many items as before): the page stops right before it
          # with what it put on the page, as when Outlook is too busy to open a message.
          if ($broken) { $state.busy = $true; $more = $true; break walk }
          $ready = [string[]]$ready; [Array]::Sort($ready, [StringComparer]::Ordinal); [Array]::Reverse($ready)
          for ($r = 0; $r -lt $ready.Count; $r++) {
            $group = $groups[$ready[$r]]; $groups.Remove($ready[$r])
            $more = Hyper-MailFlush $group $state $a
            if ($more) { break walk }
            $checked += $group.Count; $unreadableKept = $unreadable
            if ($checked -ge $HyperMailCheckLimit -and !($stop -and $r -eq $ready.Count - 1)) { $capped = $true; $cappedBy = 'check'; break walk }
          }
          if ($stop) { break walk }
        }
        if ($state.busy -and !$list.Count) { throw 'Outlook was busy and could not open a message of this listing, so nothing was listed. This does not mean there is no more mail; try the same call again in a moment.' }
        # A match the tools cannot use found after the page was full is counted here unless a next page will count it.
        $unusable = $state.unusable; if (!$more) { $unusable += $state.later }
        $scan = $null; if ($capped) { $scan = $state.scan }
        $value = @{ items = @($list); more = $more; capped = $capped; cappedBy = $cappedBy; scan = $scan; unreadable = $unreadable; unusable = $unusable; byCreation = $created; busy = [bool]$state.busy }
      }
      'mail.folders' {
        $script:HyperMailFoldersCut = $false; $list = New-Object Collections.ArrayList
        Hyper-MailFolderWalk $ns.DefaultStore.GetRootFolder() '' 1 (Hyper-MailSpecial) $list
        $value = @{ folders = @($list); truncated = [bool]$script:HyperMailFoldersCut }
      }
      'mail.folder' { $value = Hyper-MailFolderOut (Hyper-MailFolder ([string]$a.id)) }
      'mail.createFolder' {
        if ([string](Hyper-Account).SmtpAddress -ne [string]$a.account) { throw 'The Outlook account changed after approval; nothing was created.' }
        $parent = Hyper-MailFolder ([string]$a.parent); Hyper-MailInto $parent
        if (![string]::Equals((Hyper-MailFolderPath $parent), [string]$a.parentPath, [StringComparison]::Ordinal)) { throw 'That folder was renamed or moved after approval; nothing was created.' }
        $name = ([string]$a.name).Trim()
        foreach ($child in $parent.Folders) { if ([string]$child.Name -eq $name) { throw ('A folder named "' + $name + '" already exists in ' + (Hyper-MailFolderPath $parent) + '; nothing was created.') } }
        Hyper-Commit; $folder = $parent.Folders.Add($name)
        $value = Hyper-MailFolderOut $folder
      }
      'mail.categories' {
        $master = $ns.Categories
        $value = @(for ($i = 1; $i -le [Math]::Min(500, [int]$master.Count); $i++) { $category = $master.Item($i); @{ name = [string]$category.Name; color = [int]$category.Color } })
      }
      'mail.targets' {
        $value = @(foreach ($id in @($a.ids)) {
          $item = Hyper-MailResolve ([string]$id); $parent = $item.Parent
          [void](Hyper-MailFolder ([string]$parent.EntryID))
          $summary = Hyper-MailSummary $item $false
          @{ id = $summary.id; kind = $summary.kind; subject = $summary.subject; from = $summary.from; received = $summary.received; folder = [string]$parent.EntryID; folderPath = (Hyper-MailFolderPath $parent)
            unread = $summary.unread; importance = $summary.importance; flag = $summary.flag; categories = $summary.categories }
        })
      }
      'mail.move' {
        $items = Hyper-MailBatch $a
        $target = Hyper-MailFolder ([string]$a.folder); Hyper-MailInto $target
        if (![string]::Equals((Hyper-MailFolderPath $target), [string]$a.folderPath, [StringComparison]::Ordinal)) { throw 'That folder was renamed or moved after approval; nothing was moved.' }
        # Compared by Outlook itself: a message whose folder id the card gave in another form is still caught here.
        foreach ($item in $items) { if (Hyper-SameFolder ([string]$item.Parent.EntryID) ([string]$target.EntryID)) { throw ('"' + (Hyper-ClipField ([string]$item.Subject) 60) + '" is already in that folder (' + (Hyper-MailFolderPath $target) + '); nothing was moved. Leave it out and move the rest.') } }
        Hyper-Commit
        # Outlook can finish a move and still report an error for it, so a message whose Move failed is reported as
        # uncertain, never as not moved: the bot must look again before trying it again.
        $moved = New-Object Collections.ArrayList; $failed = New-Object Collections.ArrayList; $uncertain = New-Object Collections.ArrayList; $ids = @($a.ids)
        for ($i = 0; $i -lt $items.Count; $i++) {
          # A moved message gets a new EntryID in its new folder.
          $copy = $null
          try { $copy = $items[$i].Move($target) } catch { [void]$uncertain.Add((Hyper-MailFailure ([string]$ids[$i]) $_)); continue }
          # Move returned, so the message moved. Its new id is given only when Outlook gives one the reply can carry (an
          # EntryID of at most 2,048 hex digits); otherwise newId is null and newIdMissing says the move is still confirmed.
          $newId = ''; try { $newId = [string](Hyper-ComGet $copy 'EntryID') } catch {}
          if ($newId -match '^[0-9A-Fa-f]{2,2048}$') { [void]$moved.Add(@{ id = [string]$ids[$i]; newId = $newId }) }
          else { [void]$moved.Add(@{ id = [string]$ids[$i]; newId = $null; newIdMissing = $true }) }
        }
        $value = @{ moved = @($moved); failed = @($failed); uncertain = @($uncertain) }
      }
      'mail.update' {
        $items = Hyper-MailBatch $a
        $add = @($a.addCategories | ForEach-Object { ([string]$_).Trim() }); $remove = @($a.removeCategories | ForEach-Object { ([string]$_).Trim() })
        $create = @($a.createCategories | ForEach-Object { ([string]$_).Trim() })
        $separator = Hyper-ListSeparator; $flag = [string]$a.flag
        foreach ($name in @($add + $remove)) { if ($name.Contains($separator)) { throw ('A category name cannot hold the list separator "' + $separator + '"; nothing was changed.') } }
        # Every message is checked for every requested change before anything changes, so a call that cannot be done in
        # full changes nothing (no category is created for it either). A flag already as asked is left alone: flagging
        # again would clear its due date. Category changes keep every other label exactly as it is.
        $plans = New-Object Collections.ArrayList; $refused = New-Object Collections.ArrayList
        foreach ($item in $items) {
          $plan = @{ flag = $false; labels = $null }
          $what = '"' + (Hyper-ClipField ([string]$item.Subject) 60) + '"'
          if ($flag) {
            # Only mail messages have a follow-up flag; for them a flag Outlook cannot read refuses the call, never passing for none.
            $mailItem = [int]$item.Class -eq 43
            $state = if ($mailItem) { Hyper-MailFlagExact $item } else { 'none' }
            if ($null -eq $state) { [void]$refused.Add($what + ' has a follow-up flag Outlook could not read, so it cannot be changed safely') }
            # Outlook completes only a flag that is set: marking an unflagged message complete would leave it unflagged.
            elseif ($mailItem -and $flag -eq 'complete' -and $state -eq 'none') { [void]$refused.Add($what + ' has no follow-up flag to mark complete (flag it first)') }
            $plan.flag = (($flag -eq 'flag') -and ($state -ne 'flagged')) -or (($flag -eq 'complete') -and ($state -ne 'complete')) -or (($flag -eq 'clear') -and ($state -ne 'none'))
            if ($plan.flag -and !$mailItem) { [void]$refused.Add($what + ' cannot take a follow-up flag (only mail messages can)') }
          }
          if ($add.Count -or $remove.Count) {
            # Categories are rewritten only from labels read exactly; otherwise a write could merge, split or drop them.
            $labels = Hyper-MailExactLabels $item
            if ($null -eq $labels) { [void]$refused.Add($what + ' has categories Outlook could not read exactly, so they cannot be changed safely') }
            else {
              $next = New-Object Collections.ArrayList
              foreach ($label in $labels) { if ($remove -notcontains $label.Trim()) { [void]$next.Add($label) } }
              foreach ($name in $add) { if (@($next | ForEach-Object { $_.Trim() }) -notcontains $name) { [void]$next.Add($name) } }
              if ((@($next) -join [string][char]10) -cne (@($labels) -join [string][char]10)) { $plan.labels = @($next) }
              if ($null -ne $plan.labels -and @($labels | Where-Object { !$_ -or $_.Contains($separator) -or $_ -cne $_.Trim() }).Count) { [void]$refused.Add($what + ' has a category whose name Outlook would change if its categories were rewritten') }
            }
          }
          [void]$plans.Add($plan)
        }
        if ($refused.Count) { throw ('Nothing was changed: ' + ($refused -join '; ') + '. Leave these messages out of this change.') }
        # A new category name joins the owner's category list (no colour), as typing it in Outlook does: only names a
        # message gets, and only names the card said are new.
        $master = $ns.Categories; $known = @(for ($i = 1; $i -le [int]$master.Count; $i++) { [string]$master.Item($i).Name })
        $used = @($plans | Where-Object { $null -ne $_.labels } | ForEach-Object { $_.labels })
        $missing = @($add | Where-Object { $known -notcontains $_ -and $used -contains $_ })
        foreach ($name in $missing) { if ($create -notcontains $name) { throw ('The category "' + $name + '" is no longer in your category list; nothing was changed.') } }
        # All new categories or none: when Outlook refuses one, every name this call added before it is removed again. The
        # refused name is never removed (another Outlook client may have just created it); if it is in the list afterwards,
        # it is named as possibly left behind. A name it never reached is never touched. Each is removed by its place in the list, found by exact name (Remove would also take
        # another category's id), and counts as left behind unless the list read back shows it gone.
        $tried = New-Object Collections.ArrayList
        foreach ($name in $missing) {
          # Only a name this call added is recorded, so a failed Add never removes a category another Outlook client
          # created at the same moment; one Outlook keeps while reporting the failure is left as it is and named.
          try { [void]$master.Add($name); [void]$tried.Add($name) }
          catch {
            $why = [string]$_.Exception.Message; $left = New-Object Collections.ArrayList
            foreach ($done in $tried) {
              $gone = $false
              try {
                $at = Hyper-CategoryAt $master $done
                if ($at -gt 0) { $master.Remove([int]$at); $at = Hyper-CategoryAt $master $done }
                $gone = $at -eq 0
              } catch {}
              if (!$gone) { [void]$left.Add($done) }
            }
            $stray = $true; try { $stray = (Hyper-CategoryAt $master $name) -ne 0 } catch {}
            if ($stray) { [void]$left.Add($name) }
            if ($left.Count) { Hyper-Commit; throw ('Outlook could not add the category "' + $name + '" (' + $why + '), and these categories may still be in your category list: "' + ($left -join '", "') + '"; no message was changed. Remove any you do not want in Outlook.') }
            throw ('Outlook could not add the category "' + $name + '" (' + $why + '); nothing was changed.')
          }
        }
        Hyper-Commit
        # A change that fails before Save is not written (failed). Outlook can write a change and still report an error from
        # Save, so such a message is reported as uncertain: the bot must look at it again before trying it again.
        $updated = New-Object Collections.ArrayList; $failed = New-Object Collections.ArrayList; $uncertain = New-Object Collections.ArrayList; $kept = New-Object Collections.ArrayList; $ids = @($a.ids)
        for ($i = 0; $i -lt $items.Count; $i++) {
          $item = $items[$i]; $plan = $plans[$i]; $saving = $false; $keep = $false
          try {
            if ($null -ne $a.read) { $item.UnRead = ![bool]$a.read }
            if ($null -ne $a.importance) { $item.Importance = [int]$a.importance }
            if ($plan.flag) { switch ($flag) { 'flag' { $item.MarkAsTask(4) } 'complete' { $item.MarkAsTask(5) } 'clear' { $item.ClearTaskFlag() } } }
            elseif ($flag) { $keep = $true }
            if ($null -ne $plan.labels) { $item.Categories = @($plan.labels) -join ($separator + ' ') }
            $saving = $true; $item.Save(); [void]$updated.Add([string]$ids[$i])
            if ($keep) { [void]$kept.Add([string]$ids[$i]) }
          } catch { if ($saving) { [void]$uncertain.Add((Hyper-MailFailure ([string]$ids[$i]) $_)) } else { [void]$failed.Add((Hyper-MailFailure ([string]$ids[$i]) $_)) } }
        }
        $value = @{ updated = @($updated); failed = @($failed); uncertain = @($uncertain); flagKept = @($kept) }
      }
      'mail.read' {
        # A header read (maxChars 0, for an approval card) takes no text from the message.
        $item = Hyper-MailUsableItem $a.id; $value = Hyper-MailSummary $item ([int]$a.maxChars -gt 0); $value.version = ''; try { $value.version = Hyper-MailVersion $item } catch {}
        $to = Hyper-MailRecipients $item 1; $cc = Hyper-MailRecipients $item 2; $replyTo = New-Object Collections.ArrayList
        try { $all = $item.ReplyRecipients; for ($i = 1; $i -le [Math]::Min($all.Count, 50); $i++) { $r = $all.Item($i); $entry = $null; try { $entry = $r.AddressEntry } catch {}; [void]$replyTo.Add((Hyper-Address $entry ([string]$r.Name) ([string]$r.Address) $r.PropertyAccessor)) } } catch {}
        $body = ''; $truncated = $false; $files = New-Object Collections.ArrayList
        if ([int]$a.maxChars -gt 0) {
          if (!$value.protected) { try { $body = [string]$item.Body } catch {}; if ($body.Length -gt [int]$a.maxChars) { $body = $body.Substring(0, [int]$a.maxChars); $truncated = $true } }
          try {
            $attachments = $item.Attachments
            for ($i = 1; $i -le $attachments.Count -and $files.Count -lt 50; $i++) {
              $file = $attachments.Item($i); $hidden = $false
              try { $hidden = [bool]$file.PropertyAccessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x7FFE000B') } catch {}
              if (!$hidden) { [void]$files.Add(@{ name = [string]$file.DisplayName; size = [int]$file.Size }) }
            }
          } catch {}
        }
        $value.to = $to.list; $value.toCount = $to.count; $value.cc = $cc.list; $value.ccCount = $cc.count; $value.replyTo = @($replyTo)
        $value.body = $body; $value.bodyTruncated = $truncated; $value.attachments = @($files)
        $value.meeting = $(if ([int]$item.Class -eq 43 -or $value.protected) { $null } else { Hyper-Meeting $item })
      }
      'mail.send' {
        $account = Hyper-SendAccount ([string]$a.account); $mail = $outlook.CreateItem(0); $done = $false
        try {
          $mail.SendUsingAccount = $account
          Hyper-AddRecipients $mail $a.to 1; Hyper-AddRecipients $mail $a.cc 2; Hyper-Resolved $mail
          $mail.Subject = [string]$a.subject; $mail.BodyFormat = 2
          $mail.HTMLBody = '<html><body>' + (Hyper-Html ([string]$a.body)) + (Hyper-SignatureHtml $mail $a.signature) + '</body></html>'
          $sentTo = Hyper-Emails $mail 1; $sentCc = Hyper-Emails $mail 2
          Hyper-Deliver $mail ([string]$a.delivery); $done = $true
        } catch { if (!$done) { Hyper-Discard $mail }; throw }
        $value = @{ delivery = [string]$a.delivery; subject = [string]$a.subject; to = @($sentTo); cc = @($sentCc) }
      }
      'mail.recipients' {
        $source = Hyper-MailUsableItem $a.id
        $mail = if ($a.replyAll) { $source.ReplyAll() } else { $source.Reply() }
        try { $value = Hyper-ReplyRecipients $mail } finally { Hyper-Discard $mail }
      }
      'mail.reply' {
        $account = Hyper-SendAccount ([string]$a.account); $source = Hyper-MailUsableItem $a.id
        Hyper-CheckVersion $source ([string]$a.version)
        $mail = if ($a.replyAll) { $source.ReplyAll() } else { $source.Reply() }; $done = $false
        try {
          $now = Hyper-ReplyRecipients $mail
          $got = @(@($now.to) + @($now.cc) | ForEach-Object { ([string]$_).ToLowerInvariant() } | Sort-Object) -join ';'
          $want = @(@($a.expect) | ForEach-Object { ([string]$_).ToLowerInvariant() } | Sort-Object) -join ';'
          if ($got -ne $want) { throw 'The reply would now go to other recipients than the ones approved; nothing was sent.' }
          $mail.SendUsingAccount = $account; Hyper-Prepend $mail ([string]$a.body) $a.signature
          $sentTo = $now.to; $sentCc = $now.cc; $subject = [string]$mail.Subject
          Hyper-Deliver $mail ([string]$a.delivery); $done = $true
        } catch { if (!$done) { Hyper-Discard $mail }; throw }
        $value = @{ delivery = [string]$a.delivery; subject = $subject; to = @($sentTo); cc = @($sentCc) }
      }
      'mail.forward' {
        $account = Hyper-SendAccount ([string]$a.account); $source = Hyper-MailUsableItem $a.id
        Hyper-CheckVersion $source ([string]$a.version)
        $mail = $source.Forward(); $done = $false
        try {
          $mail.SendUsingAccount = $account
          Hyper-AddRecipients $mail $a.to 1; Hyper-AddRecipients $mail $a.cc 2; Hyper-Resolved $mail; Hyper-Prepend $mail ([string]$a.body) $a.signature
          $sentTo = Hyper-Emails $mail 1; $sentCc = Hyper-Emails $mail 2; $subject = [string]$mail.Subject
          Hyper-Deliver $mail ([string]$a.delivery); $done = $true
        } catch { if (!$done) { Hyper-Discard $mail }; throw }
        $value = @{ delivery = [string]$a.delivery; subject = $subject; to = @($sentTo); cc = @($sentCc) }
      }
      'meeting.respond' {
        $account = Hyper-SendAccount ([string]$a.account)
        $first = $null; try { $first = $ns.GetItemFromID($a.id.Split('|')[0], $ns.DefaultStore.StoreID) } catch { throw 'That meeting is no longer in your mailbox.' }
        # The appointment is never added back here: answering must not recreate a meeting that was removed meanwhile.
        if ([int]$first.Class -eq 26) { $item = Hyper-Resolve $a.id }
        elseif ([int]$first.Class -eq 53) { $item = $first.GetAssociatedAppointment($false); if ($null -eq $item) { throw 'This invitation is no longer in your calendar; nothing was sent.' } }
        else { throw 'Only meeting invitations can be answered.' }
        if ([int]$item.MeetingStatus -in @(5, 7)) { throw 'This meeting was cancelled.' }
        if ([int]$item.MeetingStatus -ne 3) { throw 'You organize this meeting, so there is no invitation to answer.' }
        if ((Hyper-Utc $item.LastModificationTime) -ne [string]$a.expect) { throw 'The meeting changed after it was approved; nothing was sent.' }
        $code = switch ($a.response) { 'accept' { 3 } 'tentative' { 2 } 'decline' { 4 } default { throw 'Invalid response.' } }
        $subject = [string]$item.Subject
        $reply = $item.Respond($code, $true, $false); $done = $false
        try {
          $reply.SendUsingAccount = $account
          $text = [string]$a.comment
          if ($a.proposed) {
            # A counter-proposal as Outlook writes one (PSETID_Appointment proposed start/end, duration, flag); the
            # time is also written in the text so the organizer sees it on any client.
            $start = Hyper-Date $a.proposed.start; $end = Hyper-Date $a.proposed.end; $culture = [Globalization.CultureInfo]::InvariantCulture
            $line = 'Proposed new time: ' + $start.ToString('ddd d MMM yyyy HH:mm', $culture) + ' - ' + $(if ($end.Date -eq $start.Date) { $end.ToString('HH:mm', $culture) } else { $end.ToString('ddd d MMM yyyy HH:mm', $culture) }) + ' (' + [TimeZoneInfo]::Local.Id + ')'
            $text = if ($text) { $line + [Environment]::NewLine + [Environment]::NewLine + $text } else { $line }
            $base = 'http://schemas.microsoft.com/mapi/id/{00062002-0000-0000-C000-000000000046}/'; $props = $reply.PropertyAccessor
            $props.SetProperty($base + '82500040', $props.LocalTimeToUTC($start)); $props.SetProperty($base + '82510040', $props.LocalTimeToUTC($end))
            $props.SetProperty($base + '82560003', [int]($end - $start).TotalMinutes); $props.SetProperty($base + '8257000B', $true)
            $reply.Subject = 'New Time Proposed: ' + $subject
          }
          if ($text) { $reply.Body = $text }
          Hyper-Deliver $reply ([string]$a.delivery); $done = $true
        } catch { if (!$done) { Hyper-Discard $reply }; throw }
        # As in the calendar view: a sent decline removes the meeting; otherwise the new answer is kept.
        try { if ($a.response -eq 'decline' -and $a.delivery -eq 'send') { $item.Delete() } else { $item.Save() } } catch {}
        $value = @{ delivery = [string]$a.delivery; response = [string]$a.response; subject = $subject }
      }
      'open' { $item = Hyper-Resolve $a.id; $item.Display() }
      default { throw 'Unknown Outlook operation.' }
    }
    $reply = @{ id = [string]$request.id; ok = $true; value = $value }
  } catch {
    $reason = $_.Exception.Message
    if (Hyper-Disconnected $_.Exception) { Reset-Hyper; $reason = 'Outlook disconnected. Open Outlook to reconnect. RPC_E_DISCONNECTED: ' + $reason }
    if ($request.op -like 'hub.mail*' -or $request.op -eq 'mail.open') {
      $cause = $_.Exception
      while ($null -ne $cause) {
        if ($cause.HResult.ToString('X8') -eq '80070005') { $reason = 'Outlook mailbox access lost.'; break }
        $cause = $cause.InnerException
      }
    }
    if ($request.op -in @('hub.calendar','hub.calendarToken','hub.occurrence')) {
      $cause = $_.Exception
      while ($null -ne $cause) {
        if ($cause.HResult.ToString('X8') -in @('80070005','8004010F')) { $reason = 'Occurrence access lost.'; break }
        $cause = $cause.InnerException
      }
    }
    if ($request.op -eq 'status') { $reply = @{ id = [string]$request.id; ok = $true; value = @{ available = $false; userName = ''; email = ''; reason = $reason } }; Reset-Hyper }
    elseif ($HyperCommitted -and $reason -ne 'hyper_conflict') { $reply = @{ id = [string]$request.id; ok = $false; kind = 'unknown'; message = ('Outlook failed after it began saving or sending, so the change may have happened. Check Outlook before trying again. ' + $reason) } }
    else { $reply = @{ id = [string]$request.id; ok = $false; kind = $(if ($reason -eq 'hyper_conflict') { 'conflict' } else { 'state' }); message = $reason } }
  }
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject $reply -Depth 10 -Compress))
}
`;
