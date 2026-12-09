import { writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { powerShellExecutable, stripClixml } from './powershell';
import { SettingsError } from './settings-error';
import { HYPER_OUTLOOK_REASONS, HyperOutlookClosed } from '@shared/HyperOutlookPresence';
import { hyperOutlookDisconnected } from './HyperOutlookConnection';
import { HyperOutlookScript } from './HyperOutlookScript';
import { HyperOutlookArgs, HyperOutlookPeopleProgress, HyperOutlookReply, HyperOutlookValues, type HyperOutlookOp } from './HyperOutlookSchema';
import type { HyperAssistantPerson } from '@shared/HyperAssistant';
import { hyperOutlookColorWire, type HyperOutlookColorId } from '@shared/HyperOutlookColor';
import { HyperOutlookTrace, type HyperOutlookTraceEntry } from './HyperOutlookTrace';
import { hyperOutlookForeground, hyperOutlookIsBackground } from './HyperOutlookBackground';
export const HyperOutlookUnavailable = HYPER_OUTLOOK_REASONS.required;
/** The request may already have reached Outlook (timeout, lost host, unreadable reply): its outcome is unknown, so a send is never treated as refused. */
export class HyperOutlookLost extends SettingsError { constructor(message: string) { super('state', message); this.name = 'HyperOutlookLost'; } }
// An online-meeting button opens the meeting window and waits for its add-in; mail lists scan up to 3000 items, and
// organizing reads or changes up to 50 messages (or walks every mail folder) in one request.
const HyperOutlookSlow: ReadonlySet<HyperOutlookOp> = new Set(['list', 'hub.calendar', 'hub.mailHeaders', 'create', 'mail.list', 'event.forward', 'mail.folders', 'mail.targets', 'mail.move', 'mail.update']);
interface HyperPeopleReadOptions {
  signal: AbortSignal;
  onPeople: (people: HyperAssistantPerson[]) => void;
  budgetAtDispatch?: () => number;
}
interface HyperOutlookPending {
  op: HyperOutlookOp;
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  onPeople?: HyperPeopleReadOptions['onPeople'];
  trace?: HyperOutlookTraceEntry;
}
// Colour ids become the Outlook category write here, so the renderer never handles Outlook colour numbers.
function hyperOutlookWire(op: HyperOutlookOp, args: unknown): unknown {
  const wire = (fields: object) => {
    const color = (fields as { color?: HyperOutlookColorId | null }).color;
    return color === undefined ? fields : { ...fields, color: hyperOutlookColorWire(color) };
  };
  if (op === 'create') return wire(args as object);
  if (op === 'update') return { ...(args as object), patch: wire((args as { patch: object }).patch) };
  return args;
}
interface HyperOutlookQueued {
  beforeDispatch?: () => void;
  op: HyperOutlookOp;
  args: unknown;
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  peopleRead?: HyperPeopleReadOptions;
  trace?: HyperOutlookTraceEntry;
  background: boolean;
  queuedAt: number;
}
/** Background work held while the owner is busy in Outlook still runs after this long, so a long session cannot starve it. */
export const HyperOutlookBackgroundWaitMs = 120_000;
/**
 * The most a background request pauses in all (Hyper-Yield). Its timeout is longer by as much, so pauses never make a
 * request time out that would have finished without them.
 */
export const HyperOutlookPauseMaxMs = 20_000;
export class HyperOutlookBridge {
  private child: ChildProcessWithoutNullStreams | null = null;
  private directoryHost?: HyperOutlookBridge;
  constructor(private readonly directoryOnly = false) {}
  private pending = new Map<string, HyperOutlookPending>();
  private queue: HyperOutlookQueued[] = [];
  private stopped = false;
  private running: boolean | null = null;
  private availability = new Set<(connected: boolean) => void>();
  private trace = new HyperOutlookTrace();
  private outlookBusy: () => boolean = () => false;
  private recheck: ReturnType<typeof setTimeout> | null = null;
  /** Exists while one of the owner's requests waits: a running background request stops pausing when it sees it. */
  private readonly urgentFile = join(tmpdir(), 'HyperOutlook-' + randomUUID() + '.urgent');
  private urgent = false;
  /** Background requests (hyperOutlookBackground) wait while this says the owner is working in Outlook. */
  setBackgroundGate(busy: () => boolean) { this.outlookBusy = busy; }
  onAvailability(listener: (connected: boolean) => void) { this.availability.add(listener); return () => { this.availability.delete(listener); }; }
  private reportAvailability(connected: boolean) { for (const listener of this.availability) listener(connected); }
  setRunning(running: boolean) {
    if (!running && this.running !== false) this.reset(HyperOutlookClosed);
    this.directoryHost?.setRunning(running);
    this.running = running;
  }
  private reset(message: string) {
    const child = this.child; this.child = null;
    this.peopleCache.clear(); this.failPending(new HyperOutlookLost(message)); child?.kill();
    this.reportAvailability(false);
  }
  private scripts = new Set<string>();
  private peopleCache = new Map<string, { value: unknown; expires: number }>();
  private cachePeople(key: string, value: unknown) {
    this.peopleCache.delete(key); this.peopleCache.set(key, { value, expires: Date.now() + 300000 });
    while (this.peopleCache.size > 200) this.peopleCache.delete(this.peopleCache.keys().next().value!);
  }
  /** Optional approval-card details must never start an Outlook request. */
  cachedPerson(email: string): z.output<(typeof HyperOutlookValues)['people.lookup']> {
    const key = 'people.lookup:' + JSON.stringify({ email: email.trim().toLowerCase() });
    const cached = this.peopleCache.get(key);
    if (!cached || cached.expires <= Date.now()) return null;
    return cached.value as z.output<(typeof HyperOutlookValues)['people.lookup']>;
  }
  private start() {
    if (this.stopped) throw new SettingsError('state', 'Outlook connection has stopped.');
    if (process.platform !== 'win32') throw new SettingsError('unsupported', HyperOutlookUnavailable);
    if (this.child) return this.child;
    // With a byte order mark, Windows PowerShell reads the script as UTF-8 whatever the system code page is.
    const script = join(tmpdir(), 'HyperOutlook-' + randomUUID() + '.ps1'); writeFileSync(script, String.fromCharCode(0xfeff) + HyperOutlookScript, 'utf8'); this.scripts.add(script);
    const child = spawn(powerShellExecutable(), ['-NoProfile', '-NonInteractive', '-Sta', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    let buffer = '', stderr = '';
    const failed = (message: string) => { if (this.child === child) { this.child = null; this.failPending(new HyperOutlookLost(message)); child.kill(); this.reportAvailability(false); } };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (data: string) => {
      if (this.child !== child) return;
      buffer += data;
      if (buffer.length > 32 * 1024 * 1024) { failed('Outlook returned too much data. Refresh to reconnect.'); return; }
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim().replace(/^\uFEFF/, ''); buffer = buffer.slice(newline + 1);
        if (!line) continue;
        try {
          const payload = JSON.parse(line);
          if (this.directoryOnly && Array.isArray(payload?.people)) {
            const progress = HyperOutlookPeopleProgress.parse(payload);
            this.pending.get(progress.id)?.onPeople?.(progress.people);
            continue;
          }
          const reply = HyperOutlookReply.parse(payload), request = this.pending.get(reply.id);
          if (!request) continue;
          if (request.trace) request.trace.replyBytes = line.length;
          if (!reply.ok) {
            this.pending.delete(reply.id); clearTimeout(request.timer);
            // 'unknown': Outlook failed after it began writing (a Save or Send), so the change may have happened.
            request.reject(reply.kind === 'unknown' ? new HyperOutlookLost(reply.message)
              : new SettingsError(reply.kind === 'conflict' ? 'state' : reply.kind, reply.kind === 'conflict' ? 'Changed in Outlook — reloaded' : reply.message));
            if (hyperOutlookDisconnected(reply.message)) { this.reset(reply.message); return; }
          } else {
            const value = HyperOutlookValues[request.op].parse(reply.value);
            this.pending.delete(reply.id); clearTimeout(request.timer); request.resolve(value);
            if (request.op === 'status') {
              const status = value as { available: boolean; reason?: string };
              this.reportAvailability(status.available);
              if (!status.available && hyperOutlookDisconnected(status.reason ?? '')) { this.reset(status.reason!); return; }
            }
          }
        } catch { failed('Outlook returned an invalid response. Refresh to reconnect.'); return; }
        this.pump();
      }
    });
    child.stderr.on('data', (data: string) => { stderr = (stderr + stripClixml(data)).slice(-2048); });
    child.stdin.on('error', () => failed('Outlook connection closed. Refresh to reconnect.'));
    child.on('error', () => failed(HyperOutlookUnavailable));
    child.on('close', () => {
      try { unlinkSync(script); this.scripts.delete(script); } catch {}
      failed(`${HyperOutlookUnavailable}${stderr.trim() ? ' The Outlook host exited unexpectedly.' : ''}`);
    });
    return child;
  }
  request<K extends HyperOutlookOp>(
    op: K, args: z.input<(typeof HyperOutlookArgs)[K]>, beforeDispatch?: () => void, peopleRead?: HyperPeopleReadOptions,
  ): Promise<z.output<(typeof HyperOutlookValues)[K]>> {
    if (op === 'people.searchBatch' && !this.directoryOnly && !this.stopped) {
      // A stalled directory read can be canceled without interrupting calendar or mail operations.
      this.directoryHost ??= new HyperOutlookBridge(true);
      const options = peopleRead && {
        ...peopleRead,
        onPeople: (people: HyperAssistantPerson[]) => {
          for (const person of people) this.cachePeople('people.lookup:' + JSON.stringify({ email: person.email }).toLowerCase(), person);
          peopleRead.onPeople(people);
        },
      };
      return this.directoryHost.request(op, args, beforeDispatch, options);
    }
    return new Promise((resolve, reject) => {
      const valid = HyperOutlookArgs[op].safeParse(args);
      if (!valid.success) { reject(new SettingsError('format', valid.error.issues[0]?.message ?? 'Invalid Outlook request.')); return; }
      if (this.stopped) { reject(new SettingsError('state', 'Outlook connection has stopped.')); return; }
      if (process.platform !== 'win32') { reject(new SettingsError('unsupported', HyperOutlookUnavailable)); return; }
      if (this.running === false && !op.startsWith('people.')) { reject(new SettingsError('state', HyperOutlookClosed)); return; }
      if (peopleRead?.signal.aborted) { reject(new SettingsError('state', 'Directory search timed out.')); return; }
      // Batch results are cached by the resolver. A budget-expired reply must not become a cached miss.
      const key = op.startsWith('people.') && op !== 'people.searchBatch' ? op + ':' + JSON.stringify(valid.data).toLowerCase() : '';
      const cached = this.peopleCache.get(key);
      if (cached && cached.expires > Date.now()) { this.peopleCache.delete(key); this.peopleCache.set(key, cached); resolve(cached.value as z.output<(typeof HyperOutlookValues)[K]>); return; }
      if (key) {
        const done = resolve;
        resolve = value => {
          this.cachePeople(key, value);
          if (Array.isArray(value)) for (const person of value) this.cachePeople('people.lookup:' + JSON.stringify({ email: person.email }).toLowerCase(), person);
          done(value);
        };
      }
      const queued: HyperOutlookQueued = { op, beforeDispatch, args: hyperOutlookWire(op, valid.data) ?? {}, resolve, reject, peopleRead,
        background: hyperOutlookIsBackground(), queuedAt: Date.now() };
      if (peopleRead) {
        const { signal } = peopleRead;
        const abort = () => {
          const index = this.queue.indexOf(queued);
          if (index >= 0) {
            this.queue.splice(index, 1);
            this.signalUrgent();
            queued.reject(new SettingsError('state', 'Directory search timed out.'));
          }
        };
        signal.addEventListener('abort', abort, { once: true });
        queued.resolve = value => { signal.removeEventListener('abort', abort); resolve(value); };
        queued.reject = error => { signal.removeEventListener('abort', abort); reject(error); };
      }
      if (this.trace.enabled) {
        const trace: HyperOutlookTraceEntry = queued.trace = { op, caller: this.trace.caller(), queued: Date.now(), background: queued.background };
        const { resolve: traced, reject: failed } = queued;
        queued.resolve = value => { this.trace.record(trace, 'ok'); traced(value); };
        queued.reject = error => { this.trace.record(trace, trace.sent === undefined ? 'skipped' : 'error', error.message); failed(error); };
      }
      this.queue.push(queued);
      this.pump();
    });
  }
  /**
   * The owner's own requests go first, oldest first. Background work runs after them and waits while the owner is busy in
   * Outlook: held background work is checked again every second (and runs anyway after HyperOutlookBackgroundWaitMs).
   */
  private next(): HyperOutlookQueued | undefined {
    const index = this.queue.findIndex(request => !request.background);
    if (index >= 0) return this.queue.splice(index, 1)[0];
    const head = this.queue[0];
    if (!head || Date.now() - head.queuedAt >= HyperOutlookBackgroundWaitMs || !this.outlookBusy()) return this.queue.shift();
    if (!this.recheck) {
      this.recheck = setTimeout(() => { this.recheck = null; this.pump(); }, 1000);
      this.recheck.unref?.();
    }
    return undefined;
  }
  /**
   * The host, timers and listeners started here belong to no caller: a background caller's context must not mark the
   * host's own callbacks (replies, availability reports and the requests those start) as background work.
   */
  private pump() { hyperOutlookForeground(() => { this.dispatch(); this.signalUrgent(); }); }
  /** Tells a running background request (Hyper-Yield) that one of the owner's requests waits behind it: it stops pausing. */
  private signalUrgent() {
    const urgent = !this.stopped && this.queue.some(request => !request.background);
    if (urgent === this.urgent) return;
    this.urgent = urgent;
    try { if (urgent) writeFileSync(this.urgentFile, ''); else unlinkSync(this.urgentFile); } catch { /* The request only keeps pausing. */ }
  }
  /**
   * The host runs one request at a time, so requests are sent one at a time too: a request's timeout starts when it is
   * sent, and a short request waiting behind a long one (an online meeting) can never time out the long one.
   */
  private dispatch() {
    if (this.pending.size || !this.queue.length) return;
    let next: HyperOutlookQueued | undefined;
    while ((next = this.next())) {
      try {
        next.beforeDispatch?.();
        if (next.op === 'people.searchBatch' && next.peopleRead?.budgetAtDispatch) {
          next.args = { ...(next.args as object), budgetMs: next.peopleRead.budgetAtDispatch() };
        }
        break;
      } catch (error) { next.reject(error as Error); }
    }
    if (!next) return;
    let child: ChildProcessWithoutNullStreams;
    try { child = this.start(); } catch (error) { next.reject(error as Error); this.pump(); return; }
    const id = randomUUID();
    const timer = setTimeout(() => {
      if (this.child === child) this.child = null;
      this.failPending(new HyperOutlookLost('Outlook timed out. Refresh to check whether the change completed before retrying.')); child.kill(); this.reportAvailability(false);
    }, (HyperOutlookSlow.has(next.op) ? 60000 : 30000) + (next.background ? HyperOutlookPauseMaxMs : 0));
    const { resolve, reject, peopleRead } = next;
    const abort = () => {
      this.pending.delete(id);
      clearTimeout(timer);
      if (this.child === child) this.child = null;
      child.kill();
      done(reject)(new SettingsError('state', 'Directory search timed out.'));
      // Let expired callers return their partial results before starting a replacement PowerShell host.
      setImmediate(() => this.pump());
    };
    const done = <T>(finish: (value: T) => void) => (value: T) => {
      peopleRead?.signal.removeEventListener('abort', abort);
      finish(value);
    };
    peopleRead?.signal.addEventListener('abort', abort, { once: true });
    this.pending.set(id, { op: next.op, resolve: done(resolve), reject: done(reject), timer, onPeople: peopleRead?.onPeople, trace: next.trace });
    // A background request tells the host to pause now and then during long scans (Hyper-Yield), for at most pauseMs in
    // all, and until the urgent file appears.
    const line = JSON.stringify({ id, op: next.op, args: next.args,
      ...(next.background && { background: true, pauseMs: HyperOutlookPauseMaxMs, urgent: this.urgentFile }) }) + '\n';
    if (next.trace) { next.trace.sent = Date.now(); next.trace.argBytes = line.length; }
    try { child.stdin.write(line); }
    catch { if (this.child === child) this.child = null; this.failPending(new HyperOutlookLost('Outlook connection closed. Refresh to reconnect.')); child.kill(); this.reportAvailability(false); }
  }
  /** The request in Outlook may have run (outcome unknown); queued requests never reached it. */
  private failPending(error: Error) {
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error); }
    this.pending.clear();
    const queued = this.queue.splice(0);
    for (const request of queued) request.reject(new SettingsError('state', `${error.message} This request was not sent to Outlook.`));
    this.signalUrgent();
  }
  stop() { if (this.recheck) clearTimeout(this.recheck); this.recheck = null; this.directoryHost?.stop(); this.peopleCache.clear(); for (const script of this.scripts) { try { unlinkSync(script); } catch {} } this.scripts.clear(); this.stopped = true; const child = this.child; this.child = null; this.failPending(new HyperOutlookLost('Outlook connection has stopped.')); child?.kill(); }
}
