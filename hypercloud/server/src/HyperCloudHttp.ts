import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Pool } from 'pg';
import { z } from 'zod';
import { HyperCloudFault, HyperCloudMissing, HyperCloudUnauthorized, verifyHyperCloudToken } from './HyperCloudAuth.js';
import type { HyperCloudMembership } from './HyperCloudAuth.js';
import { logHyperCloud } from './HyperCloudConfig.js';
import { HyperCloudRest as R } from './HyperCloudProtocol.js';
import type { HyperCloudRooms } from './HyperCloudRooms.js';
import type { HyperCloudSchedules } from './HyperCloudSchedules.js';
import type { HyperCloudReminders } from './HyperCloudReminders.js';
import type { HyperCloudProjects } from './HyperCloudProjects.js';
import { hyperCloudReminderChange, postgresText } from './HyperCloudReminderProtocol.js';
import { HyperCloudId } from './HyperCloudProtocol.js';

export const maxHyperCloudBody = 73_728;
export const hyperCloudApi = '/hypercloud/api/v1';
export const hyperCloudWs = '/hypercloud/ws';

export class HyperCloudRateLimit {
  private readonly users = new Map<string, { startedAt: number; count: number }>();

  constructor(private readonly max: number) {}

  check(userId: string) {
    const now = Date.now();
    const window = this.users.get(userId);
    if (window && now - window.startedAt < 60_000) {
      if (++window.count > this.max) throw new HyperCloudFault(429, 'rate_limited');
      return;
    }
    this.users.delete(userId);
    if (this.users.size >= 5000) this.users.delete(this.users.keys().next().value!);
    this.users.set(userId, { startedAt: now, count: 1 });
  }
}

export function asHyperCloudFault(error: unknown, event: string) {
  if (error instanceof HyperCloudFault) return error;
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' &&
    /^[0-9A-Z_]{1,24}$/.test(error.code) ? error.code : 'unknown';
  logHyperCloud('error', event, { code });
  return new HyperCloudFault(500, 'internal_error');
}

export function parseHyperCloudInput<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new HyperCloudFault(400, 'invalid_input');
  return parsed.data;
}

async function body<T extends z.ZodType>(req: IncomingMessage, schema: T) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HyperCloudFault(415, 'json_required');
  }
  if (Number(req.headers['content-length']) > maxHyperCloudBody) throw new HyperCloudFault(413, 'body_too_large');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxHyperCloudBody) throw new HyperCloudFault(413, 'body_too_large');
    chunks.push(chunk);
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new HyperCloudFault(400, 'invalid_json');
  }
  return parseHyperCloudInput(schema, json);
}

function respond(res: ServerResponse, status: number, payload?: unknown) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (payload === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(payload));
}

interface HttpServices {
  pool: Pool;
  jwtSecret: string;
  membership: HyperCloudMembership;
  rate: HyperCloudRateLimit;
  rooms: HyperCloudRooms;
  schedules: HyperCloudSchedules;
  reminders: HyperCloudReminders;
  projects?: HyperCloudProjects;
}

