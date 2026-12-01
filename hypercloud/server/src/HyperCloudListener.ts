import pg from 'pg';
import type { HyperCloudConfig } from './HyperCloudConfig.js';
import { logHyperCloud } from './HyperCloudConfig.js';
import { hyperCloudChannel, hyperCloudConnection } from './HyperCloudDatabase.js';

/** Notifications wake delivery. PostgreSQL tables and socket cursors hold the actual data. */
export class HyperCloudListener {
  private connection?: pg.Client;
  private retry?: NodeJS.Timeout;
  private stopped = false;

  constructor(private readonly config: HyperCloudConfig, private readonly wake: () => void) {}

  start() {
    if (this.stopped || this.connection) return;
    const connection = new pg.Client({ ...hyperCloudConnection(this.config), application_name: 'hypercloud-listener' });
    this.connection = connection;
    const lost = () => {
      if (this.connection !== connection || this.stopped) return;
      this.connection = undefined;
      void connection.end().catch(() => {});
      logHyperCloud('error', 'listen_connection_lost');
      this.wake();
      this.retry = setTimeout(() => this.start(), 1000);
    };
    connection.on('error', lost);
    connection.on('end', lost);
    connection.on('notification', notice => {
      if (notice.channel === hyperCloudChannel && this.connection === connection) this.wake();
    });
    void connection.connect()
      .then(() => connection.query('LISTEN ' + hyperCloudChannel))
      .then(() => { if (this.connection === connection) this.wake(); }, lost);
  }

  async close() {
    this.stopped = true;
    clearTimeout(this.retry);
    await this.connection?.end().catch(() => {});
  }
}
