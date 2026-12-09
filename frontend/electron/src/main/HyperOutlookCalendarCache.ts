import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { HyperOutlookEvent, HyperOutlookRange } from '@shared/api';
import { HyperOutlookLost, type HyperOutlookBridge } from './HyperOutlookBridge';
import type { HyperOutlookValues } from './HyperOutlookSchema';
import { hyperOutlookBackground } from './HyperOutlookBackground';
import { hyperOutlookDisconnected } from './HyperOutlookConnection';
import { hyperHubHash } from './hyper-task-hub/HyperTaskHubStore';

type Page = z.output<typeof HyperOutlookValues['hub.calendar']>;
/** token: the calendar's change token read before the scan; details: whether meetings carry their details. */
type Read = { start: number; end: number; pending: Promise<Page>; created: number; expires: number; details: boolean; token?: string; complete?: boolean };
type Target = { storeId: string; entryId: string; originalStart: string; start: string };
/**
 * A scan reads every occurrence in a range from Outlook's UI thread, so a read stays usable while the calendar's change
 * token is unchanged (checking it is one small call), and is scanned again after this long even so.
 */
export const HyperOutlookCalendarReadMaxAgeMs = 10 * 60_000;
/**
 * Whether a failed change-token read lost only the token: the read then goes ahead without one, so a token failure never
 * breaks the calendar. Not when Outlook itself is gone (closed, disconnected, timed out) or the store or access changed.
 */
