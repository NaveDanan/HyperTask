import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { HyperCloudId } from './HyperCloudProtocol.js';

export class HyperCloudFault extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

export const HyperCloudMissing = () => new HyperCloudFault(404, 'not_found');
export const HyperCloudDenied = () => new HyperCloudFault(403, 'workspace_access_denied');
export const HyperCloudConflict = (code: string) => new HyperCloudFault(409, code);
export const HyperCloudUnauthorized = () => new HyperCloudFault(401, 'unauthorized');
const clockSkewSeconds = 5;
const jwtHeader = z.object({ alg: z.literal('HS256') });
const jwtClaims = z.object({
  sub: HyperCloudId, aud: z.literal('authenticated'), exp: z.number().int().positive().max(253402300799),
  nbf: z.number().int().optional(),
});
const workspaceList = z.object({ code: z.literal(0), data: z.array(z.object({ workspace_id: HyperCloudId })) });

const sectionUsers = z.record(z.string(), z.array(z.object({ id: z.string() })));
const workspaceFolder = z.object({
  meta: z.object({ current_workspace: HyperCloudId }),
  section: z.object({ private: sectionUsers, trash: sectionUsers }),
  views: z.record(z.string(), z.unknown()),
  relation: z.record(z.string(), z.unknown()),
});
const folderView = z.object({ id: HyperCloudId, bid: HyperCloudId, extra: z.string().nullish() });
const children = z.array(z.object({ id: z.string() }));
const sharedView = z.object({
  code: z.literal(0),
  data: z.object({
    view_id: HyperCloudId,
    shared_with: z.array(z.object({ email: z.string(), access_level: z.literal([10, 20, 30, 50]) })),
  }),
});

// A page-view read by ID doesn't prove visibility. AppFlowy's folder collab
// also records ordinary private roots which aren't marked as private spaces.
function hasProjectPath(data: unknown, workspaceId: string, projectId: string, privateOwnerUid?: string): boolean {
  const { data: { collab: { folder } } } = z.object({
    code: z.literal(0), data: z.object({ collab: z.object({ folder: workspaceFolder }) }),
  }).parse(data);
  if (folder.meta.current_workspace !== workspaceId || projectId === workspaceId) return false;
  const excluded = new Set<string>();
  const ownPrivate = new Set<string>();
  for (const [uid, entries] of Object.entries(folder.section.private)) {
    const target = uid === privateOwnerUid ? ownPrivate : excluded;
    for (const item of entries) target.add(item.id.toLowerCase());
  }
  for (const entries of Object.values(folder.section.trash)) {
    for (const item of entries) excluded.add(item.id.toLowerCase());
  }
  for (let id = projectId; id !== workspaceId;) {
    if (excluded.has(id)) return false;
    excluded.add(id); // Reject cycles too.
    const view = folderView.parse(folder.views[id]);
    if (view.id !== id || !children.parse(folder.relation[view.bid]).some(child => child.id === id)) return false;
    if (view.extra) {
      const extra = JSON.parse(view.extra);
      if (extra.is_space && extra.space_permission !== 0 &&
          !(extra.space_permission === 1 && ownPrivate.has(id))) return false;
    }
    id = view.bid;
  }
  return true;
}

export interface HyperCloudIdentity {
  userId: string;
  token: string;
  expiresAt: number;
}

export function verifyHyperCloudToken(token: string, secret: string, now = Date.now()): HyperCloudIdentity {
  if (token.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    throw HyperCloudUnauthorized();
  }
  const [header, payload, signature] = token.split('.');
  const actual = Buffer.from(signature, 'base64url');
  const expected = createHmac('sha256', secret).update(header + '.' + payload).digest();
  if (actual.length !== expected.length || signature !== actual.toString('base64url') || !timingSafeEqual(actual, expected)) {
    throw HyperCloudUnauthorized();
  }
  try {
    jwtHeader.parse(JSON.parse(Buffer.from(header, 'base64url').toString('utf8')));
    const claims = jwtClaims.parse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
    if (claims.exp + clockSkewSeconds <= now / 1000 ||
        (claims.nbf !== undefined && claims.nbf - clockSkewSeconds > now / 1000)) {
      throw HyperCloudUnauthorized();
    }
    return { userId: claims.sub, token, expiresAt: claims.exp * 1000 };
  } catch {
    throw HyperCloudUnauthorized();
  }
}

export class HyperCloudMembership {
  private readonly cache = new Map<string, { expiresAt: number; workspaces: Set<string> }>();

  constructor(private readonly cloudUrl: string, private readonly ttlMs: number) {}

  private async readProjectData(identity: HyperCloudIdentity, path: string): Promise<unknown> {
    const response = await fetch(new URL(path, this.cloudUrl), {
      headers: { authorization: `Bearer ${identity.token}` },
      signal: AbortSignal.timeout(3500), redirect: 'error',
    });
    return response.ok ? response.json() : null;
  }

  async sharedProjectEmails(identity: HyperCloudIdentity, workspaceId: string, projectId: string, access: 'read' | 'full' = 'read'): Promise<Set<string>> {
    try {
      const path = `/api/sharing/workspace/${workspaceId}/view/${projectId}`;
      const { data } = sharedView.parse(await this.readProjectData(identity, path));
      if (data.view_id === projectId) return new Set(data.shared_with
        .filter(user => access === 'read' || user.access_level === 50)
        .map(user => user.email.trim().toLowerCase()));
    } catch {
      // The bundled server does not support explicit page shares.
    }
    return new Set();
  }

  async hasProjectPath(identity: HyperCloudIdentity, workspaceId: string, projectId: string, privateOwnerUid?: string): Promise<boolean> {
    try {
      // CollabType::Folder = 3. Read the live folder with the caller's credentials.
      const path = `/api/workspace/v1/${workspaceId}/collab/${workspaceId}/json?collab_type=3`;
      return hasProjectPath(await this.readProjectData(identity, path), workspaceId, projectId, privateOwnerUid);
    } catch {
      // A missing, unreadable or incomplete folder leaves the contact pending.
      return false;
    }
  }

  async require(identity: HyperCloudIdentity, workspaceId: string, fresh: boolean): Promise<void> {
    const cached = this.cache.get(identity.userId);
    if (!fresh && cached && cached.expiresAt > Date.now()) {
      if (!cached.workspaces.has(workspaceId)) throw HyperCloudDenied();
      return;
    }
    let response: Response;
    let payload: unknown;
    try {
      response = await fetch(new URL('/api/workspace', this.cloudUrl), {
        headers: { authorization: `Bearer ${identity.token}` },
        signal: AbortSignal.timeout(3500),
        redirect: 'error',
      });
      if ([401, 403, 404].includes(response.status)) {
        this.cache.delete(identity.userId);
        throw HyperCloudDenied();
      }
      if (!response.ok) throw new Error('Cloud status');
      payload = await response.json();
    } catch (error) {
      if (error instanceof HyperCloudFault) throw error;
      throw new HyperCloudFault(503, 'workspace_authority_unavailable');
    }
    const result = workspaceList.safeParse(payload);
    if (!result.success) throw new HyperCloudFault(503, 'workspace_authority_unavailable');
    const workspaces = new Set(result.data.data.map(item => item.workspace_id));
    this.cache.delete(identity.userId);
    if (this.cache.size >= 2000) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(identity.userId, { expiresAt: Date.now() + this.ttlMs, workspaces });
    if (!workspaces.has(workspaceId)) throw HyperCloudDenied();
  }
}
