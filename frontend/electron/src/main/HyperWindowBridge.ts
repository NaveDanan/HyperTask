import { randomUUID } from 'node:crypto';
import {
  HYPER_WINDOW_CHANGES, HyperWindowChannel, HyperWindowReplyEnvelopeSchema, HyperWindowRequestSchema, HyperWindowValueSchemas,
  type HyperWindowCancel, type HyperWindowEnvelope, type HyperWindowRefusal, type HyperWindowRequest, type HyperWindowValue,
} from '@shared/HyperWindowBridge';
import type { HyperBotsCoreWindowAccess, HyperBotsCoreWindowExpect } from './HyperBotsCoreHost';
import { HyperBotsToolError } from './HyperBotsRuntime';

// Main side of the window bridge (protocol: src/shared/HyperWindowBridge.ts). One request at a time per call; each has
// a random id, goes only to the main window, and is answered only by that same window's web contents. Each carries a
// guard (account, workspace, window session, expiry); when main stops waiting it also cancels the request, so the
// window never acts on it later. A change whose answer did not arrive has an unknown outcome.

/** The parts of a BrowserWindow's web contents the bridge uses. */
export interface HyperWindowBridgeTarget { id: number; isDestroyed(): boolean; send(channel: string, payload: unknown): void }
/** The parts of ipcMain the bridge uses. */
export interface HyperWindowBridgeIpc {
  handle(channel: string, listener: (event: { sender: { id: number } }, raw: unknown) => unknown): void;
}

const REFUSALS: Record<HyperWindowRefusal, string> = {
  unavailable: 'The HyperTask window is not ready. Open HyperTask and sign in, then try again.',
  missing: 'That tab or theme is no longer there. List again and use a current ID.',
  changed: 'The window changed since approval. List again and request a new approval.',
  unsaved: 'That tab has edits that are not saved yet. The owner must save or close it.',
  pinned: 'Pinned tabs are not closed by a bot. Unpin it first.',
  'last-tab': 'The last open tab cannot be closed.',
  invalid: 'The window rejected the request.',
  stale: 'The window was reloaded, or shows another account or workspace, since this request was approved. Nothing was changed. List again and request a new approval.',
};

export class HyperWindowBridge implements HyperBotsCoreWindowAccess {
  private readonly pending = new Map<string, { target: number; resolve(value: unknown): void }>();

  constructor(private readonly window: () => HyperWindowBridgeTarget | null, ipc: HyperWindowBridgeIpc, private readonly timeoutMs = 8_000,
    private readonly now: () => number = Date.now) {
    ipc.handle(HyperWindowChannel.Reply, (event, raw) => {
      const parsed = HyperWindowReplyEnvelopeSchema.safeParse(raw);
      if (!parsed.success) return;
      const entry = this.pending.get(parsed.data.requestId);
      // Only the window that was asked may answer, and only once.
      if (!entry || entry.target !== event.sender.id) return;
      this.pending.delete(parsed.data.requestId);
      entry.resolve(parsed.data.reply);
    });
  }

  async request<T extends HyperWindowRequest>(request: T, signal: AbortSignal, expect: HyperBotsCoreWindowExpect): Promise<{ workspaceId: string; sessionId: string; value: HyperWindowValue<T['type']> }> {
    const checked = HyperWindowRequestSchema.parse(request);
    if (signal.aborted) throw new HyperBotsToolError('refused', 'The request was cancelled.');
    const target = this.window();
    if (!target || target.isDestroyed()) throw new HyperBotsToolError('refused', REFUSALS.unavailable);
    const requestId = randomUUID();
    const change = HYPER_WINDOW_CHANGES.has(checked.type);
    // The window acts only before main stops waiting (and only for this account, workspace and window session).
    const envelope: HyperWindowEnvelope = { requestId, request: checked, guard: { ...expect, expiresAt: this.now() + this.timeoutMs } };
    const reply = await new Promise<unknown>((resolve, reject) => {
      let sent = false;
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); this.pending.delete(requestId); };
      // Main stops waiting: the window must not act on the request any more, and a sent change may have happened.
      const giveUp = (refusal: string, unknown: string) => {
        done();
        if (!sent) return reject(new HyperBotsToolError('refused', refusal));
        try { if (!target.isDestroyed()) target.send(HyperWindowChannel.Request, { requestId, cancel: true } satisfies HyperWindowCancel); } catch { /* the window is gone */ }
        reject(change ? new HyperBotsToolError('transport', unknown) : new HyperBotsToolError('refused', refusal));
      };
      const timer = setTimeout(() => giveUp(REFUSALS.unavailable,
        'The HyperTask window did not confirm in time, so the change may or may not have been made. List again to check before trying again.'), this.timeoutMs);
      const abort = () => giveUp('The request was cancelled.', 'The request was cancelled while the window was making the change; it may or may not have been made. List again to check.');
      signal.addEventListener('abort', abort, { once: true });
      this.pending.set(requestId, { target: target.id, resolve: value => { done(); resolve(value); } });
      try { target.send(HyperWindowChannel.Request, envelope); sent = true; }
      catch { done(); reject(new HyperBotsToolError('refused', REFUSALS.unavailable)); }
    });
    const answer = reply as { ok: boolean; workspaceId: string; sessionId: string; value?: unknown; code?: HyperWindowRefusal };
    if (answer.workspaceId !== expect.workspaceId) {
      throw new HyperBotsToolError('refused', 'The HyperTask window shows another workspace. Start another request in the current workspace.');
    }
    if (!answer.ok) throw new HyperBotsToolError('refused', REFUSALS[answer.code ?? 'invalid']);
    const value = HyperWindowValueSchemas[checked.type].safeParse(answer.value);
    if (!value.success) throw new HyperBotsToolError(change ? 'transport' : 'refused', change ? 'The window answered in a form that could not be read; the change may have been made. List again to check.' : REFUSALS.invalid);
    return { workspaceId: answer.workspaceId, sessionId: answer.sessionId, value: value.data as HyperWindowValue<T['type']> };
  }
}