export function hyperOutlookTokenLost(error: unknown) {
  return error instanceof Error && !(error instanceof HyperOutlookLost) && !hyperOutlookDisconnected(error.message) &&
    !/store changed|access lost|connection has stopped/i.test(error.message);
}
export class HyperOutlookCalendarCache {
  private generation = 0;
  private store = '';
  private reads: Read[] = [];
  /** Task Hub's last series history page (seriesHistory), with the change token read before it. */
  private history?: { key: string; token: string; created: number; page: Page };
  private handles = new Map<string, { key: Target; document: object; subscription: string; meeting?: string; end: string; eventId: string; recurring: boolean }>();
  private subscriptions = new Map<string, { range: HyperOutlookRange; document: object; active(): boolean; current(): boolean;
    delivered: boolean; serial: number; refreshing: number; notify(items: HyperOutlookEvent[], error?: string): void }>();
  private timer?: NodeJS.Timeout;
  constructor(private readonly bridge: Pick<HyperOutlookBridge, 'request'>, private readonly now = Date.now) {}
  meetings: (store: string) => ReadonlyMap<string, string> = () => new Map();
  invalidate() {
    this.generation++;
    this.reads = [];
    this.history = undefined;
    this.handles.clear();
  }
  reset() {
    this.invalidate();
    for (const s of this.subscriptions.values()) if (s.current() && s.delivered) s.notify([]);
  }
  /**
   * Reads a range from usable earlier scans and scans only the gaps. A scan made under the caller's change token stays
   * usable (up to HyperOutlookCalendarReadMaxAgeMs); one without a token for a minute. A read that needs meeting details
   * cannot use a scan made without them.
   */
  async read(storeId: string, range: HyperOutlookRange, options: { token?: string; details?: boolean } = {}): Promise<Page> {
    if (storeId !== this.store) { this.reset(); this.store = storeId; }
    const generation = this.generation;
    const start = Date.parse(range.start), end = Date.parse(range.end);
    const { token } = options, details = options.details ?? true, now = this.now();
    // A scan under another token missed a change; no read outlives the maximum age.
    this.reads = this.reads.filter(r => r.complete !== false && now - r.created < HyperOutlookCalendarReadMaxAgeMs &&
      !(token && r.token && r.token !== token));
    const usable = (r: Read) => (details ? r.details : true) && (r.expires > now || (!!token && r.token === token));
    const scan = (a: number, b: number) => {
      const span = { start: new Date(a).toISOString(), end: new Date(b).toISOString() };
      const pending = this.bridge.request('hub.calendar', { storeId, ...span, markers: true, ...(!details && { details: false }) }).then(page => {
        if (page.storeId !== storeId || Date.parse(page.start) !== a || Date.parse(page.end) !== b || generation !== this.generation) throw new Error('Outlook calendar changed.');
        r.complete = page.exhausted && page.completeness === 'complete';
        return page;
      }).catch(error => { this.reads = this.reads.filter(entry => entry !== r); throw error; });
      const r: Read = { start: a, end: b, pending, created: this.now(), expires: this.now() + 60_000, details, token };
      this.reads.push(r);
      return r;
    };
    let cursor = start;
    const pages = [];
    for (const r of this.reads.filter(usable).sort((a, b) => a.start - b.start)) {
      if (r.end <= cursor || r.start >= end) continue;
      if (cursor < r.start) pages.push(scan(cursor, r.start).pending);
      pages.push(r.pending); cursor = Math.min(end, r.end);
      if (cursor === end) break;
    }
    if (cursor < end) pages.push(scan(cursor, end).pending);
    const results = await Promise.all(pages);
    const events = new Map<string, Page['events'][number]>();
    for (const p of results) for (const e of p.events) if (Date.parse(e.end) > start && Date.parse(e.start) < end) {
      events.set(e.private ? JSON.stringify([e.start, e.end]) : JSON.stringify([e.entryId, e.originalStart]), e);
    }
    const complete = results.every(p => p.exhausted && p.completeness === 'complete');
    return { ...range, storeId, events: [...events.values()], exhausted: complete, completeness: complete ? 'complete' : 'partial' };
  }
  /**
   * The past occurrences of the given series, with meeting details, for Task Hub. A complete page is kept for its interval
   * and series while the calendar's change token is unchanged (up to HyperOutlookCalendarReadMaxAgeMs), so an unchanged
   * calendar costs Task Hub one token check instead of a history scan on every refresh. Without a token nothing is kept.
   */
  async seriesHistory(storeId: string, range: HyperOutlookRange, seriesIds: string[], token?: string, beforeDispatch?: () => void): Promise<Page> {
    if (storeId !== this.store) { this.reset(); this.store = storeId; }
    const key = JSON.stringify([storeId, range.start, range.end, [...seriesIds].sort()]), created = this.now(), generation = this.generation;
    const kept = this.history;
    if (token && kept && kept.key === key && kept.token === token && created - kept.created < HyperOutlookCalendarReadMaxAgeMs) return kept.page;
    const page = await this.bridge.request('hub.calendar', { storeId, ...range, seriesIds }, beforeDispatch);
    // Labelled with the token read before the scan: a change made while Outlook was read is scanned again next time.
    if (token && generation === this.generation && page.storeId === storeId && page.exhausted && page.completeness === 'complete') {
      this.history = { key, token, created, page };
    }
    return page;
  }
  private async items(id: string) {
    const s = this.subscriptions.get(id);
    if (!s || !s.current()) throw new Error('Outlook subscription closed.');
    const serial = ++s.serial;
    // The view shows no meeting details. The token lets an unchanged calendar skip the scan; a scan is labelled with the
    // token read before it, so a change made while Outlook was read is scanned again at the next read.
    let storeId: string, token: string | undefined;
    try { ({ storeId, token } = await this.bridge.request('hub.calendarToken', undefined)); token ||= undefined; }
    catch (error) { if (!hyperOutlookTokenLost(error)) throw error; storeId = await this.bridge.request('hub.store', undefined); }
    const page = await this.read(storeId, s.range, { token, details: false }), generation = this.generation;
    if (generation !== this.generation || this.subscriptions.get(id) !== s || serial !== s.serial || !s.current()) throw new Error('Outlook subscription changed.');
    this.forget(id);
    const meetings = this.meetings(storeId);
    s.delivered = true;
    return page.events.map((e): HyperOutlookEvent => {
      const marker = e.private ? undefined : e.marker;
      // The marker's modification time is the one a Task Hub meeting records (details.modified reads the same property).
      const modified = e.private ? undefined : marker?.modified ?? e.details?.modified;
      const meeting = e.private || !e.isMeeting || !modified ? undefined : hyperHubHash(storeId, e.entryId, Date.parse(e.originalStart));
      const handle = randomUUID();
      const eventId = e.private ? hyperHubHash(e.start, e.end) : e.entryId + (marker?.recurrenceState ? '|' + e.originalStart : '');
      if (!e.private) this.handles.set(handle, { key: { storeId, entryId: e.entryId, originalStart: e.originalStart, start: e.start }, document: s.document, subscription: id, meeting, end: e.end, eventId, recurring: !!marker?.recurrenceState });
      return { id: eventId,
        occurrenceHandle: e.private ? undefined : handle, hubMeetingId: meeting && modified === meetings.get(meeting) ? meeting : undefined,
        subject: e.private ? 'Busy' : e.title, start: marker?.start ?? e.start, end: marker?.end ?? e.end, allDay: !e.private && e.allDay,
        location: '', body: '', organizer: '', attendees: [], attendeeCount: marker?.attendeeCount ?? 0, joinUrl: null, busyStatus: 2, isOrganizer: !!marker?.isOrganizer,
        responseStatus: marker?.responseStatus ?? 0, recurrenceState: marker?.recurrenceState ?? 0, isCancelled: false, isPrivate: e.private,
        isRecurring: !!marker?.recurrenceState, lastModified: marker?.modified ?? e.start, categories: marker?.categories ?? [] };
    });
  }
  async resolve(handle: string, document: object) {
    const h = this.handles.get(handle);
    if (!h || h.document !== document) throw new Error('Outlook occurrence expired.');
    const item = await this.bridge.request('calendar.resolve', h.key);
    if (this.handles.get(handle) !== h) throw new Error('Outlook occurrence changed.');
    const meeting = h.meeting;
    return { ...item, hubMeetingId: meeting && this.meetings(h.key.storeId).get(meeting) === item.lastModified ? meeting : undefined };
  }
  private forget(id: string) { for (const [key, h] of this.handles) if (h.subscription === id) this.handles.delete(key); }
  stop(id: string, document: object) {
    if (this.subscriptions.get(id)?.document !== document) return;
    this.subscriptions.delete(id);
    this.forget(id);
    if (!this.subscriptions.size) { clearInterval(this.timer); this.timer = undefined; }
  }
  subscribe(id: string, range: HyperOutlookRange, document: object, active: () => boolean, current: () => boolean,
    notify: (items: HyperOutlookEvent[], error?: string) => void, force: boolean) {
    if (this.subscriptions.has(id)) throw new Error('Duplicate Outlook subscription.');
    if (force) this.reads = this.reads.filter(r => r.end <= Date.parse(range.start) || r.start >= Date.parse(range.end));
    this.subscriptions.set(id, { document, active, current, range, notify, serial: 0, delivered: false, refreshing: 0 });
    // Minute refreshes nobody asked for are background work: one token check unless the calendar changed.
    this.timer ??= setInterval(() => hyperOutlookBackground(() => this.refresh(undefined, true)), 60_000);
    this.timer.unref();
    return this.items(id);
  }
  edited(id: string | undefined, saved?: Pick<HyperOutlookEvent, 'start' | 'end' | 'isRecurring' | 'allDay'>, unknown = false) {
    const prior = id ? [...this.handles.values()].find(h => h.eventId === id) : undefined;
    // A series edit, an all-day civil date without its calendar zone, or a lost receipt has no bounded affected interval.
    if (unknown || id && !prior || prior?.recurring || saved?.isRecurring || saved?.allDay || !prior && !saved) {
      this.invalidate(); this.refresh(); return;
    }
    const spans = [...(prior ? [{ start: prior.key.start, end: prior.end }] : []), ...(saved ? [saved] : [])];
    const intersects = (start: number, end: number) => spans.some(s => Date.parse(s.end) > start && Date.parse(s.start) < end);
    this.reads = this.reads.filter(r => !intersects(r.start, r.end));
    for (const [key, h] of this.handles) if (h.eventId === id) this.handles.delete(key);
    this.refresh(intersects);
  }
  /** timed: the minute refresh, skipped for a subscription whose last refresh is still pending (held or still reading). */
  refresh(intersects?: (start: number, end: number) => boolean, timed = false) {
    for (const [id, s] of this.subscriptions) {
      if (!s.current()) { this.stop(id, s.document); continue; }
      if (intersects && !intersects(Date.parse(s.range.start), Date.parse(s.range.end))) continue;
      if (!s.active() || (timed && s.refreshing)) continue;
      const next = s.serial + 1;
      s.refreshing++;
      void this.items(id).then(items => {
        if (s.current() && this.subscriptions.get(id) === s) s.notify(items);
      }, () => { if (s.current() && this.subscriptions.get(id) === s && s.serial === next) s.notify([], 'Outlook calendar unavailable.'); })
        .finally(() => { s.refreshing--; });
    }
  }
}