export function hyperCloudHttp(services: HttpServices) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const method = req.method;
      if (method === 'GET' && url.pathname === '/hypercloud/health') {
        return respond(res, 200, { status: 'ok' });
      }
      if (method === 'GET' && url.pathname === '/hypercloud/ready') {
        try {
          await services.pool.query('SELECT 1 FROM hypercloud.migrations LIMIT 1');
          return respond(res, 200, { status: 'ready' });
        } catch {
          return respond(res, 503, { error: 'database_unavailable' });
        }
      }
      const bearer = /^Bearer ([^ ]+)$/i.exec(req.headers.authorization ?? '');
      if (!bearer) throw HyperCloudUnauthorized();
      const identity = verifyHyperCloudToken(bearer[1], services.jwtSecret);
      services.rate.check(identity.userId);
      const root = hyperCloudApi + '/workspaces/';
      if (!url.pathname.startsWith(root)) throw HyperCloudMissing();
      const [workspaceId, resource, id, action, itemId, subAction, ...rest] = url.pathname.slice(root.length).split('/');
      if (rest.length || (
        resource !== 'rooms' && resource !== 'schedules' && resource !== 'members' &&
        resource !== 'reminders' && resource !== 'contacts' && resource !== 'projects'
      )) throw HyperCloudMissing();
      const actor = { ...parseHyperCloudInput(R.workspaceParams, { workspaceId }), userId: identity.userId };
      await services.membership.require(identity, actor.workspaceId, method !== 'GET');

      if (resource === 'reminders') {
        if (action !== undefined || subAction !== undefined) throw HyperCloudMissing();
        if (id === undefined && method === 'GET') return respond(res, 200, await services.reminders.list(actor));
        if (id !== undefined && method === 'PUT') {
          const reminderId = parseHyperCloudInput(HyperCloudId, id);
          const change = await body(req, hyperCloudReminderChange);
          if (change.id !== reminderId) throw new HyperCloudFault(400, 'invalid_input');
          return respond(res, 200, await services.reminders.write(actor, change));
        }
        throw HyperCloudMissing();
      }
      if (resource === 'members') {
        if (id === undefined && method === 'GET') return respond(res, 200, await services.rooms.members(actor.workspaceId, actor.userId));
        throw HyperCloudMissing();
      }
      if (resource === 'contacts') {
        if (!services.projects || action !== undefined || subAction !== undefined) throw HyperCloudMissing();
        if (id === undefined && method === 'GET') {
          const query = parseHyperCloudInput(
            z.string().trim().max(120).refine(postgresText).optional(),
            url.searchParams.get('query') ?? undefined,
          );
          return respond(res, 200, await services.projects.listContacts(actor, query || undefined));
        }
        if (id === undefined && method === 'POST') {
          return respond(res, 201, await services.projects.createContact(actor, await body(req, R.createContact)));
        }
        const key = { userId: actor.userId, ...parseHyperCloudInput(R.contactParams, { workspaceId, contactId: id }) };
        if (method === 'PATCH') {
          return respond(res, 200, await services.projects.updateContact(key, await body(req, R.updateContact)));
        }
        if (method === 'DELETE') {
          await services.projects.deleteContact(key);
          return respond(res, 204);
        }
        throw HyperCloudMissing();
      }
      if (resource === 'projects') {
        if (!services.projects || subAction !== undefined) throw HyperCloudMissing();
        if (id === undefined && method === 'GET') return respond(res, 200, await services.projects.listProjects(actor));
        const project = parseHyperCloudInput(R.projectParams, { workspaceId, projectId: id });
        const key = {
          userId: actor.userId, ...project,
          hasProjectPath: (uid?: string) => services.membership.hasProjectPath(identity, project.workspaceId, project.projectId, uid),
          sharedProjectEmails: (access?: 'read' | 'full') => services.membership.sharedProjectEmails(identity, project.workspaceId, project.projectId, access),
        };
        if (action === undefined && method === 'GET') {
          return respond(res, 200, await services.projects.getProject(key));
        }
        if (action === undefined && method === 'PATCH') {
          return respond(res, 200, await services.projects.updateProject(key, await body(req, R.updateProject)));
        }
        if (action === 'ensure' && itemId === undefined && method === 'POST') {
          return respond(res, 200, await services.projects.ensureProject(key, await body(req, R.ensureProject)));
        }
        if (action === 'reconcile' && itemId === undefined && method === 'POST') {
          return respond(res, 200, await services.projects.reconcileProject(key));
        }
        if (action === 'contacts' && itemId === undefined && method === 'GET') {
          return respond(res, 200, await services.projects.listProjectContacts(key));
        }
        if (action === 'contacts' && itemId === undefined && method === 'POST') {
          return respond(res, 200, await services.projects.addProjectContact(key, await body(req, R.addProjectContact)));
        }
        if (action === 'contacts' && itemId !== undefined && method === 'PATCH') {
          const params = { ...key, ...parseHyperCloudInput(R.projectContactParams, { ...project, contactId: itemId }) };
          return respond(res, 200, await services.projects.updateProjectContact(params, await body(req, R.updateProjectContact)));
        }
        if (action === 'contacts' && itemId !== undefined && method === 'DELETE') {
          const params = { ...key, ...parseHyperCloudInput(R.projectContactParams, { ...project, contactId: itemId }) };
          await services.projects.removeProjectContact(params);
          return respond(res, 204);
        }
        if (action === 'kanban-sync' && itemId === undefined && method === 'POST') {
          return respond(res, 200, await services.projects.kanbanSync(key, await body(req, R.kanbanSync)));
        }
        throw HyperCloudMissing();
      }
      if (resource === 'rooms') {
        if (id === undefined && method === 'GET') return respond(res, 200, await services.rooms.list(actor.workspaceId, actor.userId));
        if (id === undefined && method === 'POST') {
          const input = await body(req, R.createRoom);
          return respond(res, 201, await services.rooms.create(actor.workspaceId, actor.userId, input.name));
        }
        const key = { userId: actor.userId, ...parseHyperCloudInput(R.roomParams, { workspaceId, roomId: id }) };
        if (action === 'messages' && itemId !== undefined && subAction === 'reactions' && method === 'POST') {
          const params = parseHyperCloudInput(R.reactionParams, { ...key, seq: itemId });
          const input = await body(req, R.toggleReaction);
          return respond(res, 200, await services.rooms.toggleReaction(key, params.seq, input.emoji));
        }
        if (subAction !== undefined) throw HyperCloudMissing();
        if (action === undefined && method === 'GET') return respond(res, 200, await services.rooms.detail(key));
        if (action === 'messages' && itemId === undefined && method === 'GET') {
          const query = parseHyperCloudInput(R.history, Object.fromEntries(url.searchParams));
          return respond(res, 200, await services.rooms.history(key, query));
        }
        if (action === 'messages' && itemId === undefined && method === 'POST') {
          return respond(res, 200, await services.rooms.post(key, await body(req, R.sendMessage)));
        }
        if (action === 'runs' && itemId === undefined && method === 'GET') return respond(res, 200, await services.rooms.recentRuns(key));
        if (action === 'participants' && itemId === undefined && method === 'POST') {
          const input = await body(req, R.addParticipant);
          return respond(res, 200, await services.rooms.grant(key, input.userId));
        }
        if (action === 'participants' && itemId !== undefined && method === 'DELETE') {
          const input = parseHyperCloudInput(R.participantParams, { ...key, userId: itemId });
          await services.rooms.remove(key, input.userId);
          return respond(res, 204);
        }
        if (action === 'bots' && itemId === undefined && method === 'POST') {
          return respond(res, 200, await services.rooms.contribute(key, await body(req, R.contribute)));
        }
        if (action === 'bots' && itemId !== undefined && method === 'DELETE') {
          const input = parseHyperCloudInput(R.contributionParams, { ...key, contributionId: itemId });
          await services.rooms.revoke(key, input.contributionId);
          return respond(res, 204);
        }
      } else {
        if (subAction !== undefined) throw HyperCloudMissing();
        if (id === undefined && method === 'GET') return respond(res, 200, await services.schedules.list(actor));
        if (id === undefined && method === 'POST') {
          return respond(res, 201, await services.schedules.create(actor, await body(req, R.createSchedule)));
        }
        const key = { userId: actor.userId, ...parseHyperCloudInput(R.scheduleParams, { workspaceId, scheduleId: id }) };
        if (action === undefined && method === 'PATCH') {
          return respond(res, 200, await services.schedules.update(key, await body(req, R.updateSchedule)));
        }
        if (action === undefined && method === 'DELETE') {
          await services.schedules.remove(key);
          return respond(res, 204);
        }
        if (action === 'run-now' && itemId === undefined && method === 'POST') {
          const input = await body(req, R.runNow);
          return respond(res, 200, await services.schedules.runNow(key, input.clientRequestId));
        }
      }
      throw HyperCloudMissing();
    } catch (error) {
      const fault = asHyperCloudFault(error, 'http_request_error');
      if (!req.complete) {
        res.setHeader('Connection', 'close');
      }
      if (!res.destroyed) respond(res, fault.status, { error: fault.code });
    }
  };
}
