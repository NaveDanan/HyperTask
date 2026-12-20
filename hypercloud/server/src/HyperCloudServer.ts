import { createServer } from 'node:http';
import { HyperCloudMembership } from './HyperCloudAuth.js';
import { logHyperCloud, readHyperCloudConfig } from './HyperCloudConfig.js';
import { migrateHyperCloud, openHyperCloudPool } from './HyperCloudDatabase.js';
import { asHyperCloudFault, hyperCloudHttp, HyperCloudRateLimit } from './HyperCloudHttp.js';
import { HyperCloudListener } from './HyperCloudListener.js';
import { HyperCloudRooms } from './HyperCloudRooms.js';
import { HyperCloudProjects } from './HyperCloudProjects.js';
import { HyperCloudReminders } from './HyperCloudReminders.js';
import { openHyperCloudSmtp, readHyperCloudSmtp } from './HyperCloudSmtp.js';
import { HyperCloudSchedules } from './HyperCloudSchedules.js';
import { HyperCloudSockets } from './HyperCloudSockets.js';
import { HyperCloudWorkers } from './HyperCloudWorkers.js';

async function main() {
  const config = readHyperCloudConfig(process.env);
  const smtp = readHyperCloudSmtp(process.env);
  const sendReminder = smtp ? openHyperCloudSmtp(smtp) : undefined;
  const pool = openHyperCloudPool(config);
  try {
    await migrateHyperCloud(pool);
  } catch (error) {
    await pool.end();
    throw error;
  }
  const membership = new HyperCloudMembership(config.HYPERCLOUD_CLOUD_URL, config.HYPERCLOUD_MEMBERSHIP_CACHE_MS);
  const rate = new HyperCloudRateLimit(config.HYPERCLOUD_REQUESTS_PER_MINUTE);
  const rooms = new HyperCloudRooms(pool, config.HYPERCLOUD_OFFLINE_EXPIRY_MS);
  const projects = new HyperCloudProjects(pool);
  const schedules = new HyperCloudSchedules(pool, config);
  const workers = new HyperCloudWorkers(pool, config);
  const reminders = new HyperCloudReminders(pool, sendReminder);
  const services = { pool, jwtSecret: config.JWT_SECRET, membership, rate, rooms, projects, schedules, workers, reminders };
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000, connectionsCheckingInterval: 1000 }, hyperCloudHttp(services));
  server.maxConnections = 1024;
  const sockets = new HyperCloudSockets(server, services);

  const listener = new HyperCloudListener(config, () => sockets.catchUp());
  listener.start();
  const catchUp = setInterval(() => sockets.catchUp(), 15_000);
  const keepAlive = setInterval(() => sockets.keepAlive(), 1000);

  let maintenance: Promise<void> | undefined;
  let reminderMaintenance: Promise<void> | undefined;
  let nextCleanup = Date.now() + 60_000;
  const timer = setInterval(() => {
    if (sendReminder) reminderMaintenance ??= reminders.poll()
      .catch(error => { asHyperCloudFault(error, 'reminder_scheduler_error'); })
      .finally(() => { reminderMaintenance = undefined; });
    maintenance ??= (async () => {
      await schedules.poll();
      await workers.expire();
      if (Date.now() >= nextCleanup) {
        await pool.query(`DELETE FROM hypercloud.events WHERE created_at < now() - interval '1 day';
          DELETE FROM hypercloud.workers WHERE alive_until <= clock_timestamp()`);
        nextCleanup = Date.now() + 60_000;
      }
    })().catch(error => { asHyperCloudFault(error, 'scheduler_error'); }).finally(() => { maintenance = undefined; });
  }, config.HYPERCLOUD_MAINTENANCE_MS);

  server.listen(config.PORT, '0.0.0.0', () => logHyperCloud('info', 'listening', { port: config.PORT }));
  server.on('error', error => {
    asHyperCloudFault(error, 'http_server_error');
    process.exitCode = 1;
    void stop();
  });
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    reminders.stop();
    clearInterval(timer);
    clearInterval(catchUp);
    clearInterval(keepAlive);
    await listener.close();
    const drained = new Promise<void>(resolve => server.close(() => resolve()));
    await sockets.close();
    await drained;
    await Promise.all([maintenance, reminderMaintenance]);
    await pool.end();
  }
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}

main().catch(error => {
  asHyperCloudFault(error, 'startup_error');
  process.exitCode = 1;
});
