import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs';

/**
 * Opt-in diagnostics for Outlook load: with HYPERTASK_OUTLOOK_TRACE=<file>, every bridge request appends one JSON line
 * (operation, queue wait, time in Outlook, request and reply sizes, the calling functions). Off by default. The file is
 * rotated once it reaches HyperOutlookTraceMaxBytes.
 */
export const HyperOutlookTraceMaxBytes = 5 * 1024 * 1024;
export interface HyperOutlookTraceEntry {
  op: string;
  caller: string;
  queued: number;
  background?: boolean;
  sent?: number;
  argBytes?: number;
  replyBytes?: number;
}
export class HyperOutlookTrace {
  /** Bytes in the trace file; undefined until the first record reads its size. */
  private size?: number;
  constructor(private readonly file = process.env.HYPERTASK_OUTLOOK_TRACE ?? '', private readonly maxBytes = HyperOutlookTraceMaxBytes) {}
  get enabled() { return !!this.file; }
  /** The first application frames that led to the request, outside the bridge itself. */
  caller(): string {
    const frames = (new Error().stack ?? '').split('\n').slice(1)
      .map(line => /^\s*at (?:async )?(?:new )?([^\s(]+)/.exec(line)?.[1] ?? '')
      .filter(name => name && !/^(?:HyperOutlookBridge\.|HyperOutlookTrace\.|Promise|new|<anonymous>$|[A-Za-z]:\\|file:)/.test(name));
    return frames.slice(0, 3).join(' < ');
  }
  record(entry: HyperOutlookTraceEntry, outcome: 'ok' | 'error' | 'skipped', error?: string) {
    if (!this.file) return;
    const end = Date.now();
    const line = { at: new Date(entry.sent ?? end).toISOString(), op: entry.op, outcome, waitMs: (entry.sent ?? end) - entry.queued,
      ms: entry.sent === undefined ? 0 : end - entry.sent, argBytes: entry.argBytes ?? 0, replyBytes: entry.replyBytes ?? 0, caller: entry.caller,
      ...(entry.background && { background: true }), ...(error && { error: error.slice(0, 200) }) };
    try {
      const text = JSON.stringify(line) + '\n';
      this.size ??= existsSync(this.file) ? statSync(this.file).size : 0;
      // A full file becomes <file>.old (replacing an older one), so a forgotten trace stays within twice the limit.
      const bytes = Buffer.byteLength(text);
      if (this.size + bytes > this.maxBytes) { renameSync(this.file, this.file + '.old'); this.size = 0; }
      appendFileSync(this.file, text); this.size += bytes;
    } catch { /* Diagnostics never fail a request. */ }
  }
}
