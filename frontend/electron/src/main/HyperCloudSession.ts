import { fromBinary } from '@bufbuild/protobuf';
import { RepeatedUserWorkspacePBSchema, UserProfilePBSchema } from '@shared/protobuf/hyper-user/user_profile_pb';
import { AuthTypePB } from '@shared/protobuf/hyper-user/workspace_pb';
import { HyperCloudId } from '@shared/HyperCloud';
import type { HyperCloudWorkspace } from '@shared/HyperCloud';

type CoreRequest = (event: string, payload: Uint8Array) => Promise<{ status: number; payload: Uint8Array }>;

export interface HyperCloudSession {
  userId: string;
  accountId: string;
  token: string;
  expiresAt: number;
}

export function hyperCloudOrigin(value: string | null, dev: boolean): string | null {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.username || url.password) return null;
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  return url.protocol === 'https:' || (dev && loopback && url.protocol === 'http:') ? url.origin : null;
}

/** Read the native GoTrue session used by email, Entra and Keycloak. Keep its credentials in main. */
export async function readHyperCloudSession(request: CoreRequest): Promise<HyperCloudSession | null> {
  const reply = await request('GetUserProfile', new Uint8Array());
  if (reply.status !== 0) return null;
  try {
    const profile = fromBinary(UserProfilePBSchema, reply.payload);
    if (!profile.id || profile.userAuthType !== AuthTypePB.Server || !profile.token) return null;
    const { access_token } = JSON.parse(profile.token) as { access_token?: unknown };
    if (typeof access_token !== 'string' || access_token.length > 8192) return null;
    const pieces = access_token.split('.');
    if (pieces.length !== 3) return null;
    const { sub, exp } = JSON.parse(Buffer.from(pieces[1]!, 'base64url').toString('utf8')) as { sub?: unknown; exp?: unknown };
    const user = HyperCloudId.safeParse(sub);
    if (!user.success || typeof exp !== 'number' || exp * 1000 <= Date.now()) return null;
    return { userId: user.data, accountId: profile.id.toString(), token: access_token, expiresAt: exp * 1000 };
  } catch {
    return null;
  }
}

export async function readHyperCloudWorkspaces(request: CoreRequest): Promise<HyperCloudWorkspace[]> {
  const reply = await request('GetAllWorkspace', new Uint8Array());
  if (reply.status !== 0) throw new Error('Could not load workspaces.');
  return fromBinary(RepeatedUserWorkspacePBSchema, reply.payload).items.flatMap(workspace => {
    const id = HyperCloudId.safeParse(workspace.workspaceId);
    return id.success ? [{ id: id.data, name: workspace.name }] : [];
  });
}
