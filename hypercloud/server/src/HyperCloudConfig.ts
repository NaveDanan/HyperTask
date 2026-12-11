import { z } from 'zod';

const number = (min: number, max: number, fallback: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

// PostgreSQL startup fields are encoded as NUL-terminated strings.
const startupValue = z.string().min(1).refine(value => !value.includes('\0'));

const config = z.object({
  PORT: number(1, 65535, 8081),
  JWT_SECRET: z.string().min(32),
  PGHOST: z.string().min(1).default('localhost'),
  PGPORT: number(1, 65535, 5432),
  PGUSER: startupValue,
  PGDATABASE: startupValue,
  POSTGRES_PASSWORD: z.string().min(1),
  HYPERCLOUD_CLOUD_URL: z.url({ protocol: /^https?$/ }),
  HYPERCLOUD_MEMBERSHIP_CACHE_MS: number(0, 60_000, 30_000),
  HYPERCLOUD_LEASE_MS: number(1000, 300_000, 30_000),
  HYPERCLOUD_OFFLINE_EXPIRY_MS: number(1000, 604_800_000, 86_400_000),
  HYPERCLOUD_MAINTENANCE_MS: number(100, 10_000, 1000),
  HYPERCLOUD_MISFIRE_GRACE_MS: number(100, 120_000, 15_000),
  HYPERCLOUD_REQUESTS_PER_MINUTE: number(30, 10_000, 240),
});

export function readHyperCloudConfig(env: NodeJS.ProcessEnv) {
  const result = config.safeParse(env);
  if (!result.success) throw new Error('Invalid settings: ' + result.error.issues.map(issue => issue.path.join('.')).join(', '));
  return result.data;
}

export type HyperCloudConfig = z.infer<typeof config>;

export function logHyperCloud(level: 'info' | 'error', event: string, fields: Record<string, string | number> = {}) {
  console[level](JSON.stringify({ level, event, ...fields }));
}
