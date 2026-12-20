import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import {
  HyperCloudEvent, HyperCloudHistory, HyperCloudPostedMessage, HyperCloudRoomDetail, HyperCloudWsResponse,
} from '../dist/HyperCloudProtocol.js';

const image = process.env.HYPERCLOUD_IMAGE ?? 'hypercloud:1.1.0-20261201.2';
const lock = JSON.parse(await readFile(new URL('../../../hypertask/images.lock.json', import.meta.url), 'utf8'));
const composeFile = fileURLToPath(new URL('./compose.yaml', import.meta.url));
const secret = () => randomBytes(32).toString('hex');

function docker(args, env = process.env) {
  const result = spawnSync('docker', args, { env, encoding: 'utf8', windowsHide: true, timeout: 90_000 });
  if (result.status !== 0) throw new Error(`Docker ${args.slice(0, 2).join(' ')} failed (exit ${result.status ?? 'unavailable'})`);
  return result.stdout.trim();
}

async function until(check, description, timeout = 7000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(80);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + description);
}

async function request(base, path, { method = 'GET', token, data, status = 200 } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(data === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: AbortSignal.timeout(6000),
  });
  const result = response.status === 204 ? undefined : await response.json();
  const route = path.startsWith('/api/user/verify/') ? '/api/user/verify/[redacted]' : path;
  assert.equal(response.status, status, `${method} ${route} returned ${response.status} (code ${result?.code ?? result?.error ?? '-'})`);
  return result;
}

async function waitReady(base, path) {
  await until(async () => {
    try {
      return (await fetch(base + path, { signal: AbortSignal.timeout(1200) })).ok;
    } catch {
      return false;
    }
  }, path, 20_000);
}

async function cloudRequest(base, path, options) {
  const response = await request(base, path, options);
  assert.equal(response.code, 0, 'AppFlowy Cloud declined the request');
  return response.data;
}

async function createUser(auth, cloud, name) {
  const email = name + '@example.invalid';
  const password = secret();
  await request(auth, '/signup', { method: 'POST', data: { email, password } });
  const session = await request(auth, '/token?grant_type=password', { method: 'POST', data: { email, password } });
  const token = session.access_token;
  assert.equal(typeof token, 'string', 'GoTrue did not issue an access token');
  await cloudRequest(cloud, '/api/user/verify/' + encodeURIComponent(token), { token });
  return { email, token, id: session.user.id };
}

class Peer {
  #messages = [];

