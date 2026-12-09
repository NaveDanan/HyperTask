import { expect, it, vi, onTestFinished } from 'vitest';
import { HyperOutlookCalendarCache, HyperOutlookCalendarReadMaxAgeMs } from './HyperOutlookCalendarCache';
import { HyperOutlookLost, type HyperOutlookBridge } from './HyperOutlookBridge';
import { SettingsError } from './settings-error';
import { hyperHubHash } from './hyper-task-hub/HyperTaskHubStore';

const day = (d: number) => new Date(Date.UTC(2026,10,d)).toISOString();
const range = (a: number, b: number) => ({ start: day(a), end: day(b) });
it('coalesces overlapping Hub and calendar reads and tracks partial interval coverage', async () => {
  let complete = true;
  const request = vi.fn(async (_op, value) => ({ ...value, exhausted: complete, completeness: complete ? 'complete' : 'partial', events: [] }));
  const cache = new HyperOutlookCalendarCache({ request: request as HyperOutlookBridge['request'] });
  await Promise.all([cache.read('AA',range(5,12)), cache.read('AA',range(1,32)), cache.read('AA',range(1,32))]);
  expect(request.mock.calls.map(([,v]) => [v.start,v.end])).toEqual([[day(5),day(12)],[day(1),day(5)],[day(12),day(32)]]);
  complete = false;
  expect(await cache.read('AA',range(28,40))).toMatchObject({ exhausted: false, completeness:'partial' });
  complete = true;
  expect(await cache.read('AA',range(28,40))).toMatchObject({ exhausted: true, completeness:'complete' });
  expect(request.mock.calls.slice(-2).map(([,v]) => [v.start,v.end])).toEqual([[day(32),day(40)],[day(32),day(40)]]);
});
it('serves visible months before Hub setup, refreshes visible subscribers once per minute and revokes editor handles on a store switch', async () => {
  vi.useFakeTimers(); onTestFinished(() => { vi.useRealTimers(); });
  let active = 'AA';
  const request = vi.fn(async (op: string, v?: Record<string,string>) => {
    // No change token (Outlook could not read one): a scan is reused for one minute only.
    if (op === 'hub.calendarToken') return { storeId: active, token: '' };
    if (op === 'calendar.resolve') return { id: 'AB', body: 'Editor text', lastModified: day(20) };
    return { ...v, storeId: active, exhausted: true, completeness: 'complete', events: [
      { ...range(20,21), private: true },
      { ...range(21,22), private: false, entryId:'AB', originalStart:day(21), title:'Meeting', isMeeting:true, allDay:false, details:{modified:day(20)} },
    ] };
  });
  const cache = new HyperOutlookCalendarCache({ request: request as HyperOutlookBridge['request'] });
  const document = {}, notify = vi.fn(), watch = (id: string) => cache.subscribe(id,range(1,32),document,()=>true,()=>true,notify,false);
  const [first] = await Promise.all([watch('one'),watch('two')]);
  expect(notify).not.toHaveBeenCalled(); // The initial reply must reach both subscribers.
  expect(first[0]).toMatchObject({subject:'Busy', isPrivate:true, occurrenceHandle:undefined});
  expect(first[1].hubMeetingId).toBeUndefined();
  const scans = () => request.mock.calls.filter(([op]) => op === 'hub.calendar');
  expect(scans()).toHaveLength(1);
  cache.meetings = () => new Map([[hyperHubHash('AA','AB',Date.parse(day(21))),day(20)]]);
  expect(await cache.resolve(first[1].occurrenceHandle!,document)).toMatchObject({ body:'Editor text', hubMeetingId:expect.any(String) });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(scans()).toHaveLength(2);
  cache.edited('AB', { ...range(21,22), allDay:false, isRecurring:false });
  await vi.advanceTimersByTimeAsync(0);
  expect(scans()).toHaveLength(3);
  active = 'BB';
  await watch('three');
  expect(scans()).toHaveLength(4);
  await expect(cache.resolve(first[1].occurrenceHandle!,document)).rejects.toThrow();
  for (const id of ['one','two','three']) cache.stop(id,document);
  expect(vi.getTimerCount()).toBe(0);
});
it('scans the view without meeting details and reuses the scan while the calendar change token is unchanged', async () => {
  vi.useFakeTimers(); onTestFinished(() => { vi.useRealTimers(); });
  let token = 'T1', changeDuringScan = false;
  const request = vi.fn(async (op: string, v?: Record<string, unknown>) => {
    if (op === 'hub.calendarToken') return { storeId: 'AA', token };
    if (changeDuringScan) { token = 'T2'; changeDuringScan = false; }
    return { ...v, storeId: 'AA', exhausted: true, completeness: 'complete', events: [] };
  });
  const cache = new HyperOutlookCalendarCache({ request: request as HyperOutlookBridge['request'] });
  const document = {}, notify = vi.fn();
  await cache.subscribe('view', range(1, 32), document, () => true, () => true, notify, false);
  const scans = () => request.mock.calls.filter(([op]) => op === 'hub.calendar');
  expect(scans()).toHaveLength(1);
  expect(scans()[0][1]).toMatchObject({ markers: true, details: false });
  // Unchanged token: the minute refresh is one token check, until the scan reaches its maximum age.
  await vi.advanceTimersByTimeAsync(9 * 60_000);
  expect(scans()).toHaveLength(1);
  expect(notify).toHaveBeenCalledTimes(9);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(scans()).toHaveLength(2);
  // A changed token scans again at the next refresh.
  token = 'T3'; await vi.advanceTimersByTimeAsync(60_000);
  expect(scans()).toHaveLength(3);
  // A change while Outlook was being read keeps that result for now, but the next refresh scans again.
  token = 'T4'; changeDuringScan = true; await vi.advanceTimersByTimeAsync(60_000);
  expect(scans()).toHaveLength(4);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(scans()).toHaveLength(5);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(scans()).toHaveLength(5);
  // The Hub needs meeting details: a scan made without them is not enough.
  await cache.read('AA', range(1, 32), { token: 'T2' });
  expect(scans()).toHaveLength(6); expect(scans()[5][1]).not.toHaveProperty('details');
  cache.stop('view', document);
});
it('scans again at the next read, even within the minute, when Outlook changed while it was being scanned', async () => {
  let token = 'T1', changeDuringScan = true;
  const request = vi.fn(async (op: string, v?: Record<string, unknown>) => {
    if (op === 'hub.calendarToken') return { storeId: 'AA', token };
    if (changeDuringScan) { token = 'T2'; changeDuringScan = false; }
    return { ...v, storeId: 'AA', exhausted: true, completeness: 'complete', events: [] };
  });
  const cache = new HyperOutlookCalendarCache({ request: request as HyperOutlookBridge['request'] });
  const document = {}, watch = (id: string) => cache.subscribe(id, range(1, 32), document, () => true, () => true, vi.fn(), false);
  onTestFinished(() => { for (const id of ['view', 'focus', 'again']) cache.stop(id, document); });
  await watch('view');
  // A focus change reads again seconds later: the scan was made under T1, and Outlook is at T2 now.
  await watch('focus');
  expect(request.mock.calls.map(([op]) => op)).toEqual(['hub.calendarToken', 'hub.calendar', 'hub.calendarToken', 'hub.calendar']);
  // Unchanged since: the next read reuses that scan.
  await watch('again');
  expect(request.mock.calls.map(([op]) => op).slice(4)).toEqual(['hub.calendarToken']);
});
it('reads without a token when only the token read fails, but not when Outlook is gone or the store or access changed', async () => {
  let failure: Error = new SettingsError('state', 'Exception calling "GetTable" with "0" argument(s)');
  const request = vi.fn(async (op: string, v?: Record<string, unknown>) => {
    if (op === 'hub.calendarToken') throw failure;
    if (op === 'hub.store') return 'AA';
    return { ...v, storeId: 'AA', exhausted: true, completeness: 'complete', events: [] };
  });
  const cache = new HyperOutlookCalendarCache({ request: request as HyperOutlookBridge['request'] });
  const document = {}, watch = (id: string) => cache.subscribe(id, range(1, 32), document, () => true, () => true, vi.fn(), false);
  await expect(watch('view')).resolves.toEqual([]); cache.stop('view', document);
  expect(request.mock.calls.map(([op]) => op)).toEqual(['hub.calendarToken', 'hub.store', 'hub.calendar']);
  for (const lost of [new SettingsError('state', 'Outlook calendar store changed.'), new SettingsError('state', 'Occurrence access lost.'),
    new HyperOutlookLost('Outlook timed out.'), new SettingsError('state', 'Outlook is closed. Open Outlook to use your calendar and mail.')]) {
    failure = lost; request.mockClear();
    await expect(watch(lost.message)).rejects.toBe(lost); cache.stop(lost.message, document);
    expect(request.mock.calls.map(([op]) => op)).toEqual(['hub.calendarToken']);
  }
});
it('does not queue another minute refresh behind one that is still held', async () => {
  vi.useFakeTimers(); onTestFinished(() => { vi.useRealTimers(); });
  const held: (() => void)[] = [];
  let hold = false;
  const request = vi.fn((op: string, v?: Record<string, unknown>) => {
    if (op === 'hub.calendarToken') return hold ? new Promise(resolve => held.push(() => resolve({ storeId: 'AA', token: 'T1' }))) : Promise.resolve({ storeId: 'AA', token: 'T1' });
    return Promise.resolve({ ...v, storeId: 'AA', exhausted: true, completeness: 'complete', events: [] });
  });
  const cache = new HyperOutlookCalendarCache({ request: request as HyperOutlookBridge['request'] });
  const document = {}, notify = vi.fn();
  await cache.subscribe('view', range(1, 32), document, () => true, () => true, notify, false);
  // The owner works in Outlook for three minutes: the first minute refresh waits, and no others pile up behind it.
  hold = true;
  await vi.advanceTimersByTimeAsync(3 * 60_000);
  expect(held).toHaveLength(1);
  hold = false; held[0]!(); await vi.advanceTimersByTimeAsync(0);
  expect(notify).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(notify).toHaveBeenCalledTimes(2);
  cache.stop('view', document);
});
it('keeps Task Hub\'s series history page while the change token is unchanged, up to the maximum age', async () => {
  let clock = 0;
  const request = vi.fn(async (_op: string, v?: Record<string, unknown>) => ({ ...v, storeId: 'AA', exhausted: true, completeness: 'complete', events: [] }));
  const cache = new HyperOutlookCalendarCache({ request: request as HyperOutlookBridge['request'] }, () => clock);
  const history = (token?: string, series = ['S1', 'S2']) => cache.seriesHistory('AA', range(1, 8), series, token);
  await history('T1'); await history('T1'); await history('T1', ['S2', 'S1']);
  expect(request).toHaveBeenCalledOnce();
  // With meeting details: they carry each occurrence's series id.
  expect(request.mock.calls[0]).toEqual(['hub.calendar', { storeId: 'AA', ...range(1, 8), seriesIds: ['S1', 'S2'] }, undefined]);
  await history('T2'); expect(request).toHaveBeenCalledTimes(2);
  await history('T2', ['S3']); expect(request).toHaveBeenCalledTimes(3);
  // Without a token nothing is kept; an edit or a store switch drops the page; it is scanned again after the maximum age.
  await history(); await history(); expect(request).toHaveBeenCalledTimes(5);
  await history('T3'); cache.invalidate(); await history('T3'); expect(request).toHaveBeenCalledTimes(7);
  clock += HyperOutlookCalendarReadMaxAgeMs; await history('T3'); expect(request).toHaveBeenCalledTimes(8);
});
