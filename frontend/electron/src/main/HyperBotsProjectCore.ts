import { create, fromBinary, toBinary, type DescMessage, type MessageInitShape, type MessageShape } from '@bufbuild/protobuf';
import { ErrorCode } from '@shared/protobuf/hyper-error/code_pb';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { WorkspaceLatestPBSchema } from '@shared/protobuf/hyper-folder/workspace_pb';
import { hyperBotsReadIdentity } from './HyperBotsHub';
import { HyperBotsToolError } from './HyperBotsRuntime';
import { Status } from './core/protocol';
import type { CoreReply } from './core/process';

export type HyperBotsProjectRequest = (event: string, payload: Uint8Array) => Promise<CoreReply>;

// Only explicit client or authorization errors establish that a mutation was refused.
const refusals: Partial<Record<ErrorCode, string>> = {
  [ErrorCode.UserUnauthorized]: 'HyperCloud did not authorize this request. Sign in again.',
  [ErrorCode.NotEnoughPermissions]: 'Your HyperTask account does not have permission for this action.',
  [ErrorCode.RecordNotFound]: 'HyperTask could not find the requested item.',
  [ErrorCode.RecordAlreadyExists]: 'The requested item already exists in HyperTask.',
  [ErrorCode.InvalidParams]: 'HyperTask rejected the supplied parameters.',
  [ErrorCode.InvalidRequest]: 'HyperTask rejected the request.',
  [ErrorCode.ViewNameTooLong]: 'The view name is too long.',
  [ErrorCode.ViewNameInvalid]: 'The view name is invalid.',
  [ErrorCode.ViewIdIsInvalid]: 'The view ID is invalid.',
  [ErrorCode.ViewDataInvalid]: 'The view data is invalid.',
  [ErrorCode.EmailIsEmpty]: 'An email address is required.',
  [ErrorCode.EmailFormatInvalid]: 'HyperCloud rejected the email address format.',
  [ErrorCode.InvalidGuest]: 'HyperCloud rejected the recipient’s guest access.',
  [ErrorCode.WorkspaceMemberLimitExceeded]: 'The HyperCloud workspace reached its member limit.',
  [ErrorCode.FreePlanGuestLimitExceeded]: 'The HyperCloud workspace reached its guest limit.',
  [ErrorCode.PaidPlanGuestLimitExceeded]: 'The HyperCloud workspace reached its guest limit.',
};

/** Uses the same events and protobufs as the database views, with the bot's account and workspace pinned. */
export class HyperBotsProjectCore {
  constructor(private readonly request: HyperBotsProjectRequest, private readonly userKey: string, private readonly signal: AbortSignal) {}

  async scope(expected?: string): Promise<string> {
    this.checkActive();
    const identity = await hyperBotsReadIdentity(this.request).catch(() => {
      throw new HyperBotsToolError('refused', 'HyperTask could not check the signed-in account.');
    });
    if (!identity) throw new HyperBotsToolError('refused', 'HyperTask could not verify an active account. Sign in again.');
    if (identity.key !== this.userKey) throw new HyperBotsToolError('refused', 'The HyperTask account changed. Start another request in the current account.');
    const { workspaceId } = await this.read('GetCurrentWorkspaceSetting', WorkspaceLatestPBSchema);
    if (!workspaceId || (expected !== undefined && expected !== workspaceId)) throw new HyperBotsToolError('refused', 'The HyperTask workspace changed. Start another request in the current workspace.');
    return workspaceId;
  }

  private workspaceId?: string;

  async pin(): Promise<string> {
    this.workspaceId = await this.scope(this.workspaceId);
    return this.workspaceId;
  }

  async read<D extends DescMessage, I extends DescMessage>(event: string, output: D, input?: I, payload?: MessageInitShape<I>): Promise<MessageShape<D>> {
    return fromBinary(output, await this.call(event, input && toBinary(input, create(input, payload))));
  }

  async write<D extends DescMessage, I extends DescMessage>(event: string, output: D, input: I, payload: MessageInitShape<I>): Promise<MessageShape<D>> {
    await this.pin();
    return fromBinary(output, await this.call(event, toBinary(input, create(input, payload)), true));
  }

  async writeVoid<I extends DescMessage>(event: string, input: I, payload: MessageInitShape<I>): Promise<void> {
    await this.pin();
    await this.call(event, toBinary(input, create(input, payload)), true);
  }

  /**
   * A write sent right after a check the caller just made (e.g. that an item is still in the trash): the account and
   * workspace must already be pinned in this call, and nothing is awaited between this call and the event being sent.
   */
  async writeVoidNow<I extends DescMessage>(event: string, input: I, payload: MessageInitShape<I>): Promise<void> {
    if (this.workspaceId === undefined) throw new HyperBotsToolError('refused', 'Check the HyperTask account and workspace before this change.');
    await this.call(event, toBinary(input, create(input, payload)), true);
  }

  /** writeVoidNow for a write that returns a result (e.g. the row or field it created). */
  async writeNow<D extends DescMessage, I extends DescMessage>(event: string, output: D, input: I, payload: MessageInitShape<I>): Promise<MessageShape<D>> {
    if (this.workspaceId === undefined) throw new HyperBotsToolError('refused', 'Check the HyperTask account and workspace before this change.');
    return fromBinary(output, await this.call(event, toBinary(input, create(input, payload)), true));
  }

  private checkActive(): void {
    if (this.signal.aborted) throw new HyperBotsToolError('refused', 'The HyperTask request was cancelled before this step.');
  }

  private async call(event: string, payload = new Uint8Array(), write = false): Promise<Uint8Array> {
    this.checkActive();
    let reply: CoreReply;
    try { reply = await this.request(event, payload); }
    catch { throw new HyperBotsToolError(write ? 'transport' : 'refused', `HyperTask could not return a result for ${event}.`); }
    if (reply.status === Status.Ok) return reply.payload;
    let code: ErrorCode | undefined;
    if (reply.status === Status.Err) {
      try { code = fromBinary(HyperErrorSchema, reply.payload).code; } catch { /* Dispatch failures can contain plain text. */ }
    }
    const refusal = code === undefined ? undefined : refusals[code];
    if (refusal) throw new HyperBotsToolError('refused', refusal);
    const kind = write ? 'transport' : 'refused';
    // Cloud response text can contain request data. Only return messages defined here.
    switch (code) {
      case ErrorCode.NetworkError:
      case ErrorCode.ConnectRefused:
      case ErrorCode.ConnectClose:
      case ErrorCode.ConnectCancel:
        throw new HyperBotsToolError(kind, `HyperTask lost its connection while running ${event}.`);
      case ErrorCode.ConnectTimeout:
      case ErrorCode.RequestTimeout:
      case ErrorCode.ResponseTimeout:
        throw new HyperBotsToolError(kind, `HyperTask timed out waiting for ${event}.`);
      default:
        throw new HyperBotsToolError(kind, write ? `HyperTask could not confirm the result of ${event}.` : `HyperTask could not complete ${event}.`);
    }
  }
}