  constructor(ws) {
    this.ws = ws;
    ws.on('message', raw => this.#messages.push(JSON.parse(raw.toString())));
    ws.on('error', () => {});
  }

  async take(predicate, description, timeout) {
    const message = await until(() => {
      const index = this.#messages.findIndex(predicate);
      if (index >= 0) return this.#messages.splice(index, 1)[0];
      if (this.ws.readyState === WebSocket.CLOSED) throw new Error(`Socket closed while waiting for ${description}`);
    }, description, timeout);
    return HyperCloudWsResponse.parse(message);
  }

  event(type, predicate = () => true, timeout) {
    return this.take(message => message.type === type && predicate(message), type, timeout).then(value => HyperCloudEvent.parse(value));
  }

  async ask(type, fields, responseType, error) {
    const requestId = randomUUID();
    this.ws.send(JSON.stringify({ type, requestId, ...fields }));
    const response = await this.take(message => message.requestId === requestId, type);
    assert.equal(response.type, responseType, `${type}: ${response.error ?? '-'}`);
    if (error) assert.equal(response.error, error);
    return response;
  }

  async close() {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    const closed = once(this.ws, 'close');
    this.ws.close();
    await closed;
  }
}

test('HyperCloud through two gateways running the unified image', { timeout: 180_000 }, async t => {
  for (const [component, ref] of Object.entries(lock.infra)) {
    try {
      docker(['image', 'inspect', '--format', '{{.Id}}', ref]);
    } catch {
      assert.fail(`Missing local ${component} image ${ref}`);
    }
  }
  const imageId = docker(['image', 'inspect', '--format', '{{.Id}}', image]);
  const labels = JSON.parse(docker(['image', 'inspect', '--format', '{{json .Config.Labels}}', image]));
  for (const [role, ref] of Object.entries(lock.bundled)) assert.equal(labels['io.hypercloud.bundled.' + role], ref);
  const folder = await mkdtemp(join(tmpdir(), 'hypercloud-test-'));
  const storageSecret = secret();
  const s3file = join(folder, 's3.json');
  const env = {
    ...process.env, HYPERCLOUD_IMAGE: image, POSTGRES_PASSWORD: secret(), JWT_SECRET: secret(),
    HYPERCLOUD_S3_SECRET: storageSecret, HYPERCLOUD_S3_CONFIG: s3file,
  };
  const project = 'hypercloud-test-' + randomBytes(5).toString('hex');
  const compose = (...args) => docker(['compose', '-p', project, '-f', composeFile, ...args], env);
  const peers = [];
  let started = false;
  const connect = async (server, user) => {
    const ws = new WebSocket(server.replace(/^http/, 'ws') + '/hypercloud/ws', 'hypercloud.v1');
    const peer = new Peer(ws);
    peers.push(peer);
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'auth', token: user.token }));
    assert.equal((await peer.take(message => message.type === 'authenticated', 'authentication')).userId, user.id);
    return peer;
  };
  try {
    await writeFile(s3file, JSON.stringify({
      identities: [{
        name: 'integration', credentials: [{ accessKey: 'hypertest', secretKey: storageSecret }],
        actions: ['Admin', 'Read', 'Write', 'List', 'Tagging'],
      }],
    }), { mode: 0o600 });
    started = true;
    compose('up', '-d', '--no-build', '--pull', 'never', 'postgres', 'redis', 'storage', 'gotrue');
    const endpoint = (service, port) => 'http://' + compose('port', service, String(port));
    const storage = endpoint('storage', 9000);
    await until(async () => {
        try {
          const response = await fetch(storage, { signal: AbortSignal.timeout(1200) });
          await response.body?.cancel();
          return [200, 403].includes(response.status);
        } catch {
          return false;
        }
    }, 'SeaweedFS S3', 25_000);
    compose('up', '-d', '--no-build', '--pull', 'never');
    const server = endpoint('gateway', 8080);
    const replica = endpoint('gateway2', 8080);
    const auth = server + '/gotrue';
    const cloud = server;
    await Promise.all([
      waitReady(server, '/healthz'), waitReady(auth, '/health'), waitReady(cloud, '/health'),
      waitReady(server, '/hypercloud/ready'), waitReady(replica, '/hypercloud/ready'),
    ]);
    await t.test('all five roles use the same non-root read-only image and answer through nginx', async () => {
      for (const host of [server, replica]) {
        assert.deepEqual(await request(host, '/hypercloud/health'), { status: 'ok' });
        assert.deepEqual(await request(host, '/hypercloud/ready'), { status: 'ready' });
      }
      const admin = await fetch(server + '/console', { redirect: 'manual', signal: AbortSignal.timeout(6000) });
      assert.ok([200, 302, 303, 307, 308].includes(admin.status), 'Admin status ' + admin.status);
      await admin.body?.cancel();
      for (const service of ['gotrue', 'cloud', 'server', 'server2', 'admin', 'gateway', 'gateway2']) {
        const container = compose('ps', '-q', service);
        assert.equal(docker(['inspect', '--format', '{{.Image}} {{.HostConfig.ReadonlyRootfs}}', container]), imageId + ' true');
        assert.equal(compose('exec', '-T', service, 'id', '-u'), '1000');
      }
    });
    const [alice, bob, outsider] = await Promise.all([
      createUser(auth, cloud, 'alice'), createUser(auth, cloud, 'bob'), createUser(auth, cloud, 'outsider'),
    ]);
    const { workspace_id: workspaceId } = await cloudRequest(cloud, '/api/workspace', {
      method: 'POST', token: alice.token, data: { workspace_name: 'HyperCloud acceptance workspace' },
    });
    await cloudRequest(cloud, `/api/workspace/${workspaceId}/invite`, {
      method: 'POST', token: alice.token,
      data: [{ email: bob.email, role: 'Member', skip_email_send: true, wait_email_send: false }],
    });
    const invitations = await cloudRequest(cloud, '/api/workspace/invite', { token: bob.token });
    const invitation = invitations.find(value => value.workspace_id === workspaceId);
    assert.ok(invitation, 'Shared workspace invitation not received');
    await cloudRequest(cloud, '/api/workspace/accept-invite/' + invitation.invite_id, { method: 'POST', token: bob.token, data: null });
    const api = '/hypercloud/api/v1/workspaces/' + workspaceId;
    const call = (user, path, options = {}, host = server) => request(host, api + path, { ...options, token: user.token });
    const post = (user, path, data, status = 200, host = server) => call(user, path, { method: 'POST', data, status }, host);
    const { id: privateId } = await post(alice, '/rooms', { name: 'Private room' }, 201);
    const { id: sharedId } = await post(alice, '/rooms', { name: 'Shared room' }, 201);
    const shared = '/rooms/' + sharedId;
    const subscription = { workspaceId, roomId: sharedId };
    await post(alice, shared + '/participants', { userId: bob.id });
    await post(alice, shared + '/participants', { userId: outsider.id }, 404);
    const aliceBot = await post(alice, shared + '/bots', { botId: 'bot-a', displayName: 'Alice Bot', capabilities: ['notes.read'] });
    const bobBot = await post(bob, shared + '/bots', { botId: 'bot-b', displayName: 'Bob Bot', capabilities: ['tasks.write'] });
    const aliceClient = await connect(server, alice);
    const bobClient = await connect(replica, bob);
    await aliceClient.ask('subscribe', subscription, 'subscribed');
    await bobClient.ask('subscribe', subscription, 'subscribed');
    await t.test('commit on replica A reaches replica B with p95 below 250 ms', async () => {
      const room = await post(alice, '/rooms', { name: 'Latency room' }, 201);
      const path = '/rooms/' + room.id;
      await post(alice, path + '/participants', { userId: bob.id });
      const receiver = await connect(replica, bob);
      await receiver.ask('subscribe', { workspaceId, roomId: room.id }, 'subscribed');
      const samples = [];
      for (let i = 0; i < 40; i++) {
        const clientRequestId = 'latency-' + i;
        const startedAt = performance.now();
        // Keep this listener attached across frames and time delivery at the socket callback.
        const arrival = new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            receiver.ws.off('message', onFrame);
            reject(Error('Timed out waiting for latency sample ' + i));
          }, 4000);
          function onFrame(frame) {
            const elapsed = performance.now() - startedAt;
            const event = HyperCloudEvent.safeParse(JSON.parse(frame.toString()));
            if (!event.success || event.data.type !== 'message' || event.data.message.roomId !== room.id) return;
            receiver.ws.off('message', onFrame);
            clearTimeout(timer);
            resolve({ elapsed, message: event.data.message });
          }
          receiver.ws.on('message', onFrame);
        });
        const [, { elapsed, message }] = await Promise.all([
          post(alice, path + '/messages', { clientRequestId, text: 'Latency sample ' + i }), arrival,
        ]);
        assert.equal(message.clientRequestId, clientRequestId);
        assert.equal(message.seq, i + 1);
        samples.push(elapsed);
      }
      samples.sort((a, b) => a - b);
      const p95 = samples[Math.ceil(samples.length * 0.95) - 1];
      t.diagnostic('A → B, ' + samples.length + ' samples: p95 ' + p95.toFixed(1) + ' ms, max ' + samples.at(-1).toFixed(1) + ' ms');
      assert.ok(p95 < 250, 'Expected p95 < 250 ms; got ' + p95.toFixed(1) + ' ms');
      await receiver.close();
      await call(alice, path + '/participants/' + bob.id, { method: 'DELETE', status: 204 });
    });
    await t.test('delivery catches up when the dedicated PostgreSQL listeners reconnect', async () => {
      const room = await post(alice, '/rooms', { name: 'Listener recovery' }, 201);
      const path = '/rooms/' + room.id;
      await post(alice, path + '/participants', { userId: bob.id });
      const receiver = await connect(replica, bob);
      await receiver.ask('subscribe', { workspaceId, roomId: room.id }, 'subscribed');
      const sql = query => compose('exec', '-T', 'postgres', 'psql', '-U', 'hypertest', '-d', 'hypertest', '-Atc', query);
      const listeners = () => sql("SELECT pid FROM pg_stat_activity WHERE application_name = 'hypercloud-listener' ORDER BY pid").split(/\s+/).filter(Boolean);
      const before = listeners();
      assert.equal(before.length, 2);
      sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'hypercloud-listener'");
      await post(alice, path + '/messages', { clientRequestId: 'listener-recovery', text: 'Committed during listener recovery' });
      const delivered = await receiver.event('message');
      assert.equal(delivered.message.clientRequestId, 'listener-recovery');
      await until(() => {
        const after = listeners();
        return after.length === 2 && after.every(pid => !before.includes(pid));
      }, 'both PostgreSQL listeners to reconnect');
      await receiver.close();
      await call(alice, path + '/participants/' + bob.id, { method: 'DELETE', status: 204 });
    });
    let crossRun;
    let aliceRun;

    await t.test('ordered persistence, cross-user mentions, pagination and idempotency', async () => {
      const payload = { clientRequestId: 'mention-bob', text: 'Bob, please plan the release', mentionContributionId: bobBot.id };
      const [first, retry] = (await Promise.all([
        post(alice, shared + '/messages', payload),
        post(alice, shared + '/messages', payload, 200, replica),
      ])).map(value => HyperCloudPostedMessage.parse(value));
      assert.equal(first.message.seq, 1);
      assert.equal(first.run.ownerId, bob.id);
      assert.deepEqual(first, retry);
      crossRun = { workspaceId, runId: first.run.id };
      await post(alice, shared + '/messages', { ...payload, text: 'A different request' }, 409);
      const second = await post(bob, shared + '/messages', {
        clientRequestId: 'mention-alice', text: 'Alice, please read the notes', mentionContributionId: aliceBot.id,
      }, 200, replica);
      aliceRun = { workspaceId, runId: second.run.id };
      assert.equal(second.run.ownerId, alice.id);
      const rest = await Promise.all(Array.from({ length: 5 }, (_, i) =>
        post(alice, shared + '/messages', { clientRequestId: 'ordered-' + i, text: 'Message ' + i }, 200, i % 2 ? replica : server)));
      assert.deepEqual(rest.map(value => value.message.seq).sort((a, b) => a - b), [3, 4, 5, 6, 7]);
      const firstPage = HyperCloudHistory.parse(await call(alice, shared + '/messages?afterSeq=0&limit=2'));
      assert.deepEqual(firstPage.messages.map(message => message.seq), [1, 2]);
      assert.equal(firstPage.hasMore, true);
      const before = HyperCloudHistory.parse(await call(bob, shared + '/messages?beforeSeq=5&limit=2'));
      assert.deepEqual(before.messages.map(message => message.seq), [3, 4]);
      for (let seq = 1; seq <= 7; seq++) {
        const event = await bobClient.event('message');
        assert.equal(event.message.seq, seq);
      }
    });

    await t.test('outsider and non-participant are denied, including room and worker routes', async () => {
      assert.deepEqual((await call(bob, '/rooms')).map(room => room.id), [sharedId]);
      for (const suffix of ['', '/messages', '/runs']) {
        await call(bob, '/rooms/' + privateId + suffix, { status: 404 });
        await call(outsider, shared + suffix, { status: 403 });
      }
      await call(outsider, '/rooms', { status: 403 });
      await call(outsider, '/members', { status: 403 });
      assert.deepEqual((await call(alice, '/members')).map(member => member.userId).sort(), [alice.id, bob.id].sort());
      await call(outsider, '/schedules', { status: 403 });
      await post(outsider, shared + '/participants', { userId: outsider.id }, 403);
      await post(outsider, shared + '/bots', { botId: 'x', displayName: 'x', capabilities: [] }, 403);
      await post(outsider, shared + '/messages', { clientRequestId: 'x', text: 'x' }, 403);
      await call(alice, shared + '/bots/' + bobBot.id, { method: 'DELETE', status: 404 });
      await request(server, api + shared, { status: 401 });
      const outsiderPeer = await connect(server, outsider);
      await outsiderPeer.ask('subscribe', subscription, 'error', 'workspace_access_denied');
      await outsiderPeer.ask('register_worker', { workerId: randomUUID() }, 'worker_registered');
      await outsiderPeer.ask('list_runs', { workspaceId }, 'error', 'workspace_access_denied');
      await outsiderPeer.ask('claim_run', crossRun, 'error', 'workspace_access_denied');
      await outsiderPeer.close();
      await bobClient.ask('subscribe', { workspaceId, roomId: privateId }, 'error', 'not_found');
    });

    const bobWorkerId = randomUUID();
    let bobWorker = await connect(replica, bob);
    let spareBobWorker = await connect(server, bob);
    const spareId = randomUUID();
    await bobWorker.ask('register_worker', { workerId: bobWorkerId }, 'worker_registered');
    await spareBobWorker.ask('register_worker', { workerId: spareId }, 'worker_registered');
    const aliceWorker = await connect(server, alice);
    await aliceWorker.ask('register_worker', { workerId: randomUUID() }, 'worker_registered');

    await t.test('fenced owner claims, approval, safe reconnect and exactly one bot result', async () => {
      await aliceClient.event('presence', event => event.bots.some(bot => bot.id === bobBot.id && bot.available));
      await aliceWorker.ask('claim_run', crossRun, 'error', 'not_found');
      await bobWorker.ask('claim_run', aliceRun, 'error', 'not_found');
      const [claimed, competing] = await Promise.all([
        bobWorker.ask('claim_run', crossRun, 'run_claimed'),
        // A second claim by the same live worker must return the same lease.
        bobWorker.ask('claim_run', crossRun, 'run_claimed'),
      ]);
      const grant = claimed.grant;
      assert.equal(grant.leaseToken, competing.grant.leaseToken);
      assert.deepEqual(grant.capabilities, ['tasks.write']);
      assert.equal(grant.started, false);
      await spareBobWorker.ask('claim_run', crossRun, 'error', 'run_already_claimed');
      const report = { ...crossRun, leaseToken: grant.leaseToken };
      await bobWorker.ask('report_run', { ...report, status: 'awaiting_owner_approval' }, 'run_reported');
      await aliceClient.event('run_status', event => event.run.id === crossRun.runId && event.run.status === 'awaiting_owner_approval');
      await bobWorker.ask('report_run', { ...report, status: 'succeeded', result: 'Too early' }, 'error', 'run_not_running');
      const localExecutions = new Set();
      let effects = 0;
      const runApprovedWork = async (lease, approved) => {
        if (!approved || lease.started || localExecutions.has(lease.run.id)) return;
        localExecutions.add(lease.run.id);
        const ack = await bobWorker.ask('report_run', { ...report, status: 'running', progress: 5 }, 'run_reported');
        assert.equal(ack.run.status, 'running');
        effects++;
      };
      await runApprovedWork(grant, false);
      assert.equal(effects, 0);
      await runApprovedWork(grant, true);
      assert.equal(effects, 1);
      await bobWorker.ask('heartbeat', report, 'lease_extended');

      // A new connection on the other replica replaces the first session for this desktop.
      const superseded = bobWorker;
      bobWorker = await connect(server, bob);
      await bobWorker.ask('register_worker', { workerId: bobWorkerId }, 'worker_registered');
      await superseded.ask('heartbeat', report, 'error', 'worker_session_replaced');
      await bobWorker.ask('claim_run', crossRun, 'error', 'run_already_claimed');
      let resumed = (await bobWorker.ask('claim_run', { ...crossRun, resumeLeaseToken: grant.leaseToken }, 'run_claimed')).grant;
      assert.ok(resumed.started && localExecutions.has(resumed.run.id));
      assert.equal(resumed.leaseToken, grant.leaseToken);
      await runApprovedWork(resumed, true);
      await superseded.close();

      await delay(2400);
      await bobWorker.ask('heartbeat', report, 'error', 'lease_lost');
      await spareBobWorker.ask('claim_run', crossRun, 'error', 'run_already_claimed');
      resumed = (await bobWorker.ask('claim_run', { ...crossRun, resumeLeaseToken: grant.leaseToken }, 'run_claimed')).grant;
      assert.ok(resumed.started && localExecutions.has(resumed.run.id));
      await runApprovedWork(resumed, true);
      assert.equal(effects, 1);
      await bobWorker.ask('report_run', { ...report, status: 'succeeded', result: 'Release plan is ready' }, 'run_reported');
      await bobWorker.ask('report_run', { ...report, status: 'succeeded', result: 'Release plan is ready' }, 'run_reported');
      const messages = (await call(alice, shared + '/messages?afterSeq=7')).messages;
      assert.deepEqual(messages.map(message => message.seq), [8]);
      assert.equal(messages[0].runId, crossRun.runId);
      assert.deepEqual(messages[0].author, { kind: 'bot', botId: 'bot-b', ownerId: bob.id, displayName: 'Bob Bot' });
      const resumedClient = await connect(replica, alice);
      await resumedClient.ask('subscribe', { ...subscription, afterSeq: 7 }, 'subscribed');
      assert.equal((await resumedClient.event('message')).message.seq, 8);
      await resumedClient.close();
    });

    await t.test('unstarted work can be reclaimed with a fresh token after lease expiry', async () => {
      const { run } = await post(alice, shared + '/messages', {
        clientRequestId: 'abandoned', text: 'Second request', mentionContributionId: bobBot.id,
      });
      const target = { workspaceId, runId: run.id };
      const old = (await bobWorker.ask('claim_run', target, 'run_claimed')).grant;
      await delay(2400);
      const fresh = (await spareBobWorker.ask('claim_run', target, 'run_claimed')).grant;
      assert.equal(fresh.started, false);
      assert.equal(fresh.run.id, old.run.id);
      assert.notEqual(fresh.leaseToken, old.leaseToken);
      await bobWorker.ask('report_run', { ...target, leaseToken: old.leaseToken, status: 'running' }, 'error', 'lease_lost');
      await spareBobWorker.ask('report_run', { ...target, leaseToken: fresh.leaseToken, status: 'cancelled' }, 'run_reported');
    });

    await t.test('schedules fire once across replicas, catch up or skip, expire offline, and remain private', async () => {
      // Keep Bob's room subscription online but disconnect the actual worker sessions.
      await Promise.all([bobWorker.close(), spareBobWorker.close()]);
      await aliceClient.event('presence', event => event.bots.some(bot => bot.id === bobBot.id && !bot.available));
      const future = new Date(Date.now() + 1400).toISOString();
      const scheduled = await post(bob, '/schedules', {
        name: 'Offline once', botId: bobBot.botId, prompt: 'Run offline once', roomId: sharedId, trigger: { kind: 'once', at: future },
      }, 201);
      assert.ok(scheduled.nextRunAt);
      assert.deepEqual(await call(alice, '/schedules'), []);
      await call(alice, '/schedules/' + scheduled.id, { method: 'PATCH', status: 404, data: { enabled: false } });
      await post(alice, '/schedules/' + scheduled.id + '/run-now', { clientRequestId: 'forbidden' }, 404);
      const fired = await bobClient.event('schedule_fired', event => event.scheduleId === scheduled.id);
      const expired = await aliceClient.event('run_status', event => event.run.id === fired.runId && event.run.status === 'expired');
      assert.equal('scheduleId' in expired.run, false);
      assert.equal(expired.run.roomId, sharedId);
      const matching = (await call(alice, shared + '/runs')).filter(run => run.ownerId === bob.id && run.triggerSeq === null);
      assert.deepEqual(matching.map(run => run.id), [fired.runId]);

      const old = new Date(Date.now() - 12_000).toISOString();
      const skip = await post(bob, '/schedules', {
        name: 'Skip missed', botId: bobBot.botId, roomId: sharedId, prompt: 'Skip',
        enabled: false, missedRunPolicy: 'skip', trigger: { kind: 'once', at: old },
      }, 201);
      assert.equal((await call(bob, '/schedules/' + skip.id, { method: 'PATCH', data: { enabled: true } })).missedRunPolicy, 'skip');
      await until(async () => (await call(bob, '/schedules')).find(row => row.id === skip.id)?.nextRunAt === null, 'skip advances');
      const interval = await post(bob, '/schedules', {
        name: 'Catch up', botId: bobBot.botId, roomId: sharedId, prompt: 'Catch up',
        trigger: { kind: 'interval', seconds: 60, startsAt: old },
      }, 201, replica);
      const catchup = await bobClient.event('schedule_fired', event => event.scheduleId === interval.id);
      const updated = (await call(bob, '/schedules')).find(row => row.id === interval.id);
      assert.equal(Date.parse(updated.nextRunAt), Date.parse(old) + 60_000);
      const scheduledRuns = (await call(alice, shared + '/runs')).filter(run => run.ownerId === bob.id && run.triggerSeq === null);
      assert.deepEqual(scheduledRuns.map(run => run.id), [catchup.runId, fired.runId]);
      const paused = await call(bob, '/schedules/' + interval.id, { method: 'PATCH', data: { enabled: false } });
      assert.equal(paused.roomId, sharedId);
      assert.equal(paused.nextRunAt, updated.nextRunAt);
      const [manual, duplicate] = await Promise.all([
        post(bob, '/schedules/' + interval.id + '/run-now', { clientRequestId: 'manual' }),
        post(bob, '/schedules/' + interval.id + '/run-now', { clientRequestId: 'manual' }, 200, replica),
      ]);
      assert.equal(manual.id, duplicate.id);
      assert.equal(manual.scheduleId, interval.id);
      await call(bob, '/schedules/' + skip.id, { method: 'DELETE', status: 204 });
      assert.equal((await call(bob, '/schedules')).some(row => row.id === skip.id), false);

      const privateSchedule = await post(bob, '/schedules', {
        name: 'Private run', botId: 'private-bot', prompt: 'Private prompt',
        enabled: false, trigger: { kind: 'once', at: old },
      }, 201);
      const worker = await connect(replica, bob);
      await worker.ask('register_worker', { workerId: bobWorkerId }, 'worker_registered');
      const privateRun = await post(bob, '/schedules/' + privateSchedule.id + '/run-now', { clientRequestId: 'private' });
      const privateTarget = { workspaceId, runId: privateRun.id };
      await aliceWorker.ask('claim_run', privateTarget, 'error', 'not_found');
      const privateGrant = (await worker.ask('claim_run', privateTarget, 'run_claimed')).grant;
      assert.equal(privateGrant.capabilities, null);
      assert.equal(privateGrant.run.roomId, null);
      const privateReport = { ...privateTarget, leaseToken: privateGrant.leaseToken };
      await worker.ask('report_run', { ...privateReport, status: 'running' }, 'run_reported');
      await worker.ask('report_run', { ...privateReport, status: 'succeeded', result: 'Private result' }, 'error', 'result_requires_shared_success');
      await worker.ask('report_run', { ...privateReport, status: 'succeeded' }, 'run_reported');
      assert.equal((await call(alice, shared + '/runs')).some(run => run.id === privateRun.id), false);
      await worker.close();
    });

    await t.test('a manager requesting access cannot grant private project chat to a workspace member', async () => {
      const { view_id: space } = await cloudRequest(cloud, `/api/workspace/${workspaceId}/space`, {
        method: 'POST', token: alice.token,
        data: { name: 'Private', space_permission: 1, space_icon: '', space_icon_color: '' },
      });
      const { view_id: projectId } = await cloudRequest(cloud, `/api/workspace/${workspaceId}/page-view`, {
        method: 'POST', token: alice.token, data: { parent_view_id: space, layout: 0, name: 'Private project' },
      });
      const project = '/projects/' + projectId;
      const { room } = await post(alice, project + '/ensure', { projectName: 'Private project' });
      const { contact } = await post(alice, project + '/contacts', {
        contact: { displayName: 'Bob', email: bob.email }, role: 'lead', accessEmail: bob.email,
      });
      assert.equal(contact.userId, null);
      assert.equal(contact.workspaceMember, false);
      await call(bob, project, { status: 404 }, replica);
      await post(alice, project + '/reconcile', {});
      await call(bob, '/rooms/' + room.id, { status: 404 }, replica);
      await bobClient.ask('subscribe', { workspaceId, roomId: room.id }, 'error', 'not_found');
    });

    await t.test('moving a page into another user’s private space blocks a grant to its original creator', async () => {
      const { view_id: projectId } = await cloudRequest(cloud, `/api/workspace/${workspaceId}/page-view`, {
        method: 'POST', token: bob.token, data: { parent_view_id: workspaceId, layout: 0, name: 'Moved project' },
      });
      const { view_id: space } = await cloudRequest(cloud, `/api/workspace/${workspaceId}/space`, {
        method: 'POST', token: alice.token,
        data: { name: 'Owner only', space_permission: 1, space_icon: '', space_icon_color: '' },
      });
      await cloudRequest(cloud, `/api/workspace/${workspaceId}/page-view/${projectId}/move`, {
        method: 'POST', token: alice.token, data: { new_parent_view_id: space },
      });
      const project = '/projects/' + projectId;
      // The previous creator still owns the collab, but no longer sees the page.
      await post(bob, project + '/ensure', { projectName: 'Moved project' }, 403, replica);
      await call(bob, project, { status: 404 }, replica);
      const { room } = await post(alice, project + '/ensure', { projectName: 'Moved project' });
      const { contact } = await post(alice, project + '/contacts', {
        contact: { displayName: 'Bob', email: bob.email }, accessEmail: bob.email,
      });
      assert.equal(contact.userId, null);
      await post(alice, project + '/reconcile', {});
      await call(bob, project, { status: 404 }, replica);
      await call(bob, '/rooms/' + room.id, { status: 404 }, replica);
    });

    await t.test('project contacts, chat, bot controls and Kanban updates reach another gateway without a reload', async () => {
      const projectName = 'Release';
      await post(alice, '/projects/' + randomUUID() + '/ensure', { projectName }, 403);
      const { view_id: projectId } = await cloudRequest(cloud, `/api/workspace/${workspaceId}/page-view`, {
        method: 'POST', token: alice.token, data: { parent_view_id: workspaceId, layout: 0, name: projectName },
      });
      const project = '/projects/' + projectId;
      const sharing = await request(cloud, `/api/sharing/workspace/${workspaceId}/view/${projectId}`, { token: alice.token });
      if (sharing.code !== 0) {
        assert.equal(sharing.code, 1067);
        assert.match(sharing.message, /does not support guest editors/i);
        // The pinned server has no guest API. Members already see workspace-public pages.
        const visible = await cloudRequest(cloud, `/api/workspace/${workspaceId}/page-view/${projectId}`, { token: bob.token });
        assert.equal(visible.view.view_id, projectId);
      }
      const { room } = await post(alice, project + '/ensure', { projectName });
      const path = '/rooms/' + room.id;
      await call(bob, project, { status: 404 }, replica);
      const { contact: pending } = await post(alice, project + '/contacts', {
        contact: { displayName: 'Bob', email: bob.email, source: 'outlook' },
        role: 'member', roleLabel: 'QA', inChargeOf: 'Release checks',
      });
      assert.equal(pending.userId, null);
      assert.equal(pending.workspaceMember, false);
      await call(bob, project, { status: 404 }, replica);
      await post(alice, project + '/reconcile', {});
      await call(bob, path, { status: 404 }, replica);
      await bobClient.ask('subscribe', { workspaceId, roomId: room.id }, 'error', 'not_found');
      const contact = await call(alice, project + '/contacts/' + pending.contactId, {
        method: 'PATCH', data: { role: 'member', accessEmail: bob.email },
      });
      assert.equal(contact.userId, bob.id);
      await bobClient.event('project_membership_changed', e => e.projectId === projectId && e.action === 'added');
      await bobClient.ask('subscribe', { workspaceId, roomId: room.id }, 'subscribed');
      await post(bob, project + '/reconcile', {}, 403, replica);
      await post(alice, project + '/reconcile', {});
      const roster = await call(bob, project + '/contacts', {}, replica);
      assert.equal(roster.find(c => c.userId === bob.id).inChargeOf, 'Release checks');
      const send = (text, replyToSeq) => post(alice, path + '/messages', { clientRequestId: randomUUID(), text, replyToSeq });
      const { message: root } = await send('Ready?');
      await bobClient.event('message', e => e.message.roomId === room.id && e.message.text === root.text);
      const { message: reply } = await send('Yes', root.seq);
      assert.equal((await send('Confirmed', reply.seq)).message.replyToSeq, root.seq);
      await post(alice, path + '/messages/' + root.seq + '/reactions', { emoji: '👍' });
      await bobClient.event('message_reaction_changed', e => e.roomId === room.id && e.reactions[0]?.userIds.includes(alice.id));
      const rowId = randomUUID();
      await post(alice, project + '/kanban-sync', {
        clientRequestId: randomUUID(), viewId: randomUUID(), rowId, taskTitle: 'Ship',
        kind: 'status_changed', status: 'Done', assignees: [{ name: 'Bob', email: bob.email }], postToChat: true,
      });
      const update = await bobClient.event('project_kanban_updated', e => e.rowId === rowId);
      assert.equal(update.status, 'Done');
      assert.equal(update.assignees[0].email, bob.email);
      await bobClient.event('message', e => e.message.roomId === room.id && e.message.messageKind === 'kanban');
      const bot = { botId: 'main', displayName: 'Main Bot', capabilities: ['notes.read'], isMainBot: true };
      const contribution = await post(bob, path + '/bots', bot, 200, replica);
      assert.equal(contribution.isMainBot, true);
      await call(alice, project, { method: 'PATCH', data: { mainBotEnabled: false } });
      assert.equal((await call(bob, path, {}, replica)).bots.length, 0);
      await post(bob, path + '/bots', bot, 409, replica);
      await call(alice, project + '/contacts/' + contact.contactId, { method: 'DELETE', status: 204 });
      await bobClient.event('access_revoked', e => e.roomId === room.id);
      await call(bob, project, { status: 404 }, replica);
    });

    await t.test('participant removal revokes access and contributions on the other replica', async () => {
      const { run } = await post(alice, shared + '/messages', {
        clientRequestId: 'cancel-when-removed', text: 'Cancel this', mentionContributionId: bobBot.id,
      });
      await call(alice, shared + '/participants/' + bob.id, { method: 'DELETE', status: 204 });
      await bobClient.event('access_revoked', event => event.roomId === sharedId);
      await aliceClient.event('run_status', event => event.run.id === run.id && event.run.status === 'cancelled');
      const detail = HyperCloudRoomDetail.parse(await call(alice, shared));
      assert.deepEqual(detail.participants.map(participant => participant.userId), [alice.id]);
      assert.deepEqual(detail.bots.map(bot => bot.id), [aliceBot.id]);
      await call(bob, shared, { status: 404 }, replica);
      await bobClient.ask('subscribe', subscription, 'error', 'not_found');
      await post(alice, shared + '/messages', { clientRequestId: 'try-revoked', text: 'Unavailable', mentionContributionId: bobBot.id }, 404);
    });

    await t.test('AppFlowy membership loss revokes a live subscription and defeats a cached read', async () => {
      await post(alice, shared + '/participants', { userId: bob.id });
      await bobClient.ask('subscribe', { ...subscription, afterSeq: 10 }, 'subscribed');
      await call(bob, shared, {}, replica);
      await cloudRequest(cloud, `/api/workspace/${workspaceId}/member`, {
        method: 'DELETE', token: alice.token, data: [bob.email],
      });
      await bobClient.event('access_revoked', () => true, 18_000);
      await call(bob, shared, { status: 404 }, replica);
      await post(bob, shared + '/messages', { clientRequestId: 'try-removed', text: 'Denied' }, 403, replica);
    });
  } catch (error) {
    if (started) {
      const logs = compose('logs', '--no-color', '--tail', '75', 'gotrue', 'cloud', 'admin', 'server', 'gateway', 'storage');
      const redacted = [env.JWT_SECRET, env.POSTGRES_PASSWORD, storageSecret].reduce(
        (output, value) => output.replaceAll(value, '[redacted]'), logs,
      );
      console.error(redacted.replace(/eyJ[A-Za-z0-9._-]+/g, '[redacted token]').split('\n').filter(line => /Error:|fatal|panic|listening|no such|storage\.config|invalid|unable/i.test(line)).slice(-22).join('\n'));
    }
    throw error;
  } finally {
    await Promise.allSettled(peers.map(peer => peer.close()));
    try {
      if (started) compose('down', '--volumes', '--remove-orphans');
    } finally {
      // The runner owns one temporary file and an otherwise empty directory.
      await rm(s3file, { force: true });
      await rmdir(folder);
    }
  }
});
